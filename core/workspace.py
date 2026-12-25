"""Workspace enumeration is independent of the agent's choice of tools."""

import fnmatch
import hashlib
import json
import os
import re
import stat
import subprocess
from contextlib import contextmanager
from pathlib import Path

from .diff import pairs, renames
from .large import put_large
from .messages import notice, tr
from .store import Entry, Snapshot, Store, digest, unpack

SECRET = (
    ".env",
    ".env.*",
    "*.pem",
    "*.p12",
    "*.pfx",
    "*.key",
    "id_rsa*",
    "id_ed25519*",
    ".npmrc",
    ".netrc",
    ".pypirc",
    "credentials.json",
    "*.kdbx",
    ".git-credentials",
)
SKIP_DIRS = {
    ".git",
    ".hg",
    ".svn",
    ".ssh",
    ".aws",
    ".gnupg",
    ".diffreplay",
    "node_modules",
    "__pycache__",
    ".venv",
}
SECRET_NAME = re.compile("|".join(fnmatch.translate(pattern) for pattern in SECRET))


def git_env():
    env = {k: v for k, v in os.environ.items() if not k.startswith("GIT_")}
    env.update(
        GIT_OPTIONAL_LOCKS="0",
        GIT_TERMINAL_PROMPT="0",
        GIT_NO_LAZY_FETCH="1",
        GIT_NO_REPLACE_OBJECTS="1",
    )
    return env


def git(root, *args, check=True, data=None, index=None):
    env = git_env()
    if index:
        env["GIT_INDEX_FILE"] = str(index)
    res = subprocess.run(
        ["git", "-c", "core.fsmonitor=false", "-C", str(root), *args],
        input=data,
        capture_output=True,
        env=env,
        timeout=45,
        check=False,
    )
    if res.returncode:
        if check:
            raise ValueError(res.stderr.decode(errors="replace").strip() or tr("git.failed"))
        return None
    return res.stdout


def signature(st):
    return f"{st.st_dev},{st.st_ino},{st.st_mode},{st.st_size},{st.st_mtime_ns},{st.st_ctime_ns}"


def validate(path):
    if (
        not isinstance(path, str)
        or any(x.lower() in ("", ".", "..", ".git") for x in path.split("/"))
        or "\x00" in path
    ):
        raise ValueError(tr("path.invalid"))


@contextmanager
def parent_fd(root, path, create=False):
    """Do not traverse a replacement symlink in any ancestor directory."""
    validate(path)
    flags = os.O_DIRECTORY | os.O_NOFOLLOW | os.O_RDONLY
    fd = os.open(root, flags)
    try:
        *dirs, name = path.split("/")
        for part in dirs:
            if create:
                try:
                    os.mkdir(part, dir_fd=fd)
                except FileExistsError:
                    pass
            child = os.open(part, flags, dir_fd=fd)
            os.close(fd)
            fd = child
        yield fd, name
    finally:
        os.close(fd)


def identify(path):
    if not isinstance(path, (str, Path)) or not os.path.isabs(path):
        raise ValueError(tr("path.absolute"))
    cwd = Path(path).resolve()
    if not cwd.is_dir():
        raise ValueError(tr("workspace.missing"))
    top = git(cwd, "rev-parse", "--show-toplevel", check=False)
    root = Path(os.fsdecode(top.rstrip(b"\n"))).resolve() if top else cwd
    if root in (Path.home(), Path("/")):
        raise ValueError(tr("workspace.unbounded"))
    project = root
    if top:
        project = (root / os.fsdecode(git(root, "rev-parse", "--git-common-dir").rstrip(b"\n"))).resolve()
    return root, project, top is not None


class Workspace(Store):
    def __init__(self, path, *, readonly=False):
        self.root, self.project, self.git = identify(path)
        self.cwd = Path(path).resolve()
        super().__init__(self.root, readonly=readonly, project=self.project)
        self.exclude = self.config.get("exclude", [])
        self.warnings = []
        self.tracked = set()
        self.omitted = set()
        self.objects = {}

    def allowed(self, path):
        validate(path)
        parts = path.lower().split("/")
        return (
            not SKIP_DIRS.intersection(parts)
            and not parts[-1].startswith(".diffreplay-write-")
            and not SECRET_NAME.match(parts[-1])
            and not any(
                fnmatch.fnmatchcase(path, pat) or fnmatch.fnmatchcase(path.split("/")[-1], pat)
                for pat in self.exclude
            )
        )

    def index_entries(self, index_file=None):
        index, blocked, objects = {}, set(), []
        self.tracked = set()
        raw = git(self.root, "ls-files", "--stage", "-v", "-z", index=index_file)
        self.index_records = {}
        for record in raw.split(b"\0"):
            if not record:
                continue
            meta, name = record.split(b"\t", 1)
            flag, mode, sha, stage = meta.decode().split()
            path = os.fsdecode(name)
            self.tracked.add(path)
            self.index_records.setdefault(path, []).append(meta)
            if not self.allowed(path):
                continue
            if stage != "0" or flag != "H" or mode == "160000":
                blocked.add(path)
                continue
            objects.append((index, path, mode, sha))
        self.resolve_objects(objects)
        # Intent-to-add placeholders have the same stage-0 OID as a real
        # empty file. Only Git knows which are absent from the actual index.
        if any(e.size == 0 for e in index.values()):
            diff = git(
                self.root,
                "diff-files",
                "--ita-invisible-in-index",
                "--raw",
                "-z",
                "--no-renames",
                "--",
                index=index_file,
            ).split(b"\0")
            for header, name in zip(diff[::2], diff[1::2]):
                if header.endswith(b" A"):
                    path = os.fsdecode(name)
                    if path in index:
                        blocked.add(path)
                        del index[path]
        if blocked:
            self.warnings.append(notice("index.blocked", count=len(blocked)))
        return index, blocked

    def names(self):
        if not self.root.is_dir():
            raise ValueError(tr("workspace.unavailable"))
        if self.git:
            self.omitted.update(
                os.fsdecode(p.rstrip(b"/"))
                for p in git(
                    self.root,
                    "ls-files",
                    "-o",
                    "--ignored",
                    "--directory",
                    "--exclude-standard",
                    "-z",
                ).split(b"\0")
                if p
            )
            return self.tracked | {
                os.fsdecode(p)
                for p in git(self.root, "ls-files", "-o", "--exclude-standard", "-z").split(b"\0")
                if p
            }
        result = set()

        def fail(error):
            raise error

        for folder, dirs, files in os.walk(self.root, onerror=fail):
            prefix = os.path.relpath(folder, self.root)
            prefix = "" if prefix == "." else prefix + "/"
            for name in dirs[:]:
                path = Path(folder) / name
                if path.is_symlink():
                    files.append(name)
                    dirs.remove(name)
                elif name.lower() in SKIP_DIRS or not self.allowed(
                    path.relative_to(self.root).as_posix()
                ):
                    self.omitted.add(prefix + name)
                    dirs.remove(name)
            result.update(prefix + name for name in files)
        return result

    def read_at(self, fd, name, st=None):
        st = st or os.stat(name, dir_fd=fd, follow_symlinks=False)
        if stat.S_ISLNK(st.st_mode):
            return self.put(os.fsencode(os.readlink(name, dir_fd=fd)), "120000")
        if not stat.S_ISREG(st.st_mode):
            raise ValueError(tr("path.specialFile"))
        mode = "100755" if st.st_mode & 0o111 else "100644"
        with os.fdopen(
            os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=fd), "rb"
        ) as f:
            if signature(os.fstat(f.fileno())) != signature(st):
                raise BlockingIOError(tr("path.replaced"))
            if st.st_size > self.limit:
                entry = self._large(f, mode)
            else:
                entry = self.put(f.read(self.limit + 1), mode)
            if signature(os.fstat(f.fileno())) != signature(st):
                raise BlockingIOError(tr("path.sampling"))
            return entry

    def _large(self, stream, mode, size=None):
        if not self.readonly:
            return put_large(self, stream, mode, size)
        # A diff only needs size and content identity for a binary. The
        # write path always captures the bytes anew before preview or restore.
        checksum = hashlib.sha256()
        length = 0
        while chunk := stream.read(1024 * 1024):
            checksum.update(chunk)
            length += len(chunk)
        if size is not None and length != size:
            raise ValueError(tr("snapshot.truncated"))
        return Entry(checksum.hexdigest(), mode, length, True, True)

    def candidates(self, names):
        folders = {}
        for path in names:
            if not self.allowed(path):
                self.omitted.add(path)
                continue
            folders.setdefault(os.path.dirname(path), []).append(path)
        for paths in folders.values():
            try:
                with parent_fd(self.root, paths[0]) as (fd, _):
                    for path in paths:
                        yield path, fd, os.path.basename(path)
            except (FileNotFoundError, NotADirectoryError):
                continue

    def scan(self, names=None):
        cache = (
            {p: (s, e) for p, s, e in self.sql("SELECT * FROM cache")}
            if names is None else {}
        )
        tree = Snapshot()
        if self.git and names is None:
            tree.index, tree.blocked = self.index_entries()
        updated = []
        for path, fd, name in self.candidates(self.names() if names is None else names):
            try:
                for attempt in range(3):
                    st = os.stat(name, dir_fd=fd, follow_symlinks=False)
                    key = signature(st) + f":chunked:{self.limit}"
                    if path in cache and cache[path][0] == key:
                        item = unpack(json.loads(cache[path][1]))
                    else:
                        try:
                            item = self.read_at(fd, name, st)
                        except BlockingIOError:
                            if attempt == 2:
                                raise
                            continue
                        if not self.readonly:
                            updated.append((path, key, json.dumps(item)))
                    tree[path] = item
                    break
            except FileNotFoundError:
                continue
            except ValueError as error:
                self.omitted.add(path)
                reason = (
                    notice("path.specialFile")
                    if str(error) == tr("path.specialFile")
                    else str(error)
                )
                self.warnings.append(notice("workspace.omitted", path=path, reason=reason))
        if self.omitted:
            tree.hidden = {digest(os.fsencode(p)) for p in self.omitted}
            self.warnings.append(notice("workspace.skipped", count=len(self.omitted)))
        if not self.readonly:
            self.db.executemany("INSERT OR REPLACE INTO cache VALUES(?,?,?)", updated)
            self.db.executemany(
                "DELETE FROM cache WHERE path=?", ((p,) for p in cache.keys() - tree.keys())
            )
        return tree

    def layers(self, disk=None, *, scope=None):
        if not self.git:
            return {"untracked": ({}, self.scan() if disk is None else disk)}
        layers = {}
        unstaged = set()
        if disk is None and scope != "staged":
            # Registration and Git status alone must not persist a snapshot of
            # every clean file. The restore path supplies a complete disk tree.
            untracked_names = {
                os.fsdecode(p)
                for p in git(self.root, "ls-files", "-o", "--exclude-standard", "-z").split(b"\0")
                if p
            }
        for layer, flags in (("staged", ["--cached"]), ("unstaged", [])):
            if scope and (layer == "staged") != (scope == "staged"):
                continue
            raw = git(
                self.root,
                "diff",
                "--raw",
                "--no-ext-diff",
                "--no-renames",
                "--no-abbrev",
                "-z",
                *flags,
                "--",
            ).split(b"\0")
            before, after, objects = {}, {}, []
            for header, filename in zip(raw[::2], raw[1::2]):
                path = os.fsdecode(filename)
                if not self.allowed(path):
                    continue
                m1, m2, h1, h2, status = header[1:].decode().split()
                if status == "U":
                    self.warnings.append(notice("index.unmerged", path=path))
                if m1 != "000000" and h1.strip("0"):
                    objects.append((before, path, m1, h1))
                if layer == "unstaged":
                    if disk is None and m2 != "160000":
                        unstaged.add(path)
                    elif disk is not None and path in disk:
                        after[path] = disk[path]
                    elif m2 == "160000":
                        sha = git(self.root / path, "rev-parse", "HEAD", check=False)
                        if sha:
                            objects.append((after, path, m2, sha.strip().decode()))
                elif m2 != "000000" and h2.strip("0"):
                    objects.append((after, path, m2, h2))
            self.resolve_objects(objects)
            layers[layer] = (before, after)
        if scope == "staged":
            return layers
        if disk is None:
            disk = self.scan(unstaged | untracked_names)
            layers["unstaged"][1].update({p: disk[p] for p in unstaged if p in disk})
            untracked = {p: disk[p] for p in untracked_names - unstaged if p in disk}
        else:
            untracked = {p: e for p, e in disk.items() if p not in self.tracked}
        # A filesystem move not yet staged is reported by Git as a tracked
        # deletion plus an untracked addition. Keep the new path untracked.
        before, after = layers["unstaged"]
        missing = {p: v for p, v in before.items() if p not in after}
        moves = renames(self, pairs(missing, untracked))
        layers["untracked"] = ({p: before.pop(p) for p in moves.values()}, untracked)
        return layers

    def resolve_objects(self, objects):
        # A Git OID is immutable. Resolve previously unseen objects in batches
        # and keep their verified contents outside the Git object database.
        entries = self.objects
        links = {sha for _, _, mode, sha in objects if mode == "120000"}
        # Don't load the whole history cache while switching branches.
        needed = list({sha for _, _, _, sha in objects if sha not in entries})
        if self.readonly and not self.sql(
            "SELECT 1 FROM encoding WHERE maxBytes=?", (self.limit,)
        ).fetchone():
            needed = []
        for start in range(0, len(needed), 800):
            batch = needed[start : start + 800]
            sql = (
                "SELECT sha,entry FROM git_blobs WHERE sha IN ("
                + ",".join("?" for _ in batch)
                + ")"
            )
            for sha, value in self.sql(sql, batch):
                item = unpack(json.loads(value))
                if sha not in links or item.size <= self.limit:
                    entries[sha] = item
        ids = sorted(
            {sha for _, _, mode, sha in objects if mode != "160000" and sha not in entries}
        )
        if ids:
            info = git(
                self.root, "cat-file", "--batch-check", data=("\n".join(ids) + "\n").encode()
            )
            chunk, size = [], 0
            for line in info.decode().splitlines():
                sha, kind, length = line.split()
                if kind != "blob":
                    raise ValueError(tr("git.expectedBlob"))
                length = int(length)
                if sha in links and length > 65536:
                    raise ValueError(tr("git.invalidLink"))
                if length > self.limit and sha not in links:
                    with subprocess.Popen(
                        ["git", "-C", str(self.root), "cat-file", "blob", sha],
                        stdout=subprocess.PIPE,
                        env=git_env(),
                    ) as proc:
                        entries[sha] = self._large(proc.stdout, "", size=length)
                        if proc.wait(timeout=45):
                            raise ValueError(tr("git.streamFailed", oid=sha))
                    continue
                chunk.append(sha)
                size += length
                if size >= 8 * 1024 * 1024:
                    self.read_blobs(chunk, entries)
                    chunk, size = [], 0
            if chunk:
                self.read_blobs(chunk, entries)
            if not self.readonly:
                self.db.executemany(
                    "INSERT OR REPLACE INTO git_blobs VALUES(?,?)",
                    ((sha, json.dumps(entries[sha])) for sha in ids if sha not in links),
                )
        for tree, path, mode, sha in objects:
            tree[path] = (
                Entry(sha, mode, 0, True, False)
                if mode == "160000"
                else entries[sha]._replace(mode=mode)
            )

    def read_blobs(self, ids, entries):
        data = git(self.root, "cat-file", "--batch", data=("\n".join(ids) + "\n").encode())
        start = 0
        for sha in ids:
            pos = data.index(b"\n", start)
            length = int(data[start:pos].split()[2])
            entries[sha] = self.put(data[pos + 1 : pos + 1 + length], "")
            start = pos + length + 2
