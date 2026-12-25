"""Step operations use real disk and index state; no simulated database."""

import json
import os
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from core.engine import run


class Steps(unittest.TestCase):
    def setUp(self):
        folder = Path(tempfile.mkdtemp(prefix="diffreplay-steps-")).resolve()
        self.root = folder / "workspace"
        self.root.mkdir()
        self.vault = folder / "vault"
        env = patch.dict(os.environ, DIFFREPLAY_HOME=str(self.vault))
        env.start()
        self.addCleanup(env.stop)
        self.file = self.root / "task.txt"
        self.file.write_text("left\nunchanged\nright\n")
        self.turn = self.call(
            "begin", platform="paseo", agent="main", backend="test", turn="t1", session="s"
        )["id"]

    def call(self, op, **kwargs):
        return run(self.root, {"op": op, **kwargs})

    def test_hook_duplicates_missing_stops_and_same_unkeyed_prompts(self):
        args = {"backend": "codex", "session": "hooks", "platform": "cli", "agent": "a"}

        def prompt(recorder):
            return self.call(
                "event",
                **args,
                recorder=recorder,
                event="begin",
                step={
                    "phase": "point",
                    "name": "user",
                    "kind": "user",
                    "text": "repeat",
                    "key": "user:message",
                },
            )

        first = prompt("manual")
        self.assertEqual(first["id"], prompt("native")["id"])
        self.file.write_text("first")
        # Reverse delivery order: the other collector can start the next
        # prompt, even if the first collector crashed before Stop.
        second = prompt("native")
        self.assertNotEqual(first["id"], second["id"])
        self.assertEqual(second["id"], prompt("manual")["id"])
        self.call("event", **args, recorder="manual", event="end", status="completed")
        self.file.write_text("second")
        self.call("event", **args, recorder="native", event="end", status="completed")
        turns = self.call("history", session="hooks")["turns"]
        self.assertEqual([t["status"] for t in turns], ["completed", "interrupted"])
        self.assertEqual(self.call("steps", session="hooks")["total"], 2)
        for turn, value in zip([first, second], ["first", "second"]):
            diff = self.call("diff", target={"turnId": turn["id"]}, detail=True)
            self.assertEqual(diff["files"][0]["after"], value)

    def test_aged_hook_receipts_and_identified_retries_do_not_split_or_steal(self):
        args = {"backend": "antigravity", "session": "agy", "platform": "cli", "agent": "a"}
        self.call("recording", turnOnly=True)
        start = dict(**args, event="ensure", invocation=[0, 1])
        first = self.call("event", **start, recorder="native")
        self.file.write_text("first")
        sample = dict(**args, event="sample", sample=True, callId="one", paths=["task.txt"])
        self.call("event", **sample, recorder="managed")
        self.call("event", **sample, recorder="native")
        second = self.call("event", **args, recorder="managed", event="ensure", invocation=[0, 4])
        self.assertNotEqual(first["id"], second["id"])
        self.assertEqual(first["id"], self.call("event", **start, recorder="native")["id"])
        self.call("event", **args, recorder="native", event="end", status="completed")
        self.assertEqual(self.call("history", session="agy")["turns"][0]["status"], "active")
        with patch("core.tracking.now", return_value=1):
            self.call("event", **args, recorder="managed", event="end", status="completed")
        self.assertEqual(self.call("steps", session="agy")["total"], 0)
        self.assertEqual(
            [c["kind"] for c in self.call("history")["checkpoints"] if c["turnId"] == first["id"]],
            ["after", "before", "session"],
        )
        self.call("prune", days=1, confirm=True)
        resumed = self.call("event", **args, recorder="native", event="ensure", invocation=[0, 4])
        self.assertNotEqual(resumed["id"], second["id"])

    def record(self, key, phase, **kwargs):
        return self.call(
            "recordStep", turnId=self.turn, key=key, phase=phase, kind="tool", name="edit", **kwargs
        )

    def test_same_file_repeated_edits_independent_diff_and_undo(self):
        first = self.record("one", "start", args={"path": "task.txt"}, started=1000)
        self.file.write_text("LEFT\nunchanged\nright\n")
        self.record(
            "one", "finish", status="completed", ended=1125, paths=["task.txt"], result={"ok": True}
        )
        self.record("two", "start")
        self.file.write_text("LEFT\nunchanged\nRIGHT\n")
        second = self.record("two", "finish", status="completed", paths=["task.txt"])
        self.call("end", id=self.turn, status="completed")
        self.assertEqual(self.call("step", id=first["id"])["duration"], 125)
        target = {"stepId": first["id"]}
        diff = self.call("diff", target=target, detail=True)
        self.assertEqual(diff["files"][0]["source"], "agent")
        self.assertEqual(diff["files"][0]["after"], "LEFT\nunchanged\nright\n")
        self.assertEqual(
            self.call("diff", target={"stepId": second["id"]}, detail=True)["files"][0]["before"],
            diff["files"][0]["after"],
        )
        plan = self.call("preview", action="revert", target=target)
        self.assertFalse(plan["conflicts"])
        undo = self.call("apply", token=plan["token"], confirm=True)
        self.assertEqual(self.file.read_text(), "left\nunchanged\nRIGHT\n")
        redo = self.call("preview", action="redo", operation=undo["operation"])
        self.call("apply", token=redo["token"], confirm=True)
        self.assertEqual(self.file.read_text(), "LEFT\nunchanged\nRIGHT\n")
        self.assertEqual(self.call("diff", target=target, detail=True), diff)
        self.file.write_text("overlap\nunchanged\nRIGHT\n")
        self.assertTrue(self.call("preview", action="revert", target=target)["conflicts"])

    def test_failed_cancelled_import_and_history_search(self):
        self.record("one", "start", command="make test", args={"mode": "unit"})
        self.file.write_text("partial build")
        failed = self.record("one", "finish", status="completed", exitCode=2, result="Bad input")
        self.assertEqual(failed["status"], "failed")
        self.assertIn("task.txt", failed["artifacts"])
        self.record("two", "start", parentKey="one")
        self.file.write_text("canceled write")
        self.call("end", id=self.turn, status="canceled")
        row = self.call("steps", status="canceled")["steps"][0]
        self.assertEqual(row["parentKey"], "one")
        self.assertEqual(row["count"], 1)
        self.assertEqual(
            self.call("steps", search="BAD INPUT", status="failed", agent="main")["total"], 1
        )
        late = self.record("third", "import", status="unknown", duration=120)
        self.assertEqual(late["duration"], 120)
        self.assertIsNone(late["started"])
        self.assertIsNone(late["before"])
        with self.assertRaisesRegex(ValueError, "independent"):
            self.call("preview", action="revert", target={"stepId": late["id"]})
        self.assertEqual(self.call("steps", turnId=self.turn, limit=1, offset=1)["total"], 3)

    def test_secrets_private_blocks_and_large_text_are_not_persisted(self):
        self.record(
            "one",
            "start",
            command="client --password hunter42",
            args={"apiKey": "topsecret", "argv": ["--token", "private42"], "ordinary": "kept"},
        )
        item = self.record(
            "one",
            "finish",
            status="completed",
            result=[
                {"type": "thinking", "text": "hidden-msg"},
                {"role": "system", "content": "hidden-system"},
                {"type": "text", "text": "visible <analysis>hidden-output</analysis> value"},
                "token=private-token",
                "x" * 90000,
            ],
        )
        self.assertTrue(item["redacted"])
        self.assertTrue(item["truncated"])
        self.assertEqual(item["args"]["ordinary"], "kept")
        self.assertIn("visible", item["result"][2]["text"])
        for word in (
            "hunter42",
            "topsecret",
            "private42",
            "hidden-msg",
            "hidden-system",
            "hidden-output",
            "private-token",
        ):
            self.assertNotIn(word, json.dumps(item))
            self.assertEqual(self.call("steps", search=word)["total"], 0)
        self.record("masked", "start", args={"Path": ".env"})
        m = self.record("masked", "finish", result="should never be saved")
        self.assertNotIn("should never", json.dumps(m))
        # An enrichment must not replace a redacted native call's content.
        self.call(
            "enrichSteps",
            platform="paseo",
            backend="test",
            agent="main",
            baseline=self.call("history")["turns"][0]["before"],
            steps=[{"key": "masked", "result": "do not show this"}],
        )
        self.assertNotIn("do not show", json.dumps(self.call("step", id=m["id"])))

    def test_metadata_only_and_overlapping_steps(self):
        (self.vault / "config.json").write_text('{"captureStepContent":false}')
        one = self.record("x", "start", args={"code": "sensitive"}, command="run sensitive")
        self.record("y", "start")
        self.file.write_text("ambiguous")
        self.record("x", "finish", paths=["task.txt"], result="sensitive")
        self.record("y", "finish", paths=["task.txt"])
        self.call("end", id=self.turn, status="completed")
        info = self.call("step", id=one["id"])
        self.assertIsNone(info["args"])
        self.assertIsNone(info["command"])
        self.assertIsNone(info["result"])
        self.assertEqual(info["count"], 1)
        self.assertEqual(self.call("steps", search="sensitive")["total"], 0)
        preview = self.call("preview", action="revert", target={"stepId": one["id"]})
        self.assertEqual(preview["conflicts"][0]["path"], "task.txt")

    def test_index_only_step_revert_and_pruning(self):
        subprocess.run(["git", "init", "-q"], cwd=self.root, check=True)
        with patch("core.tracking.now", return_value=100):
            self.call("end", id=self.turn, status="completed")
        self.turn = self.call(
            "begin", platform="orca", backend="custom", agent="a", session="s", turn="b"
        )["id"]
        self.record("stage", "start")
        subprocess.run(["git", "add", "task.txt"], cwd=self.root, check=True)
        step = self.record("stage", "finish", status="completed")
        self.call("end", id=self.turn, status="completed")
        self.assertEqual(step["stagedCount"], 1)
        self.call("prune", days=20, confirm=True)
        plan = self.call(
            "preview", action="revert", target={"stepId": step["id"], "layer": "staged"}
        )
        self.assertEqual(plan["indexWrites"], ["task.txt"])
        self.call("apply", token=plan["token"], confirm=True, confirmIndex=True)
        self.assertEqual(subprocess.check_output(["git", "ls-files"], cwd=self.root), b"")
        self.assertEqual(self.file.read_text(), "left\nunchanged\nright\n")

    def test_turn_only_latches_across_hosts_and_suppresses_all_step_sources(self):
        config = self.vault / "config.json"
        config.write_text(json.dumps({"exclude": ["build/**"], "maxStepBytes": 8192}))
        self.record("existing", "start")
        self.record("existing", "finish", result="keep", status="completed")
        running = self.record("in-progress", "start")
        self.call("recording", turnOnly=True)
        # Even without a callback while paused, never resume halfway through a call.
        self.call("recording", turnOnly=False)
        self.file.write_text("later")
        self.record("in-progress", "finish", paths=["task.txt"], result="do not save")
        history = self.call("history")
        self.assertFalse(history["turnOnly"])
        self.assertTrue(history["turns"][0]["turnOnly"])
        self.assertEqual(self.call("step", id=running["id"])["status"], "interrupted")
        self.assertEqual(self.call("steps", search="keep")["total"], 1)
        self.assertEqual(self.call("steps", search="do not save")["total"], 0)
        self.call("end", id=self.turn, status="completed")
        self.call("recording", turnOnly=True)
        self.turn = self.call(
            "begin", platform="orca", backend="test", agent="a", session="s", turn="x"
        )["id"]
        self.file.write_text("without steps")
        self.record("read", "start", command="private")
        self.call(
            "recordSteps",
            turnId=self.turn,
            steps=[
                {
                    "phase": "import",
                    "kind": "tool",
                    "name": "write",
                    "key": "late",
                    "paths": ["task.txt"],
                    "result": "private",
                }
            ],
        )
        self.call("evidence", id=self.turn, paths=["task.txt"], sample=True)
        closed = self.call("end", id=self.turn, status="completed")
        self.assertEqual(
            self.call(
                "enrichSteps",
                platform="orca",
                backend="test",
                agent="a",
                baseline=closed["before"],
                steps=[{"key": "x", "result": "private"}],
            )["count"],
            0,
        )
        self.assertEqual(self.call("steps", turnId=self.turn)["total"], 0)
        self.assertEqual(
            {c["kind"] for c in self.call("history")["checkpoints"] if c["turnId"] == self.turn},
            {"session", "before", "after"},
        )
        self.assertEqual(
            self.call("diff", target={"turnId": self.turn})["files"][0]["source"], "agent"
        )
        self.assertEqual(json.loads(config.read_text())["exclude"], ["build/**"])
        self.call("recording", turnOnly=False)
        self.turn = self.call(
            "begin", platform="orca", backend="test", agent="a", session="s", turn="y"
        )["id"]
        self.record("new", "start")
        self.file.write_text("resumed")
        item = self.record("new", "finish", status="completed", result="ok")
        self.assertEqual(
            self.call("diff", target={"stepId": item["id"]})["files"][0]["source"], "unknown"
        )
