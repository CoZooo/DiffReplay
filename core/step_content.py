"""Keep only bounded, displayable step fields. Never store a raw event envelope."""

import math
import re
from pathlib import Path

from .step_storage import unpack

MAX_FIELD = 64 * 1024
MASK = "[REDACTED]"
REPLAY_TOOL = re.compile(
    r"(?:^|[^a-z0-9])diffreplay_(search|view|audit|undo|restore|redo|apply)\b", re.IGNORECASE
)
PRIVATE = re.compile(
    r"(?i)(password|passwd|authorization|cookie|secret|api[_-]?key|access[_-]?key|"
    r"private[_-]?key|credential|token|^env(?:ironment)?$|^headers$|signature|"
    r"^system(?:[_-]?(?:prompt|instructions))?$|^reasoning|^thinking|^chainOfThought|^analysis$|^developer$)"
)
BLOCKS = re.compile(
    r"<(system(?:[-_](?:reminder|prompt|instructions))?|developer(?:[-_]message)?|analysis|think(?:ing)?|reasoning)\b[^>]*>.*?(?:</\1\s*>|\Z)",
    re.IGNORECASE | re.DOTALL,
)
INLINE = re.compile(
    r"""(?ix)
    ( (?:bearer|basic)\s+ |
        (?:password|passwd|secret|token|authorization|api[_-]?key|credential|cookie)
        ["']?\s*(?:[:=]\s*|\s+) )
    (?: " [^"\n]* " | ' [^'\n]* ' | [^\s,;]+ )
    """
)
KEYS = re.compile(
    r"(?i)-----BEGIN [^-]*PRIVATE KEY-----.*?(?:-----END [^-]*PRIVATE KEY-----|\Z)"
    r"|(?:sk-|ghp_|github_pat_|xox[baprs]-|AKIA)[a-z0-9_\-]{12,}"
    r"|(?<=://)[^/\s:@]+:[^/\s@]+(?=@)",
    re.DOTALL,
)
PRIVATE_FILE = re.compile(
    r"(?i)(?:^|[/\s='\"\\])(?:\.env(?:\.[\w.-]+)?|\.npmrc|\.netrc|id_rsa|id_ed25519|[^\s/]+\.(?:pem|key|p12|pfx))(?=$|[\s'\";,])"
)


def clean(value, flags):
    text = KEYS.sub(MASK, BLOCKS.sub(MASK, value))
    text = re.sub(r"(?i)\b(Bearer|Basic)\s+[^\s\x22']+", r"\1 " + MASK, text)
    text = INLINE.sub(lambda m: m[1] + MASK, text)
    if text != value:
        flags["redacted"] = True
    return text


def bounded(value, flags, limit=MAX_FIELD):
    remaining = limit

    def visit(item, depth):
        nonlocal remaining
        if remaining <= 0 or depth > 12:
            flags["truncated"] = True
            return None
        remaining -= 8
        if isinstance(item, str):
            text = clean(item[: limit + 1], flags)
            raw = text.encode("utf8", errors="replace")
            if len(raw) > remaining or len(item) > limit:
                flags["truncated"] = True
                raw = raw[: max(0, remaining)]
            remaining -= len(raw)
            return raw.decode("utf8", errors="ignore")
        if isinstance(item, (list, dict)):
            if isinstance(item, dict) and (
                str(item.get("role", "")).lower() in ("system", "developer")
                or str(item.get("type", "")).lower()
                in (
                    "analysis",
                    "reasoning",
                    "reasoning_content",
                    "thinking",
                    "redacted_thinking",
                    "system",
                    "developer",
                    "agent_thought_chunk",
                )
            ):
                flags["redacted"] = True
                return MASK
            result = {} if isinstance(item, dict) else []
            for key, child in (
                item.items() if isinstance(item, dict) else enumerate(item)
            ):
                if remaining <= 8 or len(result) >= 1024:
                    flags["truncated"] = True
                    break
                if isinstance(result, list):
                    prev = item[key - 1] if key else None
                    if (
                        isinstance(prev, str)
                        and prev.startswith("-")
                        and PRIVATE.search(prev)
                    ):
                        flags["redacted"] = True
                        result.append(MASK)
                    else:
                        result.append(visit(child, depth + 1))
                else:
                    k = visit(str(key), depth + 1)
                    if k is None:
                        break
                    if PRIVATE.search(k):
                        result[k] = MASK
                        flags["redacted"] = True
                    else:
                        result[k] = visit(child, depth + 1)
            return result
        if isinstance(item, float) and not math.isfinite(item):
            return None
        return item

    return visit(value, 0)


def payload(store, step, request):
    # MCP 有独立的调用记录，避免把预览令牌和历史正文再次写进步骤。
    if any(REPLAY_TOOL.search(str(item.get("name", ""))) for item in (step, request)):
        return {}, True, False
    enabled = store.config.get("captureStepContent", True)
    data = unpack(store, step["payload"])
    flags = {"redacted": bool(step["redacted"]), "truncated": bool(step["truncated"])}
    if not enabled:
        return {}, True, False
    if any(data.get(k) == MASK for k in ("args", "command")):
        return (
            {
                k: MASK
                for k in ("args", "command", "result")
                if k in data or k in request
            },
            True,
            False,
        )
    limit = max(128, min(512 * 1024, int(store.config.get("maxStepBytes", MAX_FIELD))))
    for key in ("command", "args", "result", "text"):
        if key in request and request[key] is not None:
            if request["phase"] == "import" and key in data:
                continue
            data[key] = bounded(request[key], flags, limit)
    args = data.get("args") or {}
    command = data.get("command") or ""
    if not isinstance(command, str):
        data.pop("command", None)
        command = ""
    if not isinstance(args, dict):
        args = {}
    paths = [
        args.get(field)
        for field in (
            "path",
            "filePath",
            "file_path",
            "target_file",
            "Path",
            "TargetFile",
        )
    ]

    def protected(p):
        if not isinstance(p, str) or not p:
            return False
        if PRIVATE_FILE.search(p):
            return True
        try:
            candidate = (store.cwd / Path(p)).resolve()
            if store.root not in candidate.parents:
                return True
            return not store.allowed(candidate.relative_to(store.root).as_posix())
        except (ValueError, OSError, RuntimeError):
            return True

    if PRIVATE_FILE.search(command) or any(protected(p) for p in paths):
        flags["redacted"] = True
        data = {k: MASK for k in data}
    return data, flags["redacted"], flags["truncated"]
