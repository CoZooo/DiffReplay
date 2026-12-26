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

from .build_files import compiler_file
from .large import put_large
from .messages import tr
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


def git(root, *args, check=True):
    res = subprocess.run(
        ["git", "-c", "core.fsmonitor=false", "-C", str(root), *args],
        capture_output=True,
        env=git_env(),
        timeout=45,
        check=False,
    )
    if res.returncode:
        if check:
            raise ValueError(tr("git.failed"))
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
        self.protected = set()
        self.omitted = set()

    def allowed(self, path):
        validate(path)
        parts = path.lower().split("/")
        return (
            not SKIP_DIRS.intersection(parts)
            and not compiler_file(path)
            and not parts[-1].startswith(".diffreplay-write-")
            and not SECRET_NAME.match(parts[-1])
            and not any(
                fnmatch.fnmatchcase(path, pat) or fnmatch.fnmatchcase(path.split("/")[-1], pat)
                for pat in self.exclude
            )
        )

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
            # 只枚举路径，快照内容始终从磁盘读取。
            result = set()
            entries = git(self.root, "ls-files", "-v", "-z", "--cached", "--others", "--exclude-standard")
            for entry in entries.split(b"\0"):
                if entry:
                    path = os.fsdecode(entry[2:])
                    if compiler_file(path):
                        continue
                    result.add(path)
                    if entry[:1] not in (b"H", b"?"):
                        self.protected.add(path)
            return result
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

    def _large(self, stream, mode):
        if not self.readonly:
            return put_large(self, stream, mode)
        # A diff only needs size and content identity for a binary. The
        # write path always captures the bytes anew before preview or restore.
        checksum = hashlib.sha256()
        length = 0
        while chunk := stream.read(1024 * 1024):
            checksum.update(chunk)
            length += len(chunk)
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

    def scan(self):
        cache = {p: (s, e) for p, s, e in self.sql("SELECT * FROM cache")}
        tree = Snapshot()
        self.protected.clear()
        self.omitted.clear()
        updated = []
        for path, fd, name in self.candidates(self.names()):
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
            except ValueError:
                self.omitted.add(path)
        if self.omitted:
            tree.hidden = {digest(os.fsencode(p)) for p in self.omitted}
        if not self.readonly:
            self.db.executemany("INSERT OR REPLACE INTO cache VALUES(?,?,?)", updated)
            self.db.executemany(
                "DELETE FROM cache WHERE path=?", ((p,) for p in cache.keys() - tree.keys())
            )
        return tree
