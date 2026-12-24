"""Language belongs to the reader, not to the process that took a snapshot."""

from contextvars import ContextVar

from .catalog import TEXT

language = ContextVar("language", default="en")


def tr(key, **params):
    return TEXT[language.get()][key].format(**params)


def notice(key, **params):
    """Persist structured diagnostics so switching languages works for old turns."""
    return {"key": key, "params": params}


def render(notice):
    if isinstance(notice, str):
        return notice
    params = {k: render(v) if isinstance(v, dict) else v for k, v in notice["params"].items()}
    return tr(notice["key"], **params)


def localize(result):
    if isinstance(result, dict) and "warnings" in result:
        result["warnings"] = list(dict.fromkeys(render(w) for w in result["warnings"]))
    return result
