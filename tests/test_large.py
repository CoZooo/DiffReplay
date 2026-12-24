"""Large snapshots use bounded streams; all worktree replacements are tracked fixtures."""

import hashlib
import io
import json
import os
import subprocess
import tempfile
import unittest
import zlib
from pathlib import Path
from unittest.mock import patch

from core.engine import run
from core.large import CHUNK, put_large, write_entry
from core.store import Store, digest, now


class LargeSnapshots(unittest.TestCase):
    def setUp(self):
        base = Path(tempfile.mkdtemp(prefix="diff-large-")).resolve()
        self.root = base / "repo"
        self.root.mkdir()
        history = base / "history"
        history.mkdir()
        (history / "config.json").write_text('{"maxFileBytes":128}')
        env = patch.dict(os.environ, DIFFREPLAY_HOME=str(history))
        env.start()
        self.addCleanup(env.stop)

    def store(self):
        store = Store(self.root)
        self.addCleanup(store.db.close)
        return store

    def call(self, op, **fields):
        return run(self.root, {"op": op, **fields})

    def git(self, *args):
        return subprocess.check_output(
            ["git", "-c", "core.hooksPath=/dev/null", "-C", str(self.root), *args]
        )

    def apply(self, **action):
        plan = self.call("preview", **action)
        self.assertEqual(plan["conflicts"], [])
        self.assertFalse(plan["untrackedDeletes"])
        return self.call("apply", token=plan["token"], confirm=True)["operation"]

    def test_stream_boundaries_deduplication_and_short_writes(self):
        store = self.store()
        size = 33 * CHUNK + 17
        remaining = size
        expected = hashlib.sha256()
        restored = hashlib.sha256()

        class Source:
            def read(self, requested):
                nonlocal remaining
                if requested > min(remaining, CHUNK) or requested <= 0:
                    raise AssertionError("unbounded read or read into next Git frame")
                part = b"x" * min(30001, requested)
                expected.update(part)
                remaining -= len(part)
                return part

        class Sink:
            def write(self, data):
                if len(data) > CHUNK:
                    raise AssertionError("buffered whole file")
                restored.update(data[:60001])
                return min(60001, len(data))

        entry = put_large(store, Source(), "100755", size)
        self.assertEqual(entry.oid, expected.hexdigest())
        self.assertEqual(entry.size, size)
        self.assertTrue(entry.available and entry.binary)
        self.assertEqual(store.stats()["blobs"], 2)
        write_entry(store, entry, Sink())
        self.assertEqual(expected.digest(), restored.digest())

    def test_short_frame_rejected_and_manifest_corruption_detected(self):
        store = self.store()
        first, second = b"x" * CHUNK, b"y" * CHUNK
        with self.assertRaisesRegex(ValueError, "Truncated"):
            put_large(store, io.BytesIO(first), "", CHUNK + 1)
        self.assertEqual(store.stats()["blobs"], 0)
        entry = put_large(store, io.BytesIO(first + second), "100644")
        store.sql("UPDATE large_chunks SET chunk=? WHERE ordinal=0", (digest(second),))
        with self.assertRaisesRegex(ValueError, "manifest"):
            write_entry(store, entry, io.BytesIO())
        store.sql("UPDATE large_chunks SET chunk=? WHERE ordinal=0", (digest(first),))
        store.sql("UPDATE blobs SET data=? WHERE oid=?", (zlib.compress(second), digest(first)))
        with self.assertRaisesRegex(ValueError, "chunk"):
            write_entry(store, entry, io.BytesIO())

    def test_only_recovery_journal_references_surviving_manifest(self):
        store = self.store()
        shared = b"s" * CHUNK
        put_large(store, io.BytesIO(shared + b"obsolete"), "100644")
        live = put_large(store, io.BytesIO(shared + b"journal"), "100644")
        small = store.put(b"ordinary", "100644")
        payload = json.dumps({"pairs": {"asset": [live, small]}})
        store.sql(
            "INSERT INTO operations VALUES(?,?,?,?,?)",
            ("undo", now(), "restore", "applied", payload),
        )
        self.assertEqual(store.prune(1, True)["blobs"], 3)
        sink = io.BytesIO()
        write_entry(store, live, sink)
        write_entry(store, small, sink)
        self.assertEqual(sink.getvalue(), shared + b"journalordinary")

    def test_undo_redo_after_prune_and_reload(self):
        self.git("init", "-q")
        path = self.root / "payload"
        common = b"x" * CHUNK
        path.write_bytes(common + b"expired")
        self.git("add", "payload")
        with patch("core.store.now", return_value=100):
            self.call("checkpoint", label="old")
        before, after = common + b"before", common + b"after"
        path.write_bytes(before)
        self.git("add", "payload")
        turn = self.call("begin", platform="paseo", agent="pi", session="s", turn="1")
        path.write_bytes(after)
        self.call("end", id=turn["id"], status="completed", paths=["payload"])
        target = {"turnId": turn["id"]}
        (file,) = self.call("diff", target=target, detail=True)["files"]
        self.assertEqual((file["before"], file["after"], file["hunks"]), (None, None, []))
        self.assertEqual((file["beforeHash"], file["afterHash"]), (digest(before), digest(after)))
        self.assertEqual(self.call("stats")["blobs"], 4)
        operation = self.apply(action="revert", target=target)
        self.assertEqual(path.read_bytes(), before)
        self.call("prune", days=1, confirm=True)
        self.assertEqual(self.call("stats")["blobs"], 3)
        self.apply(action="redo", operation=operation)
        self.assertEqual(path.read_bytes(), after)
        self.apply(action="restore", checkpoint=turn["before"])
        self.assertEqual(path.read_bytes(), before)

    def test_git_index_frame_can_restore_large_blob_without_changing_index(self):
        self.git("init", "-q")
        path = self.root / "asset"
        data = bytes(range(256)) * 5000
        path.write_bytes(data)
        self.git("add", "asset")
        index = self.git("ls-files", "--stage")
        path.write_bytes(b"replacement")
        target = {"workspace": True, "layer": "unstaged"}
        layers = self.call("diff", target={"workspace": True})["files"]
        by_layer = {file["layer"]: file for file in layers}
        self.assertEqual(by_layer["staged"]["afterHash"], digest(data))
        self.assertEqual(by_layer["unstaged"]["beforeHash"], digest(data))
        self.apply(action="revert", target=target, path="asset")
        self.assertEqual(path.read_bytes(), data)
        self.assertEqual(index, self.git("ls-files", "--stage"))

    def test_corruption_in_final_chunk_does_not_publish_partial_file(self):
        self.git("init", "-q")
        path = self.root / "file"
        path.write_bytes(b"a" * CHUNK + b"last")
        self.git("add", "file")
        checkpoint = self.call("checkpoint")
        path.write_bytes(b"current")
        plan = self.call("preview", action="restore", checkpoint=checkpoint["id"])
        self.assertFalse(plan["conflicts"])
        store = self.store()
        store.sql("UPDATE blobs SET data=? WHERE oid=?", (zlib.compress(b"oops"), digest(b"last")))
        store.db.commit()
        with self.assertRaisesRegex(ValueError, "chunk"):
            self.call("apply", token=plan["token"], confirm=True)
        self.assertEqual(path.read_bytes(), b"current")

    def test_large_staged_only_revert_redo_and_checkpoint_preserve_disk(self):
        self.git("init", "-q")
        path = self.root / "payload"
        before = b"first" + b"\0" * CHUNK
        after = b"second" + b"\0" * CHUNK
        disk = b"unrelated disk content"

        def stage(data):
            path.write_bytes(data)
            self.git("add", "payload")
            path.write_bytes(disk)

        def apply_index(expected, **action):
            plan = self.call("preview", **action)
            self.assertEqual(plan["conflicts"], [])
            self.assertEqual(plan["indexWrites"], ["payload"])
            result = self.call("apply", token=plan["token"], confirm=True, confirmIndex=True)
            self.assertEqual(self.git("show", ":payload"), expected)
            self.assertEqual(path.read_bytes(), disk)
            return result["operation"]

        stage(before)
        turn = self.call("begin", platform="orca", agent="a", session="s", turn="1")
        stage(after)
        self.call("end", id=turn["id"], status="completed", paths=["payload"])
        target = {"turnId": turn["id"]}
        (change,) = self.call("diff", target=target, layer="staged", detail=True)["files"]
        self.assertEqual(
            (change["beforeHash"], change["afterHash"]), (digest(before), digest(after))
        )
        self.assertIsNone(change["after"])
        undo = apply_index(before, action="revert", target={**target, "layer": "staged"})
        apply_index(after, action="redo", operation=undo)
        apply_index(before, action="restore", checkpoint=turn["before"], layer="staged")
