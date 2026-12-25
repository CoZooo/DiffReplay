"""One capture policy per history home. Viewing a timeline never changes it."""

import fcntl
import json
import os
import uuid
from pathlib import Path

from .messages import tr


def home():
    return (
        Path(os.environ.get("DIFFREPLAY_HOME") or Path.home() / ".diffreplay").expanduser().resolve()
    )


def settings(base):
    path = base / "config.json"
    try:
        config = json.loads(path.read_text("utf8"))
    except FileNotFoundError:
        return {}
    except (ValueError, UnicodeError) as exc:
        raise ValueError(tr("recording.invalid")) from exc
    if not isinstance(config, dict) or type(config.get("turnOnly", False)) is not bool:
        raise ValueError(tr("recording.invalid"))
    return config


def recording(q):
    base = home()
    if "turnOnly" not in q:
        return {"turnOnly": settings(base).get("turnOnly", False)}
    value = q["turnOnly"]
    if type(value) is not bool:
        raise ValueError(tr("recording.invalid"))
    base.mkdir(mode=0o700, parents=True, exist_ok=True)
    path = base / "config.json"
    with (base / ".recording.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if path.is_symlink():
            raise ValueError(tr("recording.invalid"))
        before = settings(base)
        if before.get("turnOnly", False) != value:
            config = {**before, "turnOnly": value}
            # Do not resume a partly observed step even when the user switches
            # off and on again between two callbacks of the same tool.
            if value:
                config["captureEpoch"] = uuid.uuid4().hex
            temp = base / (".recording-" + uuid.uuid4().hex)
            with temp.open("x", encoding="utf8") as out:
                json.dump(config, out, ensure_ascii=False, indent=2)
                out.write("\n")
                out.flush()
                os.fsync(out.fileno())
            if path.is_symlink() or settings(base) != before:
                raise ValueError(tr("recording.changed"))
            os.replace(temp, path)
    return {"turnOnly": value}
