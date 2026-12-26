"""Discover known worktrees without scanning files or creating empty databases."""

import os
import sqlite3
from contextlib import closing
from pathlib import Path

from .messages import tr
from .recording import home
from .store import RecordedChanges, digest
from .workspace import identify


def _summary(db):
    totals = dict(
        db.execute("""
        SELECT count(*) turns,
            (SELECT count(*) FROM steps) steps,
            (SELECT count(*) FROM (SELECT 1 FROM turns GROUP BY platform,backend,session)) sessions,
            (SELECT count(*) FROM (SELECT 1 FROM turns GROUP BY platform,backend,agent)) agents,
            max(coalesce(ended,started)) latest
        FROM turns
    """).fetchone()
    )
    reader = RecordedChanges(db)
    totals["recent"] = [
        reader.visible_turn(dict(row))
        for row in db.execute("""
            SELECT id,platform,backend,agent,session,turn,status,started,ended,count,additions,deletions
            FROM turns ORDER BY rowid DESC LIMIT 3
        """)
    ]
    return totals


def _read(base, worktree=None, project=None, folder=None, brief=False):
    if folder is None:
        folder = base / digest(os.fsencode(worktree))
    path = folder / "history.sqlite3"
    stats = {}
    if path.is_file() and not folder.is_symlink() and not path.is_symlink():
        with closing(
            sqlite3.connect(path.as_uri() + "?mode=ro", uri=True, timeout=1)
        ) as db:
            db.row_factory = sqlite3.Row
            db.execute("PRAGMA trusted_schema=OFF")
            db.execute("BEGIN")
            if worktree is None:
                location = db.execute(
                    "SELECT root,project FROM location WHERE id=1"
                ).fetchone()
                if not location or not os.path.isabs(location["root"]):
                    return None
                worktree, project = Path(location["root"]), Path(location["project"])
                if folder.name != digest(os.fsencode(worktree)):
                    return None
            if not brief:
                stats = _summary(db)
    if worktree is None:
        return None
    available = worktree.is_dir() and worktree.resolve() == worktree
    return {
        "root": str(worktree),
        "worktree": str(worktree),
        "project": str(project),
        "name": worktree.name,
        "available": available,
        "turns": 0,
        "steps": 0,
        "agents": 0,
        "sessions": 0,
        "latest": None,
        "recent": [],
        **stats,
    }


def overview(q):
    base = home()
    brief = q["op"] == "projects"
    rows = []
    errors = (sqlite3.Error, ValueError, OSError, RuntimeError, TypeError)
    if "roots" in q:
        # Host panels supply ONLY paths resolved in the current SDK scope.
        # Even an empty list must never fall through to global discovery.
        roots = q["roots"]
        if not isinstance(roots, list) or any(
            not isinstance(p, str) or not os.path.isabs(p) for p in roots
        ):
            raise ValueError(tr("path.absolute"))
        for path in roots:
            try:
                root, project, _ = identify(path)
                row = _read(base, root, project, brief=brief)
            except errors:
                row = {
                    "worktree": path,
                    "project": path,
                    "name": Path(path).name,
                    "turns": 0,
                    "steps": 0,
                    "agents": 0,
                    "sessions": 0,
                    "recent": [],
                    "latest": None,
                    "available": False,
                }
            rows.append({**row, "root": path})
    else:
        for folder in base.glob("?" * 64):
            try:
                row = _read(base, folder=folder, brief=brief)
            except errors:
                # An old unregistered, busy or damaged database does not
                # prevent access to the other projects.
                continue
            if row:
                rows.append(row)
        rows.sort(key=lambda r: (-(r["latest"] or 0), r["root"]))
    return {"projects": rows}
