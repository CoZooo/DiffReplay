import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from core.engine import run
from core.messages import tr


class McpHistory(unittest.TestCase):
    def setUp(self):
        folder = Path(tempfile.mkdtemp(prefix="diffreplay-mcp-history-")).resolve()
        self.root = folder / "project"
        self.root.mkdir()
        env = patch.dict(os.environ, DIFFREPLAY_HOME=str(folder / "history"))
        env.start()
        self.addCleanup(env.stop)
        self.file = self.root / "task.txt"
        self.other = self.root / "test.txt"

    def call(self, op, **args):
        return run(self.root, {"op": op, **args})

    def mcp(self, tool, *, allow_write=True, connection="test", **args):
        return self.call(
            "mcp", expectedRoot=str(self.root), connection=connection, client="fixture",
            allowWrite=allow_write, tool=tool, args=args,
        )

    def preview(self, tool, turn, *, reason="user_request", **args):
        if tool == "restore":
            args.setdefault("side", "before")
        return self.mcp(
            tool, turnId=turn, reason=reason, explanation="按请求撤销指定文件的改动。", **args
        )

    def begin(self, name, agent="main"):
        return self.call(
            "begin", platform="cli", backend="codex", agent=agent, session="s", turn=name
        )["id"]

    def end(self, turn, *files):
        self.call("end", id=turn, status="completed", paths=[file.name for file in files])

    def edit(self, turn, key, content):
        step = {"turnId": turn, "kind": "tool", "key": key, "name": "edit"}
        self.call("recordStep", **step, phase="start")
        self.file.write_text(content)
        self.call("recordStep", **step, phase="finish", status="completed", paths=[self.file.name])

    def mixed_turn(self):
        self.file.write_text("title\none\nnote\ntwo\n")
        turn = self.begin("mixed")
        self.file.write_text("my title\none\nnote\ntwo\n")
        self.edit(turn, "first", "my title\nONE\nnote\ntwo\n")
        self.file.write_text("my title\nONE\nmy note\ntwo\n")
        self.edit(turn, "second", "my title\nONE\nmy note\nTWO\n")
        self.end(turn)
        return turn

    def test_undo_preserves_user_edits_before_and_between_tools(self):
        turn = self.mixed_turn()
        mixed_hunk = self.preview("undo", turn, path=self.file.name, hunk=1)
        self.assertTrue(mixed_hunk["conflicts"])
        self.assertIsNone(mixed_hunk["token"])
        plan = self.preview("undo", turn, path=self.file.name)
        expected = "my title\none\nmy note\ntwo\n"
        self.assertFalse(plan["conflicts"])
        self.assertEqual(plan["files"][0]["after"], expected)
        self.mcp("apply", token=plan["token"], confirm=True)
        self.assertEqual(self.file.read_text(), expected)

    def test_rewind_preserves_step_gaps_and_respects_both_turn_boundaries(self):
        first = self.mixed_turn()
        self.file.write_text(self.file.read_text() + "manual tail\n")
        later = self.begin("later")
        self.edit(later, "third", "my title\nONE\nmy note\nTHREE\nmanual tail\n")
        self.end(later)
        after = self.preview("restore", first, path=self.file.name, side="after")
        self.assertFalse(after["conflicts"])
        self.assertEqual(after["files"][0]["after"], "my title\nONE\nmy note\nTWO\nmanual tail\n")
        before = self.preview("restore", first, path=self.file.name, side="before")
        self.assertFalse(before["conflicts"])
        expected = "my title\none\nmy note\ntwo\nmanual tail\n"
        self.assertEqual(before["files"][0]["after"], expected)
        self.mcp("apply", token=before["token"], confirm=True)
        self.assertEqual(self.file.read_text(), expected)

    def test_recreated_file_with_identical_bytes_is_not_the_original(self):
        first = self.begin("create")
        self.file.write_text("same bytes")
        self.end(first, self.file)
        removed = self.begin("remove", agent="other")
        self.file.rename(self.root.parent / "original")
        self.end(removed, self.file)
        replaced = self.begin("replace", agent="other")
        self.file.write_text("same bytes")
        self.end(replaced, self.file)
        for tool in ("undo", "restore"):
            with self.subTest(tool=tool):
                plan = self.preview(tool, first, path=self.file.name)
                self.assertTrue(plan["conflicts"])
                self.assertIsNone(plan["token"])
        self.assertEqual(self.file.read_text(), "same bytes")

    def change_pair(self):
        self.file.write_text("before")
        self.other.write_text("before test")
        turn = self.begin("pair")
        self.file.write_text("after")
        self.other.write_text("after test")
        self.end(turn, self.file, self.other)
        return turn

    def test_misspelled_path_cannot_partially_authorize_a_batch(self):
        turn = self.change_pair()
        for tool in ("undo", "restore"):
            with self.subTest(tool=tool):
                with self.assertRaises(ValueError) as exc:
                    self.preview(tool, turn, paths=[self.file.name, "tset.txt"])
                self.assertEqual(str(exc.exception), tr("review.notFound"))

    def test_one_conflict_blocks_the_entire_batch_in_either_order(self):
        turn = self.change_pair()
        self.other.write_text("manual replacement")
        for tool in ("undo", "restore"):
            for paths in ([self.file.name, self.other.name], [self.other.name, self.file.name]):
                with self.subTest(tool=tool, paths=paths):
                    plan = self.preview(tool, turn, paths=paths)
                    self.assertTrue(plan["conflicts"])
                    self.assertIsNone(plan["token"])
        self.assertEqual(self.file.read_text(), "after")
        self.assertEqual(self.other.read_text(), "manual replacement")
        self.assertFalse(self.call("history")["operations"])

    def test_first_creation_requires_an_extra_confirmation_for_deletion(self):
        turn = self.begin("new")
        self.file.write_text("generated")
        self.end(turn, self.file)
        for tool in ("undo", "restore"):
            with self.subTest(tool=tool):
                plan = self.preview(tool, turn, path=self.file.name)
                self.assertTrue(plan["token"])
                self.assertEqual(plan["untrackedDeletes"], [self.file.name])
                self.assertEqual(plan["files"][0]["status"], "deleted")
                with (
                    patch("core.review.write_checked", side_effect=AssertionError("不得写入")),
                    self.assertRaises(ValueError) as exc,
                ):
                    self.mcp("apply", token=plan["token"], confirm=True)
                self.assertEqual(str(exc.exception), tr("preview.confirmDelete"))
        self.assertEqual(self.file.read_text(), "generated")

    def test_automatic_rewind_requires_three_turns_per_file(self):
        first = self.change_pair()
        second = self.begin("second")
        self.file.write_text("second")
        self.end(second, self.file)
        request = {"reason": "long_range", "path": self.file.name}
        with self.assertRaises(PermissionError):
            self.preview("restore", first, **request)
        third = self.begin("third")
        self.file.write_text("third")
        self.end(third, self.file)
        plan = self.preview("restore", first, **request)
        self.assertTrue(plan["token"])
        self.assertEqual(plan["files"][0]["after"], "before")
        paths = [self.file.name, self.other.name]
        with self.assertRaises(PermissionError):
            self.preview("restore", first, paths=paths, reason="long_range")
        self.assertTrue(self.preview("restore", first, paths=paths, reason="user_request")["token"])
        self.assertEqual(self.file.read_text(), "third")
        self.assertEqual(self.other.read_text(), "after test")

    def test_failure_evidence_is_bound_to_the_selected_file(self):
        turn = self.change_pair()
        check = self.begin("checks")
        step = {
            "turnId": check, "name": "build", "kind": "tool", "phase": "point",
            "status": "failed", "artifacts": [self.file.name],
        }
        self.call("recordStep", key="one", **step)
        args = {"path": self.file.name}
        self.assertTrue(self.preview("undo", turn, reason="regression", **args)["token"])
        with self.assertRaises(PermissionError):
            self.preview("undo", turn, reason="repeated_errors", **args)
        self.call("recordStep", key="two", **step)
        self.end(check)
        self.assertTrue(self.preview("undo", turn, reason="repeated_errors", **args)["token"])
        for reason in ("regression", "repeated_errors"):
            with self.subTest(reason=reason), self.assertRaises(PermissionError):
                self.preview("undo", turn, reason=reason, paths=[self.file.name, self.other.name])

    def test_write_permission_connection_and_explicit_confirmation_are_all_required(self):
        turn = self.change_pair()
        with self.assertRaises(PermissionError):
            self.preview("undo", turn, path=self.file.name, allow_write=False)
        with self.assertRaises(PermissionError):
            self.mcp("undo", turnId=turn, path=self.file.name, reason="user_request")
        token = self.preview("undo", turn, path=self.file.name)["token"]
        for denied in (
            {"confirm": True, "allow_write": False},
            {"confirm": True, "connection": "another"},
            {"confirm": False},
            {"confirm": 1},
        ):
            with self.subTest(denied=denied), self.assertRaises(PermissionError):
                self.mcp("apply", token=token, **denied)
        self.assertEqual(self.file.read_text(), "after")
        self.mcp("apply", token=token, confirm=True)
        self.assertEqual(self.file.read_text(), "before")
        self.assertEqual(self.other.read_text(), "after test")
        with self.assertRaises(PermissionError):
            self.mcp("apply", token=token, confirm=True)

    def test_stale_batch_token_preserves_every_file(self):
        turn = self.change_pair()
        plan = self.preview("restore", turn, paths=[self.file.name, self.other.name])
        self.assertEqual(plan["count"], 2)
        self.other.write_text("after test\nmanual note")
        with self.assertRaises(ValueError) as exc:
            self.mcp("apply", token=plan["token"], confirm=True)
        self.assertEqual(str(exc.exception), tr("preview.stale"))
        self.assertEqual(self.file.read_text(), "after")
        self.assertEqual(self.other.read_text(), "after test\nmanual note")
        self.assertFalse(self.call("history")["operations"])

    def test_redo_replays_only_selected_mcp_changes_and_audits_them(self):
        turn = self.change_pair()
        paths = [self.file.name, self.other.name]
        plan = self.preview("undo", turn, paths=paths)
        result = self.mcp("apply", token=plan["token"], confirm=True)
        self.file.write_text("before\nmanual addition\n")
        redo = self.mcp(
            "redo", path=self.file.name, operation=result["operation"],
            reason="redo_request", explanation="Restore the edit. api_key=not-for-the-log",
        )
        self.assertEqual(redo["count"], 1)
        self.mcp("apply", token=redo["token"], confirm=True)
        self.assertEqual(self.file.read_text(), "after\nmanual addition\n")
        self.assertEqual(self.other.read_text(), "before test")
        audit = self.call("audit")["items"]
        self.assertEqual([a["tool"] for a in audit], ["apply", "redo", "apply", "undo"])
        self.assertEqual(audit[0]["reason"], "redo_request")
        self.assertEqual(audit[2]["paths"], paths)
        self.assertNotIn("not-for-the-log", str(audit))
        self.assertNotIn(redo["token"], str(audit))

    def test_user_and_unattributed_edits_cannot_be_undone_by_mcp(self):
        self.file.write_text("initial")
        turn = self.begin("manual")
        self.file.write_text("human")
        self.call("evidence", id=turn, source="user", paths=[self.file.name])
        self.end(turn)
        later = self.begin("unattributed")
        self.file.write_text("unconfirmed")
        self.end(later)
        for tid in (turn, later):
            for tool in ("undo", "restore"):
                result = self.preview(tool, tid, path=self.file.name)
                self.assertTrue(result["conflicts"])
                self.assertIsNone(result["token"])
        self.assertEqual(self.file.read_text(), "unconfirmed")

    def test_failed_and_rejected_calls_do_not_log_secrets_or_unlock_other_tools(self):
        with self.assertRaises(PermissionError):
            self.mcp("undo", allow_write=False, path="a", turnId="b"*32, reason="user_request",
                     explanation="token=protected-value")
        with self.assertRaises(ValueError):
            self.mcp("search", result="password=protected-value", since="not-a-date")
        with self.assertRaises(PermissionError):
            self.mcp("view", path=".env", turnId="b"*32)
        audit = self.mcp("audit")["items"]
        self.assertEqual([a["status"] for a in audit], ["denied", "error", "denied"])
        self.assertNotIn("protected-value", str(audit))
        self.assertNotIn(".env", str(audit))
