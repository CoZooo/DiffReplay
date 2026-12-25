"""Reclaim unreferenced scan data without expiring any history."""

import json

from .large import gc_large
from .messages import tr
from .step_storage import repack


def size(s):
    return (
        s.sql("PRAGMA page_size").fetchone()[0]
        * s.sql("PRAGMA page_count").fetchone()[0]
    )


def compact(s, confirm):
    before = size(s)
    # Keep every durable reference, including a pending recovery or a valid
    # preview whose proposed result may never have been a checkpoint.
    s.sql("CREATE TEMP TABLE keep(oid TEXT PRIMARY KEY) WITHOUT ROWID")
    for table, columns in (
        ("versions", ("entry",)),
        ("index_versions", ("entry",)),
        ("changes", ("a", "b")),
        ("index_changes", ("a", "b")),
        ("witnesses", ("entry",)),
    ):
        for column in columns:
            s.sql(f"""INSERT OR IGNORE INTO keep
                SELECT json_extract({column},'$[0]') FROM {table} WHERE {column} IS NOT NULL""")
    for (raw,) in s.sql(
        "SELECT payload FROM operations UNION ALL SELECT payload FROM previews"
    ):
        plan = json.loads(raw)
        for name in ("pairs", "indexPairs"):
            for pair in plan.get(name, {}).values():
                for item in pair:
                    if item:
                        s.sql("INSERT OR IGNORE INTO keep VALUES(?)", (item[0],))
    s.sql("""INSERT OR IGNORE INTO keep SELECT chunk FROM large_chunks
             WHERE oid IN (SELECT oid FROM keep)""")
    count, total = s.sql("""SELECT count(*),coalesce(sum(length(data)),0) FROM blobs
                            WHERE oid NOT IN (SELECT oid FROM keep)""").fetchone()
    result = {
        "root": str(s.root),
        "beforeBytes": before,
        "unusedBlobs": count,
        "unusedBytes": total,
        "confirmed": confirm,
    }
    if not confirm:
        return result
    if (
        s.sql("SELECT 1 FROM turns WHERE status='active' LIMIT 1").fetchone()
        or s.sql("SELECT 1 FROM operations WHERE state='pending' LIMIT 1").fetchone()
    ):
        raise ValueError(tr("storage.busy"))
    result["repackedSteps"] = repack(s)
    for table in ("cache", "git_blobs"):
        s.sql(f"""DELETE FROM {table} WHERE json_extract(entry,'$[0]') NOT IN
                  (SELECT oid FROM keep)""")
    gc_large(s)
    s.sql("DELETE FROM blobs WHERE oid NOT IN (SELECT oid FROM keep)")
    s.db.commit()
    # SQLite VACUUM is itself transactional and must run outside the write transaction.
    s.sql("VACUUM")
    result["afterBytes"] = size(s)
    return result
