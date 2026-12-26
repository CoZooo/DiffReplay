import json
import os
import sqlite3
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from core.engine import run
from core.workspace import Workspace


class CompilerFiles(unittest.TestCase):
    def setUp(self):
        base = Path(tempfile.mkdtemp(prefix="diffreplay-build-")).resolve()
        self.root = base / "project"
        self.root.mkdir()
        self.vault = base / "history"
        env = patch.dict(os.environ, DIFFREPLAY_HOME=str(self.vault))
        env.start()
        self.addCleanup(env.stop)
        self.temp = "plugin/.kotlin/sessions/kotlin-compiler-959431.salive"
        self.source = "plugin/src/main/kotlin/Host.kt"
        self.identity = {"platform": "paseo", "backend": "codex", "agent": "dev", "session": "build"}

    def call(self, op, **options):
        return run(self.root, {"op": op, **options})

    def write(self, path, value):
        file = self.root / path
        file.parent.mkdir(exist_ok=True, parents=True)
        file.write_text(value)

    def test_nested_compiler_files_never_enter_snapshots_or_file_evidence(self):
        subprocess.check_call(["git", "init", "-q", str(self.root)])
        tid = self.call("begin", **self.identity, turn="one")["id"]
        tool = {"turnId": tid, "kind": "tool", "name": "shell", "key": "compile"}
        self.call("recordStep", **tool, phase="start", command="./gradlew build")
        hidden = [
            self.temp, ".gradle/8.9/checksums/checksums.lock", "plugin/build/tmp/compileJava/previous-compilation-data.bin",
            "module/build/kotlin/compileKotlin/cacheable/caches-jvm/inputs.tab",
            "api/build/classes/kotlin/main/Host.class", "client/tsconfig.tsbuildinfo",
            "plugin/.cxx/Debug/hash/build.ninja", "sub/target/maven-status/maven-compiler-plugin/inputFiles.lst",
        ]
        kept = [
            self.source, "plugin/build.gradle.kts", "gradle/wrapper/gradle-wrapper.properties",
            "src/build/Builder.kt", "src/target/Target.kt", "dist/index.ts", "bin/dev.sh",
            "build/generated/Client.kt", "src/.kotlinx/sessions/Session.kt", "gradle.properties",
        ]
        for path in hidden + kept:
            self.write(path, path + "\n")
        self.call("recordStep", **tool, phase="finish", paths=hidden + kept, artifacts=hidden)
        closed = self.call("end", id=tid, status="completed", paths=hidden + kept)
        self.assertEqual(closed["count"], len(kept))
        self.assertEqual(self.call("steps")["steps"][0]["artifacts"], sorted(kept))
        self.assertEqual(self.call("search", file="kotlin-compiler-")["total"], 0)
        with sqlite3.connect(next(self.vault.glob("*/history.sqlite3"))) as db:
            for table in ("changes", "versions", "cache", "evidence", "witnesses", "step_paths"):
                self.assertEqual({p for p, in db.execute(f"SELECT path FROM {table}")}, set(kept), table)
            self.assertEqual(db.execute("SELECT count(*) FROM blobs").fetchone()[0], len(kept))

    def test_old_build_history_is_filtered_without_rewriting_snapshots(self):
        with patch.object(Workspace, "allowed", return_value=True):
            self.write(self.source, "before\n")
            turn = self.call("begin", **self.identity, turn="legacy")
            tool = {"turnId": turn["id"], "kind": "tool", "name": "shell", "key": "compile"}
            self.call("recordStep", **tool, phase="start")
            self.write(self.temp, "temporary\nfile\n")
            self.write(self.source, "after\n")
            step = self.call("recordStep", **tool, phase="finish", paths=[self.temp, self.source])
            self.call("end", id=turn["id"], status="completed", paths=[self.temp, self.source])
        db_path = next(self.vault.glob("*/history.sqlite3"))
        with sqlite3.connect(db_path) as db:
            db.execute("UPDATE turns SET count=2, additions=3, deletions=1")
            db.execute("UPDATE steps SET count=2, additions=3, deletions=1, artifacts=?",
                       (json.dumps([self.source, self.temp]),))
            self.assertIsNotNone(db.execute("SELECT 1 FROM versions WHERE path=?", (self.temp,)).fetchone())
        self.write(self.source, "unrelated\n")
        with patch.object(Workspace, "scan", side_effect=AssertionError("不应读取当前文件")):
            recent = self.call("overview")["projects"][0]["recent"][0]
            saved = self.call("history")["turns"][0]
            detail = self.call("step", id=step["id"])
            self.assertEqual(detail["artifacts"], [self.source])
            self.assertFalse(self.call("history", path=self.temp)["turns"])
            self.assertFalse(self.call("history", path=self.temp, followRenames=True)["turns"])
            self.assertEqual(self.call("steps", search="kotlin-compiler-")["total"], 0)
            self.assertEqual(self.call("search", file="kotlin-compiler-")["total"], 0)
            self.assertEqual(self.call("state", checkpoint=saved["after"], path=self.temp)["files"], [])
            self.assertEqual([f["path"] for f in self.call("state", checkpoint=saved["after"])["files"]], [self.source])
            for target in [
                {"turnId": saved["id"]}, {"stepId": step["id"]}, {"session": "build"},
                {"from": saved["before"], "to": saved["after"]},
            ]:
                files = self.call("diff", target=target, detail=True)["files"]
                self.assertEqual([(f["path"], f["after"]) for f in files], [(self.source, "after\n")])
            for record in [recent, saved, detail, *self.call("search", file="Host.kt")["items"]]:
                self.assertEqual((record["count"], record["additions"], record["deletions"]), (1, 1, 1))
        with sqlite3.connect(db_path) as db:
            self.assertIsNotNone(db.execute("SELECT 1 FROM versions WHERE path=?", (self.temp,)).fetchone())
            db.execute("UPDATE steps SET artifacts=?,status='completed',truncated=0", (json.dumps([self.source]),))
        self.assertEqual(self.call("steps")["steps"][0]["count"], 1)
        self.assertEqual(self.call("search", kind="tool")["items"][0]["count"], 1)
        mcp = self.call("mcp", tool="view", args={"turnId": turn["id"]}, expectedRoot=str(self.root))
        self.assertEqual(mcp["turn"]["count"], mcp["diff"]["count"])
        self.assertEqual(mcp["turn"]["count"], 1)
        self.assertEqual((self.root / self.temp).read_text(), "temporary\nfile\n")

    def test_legacy_redo_never_recreates_build_files_or_blocks_recovery(self):
        self.write(self.source, "current\n")
        self.write(self.temp, "keep working cache\n")
        store = Workspace(self.root)
        try:
            old = store.put(b"previous\n", "100644")
            current = store.put(b"current\n", "100644")
            for ident, state, files in [
                ("only-cache", "applied", [self.temp]),
                ("mixed", "applied", [self.temp, self.source]),
                ("interrupted", "pending", [self.temp]),
            ]:
                payload = {"format": 1, "count": len(files), "pairs": {p: [old, current] for p in files}}
                if state == "pending":
                    payload["written"] = files
                store.sql("INSERT INTO operations VALUES(?,?,?,?,?)", (ident, "revert", 1, state, json.dumps(payload)))
            store.db.commit()
        finally:
            store.db.close()
        history = self.call("history")["operations"]
        self.assertEqual([(o["id"], o["paths"]) for o in history], [("interrupted", []), ("mixed", [self.source])])
        for operation, files in [("interrupted", []), ("mixed", [self.source])]:
            plan = self.call("preview", action="redo", operation=operation)
            self.assertEqual([f["path"] for f in plan["files"]], files)
            self.call("apply", token=plan["token"], confirm=True)
        self.assertEqual((self.root / self.source).read_text(), "previous\n")
        self.assertEqual((self.root / self.temp).read_text(), "keep working cache\n")
