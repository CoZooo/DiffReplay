"""Per-worktree, append-only version chains and content addressed blobs."""

import hashlib
import json
import os
import sqlite3
import time
import uuid
import zlib
from typing import NamedTuple

from .build_files import compiler_file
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
    def __init__(self, files=(), *, hidden=()):
        super().__init__(files)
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


def valid_entry(value):
    return value is None or (
        isinstance(value, (list, Entry)) and len(value) == 5
        and isinstance(value[0], str) and len(value[0]) == 64
        and value[1] in ("100644", "100755", "120000")
        and type(value[2]) is int and value[2] >= 0
        and type(value[3]) is bool and type(value[4]) is bool
    )


SCHEMA_VERSION = 4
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
CREATE TABLE IF NOT EXISTS mcp_audit(
 id TEXT PRIMARY KEY,time INTEGER NOT NULL,tool TEXT,client TEXT,status TEXT,
 path TEXT,reason TEXT,operation TEXT,turnId TEXT,stepId TEXT,
 paths TEXT,explanation TEXT);
CREATE TABLE IF NOT EXISTS coverage(seq INTEGER PRIMARY KEY, hidden BLOB);
CREATE TABLE IF NOT EXISTS steps(
 id TEXT PRIMARY KEY, turnId TEXT NOT NULL, key TEXT NOT NULL, parentKey TEXT,
 kind TEXT NOT NULL, name TEXT NOT NULL, status TEXT NOT NULL,
 started INTEGER, ended INTEGER, duration INTEGER, sortTime INTEGER NOT NULL,
 before TEXT, after TEXT, count INTEGER DEFAULT 0, additions INTEGER DEFAULT 0,
 deletions INTEGER DEFAULT 0, exitCode INTEGER,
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


class RecordedChanges:
    def __init__(self, db):
        self.db = db
        self.sql = db.execute
        self.scratch = False

    def one(self, sql, *args):
        row = self.sql(sql, args).fetchone()
        if row is None:
            raise ValueError(tr("record.missing"))
        return dict(row)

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

    def recorded_delta(self, ident):
        return {
            path: (unpack(json.loads(a)), unpack(json.loads(b)))
            for path, a, b in self.sql(
                "SELECT path,a,b FROM changes WHERE turnId=? ORDER BY path", (ident,)
            )
            if not compiler_file(path)
        }

    def visible_turn(self, turn, paths=None):
        from .diff import describe, stats

        if not turn["count"]:
            return turn
        if paths is None:
            paths = self.sql("SELECT path FROM changes WHERE turnId=?", (turn["id"],))
        # 旧版可能把中间文件识别成重命名的一端，不能直接从总数里减一。
        if any(compiler_file(path) for (path,) in paths):
            try:
                turn.update(stats(describe(self, self.recorded_delta(turn["id"]))))
            except (ValueError, TypeError, zlib.error):
                # 原始快照损坏时保留摘要，避免整份项目历史无法打开。
                pass
        return turn


class Store(RecordedChanges):
    def __init__(self, root, *, readonly=False, project=None):
        base = home()
        if base == root or root in base.parents:
            raise ValueError(tr("settings.historyLocation"))
        self.dir = base / digest(os.fsencode(root))
        db_path = self.dir / "history.sqlite3"
        self.readonly = readonly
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
        super().__init__(sqlite3.connect(target, uri=True, timeout=30, isolation_level=None))
        self.db.row_factory = sqlite3.Row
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
        self._check_history()
        self.sql(f"PRAGMA user_version={SCHEMA_VERSION}")

    def _check_history(self):
        from .review import operation_summary

        self.sql("DELETE FROM previews")
        for row in self.sql("SELECT * FROM operations").fetchall():
            if not operation_summary(row):
                self.sql("DELETE FROM operations WHERE id=?", (row["id"],))

        # 无法解析的说明和输出不影响文件版本，不能因此丢掉整轮历史。
        self.sql("""UPDATE checkpoints SET warnings='[]' WHERE
            CASE WHEN json_valid(warnings) THEN json_type(warnings)!='array' ELSE 1 END""")
        self._check_steps()
        self._check_changes()

    def _check_steps(self):
        from .steps import FINAL, KINDS

        self.sql("""UPDATE steps SET artifacts='[]' WHERE
            CASE WHEN json_valid(artifacts) THEN json_type(artifacts)!='array'
                OR EXISTS (SELECT 1 FROM json_each(artifacts) WHERE type!='text')
                ELSE 1 END""")
        for table, keys in (("steps", ("id",)), ("step_enrichment", ("baseline", "key"))):
            self.sql(f"""UPDATE {table} SET payload='{{}}',redacted=1 WHERE
                CASE WHEN json_valid(payload)
                    THEN json_type(payload)!='object' OR
                        coalesce(json_type(payload,'$._refs'),'object')!='object'
                    ELSE 1 END""")
            missing = self.sql(f"""SELECT {','.join('s.' + k for k in keys)}, s.payload
                FROM {table} s WHERE EXISTS (
                    SELECT 1 FROM json_each(s.payload,'$._refs') r
                    WHERE r.type!='text' OR NOT EXISTS (SELECT 1 FROM step_bodies WHERE oid=r.value)
                )""").fetchall()
            for row in missing:
                payload = json.loads(row["payload"])
                payload["_refs"] = {
                    k: oid for k, oid in payload["_refs"].items()
                    if isinstance(oid, str) and self.sql("SELECT 1 FROM step_bodies WHERE oid=?", (oid,)).fetchone()
                }
                where = " AND ".join(k + "=?" for k in keys)
                self.sql(f"UPDATE {table} SET payload=?,truncated=1 WHERE {where}",
                         (json.dumps(payload), *(row[k] for k in keys)))
        invalid_steps = [
            (row["id"],) for row in self.sql("SELECT id,kind,status FROM steps")
            if row["kind"] not in KINDS or row["status"] not in FINAL | {"running"}
        ]
        self.db.executemany("DELETE FROM step_paths WHERE stepId=?", invalid_steps)
        self.db.executemany("DELETE FROM steps WHERE id=?", invalid_steps)

    def _check_changes(self):
        from .diff import describe, pairs, stats

        # 只用两个检查点修复损坏的索引，不能把当前磁盘上的改动带入历史。
        def recognized(raw):
            try:
                return valid_entry(json.loads(raw))
            except (ValueError, TypeError, RecursionError):
                return False

        self.db.create_function("recognized", 1, recognized)
        damaged = self.sql("""SELECT DISTINCT turnId FROM changes
            WHERE NOT recognized(a) OR NOT recognized(b) OR (a='null' AND b='null')""").fetchall()
        for (tid,) in damaged:
            turn = self.sql("SELECT before,after FROM turns WHERE id=?", (tid,)).fetchone()
            self.sql("DELETE FROM changes WHERE turnId=?", (tid,))
            if not turn or not all(turn):
                continue
            delta = pairs(*self.between(*turn))
            self.db.executemany(
                "INSERT INTO changes VALUES(?,?,?,?)",
                ((tid, path, json.dumps(a), json.dumps(b)) for path, (a, b) in delta.items()),
            )
            self._totals("turns", tid, stats(describe(self, delta)))

        # 旧统计可能重复计入同一文件，只从已保存的文件版本重算受影响的记录。
        if self.sql("SELECT 1 FROM sqlite_master WHERE type='table' AND name='staged_stats'").fetchone():
            for (tid,) in self.sql("SELECT turnId FROM staged_stats WHERE count>0"):
                self._totals("turns", tid, stats(describe(self, self.recorded_delta(tid))))
        if any(r["name"] == "stagedCount" for r in self.sql("PRAGMA table_info(steps)")):
            for sid, before, after in self.sql(
                "SELECT id,before,after FROM steps WHERE stagedCount>0 AND before IS NOT NULL AND after IS NOT NULL"
            ):
                delta = pairs(*self.between(before, after))
                self._totals("steps", sid, stats(describe(self, delta)))

    def _totals(self, table, ident, totals):
        self.sql(
            f"UPDATE {table} SET count=?,additions=?,deletions=? WHERE id=?",
            (totals["count"], totals["additions"], totals["deletions"], ident),
        )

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

    def checkpoint(self, ident):
        return self.one("SELECT * FROM checkpoints WHERE id=?", ident)

    def _files(self, seq, path=None):
        if path is not None:
            if compiler_file(path):
                return {}
            row = self.sql(
                "SELECT entry FROM versions WHERE path=? AND seq<=? ORDER BY seq DESC LIMIT 1",
                (path, seq),
            ).fetchone()
            return {path: unpack(json.loads(row[0]))} if row and row[0] else {}
        rows = self.sql(
            "SELECT path,entry,max(seq) FROM versions WHERE seq<=? GROUP BY path",
            (seq,),
        )
        return {p: unpack(json.loads(e)) for p, e, _ in rows if e and not compiler_file(p)}

    def tree(self, ident=None, path=None):
        if self.readonly and (ident, path) in self._trees:
            return self._trees[ident, path]
        seq = self.checkpoint(ident)["seq"] if ident else 2**63 - 1
        files = self._files(seq, path)
        record = self.sql("SELECT hidden FROM coverage WHERE seq=?", (seq,)).fetchone()
        hidden = json.loads(zlib.decompress(record[0])) if record else []
        tree = Snapshot(files, hidden=hidden)
        if self.readonly and len(self._trees) < 2:
            self._trees[ident, path] = tree
        return tree

    def between(self, first, last):
        """Compare snapshots without rebuilding the unchanged part of the tree."""
        start = self.checkpoint(first)["seq"]
        end = self.checkpoint(last)["seq"]
        left, right = Snapshot(), Snapshot()
        for tree, seq in ((left, start), (right, end)):
            hidden = self.sql("SELECT hidden FROM coverage WHERE seq=?", (seq,)).fetchone()
            if hidden:
                tree.hidden = set(json.loads(zlib.decompress(hidden[0])))
        # Both endpoints are required, including the predecessor of the first
        # edit, a rename's *two* paths, and tombstones after history pruning.
        # One indexed range scan and two key seeks per changed path inside
        # SQLite. If the range is broad, switch to bulk reconstruction.
        rows = self.sql(
            """SELECT p.path,
              (SELECT entry FROM versions WHERE path=p.path AND seq<=? ORDER BY seq DESC LIMIT 1),
              (SELECT entry FROM versions WHERE path=p.path AND seq<=? ORDER BY seq DESC LIMIT 1)
              FROM (SELECT DISTINCT path FROM versions WHERE seq>? AND seq<=? LIMIT 4097) p""",
            (start, end, min(start, end), max(start, end)),
        )
        for i, (path, old, new) in enumerate(rows):
            if i == 4096:
                return self.tree(first), self.tree(last)
            if compiler_file(path):
                continue
            if old:
                left[path] = unpack(json.loads(old))
            if new:
                right[path] = unpack(json.loads(new))
        return left, right

    def state(self, ident, path):
        checkpoint = self.checkpoint(ident)
        return self._files(checkpoint["seq"], path), json.loads(checkpoint["warnings"])

    def _append_files(self, seq, tree):
        previous = self._files(seq - 1)
        self.db.executemany(
            "INSERT INTO versions VALUES(?,?,?)",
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
        self._append_files(seq, tree)
        if getattr(tree, "hidden", None):
            self.sql(
                "INSERT INTO coverage VALUES(?,?)",
                (seq, zlib.compress(json.dumps(sorted(tree.hidden)).encode())),
            )
        return cp

    def turn(self, ident):
        info = self.one(
            """SELECT *, coalesce((SELECT turnOnly FROM capture_policy WHERE turnId=turns.id),0)
                            AS turnOnly FROM turns WHERE id=?""",
            ident,
        )
        info["turnOnly"] = bool(info["turnOnly"])
        return info

    def stats(self):
        return self.one("""SELECT (SELECT COUNT(*) FROM checkpoints) checkpoints,
           (SELECT COUNT(*) FROM steps) steps,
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
        self.sql("DELETE FROM mcp_audit WHERE time<?", (before,))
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
        self.sql("DELETE FROM coverage WHERE seq NOT IN (SELECT seq FROM checkpoints)")
        self.sql("DELETE FROM prepared WHERE checkpoint NOT IN (SELECT id FROM checkpoints)")
        self.sql("DELETE FROM step_enrichment WHERE baseline NOT IN (SELECT id FROM checkpoints)")
        from .step_storage import collect

        collect(self)
        self.sql("""WITH spans AS (SELECT path,seq,lead(seq) OVER(PARTITION BY path ORDER BY seq) until
            FROM versions) DELETE FROM versions WHERE (path,seq) IN (
            SELECT path,seq FROM spans s WHERE until IS NOT NULL AND NOT EXISTS(
            SELECT 1 FROM checkpoints c WHERE c.seq>=s.seq AND c.seq<s.until))""")
        self.sql("DELETE FROM cache")
        self.sql("CREATE TEMP TABLE keep(oid TEXT PRIMARY KEY)")
        for (entry,) in self.sql("SELECT entry FROM versions WHERE entry IS NOT NULL"):
            self.sql("INSERT OR IGNORE INTO keep VALUES(?)", (json.loads(entry)[0],))
        for (payload,) in self.sql("SELECT payload FROM operations"):
            doc = json.loads(payload)
            for old, new in doc["pairs"].values():
                for entry in (old, new):
                    if entry:
                        self.sql("INSERT OR IGNORE INTO keep VALUES(?)", (entry[0],))
        gc_large(self)
        self.sql("DELETE FROM blobs WHERE oid NOT IN (SELECT oid FROM keep)")
        return {**self.stats(), "expiredTurns": count}
