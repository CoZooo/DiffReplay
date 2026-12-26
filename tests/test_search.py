import json
import os
import sqlite3
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from core import step_storage
from core.engine import run
from core.workspace import Workspace


class HistorySearch(unittest.TestCase):
    def setUp(self):
        base = Path(tempfile.mkdtemp(prefix="diffreplay-search-")).resolve()
        self.root = base / "project"
        self.root.mkdir()
        self.vault = base / "history"
        env = patch.dict(os.environ, DIFFREPLAY_HOME=str(self.vault))
        env.start()
        self.addCleanup(env.stop)
        self.old = self.root / "旧文件.txt"
        self.old.write_text("initial")
        self.turn = self.call(
            "begin",
            platform="paseo",
            backend="codex",
            agent="Über-Worker",
            session="Dev-42",
            turn="调试",
        )["id"]
        self.db = next(self.vault.glob("*/history.sqlite3"))

    def call(self, op, **query):
        return run(self.root, dict(op=op, **query))

    def step(self, key, **query):
        return self.call(
            "recordStep",
            turnId=self.turn,
            key=key,
            kind="tool",
            name="shell",
            phase="import",
            **query,
        )

    def test_compressed_matches_are_unicode_literal_and_scoped_to_one_step(self):
        result = {"stdout": ["x" * 5000, "Straße\n推荐"], "token": "hidden-value"}
        first = self.step(
            "one",
            command="a" * 2500 + " TEST_%",
            args={"options": ["-f"]},
            status="failed",
            result=result,
        )
        self.step("two", command="other", result=result)
        self.step("three", command="TEST_%", result="different")
        with patch.object(step_storage, "_body", wraps=step_storage._body) as body:
            matches = self.call("search", result="STRASSE\n推荐")
            self.assertEqual(matches["total"], 2)
            self.assertEqual(body.call_count, 1)
        query = {"result": "推荐", "command": "test_%", "file": "旧文件"}
        self.assertEqual(self.call("search", **query)["total"], 0)
        del query["file"]
        matched = self.call(
            "search",
            **query,
            status="failed",
            agent="über",
            session="v-4",
            backend="codex",
            platform="paseo",
            turnId=self.turn,
            kind="tool",
            search="-f",
        )
        self.assertEqual([row["id"] for row in matched["items"]], [first["id"]])
        self.assertNotIn("result", matched["items"][0])
        self.assertNotIn("payload", matched["items"][0])
        self.assertEqual(self.call("search", search="hidden-value")["total"], 0)
        self.assertEqual(self.call("search", command="推荐")["total"], 0)
        self.assertEqual(self.call("search", result="test_%")["total"], 0)
        self.assertEqual(self.call("search", search="' OR 1=1 --")["total"], 0)
        self.assertEqual(self.call("search", kind="turn", command="other")["total"], 0)
        self.assertEqual(self.call("search", kind="turn", search="调试")["total"], 1)

    def test_saved_rename_both_endpoints_and_artifacts_survive_newer_edits(self):
        self.call("recordStep", kind="tool", name="mv", key="move", turnId=self.turn, phase="start")
        destination = self.root / "Renamed.txt"
        self.old.rename(destination)
        renamed = self.call(
            "recordStep",
            kind="tool",
            name="mv",
            key="move",
            turnId=self.turn,
            phase="finish",
            paths=["Renamed.txt"],
            status="completed",
        )
        self.call("end", id=self.turn, status="completed")
        destination.write_text("newer contents")
        with patch.object(Workspace, "scan", side_effect=AssertionError("read live disk")):
            for term in ("旧文件", "RENAMED.TXT"):
                page = self.call("search", file=term)
                self.assertEqual({r["id"] for r in page["items"]}, {self.turn, renamed["id"]})
                for row in page["items"]:
                    self.assertEqual(set(row["paths"]), {"旧文件.txt", "Renamed.txt"})
        self.assertEqual(self.call("search", search="newer contents")["total"], 0)
        elsewhere = self.root.parent / "other"
        elsewhere.mkdir()
        self.assertEqual(run(elsewhere, {"op": "search"})["total"], 0)

    def test_paths_are_filtered_against_current_policy_and_search_past_summary_limit(self):
        files = [f"files/{n:03d}.txt" for n in range(201)]
        self.step("paths", artifacts=["artifact.log", ".env"], paths=[*files, "private.txt"])
        self.vault.joinpath("config.json").write_text(json.dumps({"exclude": ["private.txt"]}))
        for field in ("file", "search"):
            for term in ("private.txt", ".env"):
                self.assertEqual(self.call("search", **{field: term})["total"], 0)
            for term in ("files/200", "artifact"):
                result = self.call("search", **{field: term})
                self.assertEqual(result["total"], 1)
                paths = result["items"][0]["paths"]
                self.assertEqual(len(paths), len(files) + 1)
                self.assertIn(files[-1], paths)
                self.assertNotIn("private.txt", paths)

    def test_query_dates_pagination_and_lazy_metadata(self):
        day = 1704067200000  # 2024-01-01 UTC
        for n, when in enumerate([day - 1, day, day, day + 86399999, day + 86400000]):
            self.step(str(n), started=when, result="x" * 5000)
        with patch.object(step_storage, "_body", side_effect=AssertionError("not a content query")):
            query = {"kind": "tool", "since": "2024-01-01", "until": "2024-01-01", "limit": 2}
            first = self.call("search", **query)
            second = self.call("search", **query, offset=2)
            self.assertEqual(first["total"], 3)
            self.assertEqual(second["total"], 3)
            items = first["items"] + second["items"]
            self.assertEqual(len({r["id"] for r in items}), 3)
            self.assertEqual([r["started"] for r in items], [day + 86399999, day, day])
            dates = self.call(
                "search", since="2024-01-01T08:00:00+08:00", until="2024-01-01T00:00:00Z"
            )
            self.assertEqual(dates["total"], 2)
            self.assertEqual(self.call("search", since=day, until=day)["items"], dates["items"])
            self.assertEqual(self.call("search", **query, offset=25)["items"], [])

    def test_summaries_do_not_repeat_excluded_paths(self):
        self.step("one", command='cat "hidden file.txt"', artifacts=["hidden file.txt", "ok.txt"])
        self.step("two", command="cat keys/credentials.json", artifacts=["ok.txt"])
        self.step("three", command="cat ok.txt", artifacts=["ok.txt"])
        self.vault.joinpath("config.json").write_text(json.dumps({"exclude": ["hidden file.txt"]}))
        result = self.call("search", file="ok.txt")
        self.assertEqual(result["total"], 3)
        self.assertEqual([r["summary"] for r in result["items"] if r.get("summary")], ["cat ok.txt"])
        self.assertNotIn("hidden file.txt", json.dumps(result))
        self.assertNotIn("credentials.json", json.dumps(result))

    def test_invalid_filters_cannot_silently_broaden_search(self):
        for query in [
            {"kind": "invalid"},
            {"status": "succeeded"},
            {"turnId": "short"},
            {"since": "2024-01-01T00:00:00"},
            {"since": "2024-02-30"},
            {"until": -1},
            {"since": 2, "until": 1},
            {"until": True},
            {"search": "  "},
            {"command": []},
            {"agent": 1},
            {"session": "\x00"},
            {"path": "wrong-key"},
        ]:
            with self.subTest(query=query), self.assertRaises(ValueError):
                self.call("search", **query)
        for op in ("audit", "search"):
            for query in ({"offset": -1}, {"limit": 101}, {"limit": 0}, {"limit": True}):
                with self.subTest(op=op, query=query), self.assertRaises(ValueError):
                    self.call(op, **query)

    def test_project_audit_is_paginated_and_hides_sensitive_paths(self):
        with sqlite3.connect(self.db) as db:
            db.executemany(
                "INSERT INTO mcp_audit(id,time,tool,client,status,path,turnId) VALUES(?,?,?,?,?,?,?)",
                [
                    ("first", 1, "undo", "test", "denied", ".env", self.turn),
                    ("second", 1, "view", "test", "ok", "file.txt", self.turn),
                ],
            )
        page = self.call("audit", limit=1)
        self.assertEqual(page["total"], 2)
        self.assertEqual(page["items"][0]["path"], "file.txt")
        row = self.call("audit", limit=1, offset=1)["items"][0]
        self.assertEqual(row["status"], "denied")
        self.assertNotIn("path", row)
        self.assertEqual(row["turnId"], self.turn)

    def test_audit_decodes_file_selections_and_discards_broken_lists(self):
        with sqlite3.connect(self.db) as db:
            db.executemany(
                "INSERT INTO mcp_audit(id,time,tool,status,paths,explanation) VALUES(?,?,?,?,?,?)",
                [
                    ("missing", 1, "search", "ok", None, None),
                    ("broken", 2, "undo", "denied", "[not-json", None),
                    ("object", 3, "undo", "denied", '{"path":"secret"}', None),
                    ("files", 4, "undo", "ok", '["a.ts", ".env", "../x", "b.ts"]', "Revert test"),
                ],
            )
        first, *others = self.call("audit")["items"]
        self.assertEqual(first["paths"], ["a.ts", "b.ts"])
        self.assertEqual(first["explanation"], "Revert test")
        self.assertTrue(all("paths" not in row for row in others))
