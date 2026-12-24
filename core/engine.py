"""JSON service boundary shared by all adapters."""

import json
import os

from .diff import describe, pairs, report
from .messages import language, localize, notice, tr
from .tracking import begin, event, finish, prepare, selected
from .workspace import Workspace


def history(s, q):
    args = {k: q[k] for k in ("platform", "backend", "agent", "session", "status") if q.get(k)}
    where = [k + "=?" for k in args]
    if "turnKeys" in q:
        keys = q["turnKeys"]
        if (
            not isinstance(keys, list)
            or not 1 <= len(keys) <= 8
            or not all(isinstance(k, str) and k for k in keys)
        ):
            raise ValueError(tr("turn.invalidKeys"))
        where.append("turn IN (" + ",".join("?" for _ in keys) + ")")
        args.update({f"key{i}": key for i, key in enumerate(keys)})
    if q.get("path"):
        where.append(
            "id IN (SELECT turnId FROM changes WHERE path=? UNION SELECT turnId FROM index_changes WHERE path=?)"
        )
        args["path"] = q["path"]
        args["indexPath"] = q["path"]
    page = (min(5000, max(1, int(q.get("limit", 200)))), max(0, int(q.get("offset", 0))))
    clause = (" WHERE " + " AND ".join(where)) if where else ""
    turns = s.sql(
        "SELECT *, coalesce((SELECT count FROM staged_stats WHERE turnId=turns.id),0) AS stagedCount FROM turns"
        + clause
        + " ORDER BY rowid DESC LIMIT ? OFFSET ?",
        (*args.values(), *page),
    )
    checkpoints = s.sql(
        "SELECT id,kind,label,time,turnId,seq IN (SELECT seq FROM index_marks) AS hasIndex FROM checkpoints ORDER BY seq DESC LIMIT ? OFFSET ?",
        page,
    )
    operations = s.sql(
        "SELECT id,action,time,state FROM operations ORDER BY rowid DESC LIMIT ? OFFSET ?", page
    )
    s.warnings.extend(
        notice("operation.interrupted", id=r[0])
        for r in s.sql("SELECT id FROM operations WHERE state='pending'")
    )
    return {
        "root": str(s.root),
        "project": str(s.project),
        "turns": list(map(dict, turns)),
        "checkpoints": list(map(dict, checkpoints)),
        "operations": list(map(dict, operations)),
        "warnings": s.warnings,
    }


def dispatch(s, q):
    op = q["op"]
    if op == "prepare":
        return prepare(s, q)
    if op == "event":
        return event(s, q)
    if op == "begin":
        return begin(s, q)
    if op in ("evidence", "end"):
        return finish(s, q)
    if op == "history":
        return history(s, q)
    if op == "stats":
        return s.stats()
    if op == "prune":
        return s.prune(
            int(q.get("days", s.config.get("retentionDays", 90))), q.get("confirm") is True
        )
    if op == "checkpoint":
        return s.save(s.scan(), "manual", q.get("label", ""), warnings=s.warnings)
    if op == "state":
        tree = s.tree(q["checkpoint"], q.get("path"))
        files = []
        fileset = (tree.index or {}) if q.get("layer") == "staged" else tree
        for path, item in sorted(fileset.items()):
            row = {
                "path": path,
                "mode": item.mode,
                "size": item.size,
                "binary": item.binary,
                "hash": item.oid,
                "available": item.available,
            }
            if q.get("path") and not item.binary:
                row["text"] = s.get(item).decode()
            files.append(row)
        return {
            "files": files,
            "hasIndex": tree.index is not None,
            "warnings": json.loads(s.checkpoint(q["checkpoint"])["warnings"]),
        }
    if op == "diff":
        target = q["target"]
        path, detail = q.get("path"), q.get("detail", False)
        files = []
        scope = q.get("layer") or target.get("layer")
        if target.get("workspace"):
            for layer, (a, b) in s.layers().items():
                if not scope or scope == layer:
                    files.extend(describe(s, pairs(a, b), None, path, detail, layer))
        else:
            for layer in ("worktree", "staged"):
                if not scope or scope == layer:
                    delta, sources = selected(s, target, staged=layer == "staged")
                    files.extend(
                        describe(
                            s, delta, sources, path, detail, "staged" if layer == "staged" else None
                        )
                    )
        return report(files, s.warnings)
    if op in ("preview", "apply"):
        from .review import apply, preview

        return (preview if op == "preview" else apply)(s, q)
    raise ValueError(tr("operation.invalid"))


def run(root, request):
    token = language.set("zh" if str(request.get("lang", "")).lower().startswith("zh") else "en")
    previous = os.umask(0o077)
    try:
        s = Workspace(root)
        try:
            result = localize(dispatch(s, request))
            s.db.commit()
            return result
        finally:
            s.db.close()
    finally:
        os.umask(previous)
        language.reset(token)
