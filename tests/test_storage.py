import json
import os
import sqlite3
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from core.engine import run
from core.workspace import Workspace


class Storage(unittest.TestCase):
    def setUp(self):
        base = Path(tempfile.mkdtemp(prefix="replay-storage-")).resolve()
        self.root = base / "repo"
        self.root.mkdir()
        self.file = self.root / "code.py"
        self.file.write_text("old\n")
        self.home = base / "vault"
        env = patch.dict(os.environ, DIFFREPLAY_HOME=str(self.home))
        env.start()
        self.addCleanup(env.stop)
        self.identity = {"platform": "paseo", "backend": "codex", "session": "s", "agent": "a"}
        self.turn = self.call("begin", **self.identity, turn="one")
        self.db = next(self.home.glob("*/history.sqlite3"))

    def call(self, op, **q):
        return run(self.root, {"op": op, **q})

    def test_upgrade_discards_unknown_operations_not_recognized_file_history(self):
        tid = self.turn["id"]
        self.file.write_text("new\n")
        self.call("end", id=tid, status="completed", paths=["code.py"])
        before = self.call("diff", target={"turnId": tid}, detail=True)
        with sqlite3.connect(self.db) as db:
            db.execute("PRAGMA user_version=3")
            db.execute("CREATE TABLE staged_stats(turnId TEXT PRIMARY KEY,count INTEGER)")
            db.execute("INSERT INTO staged_stats VALUES(?,1)", (tid,))
            db.execute("UPDATE turns SET count=2, additions=12")
            db.execute("UPDATE checkpoints SET warnings='not-json'")
            db.execute("INSERT INTO operations VALUES('old','unsupported',1,'pending','broken')")
            db.execute("INSERT INTO previews VALUES('old',1,'{}')")
            db.execute("""INSERT INTO steps(id,turnId,key,kind,name,status,sortTime,payload)
                          VALUES('broken',?,'k','tool','build','failed',1,'[')""", (tid,))
        result = self.call("history")
        self.assertEqual(result["operations"], [])
        self.assertEqual(result["warnings"], [])
        self.assertEqual(result["turns"][0]["count"], 1)
        self.assertEqual(result["turns"][0]["additions"], 1)
        self.assertEqual(self.call("diff", target={"turnId": tid}, detail=True), before)
        self.assertIsNone(self.call("step", id="broken")["result"])
        with sqlite3.connect(self.db) as db:
            for table in ("previews", "operations"):
                self.assertEqual(db.execute(f"SELECT count(*) FROM {table}").fetchone()[0], 0)

    def test_upgrade_recovers_broken_change_index_from_checkpoints_not_disk(self):
        tid = self.turn["id"]
        self.file.write_text("agent\n")
        self.call("end", id=tid, status="completed", paths=["code.py"])
        expected = self.call("diff", target={"turnId": tid}, detail=True)
        self.file.write_text("later manual edit\n")
        with sqlite3.connect(self.db) as db:
            db.execute("PRAGMA user_version=3")
            db.execute("UPDATE changes SET a='broken', b='{}'")
            db.execute("UPDATE turns SET count=8, additions=45")
            db.execute("""INSERT INTO steps(id,turnId,key,kind,name,status,sortTime,payload)
                          VALUES('partial',?,'k','tool','build','failed',1,?)""",
                       (tid, json.dumps({"command": "build", "_refs": {"result": "missing"}})))
        turn = self.call("history")["turns"][0]
        self.assertEqual((turn["count"], turn["additions"]), (1, 1))
        self.assertEqual(self.call("diff", target={"turnId": tid}, detail=True), expected)
        step = self.call("step", id="partial")
        self.assertEqual(step["command"], "build")
        self.assertIsNone(step["result"])
        self.assertEqual(self.file.read_text(), "later manual edit\n")

    def test_shared_outputs_lazy_lists_search_and_privacy(self):
        text = ("Repeated output. " * 1300) + "Find Me 密钥"
        cmd = "test " + "a" * 3000
        items = [
            {
                "kind": "tool",
                "key": str(n),
                "phase": "import",
                "name": "read",
                "command": cmd,
                "result": text,
                "args": {"n": n, "password": "do-not-store"},
            }
            for n in range(8)
        ]
        self.call("recordSteps", turnId=self.turn["id"], steps=items)
        with sqlite3.connect(self.db) as db:
            self.assertEqual(
                db.execute("SELECT count(*) FROM step_bodies").fetchone()[0], 2
            )
            self.assertLess(
                db.execute("SELECT max(length(payload)) FROM steps").fetchone()[0], 1024
            )
        with patch(
            "core.step_storage._body", side_effect=AssertionError("list read full text")
        ):
            rows = self.call("steps", turnId=self.turn["id"], limit=2, offset=1)
        self.assertEqual(rows["total"], 8)
        self.assertEqual(rows["steps"][0]["command"], cmd[:512])
        self.assertEqual(self.call("steps", search="fINd Me 密钥")["total"], 8)
        self.assertEqual(self.call("steps", search="do-not-store")["total"], 0)
        detail = self.call("step", id=rows["steps"][0]["id"])
        self.assertEqual((detail["command"], detail["result"]), (cmd, text))
        self.assertTrue(detail["redacted"])
        self.assertNotIn("do-not-store", json.dumps(detail))

    def test_old_step_migration_keeps_files_live_previews_and_redo(self):
        tid = self.turn["id"]
        step = self.call(
            "recordStep", turnId=tid, phase="start", kind="tool", key="x", name="edit"
        )
        self.file.write_text("new\n")
        self.call(
            "recordStep",
            turnId=tid,
            phase="finish",
            kind="tool",
            key="x",
            status="completed",
        )
        with self.assertRaises(ValueError):
            self.call("compact", confirm=True)
        self.call("end", id=tid, status="completed")
        original = self.call("diff", target={"stepId": step["id"]}, detail=True)
        legacy = json.dumps({"result": "history " * 4500})
        with sqlite3.connect(self.db) as db:
            db.execute("UPDATE steps SET payload=?", (legacy,))
            db.execute("PRAGMA user_version=2")
        store = Workspace(self.root)
        try:
            store.put(os.urandom(200000), "100644")
            store.db.commit()
        finally:
            store.db.close()
        plan = self.call("preview", action="revert", target={"turnId": tid}, path="code.py")
        self.assertEqual(self.call("compact")["unusedBlobs"], 1)
        result = self.call("compact", confirm=True)
        self.assertEqual(result["repackedSteps"], 1)
        self.assertLess(result["afterBytes"], result["beforeBytes"])
        self.assertEqual(
            self.call("step", id=step["id"])["result"], json.loads(legacy)["result"]
        )
        self.assertEqual(
            self.call("diff", target={"stepId": step["id"]}, detail=True), original
        )
        op = self.call("apply", token=plan["token"], confirm=True)["operation"]
        self.assertEqual(self.file.read_text(), "old\n")
        self.call("compact", confirm=True)
        redo = self.call("preview", action="redo", operation=op, path="code.py")
        self.call("apply", token=redo["token"], confirm=True)
        self.assertEqual(self.file.read_text(), "new\n")

    def test_enrichment_retention_and_damaged_body_leave_file_diff_available(self):
        long = "example" * 700
        self.call(
            "enrichSteps",
            baseline=self.turn["before"],
            **self.identity,
            steps=[{"key": "a", "result": long}],
        )
        step = self.call(
            "recordStep",
            turnId=self.turn["id"],
            kind="tool",
            phase="start",
            name="write",
            key="a",
        )
        self.file.write_text("changed\n")
        self.call(
            "recordStep",
            turnId=self.turn["id"],
            kind="tool",
            phase="finish",
            status="completed",
            key="a",
        )
        with patch("core.tracking.now", return_value=1):
            self.call("end", id=self.turn["id"], status="completed")
        self.assertEqual(self.call("step", id=step["id"])["result"], long)
        later = self.call("begin", turn="later", **self.identity)
        self.call(
            "recordStep",
            turnId=later["id"],
            phase="start",
            key="b",
            name="write",
            kind="tool",
        )
        self.file.write_text("second\n")
        saved = self.call(
            "recordStep",
            turnId=later["id"],
            phase="finish",
            key="b",
            kind="tool",
            status="completed",
            result=long,
        )
        self.call("end", id=later["id"], status="completed")
        self.call("prune", days=1, confirm=True)
        self.assertEqual(self.call("step", id=saved["id"])["result"], long)
        with sqlite3.connect(self.db) as db:
            db.execute("UPDATE step_bodies SET data=x'01'")
        with self.assertRaisesRegex(ValueError, "saved content"):
            self.call("step", id=saved["id"])
        self.assertEqual(self.call("diff", target={"stepId": saved["id"]})["count"], 1)
