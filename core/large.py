"""Bounded binary capture and restore, sharing compressed blobs with small files."""

import hashlib
import zlib

from .messages import tr

# Part of the on-disk format: all non-final chunks have exactly this size.
CHUNK = 1024 * 1024


def init_large(s):
    s.sql("""CREATE TABLE IF NOT EXISTS large_chunks(
        oid TEXT NOT NULL, ordinal INTEGER NOT NULL, chunk TEXT NOT NULL,
        PRIMARY KEY(oid,ordinal)) WITHOUT ROWID""")


def _chunks(stream, size):
    """Read short reads as part of the same chunk, never crossing a Git frame."""
    while size is None or size:
        wanted = CHUNK if size is None else min(CHUNK, size)
        data = bytearray()
        while len(data) < wanted:
            part = stream.read(wanted - len(data))
            if not part:
                if size is not None:
                    raise ValueError(tr("snapshot.truncated"))
                if data:
                    yield data
                return
            data.extend(part)
        yield data
        if size is not None:
            size -= wanted


def put_large(s, stream, mode, size=None):
    """Persist one content-addressed manifest within the caller's transaction."""
    from .store import Entry

    if size is not None and size < 0:
        raise ValueError(tr("snapshot.negativeSize"))
    checksum = hashlib.sha256()
    length = 0
    # Stage only chunk references in SQLite until we know the final digest.
    # Empty string is reserved during this savepoint; real ids are SHA-256 hex.
    s.sql("SAVEPOINT capture_large")
    try:
        for ordinal, data in enumerate(_chunks(stream, size)):
            length += len(data)
            checksum.update(data)
            chunk = hashlib.sha256(data).hexdigest()
            if not s.sql("SELECT 1 FROM blobs WHERE oid=?", (chunk,)).fetchone():
                s.sql("INSERT INTO blobs VALUES(?,?)", (chunk, zlib.compress(data, 3)))
            s.sql("INSERT INTO large_chunks VALUES('',?,?)", (ordinal, chunk))
        oid = checksum.hexdigest()
        if not length:
            # An empty file has no chunk references; use ordinary empty-blob storage.
            s.put(b"", mode)
        elif s.sql("SELECT 1 FROM large_chunks WHERE oid=?", (oid,)).fetchone():
            s.sql("DELETE FROM large_chunks WHERE oid=''")
        else:
            s.sql("UPDATE large_chunks SET oid=? WHERE oid=''", (oid,))
    except BaseException:
        s.sql("ROLLBACK TO capture_large")
        raise
    finally:
        s.sql("RELEASE capture_large")
    return Entry(oid, mode, length, True, True)


def _unpack(data, expected, oid):
    if not data or not 0 < expected <= CHUNK:
        raise ValueError(tr("snapshot.invalidChunk"))
    decoder = zlib.decompressobj()
    try:
        raw = decoder.decompress(data, expected + 1)
    except zlib.error as error:
        raise ValueError(tr("snapshot.corruptChunk")) from error
    if (
        not decoder.eof
        or decoder.unused_data
        or len(raw) != expected
        or hashlib.sha256(raw).hexdigest() != oid
    ):
        raise ValueError(tr("snapshot.corruptChunk"))
    return raw


def _write(out, data):
    view = memoryview(data)
    while view:
        written = out.write(view)
        if not written:
            raise OSError(tr("snapshot.incomplete"))
        view = view[written:]


def write_entry(s, entry, out_stream):
    """Write to a private staging file; only publish after this function succeeds."""
    if not entry or not entry.available:
        raise ValueError(tr("snapshot.missing"))
    # Manifest presence, not today's configured threshold, selects the encoding.
    # Reject implausibly large compressed payloads before materializing them.
    chunks = s.sql(
        """SELECT m.ordinal,m.chunk,CASE WHEN length(b.data)<=? THEN b.data END
        FROM large_chunks m LEFT JOIN blobs b ON m.chunk=b.oid
        WHERE m.oid=? ORDER BY m.ordinal""",
        (2 * CHUNK, entry.oid),
    )
    length = 0
    checksum = hashlib.sha256()
    for index, (ordinal, chunk, compressed) in enumerate(chunks):
        if ordinal != index:
            raise ValueError(tr("snapshot.missingChunk"))
        data = _unpack(compressed, min(CHUNK, entry.size - length), chunk)
        checksum.update(data)
        length += len(data)
        _write(out_stream, data)
    if not length:
        data = s.get(entry)
        if len(data) != entry.size:
            raise ValueError(tr("snapshot.corruptSize"))
        _write(out_stream, data)
    elif length != entry.size or checksum.hexdigest() != entry.oid:
        raise ValueError(tr("snapshot.corruptManifest"))


def gc_large(s):
    """Extend prune's keep set with chunks referenced by surviving manifests."""
    s.sql("DELETE FROM large_chunks WHERE oid NOT IN (SELECT oid FROM keep)")
    s.sql("INSERT OR IGNORE INTO keep SELECT chunk FROM large_chunks")
