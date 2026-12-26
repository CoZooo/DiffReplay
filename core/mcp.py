"""按项目查询历史，仅允许在原连接上确认预览。"""

import json
import re

from . import review
from .diff import describe, equal, renames, report
from .merge import Conflict, replay
from .messages import localize, tr
from .search import audit, search
from .step_content import clean
from .steps import detail
from .store import now, uid, unpack
from .tracking import attribution, selected

READ = {"view", "search", "audit"}
WRITE = {"undo", "restore", "redo", "apply"}
REASONS = {"user_request", "long_range", "repeated_errors", "regression", "redo_request"}
IDENTIFIER = re.compile(r"[a-f0-9]{32}")
FILES = {"path", "paths", "reason", "explanation"}
FIELDS = {
    "undo": FILES | {"turnId", "stepId", "hunk"},
    "restore": FILES | {"turnId", "side"},
    "redo": FILES | {"operation"},
    "apply": {"token", "confirm", "confirmDelete"},
    "view": {"turnId", "stepId", "checkpoint", "side", "path"},
}


def require(condition, key="mcp.invalid"):
    if not condition:
        raise PermissionError(tr(key))


def check_args(s, tool, args):
    require(tool in READ | WRITE and isinstance(args, dict))
    require(not args.keys() & {"op", "lang", "expectedRoot"})
    if tool in FIELDS:
        require(args.keys() <= FIELDS[tool])
    for key in args.keys() & {"turnId", "stepId", "checkpoint", "operation", "token"}:
        require(isinstance(args[key], str) and IDENTIFIER.fullmatch(args[key]))
    if "side" in args:
        require(args["side"] in ("before", "after"))
    if tool in ("view", "undo", "restore"):
        require(len(args.keys() & {"turnId", "stepId", "checkpoint"}) == 1)
    if tool == "view":
        require("side" not in args or ("path" in args and "checkpoint" not in args))
    if tool == "restore":
        require("side" in args)
    if tool == "redo":
        require("operation" in args)
    if "hunk" in args:
        require("path" in args and type(args["hunk"]) is int and args["hunk"] >= 1)
    if tool in ("undo", "restore", "redo") or "path" in args:
        for path in review.file_selection(args):
            require(s.allowed(path), "path.protected")


def view(s, args):
    from .engine import dispatch

    path = args.get("path")
    if "checkpoint" in args:
        data = dispatch(s, {"op": "state", **args})
        data["files"] = [f for f in data["files"] if s.allowed(f["path"])]
        return data
    if "stepId" in args:
        item = detail(s, args["stepId"])
        item["artifacts"] = [p for p in item["artifacts"] if s.allowed(p)]
        result = {"step": item}
        target = {"stepId": item["id"]}
        if not (item["before"] and item["after"]):
            require(not path, "step.noSnapshot")
            return result
    else:
        item = s.visible_turn(s.turn(args["turnId"]))
        result = {"turn": item}
        target = {"turnId": item["id"]}
    if "side" in args:
        cp = item.get(args["side"])
        require(cp, "step.noSnapshot")
        return {**result, **view(s, {"checkpoint": cp, "path": path})}
    if item.get("after"):
        delta, sources = selected(s, target)
        visible = {p: pair for p, pair in delta.items() if s.allowed(p)}
        result["diff"] = localize(report(describe(s, visible, sources, path, bool(path)), s.warnings))
    elif path:
        raise ValueError(tr("mcp.active"))
    return result


def matching_changes(s, turn, path):
    return s.sql(
        """SELECT t.*,d.a,d.b FROM turns t JOIN changes d ON t.id=d.turnId
        JOIN checkpoints c ON c.id=t.after
        WHERE (t.platform,t.backend,t.agent,t.session)=(?,?,?,?) AND d.path=?
        AND c.seq >= (SELECT seq FROM checkpoints WHERE id=?)
        ORDER BY c.seq DESC""",
        (turn["platform"], turn["backend"], turn["agent"], turn["session"], path, turn["after"]),
    )


def check_continuity(s, checkpoint, path):
    if s.sql(
        """SELECT 1 FROM versions WHERE path=? AND entry IS NULL
        AND seq>(SELECT seq FROM checkpoints WHERE id=?) LIMIT 1""",
        (path, checkpoint),
    ).fetchone():
        raise Conflict(tr("mcp.move"))


def reverse_steps(s, turn, path, old, new):
    # 步骤之间可能有手动修改，不能直接把整轮的文件差异归给 Agent。
    steps = s.sql(
        """SELECT x.id,x.before,x.after FROM steps x
        JOIN step_paths p ON x.id=p.stepId JOIN checkpoints c ON x.after=c.id
        WHERE x.turnId=? AND p.path=? AND x.before IS NOT NULL ORDER BY c.seq DESC""",
        (turn["id"], path),
    ).fetchall()
    if not steps:
        return old
    result = new
    for step in steps:
        before = s.tree(step["before"], path)
        after = s.tree(step["after"], path)
        if before.omitted(path) or after.omitted(path):
            raise Conflict(tr("mcp.unverified"))
        if equal(before.get(path), after.get(path)):
            continue
        _, sources = selected(s, {"stepId": step["id"]})
        if sources.get(path) != "agent":
            raise Conflict(tr("mcp.unverified"))
        result = replay(s, after.get(path), result, before.get(path))
    return result


def undo_agent(s, q, path, old, new):
    target = q["target"]
    if "stepId" in target:
        step = s.one("SELECT after FROM steps WHERE id=?", target["stepId"])
        check_continuity(s, step["after"], path)
        return old
    turn = s.turn(target["turnId"])
    check_continuity(s, turn["after"], path)
    previous = reverse_steps(s, turn, path, old, new)
    if q.get("hunk") is not None and not equal(previous, old):
        raise Conflict(tr("mcp.unverified"))
    return previous


def rewind(s, q, current):
    turn = s.turn(q["turnId"])
    path = q["path"]
    check_continuity(s, turn["after"], path)
    entry = current.get(path)
    applied = []
    found = False
    for row in matching_changes(s, turn, path):
        found = True
        if row["id"] == turn["id"] and q["side"] == "after":
            break
        old, new = unpack(json.loads(row["a"])), unpack(json.loads(row["b"]))
        origin = attribution(s, row, {path: (old, new)})[path]
        if origin in ("user", "external", "other"):
            continue
        if origin != "agent":
            raise Conflict(tr("mcp.unverified"))
        if not old or not new:
            if row["id"] != turn["id"]:
                raise Conflict(tr("mcp.move"))
            delta, _ = selected(s, {"turnId": row["id"]})
            moves = renames(s, delta)
            if path in moves or path in moves.values():
                raise Conflict(tr("mcp.move"))
        previous = reverse_steps(s, row, path, old, new)
        entry = replay(s, new, entry, previous)
        applied.append(row["id"])
    if not found:
        raise ValueError(tr("review.notFound"))
    return entry, applied


def check_reason(s, tool, args):
    reason = args.get("reason")
    explanation = args.get("explanation")
    require(isinstance(reason, str) and reason in REASONS, "mcp.reason")
    require(isinstance(explanation, str) and 4 <= len(explanation.strip()) <= 500, "mcp.reason")
    if tool == "redo":
        require(reason in ("user_request", "redo_request"), "mcp.reason")
        return
    require(reason != "redo_request", "mcp.reason")
    if "stepId" in args:
        step = s.one("SELECT turnId,after FROM steps WHERE id=?", args["stepId"])
        require(step["after"], "step.noSnapshot")
        turn = s.turn(step["turnId"])
    else:
        turn = s.turn(args["turnId"])
        require(turn["after"] and turn["status"] != "active", "mcp.active")
    if reason == "user_request":
        return
    for path in review.file_selection(args):
        if reason == "long_range":
            require(sum(1 for _ in matching_changes(s, turn, path)) >= 3, "mcp.evidence")
            continue
        failures = s.sql(
            """SELECT count(*) FROM steps x JOIN turns t ON t.id=x.turnId
            WHERE (t.platform,t.backend,t.agent,t.session)=(?,?,?,?) AND t.rowid >=
            (SELECT rowid FROM turns WHERE id=?) AND x.status='failed' AND
            (EXISTS (SELECT 1 FROM step_paths p WHERE p.stepId=x.id AND p.path=?)
             OR EXISTS (SELECT 1 FROM json_each(x.artifacts) WHERE value=?))""",
            (turn["platform"], turn["backend"], turn["agent"], turn["session"], turn["id"], path, path),
        ).fetchone()[0]
        require(failures >= (2 if reason == "repeated_errors" else 1), "mcp.evidence")


def write(s, tool, args, connection, log):
    if tool == "apply":
        require(args.get("confirm") is True and "token" in args, "preview.approve")
        require("confirmDelete" not in args or args["confirmDelete"] is True)
        row = s.sql("SELECT payload FROM previews WHERE token=?", (args["token"],)).fetchone()
        require(row, "preview.expired")
        context = json.loads(row[0]).get("mcp")
        require(context and context.get("connection") == connection, "preview.expired")
        log.update(context["log"])
        return review.apply(s, {
            "token": args["token"], "confirm": True, "confirmUntracked": args.get("confirmDelete"),
        }, connection=connection)
    check_reason(s, tool, args)
    log["reason"] = args["reason"]
    log["explanation"] = clean(args["explanation"].strip(), {})
    request = {k: v for k, v in args.items() if k in ("path", "paths", "operation", "side")}
    if tool == "undo":
        request.update(action="revert", target={k: args[k] for k in ("stepId", "turnId") if k in args})
        if "hunk" in args:
            request["hunk"] = args["hunk"] - 1
    elif tool == "restore":
        request.update(action="restoreFile", turnId=args["turnId"])
    else:
        request.update(action="redo")
    return review.preview(s, request, mcp={"connection": connection, "log": log})


def call(s, q):
    tool, args, connection = q.get("tool"), q.get("args"), q.get("connection")
    client = clean(str(q.get("client") or "unknown")[:80], {})
    log = {}
    status = "error"
    s.db.commit()
    read = isinstance(tool, str) and tool in READ
    s.sql("BEGIN" if read else "BEGIN IMMEDIATE")
    try:
        require(isinstance(tool, str))
        check_args(s, tool, args)
        for key in ("path", "turnId", "stepId", "operation"):
            if key in args:
                log[key] = args[key]
        if "paths" in args:
            log["paths"] = json.dumps(args["paths"])
        if isinstance(args.get("reason"), str) and args["reason"] in REASONS:
            log["reason"] = args["reason"]
        if read:
            result = {"view": view, "search": search, "audit": audit}[tool](s, args)
        else:
            require(q.get("allowWrite") is True and isinstance(connection, str) and connection, "mcp.readOnly")
            result = write(s, tool, args, connection, log)
            if result.get("operation"):
                log["operation"] = result["operation"]
        if len(json.dumps(result).encode()) > 4 * 1024 * 1024:
            raise ValueError(tr("mcp.large"))
        status = "conflict" if result.get("conflicts") else "ok"
        return result
    except Exception as exc:
        s.db.rollback()
        s.sql("BEGIN IMMEDIATE")
        if isinstance(exc, PermissionError):
            status = "denied"
        if isinstance(exc, (PermissionError, ValueError)) and not isinstance(exc, json.JSONDecodeError):
            raise
        raise ValueError(tr("mcp.failure")) from exc
    finally:
        if read:
            s.db.commit()
        # 日志不保存检索词、原始结果和确认令牌。
        s.sql(
            """INSERT INTO mcp_audit(id,time,tool,client,status,path,reason,operation,turnId,stepId,paths,explanation)
               VALUES(?,?,?,?,?,?,?,?,?,?,?,?)""",
            (uid(), now(), tool if isinstance(tool, str) and tool in READ | WRITE else "unknown",
             client, status, *(log.get(k) for k in ("path","reason","operation","turnId","stepId","paths","explanation"))),
        )
        s.db.commit()
