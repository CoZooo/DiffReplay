"""Conservative line-based three-way replay. Never guess at overlapping edits."""

from .diff import groups, lines, matcher
from .messages import tr


class Conflict(ValueError):
    pass


def edits(base, result):
    return [
        (i, j, result[k:l])
        for tag, i, j, k, l in matcher(base, result).get_opcodes()
        if tag != "equal"
    ]


def merge_lines(base, current, wanted):
    mine, theirs = edits(base, current), edits(base, wanted)
    merged = list(mine)
    cursor = 0
    for change in theirs:
        i, j, _ = change
        while cursor < len(mine) and mine[cursor][1] < i:
            cursor += 1
        identical = False
        for pos in range(cursor, len(mine)):
            start, end, content = mine[pos]
            if start > j:
                break
            if (start, end, content) == change:
                identical = True
                break
            if (
                max(start, i) < min(end, j)
                or i == j == start == end
                or start < i < end
                or i < start < j
            ):
                raise Conflict(tr("merge.overlap", line=i + 1))
        if not identical:
            merged.append(change)
    result = []
    pos = 0
    for i, j, replacement in sorted(merged):
        result.extend(base[pos:i])
        result.extend(replacement)
        pos = j
    return b"".join(result + base[pos:])


def replay(store, base, current, wanted):
    if base == current or wanted == current:
        return wanted
    if base == wanted:
        return current
    if not (base and current and wanted):
        raise Conflict(tr("merge.fileChanged"))
    if any(e.mode not in ("100644", "100755") for e in (base, current, wanted)):
        raise Conflict(tr("merge.types"))
    mode = wanted.mode if base.mode != wanted.mode else current.mode
    if base.oid == current.oid:
        return wanted._replace(mode=mode)
    if base.oid == wanted.oid or wanted.oid == current.oid:
        return current._replace(mode=mode)
    if any(e.binary for e in (base, current, wanted)):
        raise Conflict(tr("merge.binary"))
    original, present, target = (store.get(e) for e in (base, current, wanted))
    # 原文件末尾没有换行符时，给追加的整行保留分隔符，避免误判为末行替换。
    if original and not original.endswith(b"\n") and target and not target.endswith(b"\n"):
        for separator in (b"\r\n", b"\n"):
            if present.startswith(original + separator):
                original += separator
                target += separator
                break
    data = merge_lines(lines(original), lines(present), lines(target))
    return store.put(data, mode)


def reverse_hunk(store, old, new, index):
    if any(e and (e.binary or e.mode == "120000") for e in (old, new)):
        raise Conflict(tr("hunk.empty"))
    a, b = lines(store.get(old)) if old else [], lines(store.get(new)) if new else []
    blocks = groups(a, b)
    if not 0 <= index < len(blocks):
        raise Conflict(tr("hunk.missing"))
    if len(blocks) == 1 and (not old or not new):
        return old
    block = blocks[index]
    value = b[: block[0][3]] + a[block[0][1] : block[-1][2]] + b[block[-1][4] :]
    return store.put(b"".join(value), new.mode)
