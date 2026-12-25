"""Per-worktree, append-only version chains and content addressed blobs."""

import hashlib
import json
import os
import sqlite3
import time
import uuid
import zlib
from typing import NamedTuple

from .large import gc_large, init_large
from .messages import tr
from .recording import home, settings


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


SCHEMA_VERSION = 3
SCHEMA = """
CREATE TABLE IF NOT EXISTS location(id INTEGER PRIMARY KEY,root TEXT,project TEXT);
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
CREATE INDEX IF NOT EXISTS index_revisions ON index_versions(seq);
CREATE TABLE IF NOT EXISTS index_changes(
 turnId TEXT,path TEXT,a TEXT,b TEXT, PRIMARY KEY(turnId,path)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS staged_history ON index_changes(path,turnId);
CREATE TABLE IF NOT EXISTS git_blobs(sha TEXT PRIMARY KEY, entry TEXT);
CREATE TABLE IF NOT EXISTS encoding(maxBytes INTEGER PRIMARY KEY);
CREATE TABLE IF NOT EXISTS staged_stats(turnId TEXT PRIMARY KEY, count INTEGER);
CREATE TABLE IF NOT EXISTS coverage(seq INTEGER PRIMARY KEY, hidden BLOB);
CREATE TABLE IF NOT EXISTS steps(
 id TEXT PRIMARY KEY, turnId TEXT NOT NULL, key TEXT NOT NULL, parentKey TEXT,
 kind TEXT NOT NULL, name TEXT NOT NULL, status TEXT NOT NULL,
 started INTEGER, ended INTEGER, duration INTEGER, sortTime INTEGER NOT NULL,
 before TEXT, after TEXT, count INTEGER DEFAULT 0, additions INTEGER DEFAULT 0,
 deletions INTEGER DEFAULT 0, stagedCount INTEGER DEFAULT 0, exitCode INTEGER,
 summary TEXT DEFAULT '', payload TEXT DEFAULT '{}', artifacts TEXT DEFAULT '[]',
 redacted INTEGER DEFAULT 0, truncated INTEGER DEFAULT 0, UNIQUE(turnId,key));
CREATE INDEX IF NOT EXISTS step_time ON steps(sortTime DESC);
CREATE INDEX IF NOT EXISTS step_status ON steps(turnId,status);
CREATE TABLE IF NOT EXISTS step_paths(
 stepId TEXT,path TEXT,PRIMARY KEY(stepId,path)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS step_enrichment(
 baseline TEXT, key TEXT, payload TEXT, exitCode INTEGER, redacted INTEGER, truncated INTEGER,
 PRIMARY KEY(baseline,key)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS capture_policy(turnId TEXT PRIMARY KEY,epoch TEXT,turnOnly INTEGER);
CREATE TABLE IF NOT EXISTS hook_owner(turnId TEXT PRIMARY KEY,recorder TEXT,anonymous INTEGER);
CREATE TABLE IF NOT EXISTS hook_receipts(
 turnId TEXT,scope TEXT,receipt TEXT,PRIMARY KEY(turnId,receipt)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS hook_replays ON hook_receipts(scope,receipt);
CREATE INDEX IF NOT EXISTS running_steps ON steps(turnId) WHERE status='running';
"""


class Store:
    def __init__(self, root, *, readonly=False, project=None):
        base = home()
        if base == root or root in base.parents:
            raise ValueError(tr("settings.historyLocation"))
        self.dir = base / digest(os.fsencode(root))
        db_path = self.dir / "history.sqlite3"
        self.readonly = readonly
        self.scratch = False
        self._trees = {}
        location = (str(root), str(project)) if project is not None else None
        if readonly and db_path.is_file():
            self._connect(db_path.as_uri() + "?mode=ro")
            try:
                # Keep a single committed snapshot even when the writer seals
                # a turn or prunes old history halfway through this request.
                self.sql("BEGIN")
                if self.sql("PRAGMA user_version").fetchone()[0] == SCHEMA_VERSION:
                    self._load_settings(base)
                    recorded = self.sql("SELECT root,project FROM location WHERE id=1").fetchone()
                    current = not location or (recorded and tuple(recorded) == location)
                    if current and not self._needs_latch():
                        return
            except BaseException:
                self.db.close()
                raise
            # Never upgrade a WAL snapshot after another writer has committed.
            # Recheck initialization and the current capture epoch under lock.
            self.db.close()
        base.mkdir(mode=0o700, parents=True, exist_ok=True)
        self.dir.mkdir(mode=0o700, exist_ok=True)
        self._connect(db_path)
        try:
            self._prepare(base, location)
            if readonly:
                self.db.commit()
                self.sql("BEGIN")
        except BaseException:
            self.db.close()
            raise

    def _load_settings(self, base):
        self.config = settings(base)
        self.limit = int(self.config.get("maxFileBytes", 32 * 1024 * 1024))
        if self.limit < 1:
            raise ValueError(tr("settings.fileSize"))
        self.turn_only = self.config.get("turnOnly", False)
        self.epoch = self.config.get("captureEpoch", "")

    def _connect(self, target):
        self.db = sqlite3.connect(target, uri=True, timeout=30, isolation_level=None)
        self.db.row_factory = sqlite3.Row
        self.sql = self.db.execute
        self.sql("PRAGMA trusted_schema=OFF")

    def _prepare(self, base, location):
        for attempt in range(6):
            try:
                self.sql("PRAGMA journal_mode=WAL")
                break
            except sqlite3.OperationalError as exc:
                if "locked" not in str(exc) or attempt == 5:
                    raise
                time.sleep(0.02 * (attempt + 1))
        self.sql("PRAGMA synchronous=FULL")
        self.sql("BEGIN IMMEDIATE")
        self._load_settings(base)
        if self.sql("PRAGMA user_version").fetchone()[0] < SCHEMA_VERSION:
            self._migrate()
        if location:
            self.sql(
                """INSERT INTO location VALUES(1,?,?) ON CONFLICT(id) DO UPDATE SET
                root=excluded.root,project=excluded.project
                WHERE root!=excluded.root OR project!=excluded.project""",
                location,
            )
        if not self.sql("SELECT 1 FROM encoding WHERE maxBytes=?", (self.limit,)).fetchone():
            self.sql("DELETE FROM git_blobs")
            self.sql("DELETE FROM encoding")
            self.sql("INSERT INTO encoding VALUES(?)", (self.limit,))
        if self._needs_latch():
            self.sql(
                """INSERT OR IGNORE INTO capture_policy SELECT id,'',1 FROM turns WHERE status='active'"""
            )
            self.sql(
                """UPDATE capture_policy SET turnOnly=1 WHERE turnOnly=0 AND
                turnId IN (SELECT id FROM turns WHERE status='active') AND (epoch!=? OR ?)""",
                (self.epoch, self.turn_only),
            )
            self.sql("""UPDATE steps SET status='interrupted' WHERE status='running' AND
                turnId IN (SELECT turnId FROM capture_policy WHERE turnOnly=1)""")

    def _needs_latch(self):
        if not self.turn_only and not self.epoch:
            return False
        row = self.sql(
            """SELECT 1 FROM turns t LEFT JOIN capture_policy p ON p.turnId=t.id
               WHERE t.status='active' AND
               (p.turnId IS NULL OR (p.turnOnly=0 AND (p.epoch!=? OR ?)) OR
               (p.turnOnly=1 AND EXISTS (SELECT 1 FROM steps WHERE turnId=t.id AND status='running')))
               LIMIT 1""",
            (self.epoch, self.turn_only),
        ).fetchone()
        return row is not None

    def _migrate(self):
        from .step_storage import initialize

        # executescript commits an existing transaction first. Keep the schema
        # and its version marker atomic, including upgrades from old worktrees.
        for statement in SCHEMA.split(";"):
            if statement.strip():
                self.sql(statement)
        if not any(r["name"] == "duration" for r in self.sql("PRAGMA table_info(steps)")):
            self.sql("ALTER TABLE steps ADD COLUMN duration INTEGER")
        init_large(self)
        initialize(self)
        # v1 scoped identity to the ADE but not the provider. Keep public IDs,
        # row order, checkpoint references and all pre-existing blobs intact.
        if self.sql("PRAGMA user_version").fetchone()[0] < 2:
            definition = self.one("SELECT sql FROM sqlite_master WHERE name='turns'")["sql"]
            old = "UNIQUE(platform,agent,session,turn)"
            if old in definition:
                self.sql("ALTER TABLE turns RENAME TO legacy_turns")
                self.sql(definition.replace(old, "UNIQUE(platform,backend,agent,session,turn)"))
                self.sql("INSERT INTO turns SELECT * FROM legacy_turns ORDER BY rowid")
                self.sql("DROP TABLE legacy_turns")
                self.sql("CREATE INDEX sessions ON turns(platform,session,started)")
        self.sql("CREATE INDEX IF NOT EXISTS active_turns ON turns(id) WHERE status='active'")
        self.sql(f"PRAGMA user_version={SCHEMA_VERSION}")

    def one(self, sql, *args):
        row = self.sql(sql, args).fetchone()
        if row is None:
            raise ValueError(tr("record.missing"))
        return dict(row)

    def put(self, data, mode):
        oid = digest(data)
        if not self.sql("SELECT 1 FROM blobs WHERE oid=?", (oid,)).fetchone():
            if self.readonly:
                if not self.scratch:
                    self.sql("CREATE TEMP TABLE scratch(oid TEXT PRIMARY KEY, data BLOB)")
                    self.scratch = True
                self.sql("INSERT OR IGNORE INTO scratch VALUES(?,?)", (oid, data))
            else:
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
        if self.scratch:
            row = self.sql("SELECT data FROM scratch WHERE oid=?", (entry.oid,)).fetchone()
            if row:
                return row[0]
        data = zlib.decompress(self.one("SELECT data FROM blobs WHERE oid=?", entry.oid)["data"])
        if digest(data) != entry.oid:
            raise ValueError(tr("snapshot.corruptBlob"))
        return data

    def checkpoint(self, ident):
        return self.one("SELECT * FROM checkpoints WHERE id=?", ident)

    def _read_layer(self, table, seq, path=None):
        if path is not None:
            row = self.sql(
                f"SELECT entry FROM {table} WHERE path=? AND seq<=? ORDER BY seq DESC LIMIT 1",
                (path, seq),
            ).fetchone()
            return {path: unpack(json.loads(row[0]))} if row and row[0] else {}
        rows = self.sql(
            f"SELECT path,entry,max(seq) FROM {table} WHERE seq<=? GROUP BY path",
            (seq,),
        )
        return {p: unpack(json.loads(e)) for p, e, _ in rows if e}

    def tree(self, ident=None, path=None):
        if self.readonly and (ident, path) in self._trees:
            return self._trees[ident, path]
        seq = self.checkpoint(ident)["seq"] if ident else 2**63 - 1
        files = self._read_layer("versions", seq, path)
        record = self.sql("SELECT hidden FROM coverage WHERE seq=?", (seq,)).fetchone()
        hidden = json.loads(zlib.decompress(record[0])) if record else []
        mark = self.sql("SELECT blocked FROM index_marks WHERE seq=?", (seq,)).fetchone()
        tree = Snapshot(files, hidden=hidden)
        if mark:
            tree.index = self._read_layer("index_versions", seq, path)
            tree.blocked = set(json.loads(mark[0]))
        if self.readonly and len(self._trees) < 2:
            self._trees[ident, path] = tree
        return tree

    def between(self, first, last, staged):
        """Compare snapshots without rebuilding the unchanged part of the tree."""
        start = self.checkpoint(first)["seq"]
        end = self.checkpoint(last)["seq"]
        table = "index_versions" if staged else "versions"
        left, right = Snapshot(), Snapshot()
        for tree, seq in ((left, start), (right, end)):
            if staged:
                mark = self.sql("SELECT blocked FROM index_marks WHERE seq=?", (seq,)).fetchone()
                if not mark:
                    return left, right  # No index diff unless both are captured.
                tree.index = {}
                tree.blocked = set(json.loads(mark[0]))
            hidden = self.sql("SELECT hidden FROM coverage WHERE seq=?", (seq,)).fetchone()
            if hidden:
                tree.hidden = set(json.loads(zlib.decompress(hidden[0])))
        a, b = (left.index, right.index) if staged else (left, right)
        # Both endpoints are required, including the predecessor of the first
        # edit, a rename's *two* paths, and tombstones after history pruning.
        # One indexed range scan and two key seeks per changed path inside
        # SQLite. If the range is broad, switch to bulk reconstruction.
        rows = self.sql(
            f"""SELECT p.path,
              (SELECT entry FROM {table} WHERE path=p.path AND seq<=? ORDER BY seq DESC LIMIT 1),
              (SELECT entry FROM {table} WHERE path=p.path AND seq<=? ORDER BY seq DESC LIMIT 1)
              FROM (SELECT DISTINCT path FROM {table} WHERE seq>? AND seq<=? LIMIT 4097) p""",
            (start, end, min(start, end), max(start, end)),
        )
        for i, (path, old, new) in enumerate(rows):
            if i == 4096:
                return self.tree(first), self.tree(last)
            if old:
                a[path] = unpack(json.loads(old))
            if new:
                b[path] = unpack(json.loads(new))
        return left, right

    def state(self, ident, path, staged):
        # A file browser needs one layer only; do not reconstruct the other
        # layer or decompress hidden-path data reserved for restore/diff.
        checkpoint = self.checkpoint(ident)
        seq = checkpoint["seq"]
        has_index = self.sql("SELECT 1 FROM index_marks WHERE seq=?", (seq,)).fetchone() is not None
        if staged:
            files = self._read_layer("index_versions", seq, path) if has_index else {}
        else:
            files = self._read_layer("versions", seq, path)
        return files, has_index, json.loads(checkpoint["warnings"])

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
        info = self.one(
            """SELECT *, coalesce((SELECT count FROM staged_stats WHERE turnId=turns.id),0)
                            AS stagedCount, coalesce((SELECT turnOnly FROM capture_policy WHERE turnId=turns.id),0)
                            AS turnOnly FROM turns WHERE id=?""",
            ident,
        )
        info["turnOnly"] = bool(info["turnOnly"])
        return info

    def stats(self):
        return self.one("""SELECT (SELECT COUNT(*) FROM checkpoints) checkpoints,
           (SELECT COUNT(*) FROM steps) steps,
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
        self.sql(
            """DELETE FROM step_paths WHERE stepId IN (
            SELECT s.id FROM steps s JOIN turns t ON s.turnId=t.id WHERE t.ended<?)""",
            (before,),
        )
        for table in (
            "capture_policy",
            "hook_owner",
            "hook_receipts",
            "steps",
            "changes",
            "index_changes",
            "staged_stats",
            "evidence",
            "witnesses",
        ):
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
        self.sql("DELETE FROM step_enrichment WHERE baseline NOT IN (SELECT id FROM checkpoints)")
        from .step_storage import collect

        collect(self)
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
