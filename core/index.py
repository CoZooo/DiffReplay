"""Publish staged changes through Git plumbing, without touching HEAD or the worktree."""

import os
import shutil
import stat
import subprocess
from contextlib import contextmanager
from pathlib import Path

from .diff import equal
from .large import write_entry
from .merge import Conflict
from .messages import tr
from .store import uid
from .workspace import git, git_env


def hash_entry(s, entry):
    with subprocess.Popen(
        ["git", "-C", str(s.root), "hash-object", "-w", "--stdin", "--no-filters"],
        env=git_env(),
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
    ) as process:
        with process.stdin:
            write_entry(s, entry, process.stdin)
        oid = process.stdout.read().strip()
        if process.wait(timeout=45) or len(oid) not in (40, 64):
            raise Conflict(tr("index.writeFailed"))
        return oid


def index_path(root):
    raw = git(root, "rev-parse", "--path-format=absolute", "--git-path", "index")
    path = Path(os.fsdecode(raw.removesuffix(b"\n")))
    if not path.is_absolute() or path.is_symlink():
        raise Conflict(tr("index.pathUnavailable"))
    return path


def check_paths(s, tree, changes):
    if not changes:
        return
    if not s.git or tree.index is None:
        raise Conflict(tr("index.missing"))
    if tree.blocked:
        raise Conflict(tr("index.unsupported"))
    index = index_path(s.root)
    if os.path.lexists(str(index) + ".lock"):
        raise Conflict(tr("index.busy"))
    validate_paths(s, changes)


def validate_paths(s, changes):
    # update-index can replace files with directories. Refuse that implicit
    # removal even for paths outside our snapshot, including credentials.
    future = set(s.tracked)
    for path, (_, entry) in changes.items():
        if entry:
            future.add(path)
        else:
            future.discard(path)
    for path in future:
        parts = path.split("/")
        if any("/".join(parts[:i]) in future for i in range(1, len(parts))):
            raise Conflict(tr("index.fileConflict", path=path))


@contextmanager
def staged_update(s, changes):
    if not changes:
        yield
        return
    index = index_path(s.root)
    lock = index.with_name("index.lock")
    fd = os.open(lock, os.O_WRONLY | os.O_EXCL | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    # Own this lock for the entire validation + disk operation. Git writes a
    # separate candidate; it never sees the real index as its output path.
    published = False
    try:
        with os.fdopen(fd, "wb") as out:
            if index.exists():
                with index.open("rb") as original:
                    os.fchmod(out.fileno(), stat.S_IMODE(os.fstat(original.fileno()).st_mode))
                    shutil.copyfileobj(original, out)
        current, blocked = s.index_entries()
        original = s.index_records
        validate_paths(s, changes)
        if blocked or any(not equal(current.get(p), a) for p, (a, b) in changes.items()):
            raise Conflict(tr("index.changed"))
        # Empty repositories don't have an index file yet. Materialize a
        # candidate from scratch in that case instead of reading a zero-byte file.
        candidate = lock if index.exists() else index.with_name("index.diffreplay-" + uid())
        oid_len = (
            64 if git(s.root, "rev-parse", "--show-object-format").strip() == b"sha256" else 40
        )
        rows = []
        for path, (_, entry) in sorted(changes.items(), key=lambda pair: bool(pair[1][1])):
            mode, oid = (
                (entry.mode.encode(), hash_entry(s, entry)) if entry else (b"0", b"0" * oid_len)
            )
            rows.append(mode + b" " + oid + b"\t" + os.fsencode(path) + b"\0")
        git(
            s.root,
            "-c",
            "core.hooksPath=/dev/null",
            "update-index",
            "-z",
            "--index-info",
            data=b"".join(rows),
            index=candidate,
        )
        if candidate != lock:
            os.replace(candidate, lock)
        actual, blocked = s.index_entries(lock)
        if blocked or any(not equal(actual.get(p), b) for p, (_, b) in changes.items()):
            raise Conflict(tr("index.mismatch"))
        for path in (s.index_records.keys() | original.keys()) - changes.keys():
            if s.index_records.get(path) != original.get(path):
                raise Conflict(tr("index.unexpected", path=path))
        with lock.open("rb") as ready:
            os.fsync(ready.fileno())
        yield
        os.replace(lock, index)
        published = True
        parent = os.open(index.parent, os.O_DIRECTORY | os.O_RDONLY)
        try:
            os.fsync(parent)
        finally:
            os.close(parent)
    finally:
        if not published:
            # Only our own, exclusively created Git lock, never a working file.
            lock.unlink(missing_ok=True)
