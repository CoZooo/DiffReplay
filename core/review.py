"""Reversible operations: plan against disk, bind the preview, journal before writing."""

import json
import os
import stat

from .diff import describe, equal, pairs, renames, report
from .file_history import resolve_restore
from .index import check_paths, staged_update
from .large import write_entry
from .merge import Conflict, replay, reverse_hunk
from .messages import notice, tr
from .store import now, uid, unpack
from .tracking import index_delta, selected
from .workspace import git, parent_fd

TTL = 15 * 60 * 1000


def read_current(s, path):
    if not s.allowed(path):
        raise Conflict(tr("path.excluded"))
    try:
        with parent_fd(s.root, path) as (fd, name):
            return s.read_at(fd, name)
    except FileNotFoundError:
        return None


def action_pairs(s, q, current, staged):
    action = q["action"]
    if action == "restore":
        cp = q["checkpoint"]
        info = s.checkpoint(cp)
        warnings = json.loads(info["warnings"])
        s.warnings.extend(warnings)
        tree = s.tree(cp)
        if staged:
            if tree.index is None:
                if q.get("layer") == "staged":
                    raise Conflict(tr("index.noSnapshot"))
                return {}, {}
            if tree.blocked or current.index is None:
                raise Conflict(tr("index.unsupportedRestore"))
            return index_delta(tree, current), {}
        return pairs(tree, current), {}
    if action == "redo":
        operation = s.one("SELECT * FROM operations WHERE id=?", q["operation"])
        if operation["state"] == "pending" and (
            q.get("path")
            or q.get("layer")
            or q.get("target")
            or q.get("skip")
            or q.get("hunk") is not None
        ):
            raise Conflict(tr("operation.recoverAll"))
        if operation["state"] == "recovered":
            raise ValueError(tr("operation.recovered"))
        # Each journal pair already runs from pre-apply to post-apply.
        # plan() reverses it, preserving later edits via three-way replay.
        return {
            p: (unpack(a), unpack(b))
            for p, (a, b) in json.loads(operation["payload"])
            .get("indexPairs" if staged else "pairs", {})
            .items()
        }, {}
    if action != "revert":
        raise ValueError(tr("operation.unknown"))
    target = q["target"]
    if target.get("workspace"):
        layer = target.get("layer") or q.get("layer")
        delta = {}
        for name, (a, b) in s.layers(current).items():
            if (name == "staged") == staged and (layer in (None, "worktree") or name == layer):
                delta.update(pairs(a, b))
        return delta, {}
    return selected(s, target, staged)


def transformed(s, paths):
    if not s.git or not paths:
        return set()
    attrs = git(
        s.root,
        "check-attr",
        "-z",
        "--stdin",
        "filter",
        "working-tree-encoding",
        "ident",
        "eol",
        "text",
        data=b"".join(os.fsencode(p) + b"\0" for p in paths),
    ).split(b"\0")
    crlf = git(s.root, "config", "--get", "core.autocrlf", check=False)
    crlf = (crlf or b"").strip().lower() in (b"true", b"1", b"on", b"yes")
    result = set()
    for path, key, value in zip(attrs[::3], attrs[1::3], attrs[2::3]):
        if (key == b"text" and crlf and value != b"unset") or (
            key != b"text" and value not in (b"unspecified", b"unset")
        ):
            result.add(os.fsdecode(path))
    return result


def plan_layer(s, q, current, staged, data):
    if q["action"] == "restoreFile":
        path, source, entry = resolve_restore(s, q, current)
        data.update(resolvedPath=path, versionPath=source)
        q = {**q, "path": path}
        disk = current.index if staged else current
        delta, sources = {path: (entry, disk.get(path))}, {}
    else:
        delta, sources = action_pairs(s, q, current, staged)
    moves = renames(s, delta)
    linked = {**moves, **{v: k for k, v in moves.items()}}
    selected_path = q.get("path")
    hunk = q.get("hunk")
    skip = set(q.get("skip", []))
    if hunk is not None and (not selected_path or q["action"] != "revert"):
        raise ValueError(tr("review.chooseHunkFile"))
    if selected_path and selected_path not in delta:
        return {}, [], [], sources, False
    if hunk is not None and selected_path in linked:
        if selected_path not in moves:
            raise ValueError(tr("review.chooseMoveTarget"))
        # A hunk changes only the moved file's contents, not its name.
        src = moves[selected_path]
        delta = {selected_path: (delta[src][0], delta[selected_path][1])}
    proposed, conflicts, untracked = {}, [], []
    filtered = (
        transformed(s, [p for p, (old, _) in delta.items() if old])
        if (not staged and q.get("target", {}).get("workspace"))
        else set()
    )
    for p, (old, new) in delta.items():
        if p in skip or linked.get(p) in skip:
            continue
        if selected_path and selected_path not in (p, linked.get(p)):
            continue
        try:
            if p in filtered or linked.get(p) in filtered:
                raise Conflict(tr("path.conversion"))
            if p in current.blocked:
                raise Conflict(tr("path.special"))
            source = sources.get(p, "unknown")
            if source in ("other", "external", "user") or sources.get(linked.get(p)) in (
                "other",
                "external",
                "user",
            ):
                s.warnings.append(notice("path.outsideChange", path=p))
                continue
            if source == "conflict" or sources.get(linked.get(p)) == "conflict":
                raise Conflict(tr("review.concurrentEdit"))
            if source == "unknown" and p in sources:
                s.warnings.append(notice("path.unknownSource", path=p))
            if not s.allowed(p):
                raise Conflict(tr("path.protected"))
            disk = (current.index or {}).get(p) if staged else read_current(s, p)
            if not staged and not equal(disk, current.get(p)):
                raise Conflict(tr("path.changed"))
            if any(e and not e.available for e in (old, new, disk)):
                raise Conflict(tr("snapshot.metadataOnly"))
            if hunk is not None:
                old = reverse_hunk(s, old, new, hunk)
            result = replay(s, new, disk, old)
            if equal(disk, result):
                continue
            if result and result.mode == "120000":
                target = os.fsdecode(s.get(result))
                if os.path.isabs(target) or ".." in target.split("/"):
                    raise Conflict(tr("path.checkLink"))
            proposed[p] = (disk, result)
            if result is None and not staged and p not in s.tracked:
                untracked.append(p)
        except (OSError, ValueError) as exc:
            conflicts.append({"path": p, "reason": str(exc)})
    return proposed, conflicts, untracked, sources, True


def plan(s, q):
    target = q.get("target", {})
    layer = target.get("layer") or q.get("layer")
    if layer not in (None, "worktree", "unstaged", "untracked", "staged"):
        raise ValueError(tr("review.unknownLayer"))
    if q.get("hunk") is not None and layer is None:
        layer = "worktree"
    current = s.scan()
    s.live_tree = current
    data = {"pairs": {}, "indexPairs": {}, "conflicts": [], "untrackedDeletes": []}
    origins = {False: {}, True: {}}
    found = False
    for staged in (False, True):
        if (layer and (layer == "staged") != staged) or (
            staged and not layer and target.get("workspace")
        ):
            continue
        try:
            changes, conflicts, untracked, origins[staged], matched = plan_layer(
                s, q, current, staged, data
            )
            found |= matched
            if staged:
                check_paths(s, current, changes)
            data["indexPairs" if staged else "pairs"] = changes
            data["conflicts"].extend(conflicts)
            data["untrackedDeletes"].extend(untracked)
        except Conflict as error:
            data["conflicts"].append(
                {"path": q.get("path") or tr("index.title"), "reason": str(error)}
            )
    if not found and q.get("path") and not data["conflicts"]:
        raise ValueError(tr("review.notFound"))
    data["untrackedDeletes"].sort()
    return data, origins


def preview(s, q):
    s.sql("DELETE FROM previews WHERE time<?", (now() - TTL,))
    plan_data, sources = plan(s, q)
    token = uid()
    if not plan_data["conflicts"]:
        payload = json.dumps(dict(request=q, **plan_data))
        s.sql("INSERT INTO previews VALUES(?,?,?)", (token, now(), payload))
    result = report(
        describe(s, plan_data["pairs"], sources[False], detail=True)
        + describe(s, plan_data["indexPairs"], sources[True], detail=True, layer="staged"),
        s.warnings,
    )
    return dict(
        result,
        token=token,
        conflicts=plan_data["conflicts"],
        untrackedDeletes=plan_data["untrackedDeletes"],
        indexWrites=sorted(plan_data["indexPairs"]),
        **{k: plan_data[k] for k in ("resolvedPath", "versionPath") if k in plan_data},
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


def apply(s, q):
    if q.get("confirm") is not True:
        raise ValueError(tr("preview.approve"))
    saved = s.sql(
        "SELECT payload FROM previews WHERE token=? AND time>=?", (q["token"], now() - TTL)
    ).fetchone()
    if not saved:
        raise ValueError(tr("preview.expired"))
    data = json.loads(saved[0])
    request = data.pop("request")
    if data["untrackedDeletes"] and q.get("confirmUntracked") is not True:
        raise ValueError(tr("preview.confirmDelete"))
    if data.get("indexPairs") and q.get("confirmIndex") is not True:
        raise ValueError(tr("preview.confirmIndex"))
    planned, _ = plan(s, request)
    if json.loads(json.dumps(planned)) != data:
        raise ValueError(tr("preview.stale"))
    pending = s.sql(
        "SELECT id FROM operations WHERE state='pending' ORDER BY rowid DESC LIMIT 1"
    ).fetchone()
    if pending and not (request["action"] == "redo" and request["operation"] == pending[0]):
        raise ValueError(tr("operation.recoverFirst", id=pending[0]))
    with staged_update(s, planned["indexPairs"]):
        return publish(s, q, request, saved, pending, planned)


def publish(s, q, request, saved, pending, planned):
    ident = uid()
    action = request["action"]
    s.sql("DELETE FROM previews WHERE token=?", (q["token"],))
    s.sql("INSERT INTO operations VALUES(?,?,?,'pending',?)", (ident, action, now(), saved[0]))
    # Durably record exact preimages before touching any workspace file. Other
    # processes must resolve an interrupted write before applying another plan.
    s.db.commit()
    s.sql("BEGIN IMMEDIATE")
    if s.one("SELECT state FROM operations WHERE id=?", ident)["state"] != "pending":
        raise Conflict(tr("operation.journalChanged"))
    items = planned["pairs"]
    for path, (before, after) in sorted(items.items(), key=lambda kv: kv[1][1] is None):
        write_checked(s, path, before, after)
    s.sql("UPDATE operations SET state='applied' WHERE id=?", (ident,))
    if pending:
        s.sql("UPDATE operations SET state='recovered' WHERE id=?", (pending[0],))
    return {"operation": ident, "count": len(items.keys() | planned["indexPairs"].keys())}
