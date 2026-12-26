"""Share only sanitized large fields. The step row remains a small JSON preview."""

import json
import zlib
from functools import lru_cache

from .build_files import compiler_file
from .messages import tr
from .store import digest

INLINE_LIMIT = 1024
# bounded() permits 512 KiB per field, plus JSON escaping and structure.
MAX_JSON = 4 * 1024 * 1024


def initialize(s):
    s.sql("""CREATE TABLE IF NOT EXISTS step_bodies(
        oid TEXT PRIMARY KEY, data BLOB NOT NULL) WITHOUT ROWID""")
    s.sql("CREATE INDEX IF NOT EXISTS turn_steps ON steps(turnId,sortTime DESC)")


def pack(s, data):
    inline, refs = {}, {}
    for key, value in data.items():
        raw = json.dumps(value, ensure_ascii=False).encode()
        if len(raw) <= INLINE_LIMIT or len(raw) > MAX_JSON:
            inline[key] = value
            continue
        oid = digest(raw)
        if not s.sql("SELECT 1 FROM step_bodies WHERE oid=?", (oid,)).fetchone():
            s.sql("INSERT INTO step_bodies VALUES(?,?)", (oid, zlib.compress(raw, 3)))
        refs[key] = oid
        if key == "command":
            inline[key] = value[:512]
    if refs:
        inline["_refs"] = refs
    return json.dumps(inline, ensure_ascii=False)


def _body(s, oid):
    row = s.sql("SELECT data FROM step_bodies WHERE oid=?", (oid,)).fetchone()
    if row:
        try:
            decoder = zlib.decompressobj()
            raw = decoder.decompress(row[0], MAX_JSON + 1)
            if (
                decoder.eof
                and not decoder.unused_data
                and len(raw) <= MAX_JSON
                and digest(raw) == oid
            ):
                return raw
        except zlib.error:
            pass
    raise ValueError(tr("step.damaged"))


def unpack(s, raw):
    data = json.loads(raw)
    for key, oid in data.pop("_refs", {}).items():
        data[key] = json.loads(_body(s, oid))
    return data


def search(s, needle):
    # Filtered search evaluates only referenced bodies. Cache the yes/no
    # result, never the output text, across the count and page queries.
    query = needle.encode().lower()

    @lru_cache(maxsize=4096)
    def match(oid):
        return query in _body(s, oid).lower()

    s.db.create_function("matches_step_body", 1, match)
    folded = needle.casefold()
    s.db.create_function(
        "matches_artifact", 1, lambda path: not compiler_file(path) and folded in path.casefold()
    )
    return """(
        instr(lower(s.name || ' ' || coalesce(s.summary,'') || ' ' ||
        t.turn || ' ' || t.session || ' ' || t.backend || ' ' || t.agent),lower(?))>0
        OR EXISTS (SELECT 1 FROM json_each(s.artifacts) WHERE matches_artifact(value))
        OR instr(lower(json_remove(s.payload,'$._refs')),lower(?))>0
        OR EXISTS (SELECT 1 FROM json_each(s.payload,'$._refs') AS ref
                   WHERE matches_step_body(ref.value)))"""


def collect(s):
    s.sql("""DELETE FROM step_bodies WHERE oid NOT IN (
        SELECT ref.value FROM steps s,json_each(s.payload,'$._refs') ref
        UNION ALL
        SELECT ref.value FROM step_enrichment e,json_each(e.payload,'$._refs') ref
    )""")


def repack(s):
    # Optional, explicit migration for old inline bodies. Never rewrite
    # existing references or run a full database scan on an agent callback.
    converted = 0
    for table, keys in (("steps", ("id",)), ("step_enrichment", ("baseline", "key"))):
        # Snapshot only the keys before updating the table we are scanning.
        fields = ",".join(keys)
        where = " AND ".join(k + "=?" for k in keys)
        ids = s.sql(
            f"""SELECT {fields} FROM {table}
            WHERE length(CAST(payload AS BLOB))>? AND json_type(payload,'$._refs') IS NULL""",
            (INLINE_LIMIT,),
        ).fetchall()
        for key in ids:
            raw = s.sql(f"SELECT payload FROM {table} WHERE {where}", key).fetchone()[0]
            updated = pack(s, json.loads(raw))
            if updated != raw:
                s.sql(f"UPDATE {table} SET payload=? WHERE {where}", (updated, *key))
                converted += 1
    collect(s)
    return converted
