"""Turn identity, evidence and history projections."""

import json
import os
from pathlib import Path

from .diff import describe, equal, pairs, stats
from .merge import Conflict, replay
from .messages import notice, tr
from .store import digest, now, uid, unpack


def prepare(s, q):
    if q.get("unlessActive"):
        active = s.sql(
            "SELECT before,id FROM turns WHERE platform=? AND backend=? AND agent=? AND status='active'",
            (q["platform"], q["backend"], q["agent"]),
        ).fetchall()
        if active:
            return (
                {"baseline": active[0][0], "turnOnly": s.turn(active[0]["id"])["turnOnly"]}
                if q.get("ticket") and len(active) == 1
                else None
            )
    kind = "dispatch" if q.get("kind") == "dispatch" else "opening"
    tree = s.scan()
    if kind == "opening":
        s.warnings.append(notice("turn.firstPrompt"))
    cp = s.save(tree, kind, q["agent"], warnings=s.warnings)
    s.sql(
        "INSERT OR REPLACE INTO prepared VALUES(?,?,?,?,?)",
        (q["platform"], q["backend"], q["agent"], cp["id"], kind),
    )
    return {"baseline": cp["id"], "turnOnly": s.turn_only} if q.get("ticket") else cp


def begin(s, q, tree=None):
    key = (q["platform"], q.get("backend") or "unknown", q["agent"], q["session"], q["turn"])
    if not all(isinstance(v, str) and v for v in key):
        raise ValueError(tr("turn.missingId"))
    existing = s.sql(
        "SELECT * FROM turns WHERE (platform,backend,agent,session,turn)=(?,?,?,?,?)", key
    ).fetchone()
    if existing:
        return s.turn(existing["id"])
    ident = uid()
    before = None
    if q.get("prepared"):
        cp = s.sql(
            """SELECT c.*,p.kind AS origin FROM prepared p JOIN checkpoints c ON c.id=p.checkpoint
                    WHERE (p.platform,p.backend,p.agent)=(?,?,?)""",
            key[:3],
        ).fetchone()
        s.sql("DELETE FROM prepared WHERE (platform,backend,agent)=(?,?,?)", key[:3])
        if cp and 0 <= now() - cp["time"] <= (30000 if cp["origin"] == "dispatch" else 5000):
            before = dict(cp)
            tree = s.tree(before["id"])
    if tree is None:
        tree = s.scan()
    if q.get("interruptPrevious"):
        overlapping = s.sql(
            "SELECT id FROM turns WHERE platform=? AND agent=? AND status='active'",
            (q["platform"], q["agent"]),
        ).fetchall()
        for row in overlapping:
            finish(s, {"op": "end", "id": row["id"], "status": "interrupted"}, tree)
    if not s.sql(
        "SELECT 1 FROM turns WHERE platform=? AND backend=? AND session=?", (key[0], key[1], key[3])
    ).fetchone():
        s.save(tree, "session", q["session"], ident, s.warnings)
    if before:
        s.sql(
            "UPDATE checkpoints SET kind='before',label=?,turnId=? WHERE id=?",
            (q["turn"], ident, before["id"]),
        )
    else:
        before = s.save(tree, "before", q["turn"], ident, s.warnings)
    s.sql(
        "INSERT INTO turns VALUES(?,?,?,?,?,?,?,'active',?,NULL,?,NULL,0,0,0)",
        (
            ident,
            *key[:3],
            q.get("parent"),
            *key[3:],
            now(),
            before["id"],
        ),
    )
    s.sql("INSERT INTO capture_policy VALUES(?,?,?)", (ident, s.epoch, s.turn_only))
    return s.turn(ident)


def add_evidence(s, t, q):
    source = q.get("source", "agent")
    if source not in ("agent", "user", "external"):
        raise ValueError(tr("turn.invalidSource"))
    witnessed = []
    for path in q.get("paths", []):
        absolute = Path(os.path.abspath(s.cwd / path))
        if s.root not in absolute.parents:
            absolute = absolute.parent.resolve() / absolute.name
        if absolute == s.root or s.root not in absolute.parents:
            continue
        path = absolute.relative_to(s.root).as_posix()
        if s.allowed(path):
            s.sql("INSERT OR IGNORE INTO evidence VALUES(?,?,?)", (t["id"], path, source))
            witnessed.append(path)
    if q.get("sample") and not t["turnOnly"] and not s.turn_only:
        tree = s.scan()
        s.save(tree, "sample", source, t["id"], s.warnings)
        s.db.executemany(
            "INSERT OR REPLACE INTO witnesses VALUES(?,?,?)",
            ((t["id"], p, json.dumps(tree.get(p))) for p in witnessed),
        )


def finish(s, q, tree=None):
    t = s.turn(q["id"])
    if t["status"] != "active":
        # Some hosts only expose the tool timeline after completion. Metadata
        # can arrive late, but never re-read the workspace for a sealed turn.
        if q["op"] == "evidence" and not q.get("sample"):
            add_evidence(s, t, q)
        return t
    add_evidence(s, t, q)
    if q["op"] == "evidence":
        return t
    status = q["status"]
    if status not in ("completed", "failed", "canceled", "interrupted"):
        raise ValueError(tr("turn.invalidStatus"))
    if tree is None:
        tree = s.scan()
    after = s.save(tree, "after", q.get("turn") or t["turn"], t["id"], s.warnings)
    from .steps import close_running

    close_running(s, t["id"], status, tree, after["id"])
    previous = s.tree(t["before"])
    delta = pairs(previous, tree)
    staged = index_delta(previous, tree)
    s.db.executemany(
        "INSERT INTO changes VALUES(?,?,?,?)",
        ((t["id"], p, json.dumps(a), json.dumps(b)) for p, (a, b) in delta.items()),
    )
    s.db.executemany(
        "INSERT INTO index_changes VALUES(?,?,?,?)",
        ((t["id"], p, json.dumps(a), json.dumps(b)) for p, (a, b) in staged.items()),
    )
    stage_files = describe(s, staged, layer="staged")
    s.sql("INSERT INTO staged_stats VALUES(?,?)", (t["id"], len(stage_files)))
    info = stats(describe(s, delta) + stage_files)
    if q.get("session") and q["session"] != t["session"]:
        s.sql(
            "UPDATE checkpoints SET label=? WHERE kind='session' AND turnId=?",
            (q["session"], t["id"]),
        )
    s.sql(
        """UPDATE turns SET status=?,ended=?,after=?,session=?,turn=?,backend=?,agent=?,count=?,additions=?,deletions=?
             WHERE id=?""",
        (
            status,
            now(),
            after["id"],
            q.get("session") or t["session"],
            q.get("turn") or t["turn"],
            q.get("backend") or t["backend"],
            q.get("agent") or t["agent"],
            *info.values(),
            t["id"],
        ),
    )
    return s.turn(t["id"])


def _hook_receipt(q):
    if q.get("invocation"):
        index, steps = q["invocation"]
        return f"model:{index}:{steps}"
    if q.get("callId"):
        return q["event"] + ":" + q["callId"]
    return None


def event(s, q):
    """Arbitrate duplicate hook deliveries inside the store's write transaction.

    A hook command is a short-lived process. A process-local flag or a check
    before BEGIN IMMEDIATE cannot prevent two installs opening the same turn.
    Keep the first collector for anonymous events; durable IDs let us accept
    the earliest copy of each identifiable call regardless of arrival order.
    """
    recorder = q.get("recorder")
    if not recorder:
        return _transition(s, q)
    identity = tuple(q[k] for k in ("platform", "backend", "agent", "session"))
    if not all(isinstance(v, str) and v for v in (*identity, recorder)):
        raise ValueError(tr("event.invalidId"))
    key = q.get("turn")
    phase = q["event"]
    receipt = _hook_receipt(q)
    scope = digest(json.dumps(identity).encode())
    active = s.sql(
        """SELECT t.id,t.turn,h.recorder,h.anonymous FROM turns t
           JOIN hook_owner h ON h.turnId=t.id
           WHERE (t.platform,t.backend,t.agent,t.session)=(?,?,?,?) AND t.status='active'
           ORDER BY t.rowid DESC LIMIT 1""",
        identity,
    ).fetchone()
    if key:
        exact = s.sql(
            "SELECT id,status FROM turns WHERE (platform,backend,agent,session,turn)=(?,?,?,?,?)",
            (*identity, key),
        ).fetchone()
        if exact and exact["status"] != "active":
            return s.turn(exact["id"])
        if not exact and active and active["anonymous"]:
            # Some clients first supply the turn ID with the first tool.
            # Promote the pending turn without losing its pre-prompt baseline.
            s.sql("UPDATE turns SET turn=? WHERE id=?", (key, active["id"]))
            s.sql("UPDATE hook_owner SET anonymous=0 WHERE turnId=?", (active["id"],))
            s.sql(
                "UPDATE checkpoints SET label=? WHERE turnId=? AND kind='before'",
                (key, active["id"]),
            )
    if receipt:
        # A model invocation is unique in its trajectory, not a new turn.
        # Call IDs may repeat in later explicit turns, so prefer turn scope.
        if key:
            previous = s.sql(
                """SELECT r.turnId FROM hook_receipts r JOIN turns t ON t.id=r.turnId
                   WHERE r.scope=? AND r.receipt=? AND t.turn=?""",
                (scope, receipt, key),
            ).fetchone()
        else:
            previous = s.sql(
                "SELECT turnId FROM hook_receipts WHERE scope=? AND receipt=? LIMIT 1",
                (scope, receipt),
            ).fetchone()
        if previous:
            return s.turn(previous[0])
    # Remember which *installations* saw the boundary, not its text. If the
    # original collector disappears, a second unkeyed prompt from a surviving
    # collector can still start a fresh turn. Its delayed first prompt cannot.
    boundary = "prompt:" + recorder if phase == "begin" and not key else None
    if active and (not key or key == active["turn"]):
        if q.get("invocation") and q["invocation"][0] == 0:
            # If the first collector crashed before Stop, a *new* first
            # invocation must not be absorbed by an unfinished turn forever.
            if s.sql(
                "SELECT 1 FROM hook_receipts WHERE turnId=? AND receipt LIKE 'model:0:%'",
                (active["id"],),
            ).fetchone():
                q = {**q, "event": "begin"}
        elif boundary:
            first_seen = s.sql(
                "INSERT OR IGNORE INTO hook_receipts VALUES(?,?,?)",
                (active["id"], scope, boundary),
            ).rowcount
            if first_seen:
                return s.turn(active["id"])
        elif not receipt and active["recorder"] != recorder and not (phase == "end" and key):
            # Explicitly keyed stops are safe from either collector. Otherwise
            # only the first collector may supply an anonymous boundary, so a
            # late Stop from the other cannot close a newer turn.
            return s.turn(active["id"])
    turn = _transition(s, q)
    if turn is not None:
        s.sql(
            "INSERT OR IGNORE INTO hook_owner VALUES(?,?,?)",
            (turn["id"], recorder, not key),
        )
        if receipt or boundary:
            s.sql(
                "INSERT OR IGNORE INTO hook_receipts VALUES(?,?,?)",
                (turn["id"], scope, receipt or boundary),
            )
    return turn


def _transition(s, q):
    """Atomic lookup and transition for command hooks (one process per event).

    A late Stop with a known turn key must not close a newer invocation.
    Wrappers which have no stable turn key supply just the native session.
    """
    phase = q["event"]

    def with_step(turn):
        if q.get("step") and turn["status"] == "active":
            from .steps import from_hook

            from_hook(s, turn["id"], q["step"])
        return turn

    if phase == "prepare":
        return prepare(s, {**q, "kind": "dispatch"})
    identity = tuple(q[k] for k in ("platform", "backend", "agent", "session"))
    if not all(isinstance(v, str) and v for v in identity):
        raise ValueError(tr("event.invalidId"))
    key = q.get("turn")
    matching = s.sql(
        """SELECT id,turn,status FROM turns WHERE (platform,backend,agent,session)=(?,?,?,?)
           AND status='active' ORDER BY rowid DESC LIMIT 2""",
        identity,
    ).fetchall()
    if key:
        exact = s.sql(
            """SELECT id,status FROM turns WHERE (platform,backend,agent,session,turn)=(?,?,?,?,?)""",
            (*identity, key),
        ).fetchone()
        if exact and phase == "step" and q.get("step", {}).get("phase") == "import":
            from .steps import from_hook

            from_hook(s, exact["id"], q["step"])
            return s.turn(exact["id"])
        if exact and (phase == "begin" or exact["status"] != "active"):
            return with_step(s.turn(exact["id"]))
        if not exact and phase not in ("begin", "ensure"):
            return None
        if exact:
            matching = [exact]
    if phase == "begin" or (phase == "ensure" and not matching):
        tree = s.scan()
        for row in matching:
            finish(s, {"op": "end", "status": "interrupted", "id": row["id"]}, tree)
        return with_step(begin(s, {**q, "turn": key or "hook-" + uid()}, tree))
    if len(matching) != 1:
        return None
    ident = matching[0]["id"]
    if q.get("step"):
        turn = with_step(s.turn(ident))
        if phase in ("ensure", "sample", "step"):
            return turn
    if phase == "ensure":
        return s.turn(ident)
    if phase == "end":
        return finish(s, {"op": "end", "id": ident, "status": q["status"]})
    if phase == "sample":
        return finish(
            s,
            {
                "op": "evidence",
                "id": ident,
                "paths": q.get("paths", []),
                "sample": q.get("sample", True),
                "source": "agent",
            },
        )
    raise ValueError(tr("event.invalidPhase"))


def index_delta(before, after):
    if before.index is None or after.index is None:
        return {}
    return {
        p: ab
        for p, ab in pairs(before.index, after.index).items()
        if p not in before.blocked
        and p not in after.blocked
        and not before.omitted(p)
        and not after.omitted(p)
    }


def attribution(s, t, delta, staged=False, *, check_witness=True):
    # Checkpoint sequence (not clocks) orders overlapping agents across processes.
    records = s.sql(
        """SELECT t.id,e.path,e.source FROM turns t
        JOIN checkpoints first ON first.id=t.before LEFT JOIN checkpoints last ON last.id=t.after
        LEFT JOIN evidence e ON e.turnId=t.id
        WHERE first.seq<coalesce((SELECT seq FROM checkpoints WHERE id=?),9223372036854775807)
        AND (last.seq IS NULL OR last.seq>(SELECT seq FROM checkpoints WHERE id=?))""",
        (t["after"], t["before"]),
    )
    sources, others = {}, set()
    for owner, path, source in records:
        if owner != t["id"]:
            others.add(owner)
        if path:
            sources.setdefault(path, set()).add((owner, source))
    result = {}
    for path in delta:
        evidence = sources.get(path, set())
        if len(evidence) > 1:
            result[path] = "conflict"
        elif evidence:
            who, kind = next(iter(evidence))
            result[path] = "other" if who != t["id"] and kind == "agent" else kind
        else:
            result[path] = "conflict" if others else "unknown"
    # A tool's path cannot vouch for a different final version.
    for p, entry in s.sql("SELECT path,entry FROM witnesses WHERE turnId=?", (t["id"],)):
        if check_witness and p in delta and not equal(delta[p][1], unpack(json.loads(entry))):
            result[p] = "conflict"
    # A file edit is not, by itself, evidence that the same actor staged it.
    if staged:
        for p, source in result.items():
            if source == "agent":
                result[p] = "conflict" if others else "unknown"
    return result


def observe(s, t, staged=False):
    for cp in (t["before"], t["after"]):
        if cp:
            s.warnings.extend(json.loads(s.checkpoint(cp)["warnings"]))
    if t["after"]:
        table = "index_changes" if staged else "changes"
        delta = {
            p: (unpack(json.loads(a)), unpack(json.loads(b)))
            for p, a, b in s.sql(
                f"SELECT path,a,b FROM {table} WHERE turnId=? ORDER BY path", (t["id"],)
            )
        }
    else:
        if not hasattr(s, "live_tree"):
            s.live_tree = s.scan()
        delta = (index_delta if staged else pairs)(s.tree(t["before"]), s.live_tree)
        s.warnings.append(notice("turn.live"))
    return delta, attribution(s, t, delta, staged)


def selected(s, target, staged=False):
    if "stepId" in target:
        from .steps import step_changes

        return step_changes(s, target["stepId"], staged)
    if "turnId" in target:
        return observe(s, s.turn(target["turnId"]), staged)
    if "from" in target:
        for cp in (target["from"], target["to"]):
            s.warnings.extend(json.loads(s.checkpoint(cp)["warnings"]))
        return (index_delta if staged else pairs)(*s.between(target["from"], target["to"], staged)), {}
    if not (target.get("agent") or target.get("session")):
        raise ValueError(tr("review.chooseRange"))
    filters = {k: target[k] for k in ("platform", "backend", "agent", "session") if target.get(k)}
    rows = [
        dict(r)
        for r in s.sql(
            "SELECT * FROM turns WHERE "
            + " AND ".join(k + "=?" for k in filters)
            + " ORDER BY rowid",
            tuple(filters.values()),
        )
    ]
    if target.get("until"):
        ids = [t["id"] for t in rows]
        if target["until"] not in ids:
            raise ValueError(tr("turn.outsideHistory"))
        rows = rows[: ids.index(target["until"]) + 1]
    projected, sources = {}, {}
    for t in rows:
        delta, origin = observe(s, t, staged)
        for p, (a, b) in delta.items():
            source = origin[p]
            if source in ("user", "external", "other"):
                continue
            start, previous = projected.get(p, (a, a))
            try:
                # Replay only this window's change, not edits in the gap between turns.
                result = replay(s, a, previous, b)
            except Conflict as exc:
                s.warnings.append(
                    notice("turn.unresolved", path=p, turn=t["turn"], reason=str(exc))
                )
                source = "conflict"
                result = previous
            if "conflict" in (source, sources.get(p)):
                source = "conflict"
            elif sources.get(p) == "unknown":
                source = "unknown"
            sources[p] = source
            projected[p] = (start, result)
    return {p: ab for p, ab in projected.items() if not equal(*ab)}, sources
