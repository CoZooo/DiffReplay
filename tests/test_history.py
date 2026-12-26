"""Integration tests use isolated, retained fixtures, never the caller's worktree."""

import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from core.engine import run


class Repo(unittest.TestCase):
    def setUp(self):
        self.base = Path(tempfile.mkdtemp(prefix="diff-test-")).resolve()
        self.root = self.base / "repo"
        self.root.mkdir()
        self.env = patch.dict(os.environ, DIFFREPLAY_HOME=str(self.base / "history"))
        self.env.start()
        self.addCleanup(self.env.stop)
        self.git("init", "-q", "-b", "initial")
        self.file = self.root / "code"
        self.file.write_text("start\n")
        self.git("add", "code")
        self.git("commit", "-qm", "base")

    def git(self, *args):
        return subprocess.check_output(
            [
                "git",
                "-c",
                "user.name=Test",
                "-c",
                "user.email=t@example.org",
                "-c",
                "commit.gpgsign=false",
                "-c",
                "core.hooksPath=/dev/null",
                "-C",
                str(self.root),
                *args,
            ]
        )

    def call(self, op, **args):
        return run(self.root, dict(op=op, **args))

    def test_overview_separates_linked_worktrees_and_never_expands_host_scope(self):
        other = self.base / "linked"
        self.git("worktree", "add", "-q", "-b", "linked", str(other))
        self.end(self.begin())
        run(other, {"op": "project"})
        rows = self.call("overview")["projects"]
        self.assertEqual(len(rows), 2)
        self.assertEqual(rows[0]["project"], rows[1]["project"])
        self.assertEqual([r["turns"] for r in rows], [1, 0])
        self.assertEqual(rows[0]["recent"][0]["backend"], "opencode")
        self.assertEqual(self.call("overview", roots=[])["projects"], [])
        roots = [str(other), str(self.base / "missing")]
        scoped = self.call("overview", roots=roots)["projects"]
        self.assertEqual([p["root"] for p in scoped], roots)
        self.assertEqual([p["available"] for p in scoped], [True, False])
        self.assertEqual(scoped[0]["recent"], [])
        self.assertRaises(ValueError, self.call, "history", expectedRoot=str(other))

    def begin(self, turn="1", agent="a", platform="paseo", session="s"):
        return self.call(
            "begin", platform=platform, agent=agent, session=session, turn=turn, backend="opencode"
        )["id"]

    def end(self, tid, paths=("code",), status="completed"):
        return self.call("end", id=tid, status=status, paths=paths)

    def diff(self, **target):
        return self.call("diff", target=target, detail=True)["files"]

    def preview(self, tid, **options):
        return self.call("preview", target={"turnId": tid}, action="revert", **options)

    def apply(self, preview):
        self.assertFalse(preview["conflicts"])
        return self.call("apply", token=preview["token"], confirm=True)["operation"]

    def test_three_turns_shell_commit_branch_restart_and_deletion(self):
        turns = []
        for n in (1, 2, 3):
            tid = self.begin(str(n))
            subprocess.run(["sh", "-c", f"echo {n} > code"], cwd=self.root, check=True)
            turns.append(self.end(tid, paths=[]))
        expected = [self.diff(turnId=t["id"])[0] for t in turns]
        self.assertEqual(
            [(f["before"], f["after"], f["source"]) for f in expected],
            [("start\n", "1\n", "unknown"), ("1\n", "2\n", "unknown"), ("2\n", "3\n", "unknown")],
        )
        self.git("add", "code")
        self.git("commit", "-qm", "later")
        self.git("switch", "-q", "-c", "another", "HEAD~")
        self.file.rename(self.base / "removed-code")
        self.assertEqual(self.diff(session="s", until=turns[1]["id"])[0]["after"], "2\n")
        self.assertEqual(self.diff(session="s")[0]["after"], "3\n")
        for i, t in enumerate(turns):
            request = json.dumps(
                {"op": "diff", "target": {"turnId": t["id"]}, "detail": True}
            ).encode()
            data = subprocess.check_output(
                [sys.executable, "-B", "-m", "core.main", str(self.root)], input=request
            )
            self.assertEqual(json.loads(data)["files"][0], expected[i])
        self.assertEqual(len(self.call("history", path="code")["turns"]), 3)

    def test_manual_between_turns_and_attributed_outsiders(self):
        self.file.write_text("a\nb\nc\n")
        first = self.begin()
        self.file.write_text("A\nb\nc\n")
        self.end(first)
        self.file.write_text("A\nmanual\nc\n")
        second = self.begin("2")
        self.file.write_text("A\nmanual\nC\n")
        for source in ("user", "external"):
            (self.root / source).write_text("my edits")
            self.call("evidence", id=second, source=source, paths=[source])
        self.end(second)
        total = self.diff(session="s")
        self.assertEqual(
            [(f["path"], f["before"], f["after"]) for f in total],
            [("code", "a\nb\nc\n", "A\nb\nC\n")],
        )
        self.assertEqual(len(self.diff(turnId=second)), 3)
        self.apply(self.call("preview", action="revert", target={"session": "s"}, path="code"))
        self.assertEqual(self.file.read_text(), "a\nmanual\nc\n")
        self.assertEqual((self.root / "user").read_text(), "my edits")

    def test_concurrent_agents_and_ambiguous_writer(self):
        a = self.begin()
        b = self.begin(agent="b", session="s2", platform="orca")
        self.file.write_text("b\n")
        for name in ["alpha", "shared", "extra"]:
            (self.root / name).write_text("x")
        self.end(a, paths=["alpha", "shared"])
        self.end(b, paths=["code", "shared"])
        sources = {f["path"]: f["source"] for f in self.diff(turnId=a)}
        self.assertEqual(
            sources, {"alpha": "agent", "code": "other", "shared": "conflict", "extra": "conflict"}
        )
        self.assertNotIn("alpha", [f["path"] for f in self.diff(agent="b")])
        self.assertNotIn("code", [f["path"] for f in self.diff(session="s")])
        blocked = self.preview(a, paths=["alpha", "code", "extra", "shared"])
        self.assertEqual({r["path"] for r in blocked["conflicts"]}, {"code", "extra", "shared"})
        self.assertIsNone(blocked["token"])
        self.assertEqual((self.root / "alpha").read_text(), "x")

    def test_moves_modes_deletion_new_file_and_binary(self):
        (self.root / "moved").write_text("original text here")
        (self.root / "gone").write_bytes(b"gone")
        (self.root / "binary").write_bytes(b"\0old")
        tid = self.begin()
        (self.root / "folder").mkdir()
        (self.root / "moved").rename(self.root / "folder/after")
        (self.root / "gone").rename(self.base / "gone")
        (self.root / "binary").write_bytes(b"\0new")
        (self.root / "new").write_text("new contents")
        self.file.chmod(0o755)
        self.end(tid, paths=[])
        rows = {f["path"]: f for f in self.diff(turnId=tid)}
        self.assertEqual(
            {k: r["status"] for k, r in rows.items()},
            {
                "code": "mode",
                "binary": "modified",
                "folder/after": "renamed",
                "gone": "deleted",
                "new": "added",
            },
        )
        self.assertEqual(rows["folder/after"]["oldPath"], "moved")
        self.assertTrue(rows["binary"]["binary"])
        self.apply(self.preview(tid, path="binary"))
        self.assertEqual((self.root / "binary").read_bytes(), b"\0old")
        self.apply(self.preview(tid, path="gone"))
        self.assertEqual((self.root / "gone").read_bytes(), b"gone")

    def test_history_uses_disk_content_and_omits_secrets_and_ignored_files(self):
        tid = self.begin()
        self.file.write_text("index\n")
        self.git("add", "code")
        self.file.write_text("working\n")
        (self.root / "untracked").write_text("untracked")
        (self.root / ".env.production").write_text("private")
        (self.root / ".gitignore").write_text("ignored\n")
        (self.root / "ignored").write_text("generated")
        before = self.git("status", "--porcelain")
        sealed = self.end(tid)
        rows = self.diff(turnId=tid)
        self.assertEqual(sealed["count"], 3)
        self.assertEqual(
            {r["path"]: r["after"] for r in rows},
            {"code": "working\n", "untracked": "untracked", ".gitignore": "ignored\n"},
        )
        self.assertTrue(all("layer" not in r for r in rows))
        state = self.call("state", checkpoint=sealed["after"])
        self.assertCountEqual([r["path"] for r in state["files"]], ["code", "untracked", ".gitignore"])
        self.assertEqual(self.call("stats")["blobs"], 4)
        self.assertEqual(before, self.git("status", "--porcelain"))

    def test_hunk_redo_and_restore_are_distinct(self):
        self.file.write_text("first\n" + "z\n" * 10 + "last\n")
        cp = self.call("checkpoint", label="reference")
        first = self.begin()
        self.file.write_text("FIRST\n" + "z\n" * 10 + "LAST\n")
        self.end(first)
        later = self.begin("2")
        self.file.write_text(self.file.read_text() + "extra")
        self.end(later)
        self.assertEqual(len(self.diff(turnId=first)[0]["hunks"]), 2)
        op = self.apply(self.preview(first, path="code", hunk=0))
        self.assertEqual(self.file.read_text(), "first\n" + "z\n" * 10 + "LAST\nextra")
        self.apply(self.call("preview", action="redo", operation=op))
        self.assertTrue(self.file.read_text().startswith("FIRST"))
        self.apply(self.preview(first, path="code"))
        self.assertTrue(self.file.read_text().endswith("last\nextra"))
        self.apply(self.call("preview", action="restore", checkpoint=cp["id"], path="code"))
        self.assertTrue(self.file.read_text().endswith("last\n"))
        self.assertEqual(self.diff(**{"from": cp["id"], "to": self.call("checkpoint")["id"]}), [])

    def test_conflict_rejection_stale_token_and_second_confirmation(self):
        first = self.begin()
        self.file.write_text("A\n")
        (self.root / "new").write_text("untracked")
        self.end(first)
        plan = self.preview(first, paths=["code", "new"])
        self.assertEqual(plan["untrackedDeletes"], ["new"])
        with self.assertRaisesRegex(ValueError, "second confirmation"):
            self.apply(plan)
        self.assertTrue((self.root / "new").exists())
        single = self.preview(first, path="code")
        self.file.write_text("B\n")
        with self.assertRaisesRegex(ValueError, "Stale"):
            self.apply(single)
        denied = self.preview(first, paths=["code", "new"])
        self.assertEqual(denied["conflicts"][0]["path"], "code")
        self.assertIsNone(denied["token"])
        with self.assertRaises(ValueError):
            self.call("apply", token=denied["token"], confirm=True)
        self.assertEqual(self.file.read_text(), "B\n")
        self.assertTrue((self.root / "new").exists())
        with self.assertRaises(ValueError):
            self.preview(first, paths=["code", "new"], skip=["code"])
        self.assertFalse(self.preview(first, path="new")["conflicts"])

    def test_failed_interrupted_and_retry(self):
        for n, status in enumerate(["failed", "interrupted", "canceled"]):
            tid = self.begin(str(n))
            self.assertEqual(self.begin(str(n)), tid)
            self.file.write_text(status)
            self.call("evidence", id=tid, source="agent", paths=["code"], sample=True)
            self.assertEqual(self.diff(turnId=tid)[0]["after"], status)
            self.file.write_text(status + "!")
            result = self.end(tid, status=status)
            self.assertEqual(result, self.end(tid))
            self.assertEqual(self.diff(turnId=tid)[0]["after"], status + "!")
        history = self.call("history")
        self.assertEqual(len(history["turns"]), 3)
        sample = next(c for c in history["checkpoints"] if c["kind"] == "sample")
        self.assertEqual(
            self.call("state", checkpoint=sample["id"], path="code")["files"][0]["text"], "canceled"
        )

    def test_journal_recovers_partial_write(self):
        from core import review

        other = self.root / "also"
        other.write_text("before")
        tid = self.begin()
        other.write_text("after")
        self.file.write_text("new")
        self.end(tid)
        plan = self.preview(tid, paths=["also", "code"])
        write = review.write_checked

        def crash(s, path, a, b):
            if path == "code":
                raise OSError("power loss")
            write(s, path, a, b)

        with (
            patch.object(review, "write_checked", crash),
            self.assertRaisesRegex(OSError, "power loss"),
        ):
            self.apply(plan)
        record = self.call("history")["operations"][0]
        self.assertEqual(record["state"], "pending")
        self.assertCountEqual(record["paths"], ["code", "also"])
        self.assertFalse(record["singleFile"])
        partial = self.call("preview", action="redo", operation=record["id"], path="also")
        self.assertTrue(partial["conflicts"])
        self.assertIsNone(partial["token"])
        self.assertEqual(other.read_text(), "before")
        recovery = self.call("preview", action="redo", operation=record["id"], paths=["code", "also"])
        self.assertEqual([r["path"] for r in recovery["files"]], ["also"])
        self.apply(recovery)
        self.assertEqual(other.read_text(), "after")
        self.assertEqual(self.file.read_text(), "new")
        self.assertEqual(self.call("history")["operations"][1]["state"], "recovered")
        with self.assertRaises(ValueError):
            self.call("preview", action="redo", operation=record["id"])

    def test_recovery_skips_user_edit_even_when_it_matches_the_planned_result(self):
        from core import review

        other = self.root / "also"
        other.write_text("before")
        tid = self.begin()
        other.write_text("after")
        self.file.write_text("agent")
        self.end(tid, ["also", "code"])
        plan = self.preview(tid, paths=["also", "code"])
        write = review.write_checked

        def edit_during_apply(s, path, before, after):
            if path == "code":
                self.file.write_text("start\n")
            write(s, path, before, after)

        with patch.object(review, "write_checked", edit_during_apply), self.assertRaises(review.Conflict):
            self.apply(plan)
        self.assertEqual(other.read_text(), "before")
        self.assertEqual(self.file.read_text(), "start\n")
        record = self.call("history")["operations"][0]
        recovery = self.call("preview", action="redo", operation=record["id"])
        self.assertEqual([r["path"] for r in recovery["files"]], ["also"])
        self.apply(recovery)
        self.assertEqual(other.read_text(), "after")
        self.assertEqual(self.file.read_text(), "start\n")

    def test_real_worktree_isolation(self):
        branch = self.base / "linked"
        self.git("worktree", "add", "-q", "-b", "other", str(branch))
        tid = self.begin()
        self.file.write_text("main worktree")
        self.end(tid)
        linked = run(branch, {"op": "history"})
        self.assertFalse(linked["turns"])
        self.assertEqual(linked["project"], self.call("history")["project"])
        self.assertNotEqual(linked["root"], str(self.root))

    def test_prune_keeps_predecessor_and_redo(self):
        (self.root / "constant").write_text("constant")
        with (
            patch("core.store.now", return_value=100),
            patch("core.tracking.now", return_value=100),
        ):
            first = self.begin()
            self.file.write_text("earlier")
            self.end(first)
        second = self.begin("2")
        self.file.write_text("latest")
        self.end(second)
        result = self.apply(self.preview(second, path="code"))
        self.assertEqual(self.call("prune", days=10)["expiredTurns"], 1)
        self.call("prune", days=10, confirm=True)
        self.assertEqual(self.diff(turnId=second)[0]["before"], "earlier")
        self.apply(self.call("preview", action="redo", operation=result))
        cp = self.call("history")["turns"][0]["after"]
        self.assertEqual(
            self.call("state", checkpoint=cp, path="constant")["files"][0]["text"], "constant"
        )

    def test_replaced_after_tool_is_not_claimed(self):
        tid = self.begin()
        self.file.write_text("tool result")
        self.call("evidence", id=tid, paths=[str(self.file)], sample=True)
        self.file.write_text("different writer")
        self.end(tid, paths=[])
        self.assertEqual(self.diff(turnId=tid)[0]["source"], "conflict")
        self.assertEqual(self.preview(tid, path="code")["conflicts"][0]["path"], "code")
        self.assertEqual(self.call("history", turnKeys=["nope", "1"])["turns"][0]["id"], tid)

    def test_large_file_and_symlink_guards(self):
        base = self.base / "history"
        base.mkdir()
        (base / "config.json").write_text('{"maxFileBytes":10,"exclude":["*.local"]}')
        (self.root / "custom.local").write_text("private")
        tid = self.begin()
        data = self.root / "huge"
        data.write_bytes(b"A" * 5000)
        (self.root / "link").symlink_to(self.base)
        self.end(tid, paths=[])
        diff = self.diff(turnId=tid)
        self.assertEqual({f["path"] for f in diff}, {"huge", "link"})
        self.assertEqual(self.preview(tid, path="huge")["untrackedDeletes"], ["huge"])
        self.assertEqual(next(f for f in diff if f["path"] == "link")["afterMode"], "120000")
        self.assertEqual(self.call("stats")["blobs"], 3)

    def test_selected_move_includes_both_endpoints_but_not_other_changes(self):
        tid = self.begin()
        self.file.rename(self.root / "new name")
        (self.root / "unrelated").write_text("another change")
        self.git("add", "-A")
        self.end(tid, ["code", "new name", "unrelated"])
        for path in ("code", "new name"):
            with self.subTest(path=path):
                preview = self.preview(tid, path=path)
                self.assertEqual(preview["count"], 1)
                entry, = preview["files"]
                self.assertEqual((entry["oldPath"], entry["path"]), ("new name", "code"))
                self.assertEqual(preview["untrackedDeletes"], ["new name"])
                self.assertEqual(entry["after"], "start\n")
        turn, = self.call("history", path="new name", followRenames=True)["turns"]
        self.assertEqual(turn["fileVersions"], [{"beforePath": "code", "afterPath": "new name"}])

    def test_review_rejects_workspace_fallback_and_invalid_file_selections(self):
        tid = self.begin()
        self.file.write_text("recorded")
        sealed = self.end(tid)
        for target in ({}, {"workspace": True}, {"turnId": tid, "layer": "staged"}):
            with self.subTest(target=target), self.assertRaises(ValueError):
                self.diff(**target)
            with self.subTest(target=target), self.assertRaises(ValueError):
                self.call("preview", action="revert", target=target, path="code")
        for action in (
            {"action": "revert", "target": {"turnId": tid}},
            {"action": "revert", "target": {"session": "s"}},
            {"action": "revert", "target": {"agent": "a"}},
            {"action": "revert", "target": {"from": sealed["before"], "to": sealed["after"]}},
            {"action": "restore", "checkpoint": sealed["before"]},
            {"action": "restoreFile", "turnId": tid, "side": "before"},
        ):
            with self.subTest(action=action), self.assertRaises(ValueError):
                self.call("preview", **action)
        for invalid in (
            {"path": ""}, {"path": "*"}, {"path": "../code"}, {"path": ".git/index"},
            {"path": "code", "paths": ["code"]}, {"paths": []}, {"paths": "code"},
            {"paths": ["code", "code"]}, {"paths": ["code", "missing"]},
            {"path": "code", "layer": "staged"}, {"paths": ["code", "other"], "hunk": 0},
        ):
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                self.preview(tid, **invalid)
        self.assertEqual(self.file.read_text(), "recorded")
        self.assertFalse(self.call("history")["operations"])

    def test_multi_file_review_limits_only_explicit_choices_and_redoes_them(self):
        paths = [f"item-{n}" for n in range(101)]
        for path in paths:
            (self.root / path).write_text("original")
        tid = self.begin()
        for path in paths:
            (self.root / path).write_text("changed")
        self.end(tid, paths=paths)
        with self.assertRaises(ValueError):
            self.preview(tid, paths=paths)
        selection = paths[:-1]
        preview = self.preview(tid, paths=selection)
        self.assertEqual(preview["selectedPaths"], selection)
        self.assertCountEqual([row["path"] for row in preview["files"]], selection)
        operation = self.apply(preview)
        self.assertTrue(all((self.root / path).read_text() == "original" for path in selection))
        untouched = self.root / paths[-1]
        self.assertEqual(untouched.read_text(), "changed")
        untouched.write_text("manual")
        redo = self.call("preview", action="redo", operation=operation)
        self.assertCountEqual([row["path"] for row in redo["files"]], selection)
        self.apply(redo)
        self.assertTrue(all((self.root / path).read_text() == "changed" for path in selection))
        self.assertEqual(untouched.read_text(), "manual")

    def test_readers_see_committed_state_and_never_wait_for_a_writer(self):
        import sqlite3

        from core.workspace import Workspace

        sealed = self.begin()
        step = self.call(
            "recordStep", turnId=sealed, phase="point", kind="user", name="user",
            key="prompt", text="work",
        )
        self.file.write_text("first")
        checkpoint = self.end(sealed)["after"]
        live = self.begin("next")
        self.file.write_text("later")
        writer = Workspace(self.root)
        self.addCleanup(writer.db.close)
        writer.sql("UPDATE turns SET status='interrupted' WHERE id=?", (live,))
        # Any unintended escalation to a write transaction fails at once.
        connect = sqlite3.connect

        def fast_connect(*args, **kwargs):
            return connect(*args, **{**kwargs, "timeout": 0.05})

        with patch("core.store.sqlite3.connect", side_effect=fast_connect):
            rows = self.call("history")["turns"]
            self.assertEqual(rows[0]["status"], "active")
            self.assertEqual(self.call("step", id=step["id"])["text"], "work")
            self.assertEqual(self.call("steps", search="work")["total"], 1)
            self.assertEqual(self.call("history", path="code", followRenames=True)["turns"][0]["id"], sealed)
            self.assertEqual(self.diff(turnId=sealed)[0]["after"], "first")
            self.assertEqual(self.call("state", checkpoint=checkpoint, path="code")["files"][0]["text"], "first")
            self.assertEqual(self.diff(turnId=live)[0]["after"], "later")
            self.assertEqual(self.diff(agent="a")[0]["after"], "later")
            self.assertEqual(self.call("prune", days=5)["expiredTurns"], 0)
            self.assertFalse(self.call("compact")["confirmed"])
            self.assertEqual(self.call("stats")["turns"], 2)
        writer.db.rollback()
        self.assertEqual(self.end(live)["count"], 1)

    def test_session_projection_and_live_diffs_do_not_grow_history(self):
        self.file.write_text("A\nB\nC\n")
        first = self.begin()
        self.file.write_text("aa\nB\nC\n")
        self.end(first)
        self.file.write_text("aa\nmanual\nC\n")
        second = self.begin("2")
        self.file.write_text("aa\nmanual\ncc\n")
        self.end(second)
        before = self.call("stats")
        self.assertEqual(self.diff(session="s")[0]["after"], "aa\nB\ncc\n")
        self.assertEqual(self.call("stats"), before)
        third = self.begin("3")
        (self.root / "new").write_text("work in progress")
        baseline = self.call("stats")
        self.assertEqual(self.diff(turnId=third)[0]["after"], "work in progress")
        self.assertEqual(self.call("stats"), baseline)
        self.end(third)
        self.call("prune", days=7, confirm=True)
        self.assertEqual(self.diff(turnId=third)[0]["after"], "work in progress")

    def test_checkpoint_ranges_reconstruct_only_changes_and_keep_rename_endpoints(self):
        from core.store import Store

        (self.root / "constant").write_text("do not include")
        old = self.call("checkpoint")["id"]
        self.file.write_text("intermediate")
        with patch("core.store.now", return_value=1):
            self.call("checkpoint")
        self.file.write_text("start\n")
        self.file.rename(self.root / "moved")
        self.git("add", "--all")
        last = self.call("checkpoint")["id"]
        self.call("prune", days=1, confirm=True)
        with patch.object(Store, "tree", side_effect=AssertionError("full snapshot read")):
            for a, b, source, dest in [
                (old, last, "code", "moved"), (last, old, "moved", "code")
            ]:
                rows = self.diff(**{"from": a, "to": b})
                self.assertEqual(
                    [(r["oldPath"], r["path"], r["status"]) for r in rows],
                    [(source, dest, "renamed")],
                )
        self.assertEqual(self.diff(**{"from": last, "to": last}), [])

    def test_large_range_uses_complete_snapshots_without_truncating(self):
        from core.store import Snapshot
        from core.workspace import Workspace

        db = Workspace(self.root)
        self.addCleanup(db.db.close)
        one = db.put(b"first", "100644")
        two = db.put(b"next", "100644")
        old = Snapshot({f"{i}": one for i in range(4100)})
        first = db.save(old, "manual")["id"]
        new = Snapshot({p: two for p in old})
        last = db.save(new, "manual")["id"]
        before, after = db.between(first, last)
        self.assertEqual(before, old)
        self.assertEqual(after, new)

    def test_migration_preserves_old_snapshot_and_separates_backend(self):
        import sqlite3

        from core.store import SCHEMA, digest

        folder = self.base / "history" / digest(os.fsencode(self.root))
        folder.mkdir(parents=True)
        db = sqlite3.connect(folder / "history.sqlite3")
        db.executescript(
            SCHEMA.replace(
                "UNIQUE(platform,backend,agent,session,turn)", "UNIQUE(platform,agent,session,turn)"
            )
        )
        db.execute(
            "INSERT INTO turns VALUES('existing','orca','claude','a',NULL,'s','1','completed',1,2,'before','after',1,1,0)"
        )
        db.execute("INSERT INTO evidence VALUES('existing','code','agent')")
        db.execute(
            "INSERT INTO checkpoints(id,kind,label,time,turnId,warnings) VALUES('before','before','1',1,'existing','[]')"
        )
        db.execute(
            "INSERT INTO checkpoints(id,kind,label,time,turnId,warnings) VALUES('after','after','1',2,'existing','[]')"
        )
        import zlib

        contents = b"old history"
        entry = json.dumps([digest(contents), "100644", len(contents), False, True])
        db.execute("INSERT INTO blobs VALUES(?,?)", (digest(contents), zlib.compress(contents)))
        db.execute("INSERT INTO versions VALUES('code',2,?)", (entry,))
        db.execute("INSERT INTO changes VALUES('existing','code','null',?)", (entry,))
        db.commit()
        db.close()
        tid = self.begin(platform="orca")
        self.file.write_text("new backend")
        self.end(tid)
        self.assertEqual(len(self.call("history")["turns"]), 2)
        self.assertEqual(self.diff(turnId="existing")[0]["after"], contents.decode())
        self.assertEqual(self.diff(session="s", backend="opencode")[0]["after"], "new backend")
        self.assertEqual(self.diff(session="s", backend="claude")[0]["after"], "old history")

    def test_dispatch_precedes_fast_tool_and_is_consumed_once(self):
        agent = {"platform": "paseo", "backend": "custom", "agent": "a"}
        start = dict(agent, session="s", prepared=True)
        self.call("event", event="prepare", **agent)
        self.file.write_text("fast write")
        t = self.call("begin", turn="1", **start)
        self.assertEqual(self.end(t["id"])["count"], 1)
        self.assertEqual(self.diff(turnId=t["id"])[0]["before"], "start\n")
        self.file.write_text("manual")
        t = self.call("begin", turn="2", **start)
        self.assertEqual(self.end(t["id"])["count"], 0)

    def test_hunk_and_redo_preserve_independent_staged_contents(self):
        prior = "first\n" + "context\n" * 10 + "last\n"
        self.file.write_text(prior)
        tid = self.begin()
        changed = prior.replace("first", "FIRST").replace("last", "LAST")
        self.file.write_text(changed)
        self.git("add", "code")
        sealed = self.end(tid)
        self.assertEqual([sealed[k] for k in ("count", "additions", "deletions")], [1, 2, 2])
        self.assertNotIn("stagedCount", sealed)
        self.assertEqual(len(self.diff(turnId=tid)), 1)
        self.file.write_text("independent content")
        self.git("add", "code")
        self.file.write_text(changed + "more\n")
        index = self.root / ".git/index"
        original_index = index.read_bytes()
        preview = self.preview(tid, path="code", hunk=0)
        self.assertNotIn("indexWrites", preview)
        undo = self.apply(preview)
        self.assertEqual(self.file.read_text(), prior.replace("last", "LAST") + "more\n")
        self.assertEqual(index.read_bytes(), original_index)
        self.apply(self.call("preview", action="redo", operation=undo))
        self.assertEqual(self.file.read_text(), changed + "more\n")
        self.assertEqual(index.read_bytes(), original_index)

    def test_index_only_change_creates_no_file_history(self):
        self.file.write_text("already on disk")
        tid = self.begin()
        self.git("add", "code")
        sealed = self.end(tid, paths=[])
        self.assertEqual(sealed["count"], 0)
        self.assertFalse(self.call("history", path="code")["turns"])
        self.git("commit", "-qm", "new")
        self.assertEqual(self.diff(turnId=tid), [])
        self.assertEqual(self.diff(**{"from": sealed["before"], "to": sealed["after"]}), [])
        for checkpoint in (sealed["before"], sealed["after"]):
            state = self.call("state", checkpoint=checkpoint, path="code")
            self.assertEqual(state["files"][0]["text"], "already on disk")
        with self.assertRaises(ValueError):
            self.preview(tid, path="code")

    def test_index_lock_does_not_block_disk_restore_but_unmerged_path_is_protected(self):
        before = self.call("checkpoint")
        self.file.write_text("tracked edit\n")
        self.git("add", "code")
        lock = self.root / ".git/index.lock"
        lock.write_text("owned elsewhere")
        request = {"action": "restore", "checkpoint": before["id"], "path": "code"}
        self.apply(self.call("preview", **request))
        self.assertEqual(self.file.read_text(), "start\n")
        self.assertEqual(lock.read_text(), "owned elsewhere")
        lock.rename(self.base / "other-writer-lock")
        self.file.write_text("new edit\n")
        # Construct unmerged index stages without checkout or touching the disk.
        oid = self.git("rev-parse", "HEAD:code").strip()
        subprocess.run(
            ["git", "-C", str(self.root), "update-index", "--index-info"],
            check=True,
            input=b"0 "
            + b"0" * len(oid)
            + b"\tcode\n100644 "
            + oid
            + b" 2\tcode\n100644 "
            + oid
            + b" 3\tcode\n",
        )
        conflict = self.call("preview", **request)
        self.assertTrue(conflict["conflicts"])
        self.assertIsNone(conflict["token"])
        self.assertTrue(self.git("ls-files", "--unmerged"))
        self.assertEqual(self.file.read_text(), "new edit\n")

    def test_restore_selected_checkpoint_files_leaves_unselected_and_later_files_alone(self):
        other = self.root / "other"
        untouched = self.root / "untouched"
        other.write_text("old")
        untouched.write_text("initial")
        saved = self.call("checkpoint")
        self.file.write_text("new")
        other.write_text("edited")
        untouched.write_text("manual")
        later = self.root / "later"
        later.write_text("created later")
        self.git("add", "code")
        request = {"action": "restore", "checkpoint": saved["id"]}
        with self.assertRaises(ValueError):
            self.call("preview", **request, paths=["code", "later"])
        preview = self.call("preview", **request, paths=["code", "other"])
        self.assertCountEqual([r["path"] for r in preview["files"]], ["code", "other"])
        self.assertFalse(preview["untrackedDeletes"])
        undo = self.apply(preview)
        self.assertEqual(self.file.read_text(), "start\n")
        self.assertEqual(other.read_text(), "old")
        self.assertEqual(untouched.read_text(), "manual")
        self.assertEqual(later.read_text(), "created later")
        self.assertEqual(self.git("show", ":code"), b"new")
        self.apply(self.call("preview", action="redo", operation=undo))
        self.assertEqual(self.file.read_text(), "new")
        self.assertEqual(other.read_text(), "edited")

    def test_ignored_files_are_not_restored_as_deletions(self):
        (self.root / ".gitignore").write_text("personal/\n")
        folder = self.root / "personal"
        folder.mkdir()
        secret = folder / "secret"
        secret.write_text("exists before checkpoint")
        cp = self.call("checkpoint")
        (self.root / ".gitignore").write_text("")
        request = {"action": "restore", "checkpoint": cp["id"]}
        with self.assertRaises(ValueError):
            self.call("preview", **request, path="personal/secret")
        preview = self.call("preview", **request, path=".gitignore")
        self.assertFalse(preview["untrackedDeletes"])
        self.assertEqual([f["path"] for f in preview["files"]], [".gitignore"])
        self.apply(preview)
        self.assertEqual(secret.read_text(), "exists before checkpoint")

    def test_filtered_checkout_reverts_to_recorded_bytes_not_git_blob(self):
        (self.root / ".gitattributes").write_text("code text eol=crlf\n")
        self.file.write_bytes(b"original\r\n")
        tid = self.begin()
        self.file.write_bytes(b"changed\r\n")
        self.end(tid)
        self.apply(self.preview(tid, path="code"))
        self.assertEqual(self.file.read_bytes(), b"original\r\n")

    def test_file_restore_is_bound_to_the_chosen_side_and_rechecks_changes(self):
        ids = []
        for i in range(1, 5):
            tid = self.begin(str(i))
            self.file.write_text(f"version {i}")
            self.end(tid)
            ids.append(tid)
        options = {"action": "restoreFile", "turnId": ids[1], "path": "code"}
        earlier = self.call("preview", **options, side="before")
        later = self.call("preview", **options, side="after")
        self.assertEqual(earlier["files"][0]["after"], "version 1")
        self.assertEqual(later["files"][0]["after"], "version 2")
        self.assertEqual(self.file.read_text(), "version 4")
        self.file.write_text("external")
        with self.assertRaisesRegex(ValueError, "Stale"):
            self.apply(earlier)
        self.assertEqual(self.file.read_text(), "external")
        self.apply(self.call("preview", **options, side="after"))
        self.assertEqual(self.file.read_text(), "version 2")
        no_change = self.call("preview", **options, side="after")
        self.assertEqual(no_change["count"], 0)
        with self.assertRaisesRegex(ValueError, "Choose"):
            self.call("preview", **options, side="typo")

    def test_file_history_refuses_to_retarget_a_reused_name(self):
        tid = self.begin()
        self.file.rename(self.root / "moved")
        self.end(tid, ["code", "moved"])
        self.file.write_text("new content at old name")
        request = {"action": "restoreFile", "turnId": tid, "side": "before"}
        p = self.call("preview", path="code", **request)
        self.assertTrue(p["conflicts"])
        self.assertEqual(self.file.read_text(), "new content at old name")
        self.assertFalse(p["files"])
        self.assertEqual(self.call("preview", path="moved", **request)["count"], 0)
