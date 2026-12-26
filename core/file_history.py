"""Resolve a file's two endpoints without replaying or writing intervening turns."""

import json
from functools import lru_cache

from .build_files import compiler_file
from .diff import renames
from .merge import Conflict
from .messages import tr
from .store import unpack
from .workspace import validate


def history_for(s, query):
    validate(query)
    if compiler_file(query):
        return query, {}

    @lru_cache(maxsize=32)
    def visits(path):
        return s.sql(
            """SELECT d.turnId,c.seq,d.a,d.b FROM changes d
            JOIN turns t ON t.id=d.turnId JOIN checkpoints c ON c.id=t.after
            WHERE d.path=? ORDER BY c.seq DESC""",
            (path,),
        ).fetchall()

    @lru_cache(maxsize=64)
    def moves(turn):
        delta = {
            p: (unpack(json.loads(a)), unpack(json.loads(b)))
            for p, a, b in s.sql(
                """SELECT path,a,b FROM changes
                 WHERE turnId=? AND (a='null' OR b='null') ORDER BY path""",
                (turn,),
            )
            if not compiler_file(p)
        }
        return renames(s, delta, unique=True)

    # When starting from an old name, find the last known destination first.
    # Each move must advance in time, even for a -> b -> a.
    path = query
    newest = visits(path)
    if not newest:
        return path, {}
    current = newest[0]
    while current and current["b"] == "null":
        destination = next(
            (dst for dst, old in moves(current["turnId"]).items() if old == path), None
        )
        if not destination:
            break
        path = destination
        current = next(
            (r for r in reversed(visits(path)) if r["seq"] > current["seq"] and r["b"] == "null"),
            None,
        )
    resolved = path
    versions = {}
    upper = None
    while True:
        for row in visits(path):
            if upper is not None and row["seq"] >= upper:
                continue
            ident = row["turnId"]
            old = path if row["a"] != "null" else moves(ident).get(path)
            new = path if row["b"] != "null" else None
            versions[ident] = {"beforePath": old, "afterPath": new}
            if old and old != path:
                upper = row["seq"]
                path = old
                break
            if old is None:
                # A fresh creation is not an alias for an older file at this name.
                return resolved, versions
        else:
            return resolved, versions


def versions(s, path):
    _, rows = history_for(s, path)
    return {ident: [version] for ident, version in rows.items()}


def resolve_restore(s, q, current):
    path = q.get("path")
    side = q.get("side")
    if not path or not q.get("turnId") or side not in ("before", "after"):
        raise ValueError(tr("file.chooseVersion"))
    if q.get("target") or q.get("hunk") is not None or q.get("checkpoint"):
        raise ValueError(tr("file.chooseVersion"))
    resolved, history = history_for(s, path)
    entry = history.get(q["turnId"])
    if not entry:
        raise ValueError(tr("review.notFound"))
    source = entry[side + "Path"]
    turn = s.turn(q["turnId"])
    if not turn[side] or turn["status"] == "active":
        raise ValueError(tr("file.chooseVersion"))
    if not s.allowed(resolved) or not s.allowed(path) or (source and not s.allowed(source)):
        raise Conflict(tr("path.protected"))
    if current.omitted(resolved) or resolved in s.protected:
        raise Conflict(tr("path.protected"))
    if path != resolved and path in current:
        raise Conflict(tr("file.reusedPath", path=path))
    version = None
    if source:
        saved = s.tree(turn[side], source)
        if source not in saved or saved.omitted(source):
            raise Conflict(tr("snapshot.missing"))
        version = saved[source]
    return resolved, source, version
