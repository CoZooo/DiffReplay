"""验证大文件分块存储和恢复范围。"""

import hashlib
import io
import json
import os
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
                    raise AssertionError("unbounded read or read beyond declared size")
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
        payload = json.dumps({"format": 1, "count": 1, "pairs": {"asset": [live, small]}})
        store.sql(
            "INSERT INTO operations VALUES(?,?,?,?,?)",
            ("undo", "restore", now(), "applied", payload),
        )
        self.assertEqual(store.prune(1, True)["blobs"], 3)
        sink = io.BytesIO()
        write_entry(store, live, sink)
        write_entry(store, small, sink)
        self.assertEqual(sink.getvalue(), shared + b"journalordinary")

    def test_undo_redo_after_prune_and_reload(self):
        path = self.root / "payload"
        common = b"x" * CHUNK
        path.write_bytes(common + b"expired")
        with patch("core.store.now", return_value=100):
            self.call("checkpoint", label="old")
        before, after = common + b"before", common + b"after"
        path.write_bytes(before)
        turn = self.call("begin", platform="paseo", agent="pi", session="s", turn="1")
        path.write_bytes(after)
        self.call("end", id=turn["id"], status="completed", paths=["payload"])
        target = {"turnId": turn["id"]}
        (file,) = self.call("diff", target=target, detail=True)["files"]
        self.assertEqual((file["before"], file["after"], file["hunks"]), (None, None, []))
        self.assertEqual((file["beforeHash"], file["afterHash"]), (digest(before), digest(after)))
        self.assertEqual(self.call("stats")["blobs"], 4)
        operation = self.apply(action="revert", target=target, path="payload")
        self.assertEqual(path.read_bytes(), before)
        self.call("prune", days=1, confirm=True)
        self.assertEqual(self.call("stats")["blobs"], 3)
        self.apply(action="redo", operation=operation, path="payload")
        self.assertEqual(path.read_bytes(), after)
        self.apply(action="restore", checkpoint=turn["before"], path="payload")
        self.assertEqual(path.read_bytes(), before)

    def test_checkpoint_restores_large_blob_without_changing_other_files(self):
        path = self.root / "asset"
        other = self.root / "other"
        data = bytes(range(256)) * 5000
        path.write_bytes(data)
        other.write_bytes(b"original")
        cp = self.call("checkpoint")["id"]
        other.write_bytes(b"manual edit")
        path.write_bytes(b"replacement")
        (saved,) = self.call("state", checkpoint=cp, path="asset")["files"]
        self.assertEqual((saved["hash"], saved["size"]), (digest(data), len(data)))
        self.apply(action="restore", checkpoint=cp, path="asset")
        self.assertEqual(path.read_bytes(), data)
        self.assertEqual(other.read_bytes(), b"manual edit")

    def test_corruption_in_final_chunk_does_not_publish_partial_file(self):
        path = self.root / "file"
        path.write_bytes(b"a" * CHUNK + b"last")
        checkpoint = self.call("checkpoint")
        path.write_bytes(b"current")
        plan = self.call("preview", action="restore", checkpoint=checkpoint["id"], path="file")
        self.assertFalse(plan["conflicts"])
        store = self.store()
        store.sql("UPDATE blobs SET data=? WHERE oid=?", (zlib.compress(b"oops"), digest(b"last")))
        store.db.commit()
        with self.assertRaisesRegex(ValueError, "chunk"):
            self.call("apply", token=plan["token"], confirm=True)
        self.assertEqual(path.read_bytes(), b"current")

    def test_large_and_small_file_undo_redo_and_overlapping_edits(self):
        path = self.root / "payload"
        note = self.root / "note"
        before = b"first" + b"\0" * CHUNK
        after = b"second" + b"\0" * CHUNK
        paths = ["payload", "note"]
        path.write_bytes(before)
        note.write_text("one")
        turn = self.call("begin", platform="orca", agent="a", session="s", turn="1")
        path.write_bytes(after)
        note.write_text("two")
        self.call("end", id=turn["id"], status="completed", paths=paths)
        target = {"turnId": turn["id"]}
        (change,) = self.call("diff", target=target, path="payload", detail=True)["files"]
        self.assertEqual(
            (change["beforeHash"], change["afterHash"]), (digest(before), digest(after))
        )
        self.assertIsNone(change["after"])
        undo = self.apply(action="revert", target=target, paths=paths)
        self.assertEqual((path.read_bytes(), note.read_text()), (before, "one"))
        self.apply(action="redo", operation=undo, paths=paths)
        self.assertEqual((path.read_bytes(), note.read_text()), (after, "two"))
        path.write_bytes(b"later manual edit")
        preview = self.call("preview", action="revert", target=target, paths=paths)
        self.assertIsNone(preview["token"])
        self.assertEqual(preview["conflicts"][0]["path"], "payload")
        self.assertEqual((path.read_bytes(), note.read_text()), (b"later manual edit", "two"))
