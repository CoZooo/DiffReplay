"""仅搜索历史记录，不读取当前工作区的文件。"""

import json
import re
import sqlite3
from datetime import date, datetime, timedelta, timezone
from functools import lru_cache

from . import step_storage
from .messages import tr
from .step_content import PRIVATE_FILE
from .steps import FINAL, KINDS, filter_step

_PAGE = {"op", "lang", "expectedRoot", "limit", "offset"}
_PARTIAL = {"search", "file", "command", "result", "agent", "session"}
_FIELDS = _PARTIAL | {"backend", "platform", "turnId", "kind", "status"}
_EPOCH = datetime(1970, 1, 1, tzinfo=timezone(timedelta(0)))


def _page(q, allowed):
    if not isinstance(q, dict) or q.keys() - allowed:
        raise ValueError(tr("search.filter"))
    limit, offset = q.get("limit", 50), q.get("offset", 0)
    if (
        type(limit) is not int
        or not 1 <= limit <= 100
        or type(offset) is not int
        or not 0 <= offset <= 2**31 - 1
    ):
        raise ValueError(tr("search.filter"))
    return limit, offset


def _time(value, end):
    if type(value) is int and 0 <= value <= 8640000000000000:
        return value
    if isinstance(value, str):
        try:
            if re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", value):
                days = (date.fromisoformat(value) - _EPOCH.date()).days
                return days * 86400000 + (86399999 if end else 0)
            if re.fullmatch(
                r"[0-9]{4}-[0-9]{2}-[0-9]{2}[Tt ][0-9]{2}:[0-9]{2}"
                r"(?::[0-9]{2}(?:\.[0-9]{1,6})?)?(?:Z|[+-][0-9]{2}:?[0-5][0-9])",
                value,
            ):
                if value.endswith("Z"):
                    value = value[:-1] + "+00:00"
                delta = datetime.fromisoformat(value) - _EPOCH
                return delta // timedelta(milliseconds=1)
        except (OverflowError, ValueError):
            pass
    raise ValueError(tr("search.date"))


def _visible(s, path):
    try:
        return s.allowed(path)
    except ValueError:
        return False


def _safe_text(s, text):
    # 保存摘要以后，用户仍可能修改排除规则。
    if PRIVATE_FILE.search(text):
        return False
    for token in re.findall(r"""[^\s'",;=()\[\]]+""", text):
        relative = token.removeprefix(str(s.root) + "/").removeprefix("./")
        if "/" not in relative and "." not in relative and not s.exclude:
            continue
        if relative and relative not in (".", "..") and not _visible(s, relative):
            return False
    return True


def audit(s, q):
    limit, offset = _page(q, _PAGE)
    total = s.sql("SELECT count(*) FROM mcp_audit").fetchone()[0]
    rows = s.sql(
        "SELECT * FROM mcp_audit ORDER BY time DESC,rowid DESC LIMIT ? OFFSET ?",
        (limit, offset),
    )
    items = []
    for row in rows:
        item = {k: v for k, v in dict(row).items() if v is not None}
        if "path" in item and not _visible(s, item["path"]):
            del item["path"]
        if "paths" in item:
            try:
                paths = json.loads(item.pop("paths"))
            except (TypeError, ValueError):
                paths = None
            if isinstance(paths, list):
                item["paths"] = [path for path in paths if _visible(s, path)]
        if item.get("explanation") and not _safe_text(s, item["explanation"]):
            del item["explanation"]
        items.append(item)
    return {"items": items, "total": total, "limit": limit, "offset": offset}


def _matches(value, term):
    if isinstance(value, dict):
        return any(term in k.casefold() or _matches(v, term) for k, v in value.items())
    if isinstance(value, list):
        return any(_matches(v, term) for v in value)
    return term in str(value).casefold()


def _payload_matcher(s):
    # 同一份输出可能被多个步骤引用，只缓存是否匹配。
    @lru_cache(maxsize=4096)
    def referenced(oid, term):
        return _matches(json.loads(step_storage._body(s, oid)), term)

    def match(raw, field, term):
        payload = json.loads(raw)
        refs = payload.get("_refs", {})
        for key in (field,) if field else ("command", "args", "text", "result"):
            if key in refs:
                if referenced(refs[key], term):
                    return True
            elif key in payload and _matches(payload[key], term):
                return True
        return False

    return match


def _path_match(step, field):
    if step:
        return f"""(EXISTS (SELECT 1 FROM step_paths WHERE stepId=s.id AND has_path(path,:{field}))
            OR EXISTS (SELECT 1 FROM json_each(s.artifacts) WHERE has_path(value,:{field})))"""
    return f"EXISTS (SELECT 1 FROM changes WHERE turnId=t.id AND has_path(path,:{field}))"


def _select(step, args):
    row = "s" if step else "t"
    stamp = "s.sortTime" if step else "t.started"
    filters = []
    for field in ("agent", "session"):
        if field in args:
            filters.append(f"has_text(t.{field},:{field})")
    for field in ("backend", "platform"):
        if field in args:
            filters.append(f"t.{field}=:{field}")
    if "turnId" in args:
        filters.append("t.id=:turnId")
    if "status" in args:
        filters.append(f"{row}.status=:status")
    if "kind" in args and step:
        filters.append("s.kind=:kind")
    if "since" in args:
        filters.append(f"{stamp}>=:since")
    if "until" in args:
        filters.append(f"{stamp}<=:until")
    if "file" in args:
        filters.append(_path_match(step, "file"))
    if "search" in args:
        fields = ["t.agent", "t.session", "t.backend", "t.platform", "t.turn", "t.id"]
        if step:
            fields.extend(["s.id", "s.name", "s.kind"])
        terms = [f"has_text({field},:search)" for field in fields]
        terms.append(_path_match(step, "search"))
        if step:
            terms.append("has_payload(s.payload,'',:search)")
        filters.append("(" + " OR ".join(terms) + ")")
    for field in ("command", "result"):
        if field in args:
            filters.append(f"has_payload(s.payload,'{field}',:{field})")
    where = " WHERE " + " AND ".join(filters) if filters else ""
    source = "steps s JOIN turns t ON t.id=s.turnId" if step else "turns t"
    labels = (
        "'step' AS type,s.kind,s.name,s.summary,s.artifacts,s.before,s.after"
        if step
        else "'turn' AS type,NULL AS kind,NULL AS name,NULL AS summary,"
        "NULL AS artifacts,NULL AS before,NULL AS after"
    )
    return f"""SELECT {row}.id,t.id AS turnId,t.turn,t.platform,t.backend,t.agent,t.session,
               {row}.status,{row}.started,{row}.ended,{row}.count,{row}.additions,{row}.deletions,
               {labels},{stamp} AS sortTime,{row}.rowid AS seq FROM {source}{where}"""


def _filters(q):
    args = {}
    for field in q.keys() & _FIELDS:
        value = q[field]
        if not isinstance(value, str) or not value.strip() or "\x00" in value or len(value) > 4096:
            raise ValueError(tr("search.filter"))
        args[field] = value.casefold() if field in _PARTIAL else value
    if (
        ("turnId" in args and not re.fullmatch(r"[0-9a-f]{32}", args["turnId"]))
        or ("kind" in args and args["kind"] not in KINDS | {"turn"})
        or ("status" in args and args["status"] not in FINAL | {"running", "active"})
    ):
        raise ValueError(tr("search.filter"))
    for key in ("since", "until"):
        if key in q:
            args[key] = _time(q[key], key == "until")
    if "since" in args and "until" in args and args["since"] > args["until"]:
        raise ValueError(tr("search.range"))
    return args


def _item(s, row):
    item = dict(row)
    del item["sortTime"], item["seq"]
    if item["type"] == "step":
        filter_step(s, item)
        paths = s.sql(
            "SELECT path FROM step_paths WHERE stepId=? UNION "
            "SELECT value FROM steps s,json_each(s.artifacts) WHERE s.id=?",
            (item["id"], item["id"]),
        )
    else:
        paths = s.sql("SELECT path FROM changes WHERE turnId=?", (item["id"],)).fetchall()
        s.visible_turn(item, paths)
        for field in ("kind", "name", "summary"):
            del item[field]
    for field in ("artifacts", "before", "after"):
        del item[field]
    item["paths"] = []
    for (path,) in paths:
        if _visible(s, path):
            item["paths"].append(path)
        elif item.get("summary") and path in item["summary"]:
            item.pop("summary")
    if item.get("summary") and not _safe_text(s, item["summary"]):
        item.pop("summary")
    return item


def search(s, q):
    limit, offset = _page(q, _PAGE | _FIELDS | {"since", "until"})
    args = _filters(q)
    s.db.create_function("has_text", 2, lambda value, term: term in value.casefold())
    s.db.create_function(
        "has_path", 2, lambda path, term: _visible(s, path) and term in path.casefold()
    )
    s.db.create_function("has_payload", 3, _payload_matcher(s))
    queries = []
    if args.get("kind", "turn") == "turn" and not {"command", "result"}.intersection(args):
        queries.append(_select(False, args))
    if args.get("kind") != "turn":
        queries.append(_select(True, args))
    if not queries:
        return {"items": [], "total": 0, "limit": limit, "offset": offset}
    sql = " UNION ALL ".join(queries)
    try:
        total = s.sql(f"SELECT count(*) FROM ({sql})", args).fetchone()[0]
        rows = s.sql(
            sql + " ORDER BY sortTime DESC,type,seq DESC LIMIT :limit OFFSET :offset",
            {**args, "limit": limit, "offset": offset},
        )
        items = [_item(s, row) for row in rows]
    except sqlite3.OperationalError as exc:
        if "user-defined function raised exception" in str(exc):
            raise ValueError(tr("step.damaged")) from exc
        raise
    return {"items": items, "total": total, "limit": limit, "offset": offset}
