"""Durable child operations within a turn, correlated by the host's call ID."""

import json
import os
from pathlib import Path

from .build_files import compiler_file
from .diff import describe, pairs, stats
from .messages import tr
from .step_content import MASK, REPLAY_TOOL, clean, payload
from .step_storage import pack, search, unpack
from .store import now, uid
from .tracking import add_evidence, attribution

KINDS = {"user", "assistant", "context", "tool", "subagent"}
FINAL = {"completed", "failed", "canceled", "interrupted", "unknown"}
COLUMNS = """s.id,s.turnId,s.key,s.parentKey,s.kind,s.name,s.status,s.started,s.ended,s.duration,
    s.before,s.after,s.count,s.additions,s.deletions,s.exitCode,s.summary,
    s.artifacts,s.redacted,s.truncated,t.turn,t.session,t.agent,t.backend,t.platform"""
SOURCE = " FROM steps s JOIN turns t ON t.id=s.turnId "


def filter_step(s, step):
    paths = json.loads(step["artifacts"])
    step["artifacts"] = [p for p in paths if not compiler_file(p)]
    if not step["count"] or not step["before"] or not step["after"]:
        return
    # 产物列表可能被截断或仅有事后补录的路径，按检查点核对实际改动。
    if len(paths) == len(step["artifacts"]):
        touched = s.sql("""SELECT path FROM versions WHERE
            seq > (SELECT seq FROM checkpoints WHERE id=?) AND
            seq <= (SELECT seq FROM checkpoints WHERE id=?)""", (step["before"], step["after"]))
        if not any(compiler_file(p) for (p,) in touched):
            return
    step.update(stats(describe(s, pairs(*s.between(step["before"], step["after"])))))


def encode(s, row):
    step = dict(row)
    step["redacted"] = bool(step["redacted"])
    step["truncated"] = bool(step["truncated"])
    filter_step(s, step)
    if (
        step["duration"] is None
        and step["started"] is not None
        and step["ended"] is not None
    ):
        step["duration"] = max(0, step["ended"] - step["started"])
    if "payload" in step:
        data = unpack(s, step.pop("payload"))
        for k in ("command", "args", "text", "result"):
            step[k] = data.get(k)
    return step


def detail(s, ident):
    return encode(
        s, s.one("SELECT " + COLUMNS + ",s.payload" + SOURCE + "WHERE s.id=?", ident)
    )


def listing(s, q):
    parts = []
    params = []
    for col in (
        "turnId",
        "platform",
        "backend",
        "agent",
        "session",
        "kind",
        "status",
        "turn",
    ):
        if q.get(col):
            parts.append(
                ("s." if col in ("turnId", "kind", "status") else "t.") + col + "=?"
            )
            params.append(q[col])
    if q.get("search"):
        parts.append(search(s, q["search"]))
        params.extend([q["search"], q["search"]])
    where = "WHERE " + " AND ".join(parts) if parts else ""
    count_source = (
        SOURCE
        if q.get("search")
        or any(q.get(k) for k in ("turn", "platform", "backend", "agent", "session"))
        else " FROM steps s "
    )
    count = s.sql("SELECT count(*)" + count_source + where, params).fetchone()[0]
    limit = min(1000, max(1, int(q.get("limit", 200))))
    offset = max(0, int(q.get("offset", 0)))
    rows = s.sql(
        "SELECT "
        + COLUMNS
        + ",substr(json_extract(s.payload,'$.command'),1,512) AS command"
        + SOURCE
        + where
        + " ORDER BY s.sortTime DESC,s.rowid DESC LIMIT ? OFFSET ?",
        (*params, limit, offset),
    )
    return {
        "steps": [encode(s, row) for row in rows],
        "total": count,
        "warnings": s.warnings,
        "turnOnly": s.turn_only,
    }


def stamp(value):
    return (
        int(value)
        if isinstance(value, (int, float)) and 0 <= value <= 8640000000000000
        else None
    )


def paths(s, items):
    unique = set()
    for item in items or []:
        if not isinstance(item, str) or not item or "\x00" in item:
            continue
        absolute = Path(os.path.abspath(s.cwd / item))
        if s.root not in absolute.parents:
            absolute = absolute.parent.resolve() / absolute.name
        if s.root not in absolute.parents:
            continue
        path = absolute.relative_to(s.root).as_posix()
        if s.allowed(path):
            unique.add(path)
    return sorted(unique)


def seal(s, step, tree, after):
    old = s.tree(step["before"])
    disk = pairs(old, tree)
    totals = stats(describe(s, disk))
    s.sql(
        """UPDATE steps SET after=?,count=?,additions=?,deletions=? WHERE id=?""",
        (
            after,
            totals["count"],
            totals["additions"],
            totals["deletions"],
            step["id"],
        ),
    )
    return set(disk)


def close_running(s, turn, status, tree, after):
    for row in s.sql(
        "SELECT * FROM steps WHERE turnId=? AND status='running'", (turn,)
    ).fetchall():
        state = status if status in ("canceled", "interrupted") else "unknown"
        if row["before"]:
            seal(s, row, tree, after)
        s.sql(
            "UPDATE steps SET status=?, ended=? WHERE id=?",
            (state, now() if state != "unknown" else None, row["id"]),
        )


def valid_key(raw):
    return isinstance(raw, str) and 0 < len(raw) <= 512 and "\0" not in raw


def record(s, q, *, return_row=True):
    turn = s.turn(q["turnId"])
    if s.turn_only or turn["turnOnly"]:
        if q.get("paths") and q.get("phase") in ("finish", "import"):
            add_evidence(s, turn, {"paths": q["paths"]})
        return {"turnOnly": True}
    phase = q.get("phase")
    kind = q.get("kind")
    key = q.get("key")
    if (
        not valid_key(key)
        or kind not in KINDS
        or phase not in ("point", "start", "finish", "import")
    ):
        raise ValueError(tr("step.invalid"))
    clock = now()
    started, ended = stamp(q.get("started")), stamp(q.get("ended"))
    parent = q.get("parentKey")
    if not valid_key(parent) or parent == key:
        parent = None
    # IDs identify native messages and calls; avoid re-opening completed calls
    # on reconnect or replacing a live baseline with a historical import.
    existing = s.sql(
        "SELECT * FROM steps WHERE turnId=? AND key=?", (turn["id"], key)
    ).fetchone()
    if existing and (
        phase == "start"
        or (phase == "finish" and existing["status"] not in ("running", "unknown"))
    ):
        return detail(s, existing["id"]) if return_row else None
    live = turn["status"] == "active"
    name = clean(str(q.get("name") or kind)[:256], {})
    if not s.config.get("captureStepContent", True):
        name = name.split(" ", 1)[0] if kind in ("tool", "subagent") else kind
    if not existing:
        ident = uid()
        if live and started is None and phase in ("start", "point"):
            started = clock
        s.sql(
            """INSERT INTO steps(id,turnId,key,parentKey,kind,name,status,started,sortTime)
                 VALUES(?,?,?,?,?,?,'unknown',?,?)""",
            (
                ident,
                turn["id"],
                key,
                parent,
                kind,
                name,
                started,
                started
                if started is not None
                else ended
                if ended is not None
                else (turn["ended"] or clock),
            ),
        )
    else:
        ident = existing["id"]
    step = s.one("SELECT * FROM steps WHERE id=?", ident)
    info, redacted, truncated = payload(s, step, q)
    capture = live and kind in ("tool", "subagent") and q.get("capture", True)
    own_tool = REPLAY_TOOL.search(name)
    if own_tool and own_tool[1].lower() != "apply":
        capture = False
    status = q.get("status") or ("completed" if phase == "point" else "unknown")
    if status not in FINAL:
        status = "unknown"
    before = step["before"]
    if phase == "start" and live:
        status = "running"
        if capture:
            before = s.save(s.scan(), "step-before", name, turn["id"], s.warnings)["id"]
    if phase == "import" and existing:
        if existing["status"] != "unknown":
            status = existing["status"]
        if existing["status"] == "running":
            ended = None
    if phase == "finish" and ended is None and live:
        ended = clock
    started = step["started"] if step["started"] is not None else started
    ended = step["ended"] if step["ended"] is not None else ended
    if started is not None and ended is not None and ended < started:
        ended = None
    code = q.get("exitCode")
    if (
        not isinstance(code, int)
        or isinstance(code, bool)
        or not -(2**31) <= code < 2**31
    ):
        code = step["exitCode"]
    if code and status not in ("interrupted", "canceled"):
        status = "failed"
    duration = stamp(q.get("duration"))
    if duration is not None:
        s.sql(
            "UPDATE steps SET duration=coalesce(duration,?) WHERE id=?",
            (duration, ident),
        )
    confirmed = paths(s, q.get("paths", [])) if phase in ("finish", "import") else []
    artifacts = set(json.loads(step["artifacts"]))
    artifacts.update(paths(s, q.get("artifacts", [])))
    artifacts.update(confirmed)
    if confirmed:
        s.db.executemany(
            "INSERT OR IGNORE INTO step_paths VALUES(?,?)",
            ((ident, p) for p in confirmed),
        )
        add_evidence(s, turn, {"paths": [str(s.root / p) for p in confirmed]})
    if live and phase == "finish" and before and not step["after"]:
        tree = s.scan()
        after = s.save(tree, "step-after", step["name"], turn["id"], s.warnings)
        changed = seal(s, step, tree, after["id"])
        artifacts.update(changed)
        s.db.executemany(
            "INSERT OR REPLACE INTO witnesses VALUES(?,?,?)",
            ((turn["id"], p, json.dumps(tree.get(p))) for p in confirmed),
        )
    if not s.config.get("captureStepContent", True):
        name = (
            kind if kind not in ("tool", "subagent") else step["name"].split(" ", 1)[0]
        )
    elif existing and existing["name"] != kind:
        name = existing["name"]
    summary = next(
        (
            v
            for v in (info.get("command"), info.get("text"), info.get("result"))
            if isinstance(v, str) and v.strip()
        ),
        "",
    )
    summary = " ".join(summary[:600].split())[:200]
    truncated |= len(artifacts) > 200
    s.sql(
        """UPDATE steps SET parentKey=coalesce(parentKey,?),name=?,status=?,started=?,ended=?,
             before=?,exitCode=?,summary=?,payload=?,artifacts=?,redacted=?,truncated=? WHERE id=?""",
        (
            parent,
            name,
            status,
            started,
            ended,
            before,
            code,
            summary,
            pack(s, info),
            json.dumps(sorted(artifacts)[:200], ensure_ascii=False),
            redacted,
            truncated,
            ident,
        ),
    )
    merge_enrichment(s, turn["before"], key, ident)
    if return_row:
        return detail(s, ident)


def batch(s, q):
    rows = q.get("steps", [])
    if s.turn_only or s.turn(q["turnId"])["turnOnly"]:
        for row in rows:
            if row.get("phase") == "import" and row.get("paths"):
                add_evidence(s, s.turn(q["turnId"]), {"paths": row["paths"]})
        return {"count": 0, "turnOnly": True}
    for row in rows:
        if row.get("phase") not in ("point", "import"):
            raise ValueError(tr("step.invalid"))
        record(s, {**row, "turnId": q["turnId"]}, return_row=False)
    return {"count": len(rows)}


def step_changes(s, ident):
    step = s.one("SELECT id,turnId,before,after FROM steps WHERE id=?", ident)
    if not step["before"] or not step["after"]:
        raise ValueError(tr("step.noSnapshot"))
    for cp in (step["before"], step["after"]):
        s.warnings.extend(json.loads(s.checkpoint(cp)["warnings"]))
    before, after = s.between(step["before"], step["after"])
    delta = pairs(before, after)
    # Step ownership uses this call's evidence, not a later edit from the
    # enclosing turn. Intersecting windows without a direct claim are uncertain.
    owners = {}
    other = False
    rows = s.sql(
        """SELECT x.id,p.path FROM steps x
        JOIN checkpoints first ON first.id=x.before LEFT JOIN checkpoints last ON last.id=x.after
        LEFT JOIN step_paths p ON p.stepId=x.id
        WHERE first.seq < (SELECT seq FROM checkpoints WHERE id=?)
        AND ((last.seq IS NULL AND x.status='running') OR last.seq > (SELECT seq FROM checkpoints WHERE id=?))""",
        (step["after"], step["before"]),
    )
    for call, path in rows:
        if call != ident:
            other = True
        if path:
            owners.setdefault(path, set()).add(call)
    turn = s.turn(step["turnId"])
    external = attribution(
        s,
        {**turn, "before": step["before"], "after": step["after"]},
        delta,
        check_witness=False,
    )
    for path in delta:
        claims = owners.get(path, set())
        origin = external[path]
        if origin == "conflict" or len(claims) > 1:
            external[path] = "conflict"
        elif origin in ("user", "other", "external"):
            continue
        elif claims and ident not in claims:
            external[path] = "other"
        elif not claims:
            external[path] = "conflict" if other else "unknown"
        else:
            external[path] = "agent"
    return delta, external


def from_hook(s, turn_id, step):
    """Some CLI hooks omit call IDs. Only pair a single unambiguous open tool."""
    if not step.get("key"):
        if step["phase"] == "finish":
            candidates = s.sql(
                """SELECT key FROM steps WHERE turnId=? AND name=? AND status='running'
                              AND key LIKE 'anon:%' LIMIT 2""",
                (turn_id, step["name"]),
            ).fetchall()
            if len(candidates) == 1:
                step["key"] = candidates[0][0]
        if not step.get("key"):
            step["key"] = "anon:" + uid()
    record(s, {**step, "turnId": turn_id}, return_row=False)


def merge_enrichment(s, baseline, key, ident):
    raw = s.sql(
        "SELECT * FROM step_enrichment WHERE baseline=? AND key=?", (baseline, key)
    ).fetchone()
    if not raw:
        return
    step = s.one("SELECT * FROM steps WHERE id=?", ident)
    if step["kind"] not in ("tool", "subagent"):
        return
    data = unpack(s, step["payload"])
    extra = unpack(s, raw["payload"])
    private = any(d.get(k) == MASK for d in (data, extra) for k in ("args", "command"))
    data.update(extra)
    if private:
        data = {k: MASK for k in data}
    # If either representation names a protected path, the other one must
    # not be allowed to bring back a protected output during enrichment.
    info, redacted, truncated = payload(s, step, {"phase": "finish", **data})
    summary = info.get("command") or (step["summary"] if info else "")
    if redacted and info.get("args") == "[REDACTED]":
        summary = "[REDACTED]"
    s.sql(
        """UPDATE steps SET payload=?,summary=?,exitCode=coalesce(?,exitCode),
        redacted=?,truncated=? WHERE id=?""",
        (
            pack(s, info),
            summary[:200],
            raw["exitCode"],
            redacted or raw["redacted"],
            truncated or raw["truncated"],
            ident,
        ),
    )
    if step["status"] != "running":
        s.sql("DELETE FROM step_enrichment WHERE baseline=? AND key=?", (baseline, key))


def enrich(s, q):
    """Join native ACP data only to a matching host call within the dispatch ticket."""
    binding = (q["baseline"], q["platform"], q["backend"], q["agent"])
    if s.turn_only:
        return {"count": 0}
    turn = s.sql(
        "SELECT id FROM turns WHERE before=? AND platform=? AND backend=? AND agent=?",
        binding,
    ).fetchone()
    if (
        not turn
        and not s.sql(
            "SELECT 1 FROM prepared WHERE checkpoint=? AND platform=? AND backend=? AND agent=?",
            binding,
        ).fetchone()
    ):
        return {"count": 0}
    if turn and s.turn(turn[0])["turnOnly"]:
        return {"count": 0}
    count = 0
    for raw in q["steps"]:
        key = raw.get("key")
        if not valid_key(key):
            continue
        info, redacted, truncated = payload(
            s,
            {"payload": "{}", "truncated": False, "redacted": False},
            {
                "phase": "finish",
                "name": raw.get("name"),
                **{field: raw.get(field) for field in ("args", "command", "result")},
            },
        )
        code = raw.get("exitCode")
        if type(code) != int or not -(2**31) <= code < 2**31:
            code = None
        s.sql(
            "INSERT OR REPLACE INTO step_enrichment VALUES(?,?,?,?,?,?)",
            (binding[0], key, pack(s, info), code, redacted, truncated),
        )
        if turn:
            step = s.sql(
                "SELECT id FROM steps WHERE turnId=? AND key=?", (turn[0], key)
            ).fetchone()
            if step:
                merge_enrichment(s, binding[0], key, step[0])
        count += 1
    return {"count": count}
