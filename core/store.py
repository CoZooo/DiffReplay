"""Per-worktree, append-only version chains and content addressed blobs."""

import hashlib
import json
import os
import sqlite3
import time
import uuid
import zlib
from pathlib import Path
from typing import NamedTuple

from .large import gc_large, init_large
from .messages import tr


def now():
    return time.time_ns() // 1_000_000


def uid():
    return uuid.uuid4().hex


def digest(data):
    return hashlib.sha256(data).hexdigest()


class Entry(NamedTuple):
    oid: str
    mode: str
    size: int
    binary: bool
    available: bool


class Snapshot(dict):
    """None means that the index wasn't captured; {} is an actual empty index."""

    def __init__(self, files=(), *, index=None, blocked=(), hidden=()):
        super().__init__(files)
        self.index = index
        self.blocked = set(blocked)
        self.hidden = set(hidden)

    def omitted(self, path):
        if not self.hidden:
            return False
        parts = path.split("/")
        return any(
            digest(os.fsencode("/".join(parts[:i]))) in self.hidden
            for i in range(1, len(parts) + 1)
        )


def unpack(value):
    return Entry(*value) if value else None


SCHEMA = """
CREATE TABLE IF NOT EXISTS blobs(oid TEXT PRIMARY KEY, data BLOB);
CREATE TABLE IF NOT EXISTS checkpoints(
 seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE, kind TEXT,
 label TEXT,time INTEGER, turnId TEXT, warnings TEXT);
CREATE TABLE IF NOT EXISTS versions(
 path TEXT, seq INTEGER, entry TEXT, PRIMARY KEY(path,seq)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS revisions ON versions(seq);
CREATE TABLE IF NOT EXISTS cache(path TEXT PRIMARY KEY, signature TEXT, entry TEXT);
CREATE TABLE IF NOT EXISTS turns(
 id TEXT PRIMARY KEY, platform TEXT, backend TEXT, agent TEXT, parent TEXT,
 session TEXT, turn TEXT, status TEXT, started INTEGER, ended INTEGER,
 before TEXT, after TEXT, count INTEGER, additions INTEGER, deletions INTEGER,
 UNIQUE(platform,backend,agent,session,turn));
CREATE INDEX IF NOT EXISTS sessions ON turns(platform,session,started);
CREATE TABLE IF NOT EXISTS evidence(
 turnId TEXT,path TEXT,source TEXT, PRIMARY KEY(turnId,path,source)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS witnesses(
 turnId TEXT,path TEXT,entry TEXT, PRIMARY KEY(turnId,path)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS changes(
 turnId TEXT,path TEXT,a TEXT,b TEXT, PRIMARY KEY(turnId,path)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS path_history ON changes(path,turnId);
CREATE TABLE IF NOT EXISTS previews(
 token TEXT PRIMARY KEY,time INTEGER,payload TEXT);
CREATE TABLE IF NOT EXISTS operations(
 id TEXT PRIMARY KEY,action TEXT,time INTEGER,state TEXT,payload TEXT);
CREATE TABLE IF NOT EXISTS prepared(
 platform TEXT,backend TEXT,agent TEXT,checkpoint TEXT,kind TEXT,
 PRIMARY KEY(platform,backend,agent)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS index_marks(seq INTEGER PRIMARY KEY,blocked TEXT);
CREATE TABLE IF NOT EXISTS index_versions(
 path TEXT, seq INTEGER, entry TEXT, PRIMARY KEY(path,seq)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS index_changes(
 turnId TEXT,path TEXT,a TEXT,b TEXT, PRIMARY KEY(turnId,path)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS staged_history ON index_changes(path,turnId);
CREATE TABLE IF NOT EXISTS git_blobs(sha TEXT PRIMARY KEY, entry TEXT);
CREATE TABLE IF NOT EXISTS encoding(maxBytes INTEGER PRIMARY KEY);
CREATE TABLE IF NOT EXISTS staged_stats(turnId TEXT PRIMARY KEY, count INTEGER);
CREATE TABLE IF NOT EXISTS coverage(seq INTEGER PRIMARY KEY, hidden BLOB);
"""


class Store:
    def __init__(self, root):
        base = (
            Path(os.environ.get("DIFFREPLAY_HOME") or Path.home() / ".diffreplay")
            .expanduser()
            .resolve()
        )
        if base == root or root in base.parents:
            raise ValueError(tr("settings.historyLocation"))
        base.mkdir(mode=0o700, parents=True, exist_ok=True)
        self.dir = base / digest(os.fsencode(root))
        self.dir.mkdir(mode=0o700, exist_ok=True)
        settings = base / "config.json"
        self.config = json.loads(settings.read_text("utf8")) if settings.exists() else {}
        self.limit = int(self.config.get("maxFileBytes", 32 * 1024 * 1024))
        if self.limit < 1:
            raise ValueError(tr("settings.fileSize"))
        self.db = sqlite3.connect(self.dir / "history.sqlite3", timeout=30, isolation_level=None)
        self.db.row_factory = sqlite3.Row
        self.sql = self.db.execute
        self.sql("PRAGMA busy_timeout=30000")
        for attempt in range(6):
            try:
                self.sql("PRAGMA journal_mode=WAL")
                break
            except sqlite3.OperationalError as exc:
                if "locked" not in str(exc) or attempt == 5:
                    raise
                time.sleep(0.02 * (attempt + 1))
        self.sql("PRAGMA synchronous=FULL")
        self.db.executescript(SCHEMA)
        self.sql("BEGIN IMMEDIATE")
        init_large(self)
        if not self.sql("SELECT 1 FROM encoding WHERE maxBytes=?", (self.limit,)).fetchone():
            self.sql("DELETE FROM git_blobs")
            self.sql("DELETE FROM encoding")
            self.sql("INSERT INTO encoding VALUES(?)", (self.limit,))
        # v1 scoped identity to the ADE but not the provider. Keep public IDs,
        # row order, checkpoint references and all pre-existing blobs intact.
        if self.sql("PRAGMA user_version").fetchone()[0] == 0:
            definition = self.one("SELECT sql FROM sqlite_master WHERE name='turns'")["sql"]
            old = "UNIQUE(platform,agent,session,turn)"
            if old in definition:
                self.sql("ALTER TABLE turns RENAME TO legacy_turns")
                self.sql(definition.replace(old, "UNIQUE(platform,backend,agent,session,turn)"))
                self.sql("INSERT INTO turns SELECT * FROM legacy_turns ORDER BY rowid")
                self.sql("DROP TABLE legacy_turns")
                self.sql("CREATE INDEX sessions ON turns(platform,session,started)")
            self.sql("PRAGMA user_version=2")

    def one(self, sql, *args):
        row = self.sql(sql, args).fetchone()
        if row is None:
            raise ValueError(tr("record.missing"))
        return dict(row)

    def put(self, data, mode):
        oid = digest(data)
        if not self.sql("SELECT 1 FROM blobs WHERE oid=?", (oid,)).fetchone():
            self.sql("INSERT INTO blobs VALUES(?,?)", (oid, zlib.compress(data, 3)))
        binary = b"\x00" in data
        if not binary:
            try:
                data.decode("utf8")
            except UnicodeDecodeError:
                binary = True
        return Entry(oid, mode, len(data), binary, True)

    def get(self, entry):
        if not entry or not entry.available:
            raise ValueError(tr("snapshot.missing"))
        data = zlib.decompress(self.one("SELECT data FROM blobs WHERE oid=?", entry.oid)["data"])
        if digest(data) != entry.oid:
            raise ValueError(tr("snapshot.corruptBlob"))
        return data

    def checkpoint(self, ident):
        return self.one("SELECT * FROM checkpoints WHERE id=?", ident)

    def _read_layer(self, table, seq, path=None):
        params = (seq,) if path is None else (seq, path)
        rows = self.sql(
            f"SELECT path,entry,max(seq) FROM {table} WHERE seq<=?"
            + (" AND path=?" if path is not None else "")
            + " GROUP BY path",
            params,
        )
        return {p: unpack(json.loads(e)) for p, e, _ in rows if e}

    def tree(self, ident=None, path=None):
        seq = self.checkpoint(ident)["seq"] if ident else 2**63 - 1
        files = self._read_layer("versions", seq, path)
        record = self.sql("SELECT hidden FROM coverage WHERE seq=?", (seq,)).fetchone()
        hidden = json.loads(zlib.decompress(record[0])) if record else []
        mark = self.sql("SELECT blocked FROM index_marks WHERE seq=?", (seq,)).fetchone()
        if not mark:
            return Snapshot(files, hidden=hidden)
        return Snapshot(
            files,
            index=self._read_layer("index_versions", seq, path),
            blocked=json.loads(mark[0]),
            hidden=hidden,
        )

    def _append_layer(self, table, seq, tree):
        previous = self._read_layer(table, seq - 1)
        self.db.executemany(
            f"INSERT INTO {table} VALUES(?,?,?)",
            (
                (p, seq, json.dumps(tree[p]) if p in tree else None)
                for p in previous.keys() | tree.keys()
                if previous.get(p) != tree.get(p)
            ),
        )

    def save(self, tree, kind, label="", turn_id=None, warnings=()):
        cp = {"id": uid(), "kind": kind, "label": label, "time": now(), "turnId": turn_id}
        seq = self.sql(
            "INSERT INTO checkpoints(id,kind,label,time,turnId,warnings) VALUES(?,?,?,?,?,?)",
            (*cp.values(), json.dumps(warnings)),
        ).lastrowid
        self._append_layer("versions", seq, tree)
        if getattr(tree, "hidden", None):
            self.sql(
                "INSERT INTO coverage VALUES(?,?)",
                (seq, zlib.compress(json.dumps(sorted(tree.hidden)).encode())),
            )
        if getattr(tree, "index", None) is not None:
            self.sql("INSERT INTO index_marks VALUES(?,?)", (seq, json.dumps(sorted(tree.blocked))))
            self._append_layer("index_versions", seq, tree.index)
        return cp

    def turn(self, ident):
        return self.one(
            """SELECT *, coalesce((SELECT count FROM staged_stats WHERE turnId=turns.id),0)
                            AS stagedCount FROM turns WHERE id=?""",
            ident,
        )

    def stats(self):
        return self.one("""SELECT (SELECT COUNT(*) FROM checkpoints) checkpoints,
           (SELECT COUNT(*) FROM index_versions) indexVersions,
           (SELECT COUNT(*) FROM versions) versions, (SELECT COUNT(*) FROM turns) turns,
           COUNT(*) blobs, coalesce(sum(length(data)),0) compressedBytes FROM blobs""")

    def prune(self, days, confirm):
        if days < 1:
            raise ValueError(tr("settings.retention"))
        before = now() - days * 86400000
        count = self.sql("SELECT count(*) FROM turns WHERE ended<?", (before,)).fetchone()[0]
        if not confirm:
            return {"expiredTurns": count, "cutoff": before}
        if self.sql("SELECT 1 FROM operations WHERE state='pending'").fetchone():
            raise ValueError(tr("operation.pending"))
        self.sql("DELETE FROM previews")
        self.sql("DELETE FROM operations WHERE time<?", (before,))
        for table in ("changes", "index_changes", "staged_stats", "evidence", "witnesses"):
            self.sql(
                f"DELETE FROM {table} WHERE turnId IN (SELECT id FROM turns WHERE ended<?)",
                (before,),
            )
        self.sql("DELETE FROM turns WHERE ended<?", (before,))
        self.sql(
            """DELETE FROM checkpoints WHERE time<? AND
            (turnId IS NULL OR turnId NOT IN (SELECT id FROM turns)) AND
            seq <> (SELECT max(seq) FROM checkpoints)""",
            (before,),
        )
        # Keep the predecessor of every surviving checkpoint for every path.
        self.sql("DELETE FROM index_marks WHERE seq NOT IN (SELECT seq FROM checkpoints)")
        self.sql("DELETE FROM coverage WHERE seq NOT IN (SELECT seq FROM checkpoints)")
        self.sql("DELETE FROM prepared WHERE checkpoint NOT IN (SELECT id FROM checkpoints)")
        for table in ("versions", "index_versions"):
            self.sql(f"""WITH spans AS (SELECT path,seq,lead(seq) OVER(PARTITION BY path ORDER BY seq) until
            FROM {table}) DELETE FROM {table} WHERE (path,seq) IN (
            SELECT path,seq FROM spans s WHERE until IS NOT NULL AND NOT EXISTS(
            SELECT 1 FROM checkpoints c WHERE c.seq>=s.seq AND c.seq<s.until))""")
        self.sql("DELETE FROM cache")
        self.sql("DELETE FROM git_blobs")
        self.sql("CREATE TEMP TABLE keep(oid TEXT PRIMARY KEY)")
        for (entry,) in self.sql("""SELECT entry FROM versions WHERE entry IS NOT NULL
            UNION SELECT entry FROM index_versions WHERE entry IS NOT NULL"""):
            self.sql("INSERT OR IGNORE INTO keep VALUES(?)", (json.loads(entry)[0],))
        for (payload,) in self.sql("SELECT payload FROM operations"):
            doc = json.loads(payload)
            for old, new in [*doc["pairs"].values(), *doc.get("indexPairs", {}).values()]:
                for entry in (old, new):
                    if entry:
                        self.sql("INSERT OR IGNORE INTO keep VALUES(?)", (entry[0],))
        gc_large(self)
        self.sql("DELETE FROM blobs WHERE oid NOT IN (SELECT oid FROM keep)")
        return {**self.stats(), "expiredTurns": count}
