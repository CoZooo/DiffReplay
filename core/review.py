"""Reversible operations: plan against disk, bind the preview, journal before writing."""

import json
import os
import stat

from .build_files import compiler_file
from .diff import describe, equal, renames, report
from .file_history import resolve_restore
from .large import write_entry
from .merge import Conflict, replay, reverse_hunk
from .messages import notice, tr
from .store import now, uid, unpack, valid_entry
from .tracking import selected
from .workspace import parent_fd, validate

TTL = 15 * 60 * 1000


def read_current(s, path):
    if not s.allowed(path):
        raise Conflict(tr("path.excluded"))
    try:
        with parent_fd(s.root, path) as (fd, name):
            return s.read_at(fd, name)
    except FileNotFoundError:
        return None


MAX_FILES = 100


def operation_summary(row, *, visible=False):
    try:
        data = json.loads(row["payload"])
        if row["action"] not in ("revert", "restore", "restoreFile", "redo") or row["state"] not in (
            "pending", "applied", "recovered"
        ):
            return None
        if not valid_operation(data):
            return None
        paths = [p for p in data["pairs"] if not visible or not compiler_file(p)]
        if not paths and row["state"] != "pending":
            return None
        return {
            **{key: row[key] for key in ("id", "action", "state", "time")},
            "paths": paths,
            "singleFile": len(paths) == 1 or data["count"] == 1,
        }
    except (ValueError, TypeError, KeyError):
        return None


def valid_operation(data):
    if not isinstance(data, dict) or data.get("format") != 1:
        return False
    items = data.get("pairs")
    if not isinstance(items, dict) or not 1 <= len(items) <= MAX_FILES * 2:
        return False
    if type(data.get("count")) is not int or not 1 <= data["count"] <= MAX_FILES:
        return False
    try:
        for path, (a, b) in items.items():
            validate(path)
            if not valid_entry(a) or not valid_entry(b):
                return False
    except (TypeError, ValueError):
        return False
    return True


def file_selection(q, *, optional=False):
    if "paths" in q and "path" in q:
        raise ValueError(tr("review.chooseFile"))
    if optional and "path" not in q and "paths" not in q:
        return []
    paths = q.get("paths", [q.get("path")])
    if not isinstance(paths, list) or not 1 <= len(paths) <= MAX_FILES:
        raise ValueError(tr("review.chooseFile"))
    for path in paths:
        if not isinstance(path, str) or not path.strip() or len(path) > 4096 or "*" in path or "?" in path:
            raise ValueError(tr("review.chooseFile"))
        validate(path)
    if len(set(paths)) != len(paths):
        raise ValueError(tr("review.chooseFile"))
    return paths


def _selection(s, q, current, data, agent_only):
    action = q.get("action")
    paths = file_selection(q, optional=action == "redo" and not agent_only)
    if q.get("skip") or "layer" in q or "workspace" in q or "confirmIndex" in q:
        raise ValueError(tr("operation.invalid"))
    hunk = q.get("hunk")
    if hunk is not None and (
        action != "revert" or len(paths) != 1 or type(hunk) is not int or hunk < 0
    ):
        raise ValueError(tr("review.chooseHunkFile"))
    if action != "revert" and q.get("target"):
        raise ValueError(tr("operation.invalid"))
    if action == "redo":
        op = s.one("SELECT * FROM operations WHERE id=?", q["operation"])
        if op["state"] == "recovered":
            raise ValueError(tr("operation.recovered"))
        if not operation_summary(op):
            raise ValueError(tr("review.notFound"))
        payload = json.loads(op["payload"])
        items = {p: pair for p, pair in payload["pairs"].items() if not compiler_file(p)}
        if agent_only and (not payload.get("mcp") or op["state"] != "applied"):
            raise Conflict(tr("mcp.redo"))
        if op["state"] == "pending":
            if paths and set(paths) not in (set(items), set(payload["pairs"])):
                raise Conflict(tr("operation.recoverFirst"))
            data["recovery"] = True
            # 只恢复已写入的文件。进程意外退出时，最后一个文件可能已完成但来不及记账。
            completed = set(payload.get("written", []))
            last = payload.get("writing")
            if last in items and equal(current.get(last), unpack(items[last][1])):
                completed.add(last)
            items = {p: pair for p, pair in items.items() if p in completed}
            paths = list(items)
        if not paths:
            paths = list(items)
        delta = {p: (unpack(a), unpack(b)) for p, (a, b) in items.items()}
        sources = {}
    elif action == "restoreFile":
        changes = {}
        for path in paths:
            item = {**q, "path": path}
            if agent_only:
                from .mcp import rewind

                entry, versions = rewind(s, item, current)
                data.setdefault("versions", {})[path] = versions
                resolved = path
            else:
                resolved, source, entry = resolve_restore(s, item, current)
                if len(paths) == 1:
                    data.update(resolvedPath=resolved, versionPath=source)
            if resolved in changes:
                raise ValueError(tr("review.chooseFile"))
            changes[resolved] = (entry, current.get(resolved))
        return changes, {}
    elif action == "restore":
        cp = q["checkpoint"]
        s.warnings.extend(json.loads(s.checkpoint(cp)["warnings"]))
        changes = {}
        for path in paths:
            saved = s.tree(cp, path)
            if path not in saved or saved.omitted(path):
                raise ValueError(tr("review.notFound"))
            changes[path] = (saved[path], current.get(path))
        return changes, {}
    elif action == "revert":
        delta, sources = selected(s, q.get("target"))
    else:
        raise ValueError(tr("operation.unknown"))
    if not set(paths) <= delta.keys():
        raise ValueError(tr("review.notFound"))

    # 改名涉及两个路径，只有唯一匹配时才一起处理。
    moves = renames(s, delta, unique=True)
    linked = {**moves, **{old: new for new, old in moves.items()}}
    changes = {}
    for path in paths:
        other = linked.get(path)
        if other and agent_only:
            raise Conflict(tr("mcp.move"))
        if other and hunk is not None:
            if path not in moves:
                raise ValueError(tr("review.chooseMoveTarget"))
            changes[path] = (delta[other][0], delta[path][1])
        else:
            changes[path] = delta[path]
            if other:
                changes[other] = delta[other]
    return changes, sources


def plan(s, q, *, agent_only=False):
    current = s.live_tree = s.scan()
    data = {"format": 1, "pairs": {}, "conflicts": [], "untrackedDeletes": []}
    try:
        delta, sources = _selection(s, q, current, data, agent_only)
    except Conflict as error:
        data["conflicts"].append({"path": q.get("path") or ", ".join(q.get("paths", [])), "reason": str(error)})
        return data, {}
    for path, (old, new) in delta.items():
        try:
            if path in s.protected or not s.allowed(path) or current.omitted(path):
                raise Conflict(tr("path.protected"))
            source = sources.get(path)
            if source in ("other", "external", "user", "conflict"):
                raise Conflict(tr("review.concurrentEdit"))
            if agent_only and q["action"] == "revert" and source != "agent":
                raise Conflict(tr("mcp.unverified"))
            if source == "unknown":
                s.warnings.append(notice("path.unknownSource", path=path))
            disk = read_current(s, path)
            if not equal(disk, current.get(path)):
                raise Conflict(tr("path.changed"))
            if any(e and not e.available for e in (old, new, disk)):
                raise Conflict(tr("snapshot.metadataOnly"))
            if agent_only and q["action"] == "revert":
                from .mcp import undo_agent

                old = undo_agent(s, q, path, old, new)
            if q.get("hunk") is not None:
                old = reverse_hunk(s, old, new, q["hunk"])
            result = replay(s, new, disk, old)
            if equal(disk, result):
                continue
            if result and result.mode == "120000":
                target = os.fsdecode(s.get(result))
                if os.path.isabs(target) or ".." in target.split("/"):
                    raise Conflict(tr("path.checkLink"))
            data["pairs"][path] = (disk, result)
            if result is None:
                data["untrackedDeletes"].append(path)
        except (OSError, Conflict) as exc:
            data["conflicts"].append({
                "path": path, "reason": str(exc) if isinstance(exc, Conflict) else tr("path.changed")
            })
    data["count"] = len(data["pairs"]) - len(renames(s, data["pairs"], unique=True))
    return data, sources


def preview(s, q, *, mcp=None):
    s.sql("DELETE FROM previews WHERE time<?", (now() - TTL,))
    data, sources = plan(s, q, agent_only=mcp is not None)
    files = describe(s, data["pairs"], sources, detail=True)
    token = None
    if not data["conflicts"] and (files or data.get("recovery")):
        token = uid()
        payload = json.dumps(dict(request=q, mcp=mcp, **data))
        s.sql("INSERT INTO previews VALUES(?,?,?)", (token, now(), payload))
    return dict(
        report(files, s.warnings),
        token=token,
        conflicts=data["conflicts"],
        untrackedDeletes=data["untrackedDeletes"],
        **({"selectedPaths": q["paths"]} if "paths" in q else {}),
        **{k: data[k] for k in ("resolvedPath", "versionPath") if k in data},
    )


def write_checked(s, path, before, after):
    with parent_fd(s.root, path, create=before is None) as (fd, name):

        def check():
            try:
                current = s.read_at(fd, name)
            except FileNotFoundError:
                current = None
            if not equal(current, before):
                raise Conflict(tr("path.duringApply", path=path))

        check()
        if not after:
            os.unlink(name, dir_fd=fd)
        else:
            temp = ".diffreplay-write-" + uid()
            if after.mode == "120000":
                os.symlink(os.fsdecode(s.get(after)), temp, dir_fd=fd)
            else:
                mode = 0o600
                if before and before.mode != "120000":
                    mode = (
                        stat.S_IMODE(os.stat(name, dir_fd=fd, follow_symlinks=False).st_mode)
                        & 0o777
                    )
                if after.mode == "100755" and not mode & 0o111:
                    mode |= 0o100
                elif after.mode == "100644":
                    mode &= ~0o111
                with os.fdopen(
                    os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600, dir_fd=fd), "wb"
                ) as f:
                    write_entry(s, after, f)
                    f.flush()
                    os.fchmod(f.fileno(), mode)
                    os.fsync(f.fileno())
            check()
            if before is None:
                # link refuses to overwrite a file created since the last check.
                os.link(temp, name, src_dir_fd=fd, dst_dir_fd=fd, follow_symlinks=False)
                os.unlink(temp, dir_fd=fd)
            else:
                os.replace(temp, name, src_dir_fd=fd, dst_dir_fd=fd)
        os.fsync(fd)


def apply(s, q, *, connection=None):
    if q.get("confirm") is not True:
        raise ValueError(tr("preview.approve"))
    saved = s.sql(
        "SELECT payload FROM previews WHERE token=? AND time>=?", (q["token"], now() - TTL)
    ).fetchone()
    if not saved:
        raise ValueError(tr("preview.expired"))
    data = json.loads(saved[0])
    mcp = data.pop("mcp", None)
    if (mcp is None) != (connection is None) or (mcp and mcp.get("connection") != connection):
        raise ValueError(tr("preview.expired"))
    if data.get("format") != 1:
        raise ValueError(tr("preview.expired"))
    request = data.pop("request")
    if data["untrackedDeletes"] and q.get("confirmUntracked") is not True:
        raise ValueError(tr("preview.confirmDelete"))
    planned, _ = plan(s, request, agent_only=mcp is not None)
    if json.loads(json.dumps(planned)) != data:
        raise ValueError(tr("preview.stale"))
    pending = s.sql(
        "SELECT id FROM operations WHERE state='pending' ORDER BY rowid DESC LIMIT 1"
    ).fetchone()
    if pending and not (request["action"] == "redo" and request["operation"] == pending[0]):
        raise ValueError(tr("operation.recoverFirst", id=pending[0]))
    return publish(s, q, request, saved, pending, planned)


def publish(s, q, request, saved, pending, planned):
    ident = uid()
    action = request["action"]
    s.sql("DELETE FROM previews WHERE token=?", (q["token"],))
    if not planned["pairs"] and pending:
        s.sql("UPDATE operations SET state='recovered' WHERE id=?", (pending[0],))
        return {"operation": pending[0], "count": 0}
    if not valid_operation(planned):
        raise ValueError(tr("review.chooseFile"))
    record = json.loads(saved[0])
    record["written"] = []
    if record.get("mcp"):
        record["mcp"].pop("connection", None)
    s.sql("INSERT INTO operations VALUES(?,?,?,'pending',?)", (ident, action, now(), saved[0]))
    items = planned["pairs"]
    for path, (before, after) in sorted(items.items(), key=lambda kv: kv[1][1] is None):
        record["writing"] = path
        s.sql("UPDATE operations SET payload=? WHERE id=?", (json.dumps(record), ident))
        s.db.commit()
        s.sql("BEGIN IMMEDIATE")
        if s.one("SELECT state FROM operations WHERE id=?", ident)["state"] != "pending":
            raise Conflict(tr("operation.journalChanged"))
        try:
            write_checked(s, path, before, after)
        except Conflict:
            record.pop("writing")
            s.sql("UPDATE operations SET payload=? WHERE id=?", (json.dumps(record), ident))
            s.db.commit()
            raise
        record["written"].append(path)
    record.pop("writing")
    record.pop("written")
    s.sql("UPDATE operations SET state='applied',payload=? WHERE id=?", (json.dumps(record), ident))
    if pending:
        s.sql("UPDATE operations SET state='recovered' WHERE id=?", (pending[0],))
    return {"operation": ident, "count": planned["count"]}
