"""One file pairing and hunk model for review, aggregation and undo."""

import difflib
import itertools
from collections import Counter

from .messages import tr


def lines(data):
    parts = data.split(b"\n")
    return [line + b"\n" for line in parts[:-1]] + ([parts[-1]] if parts[-1] else [])


def matcher(a, b):
    return difflib.SequenceMatcher(None, a, b, autojunk=max(len(a), len(b)) > 2000)


def groups(a, b):
    return list(matcher(a, b).get_grouped_opcodes(3))


def span(start, end):
    return f"{start + 1 if end > start else start},{end - start}"


def make_hunks(a, b, blocks):
    result = []
    for index, block in enumerate(blocks):
        head = f"@@ -{span(block[0][1], block[-1][2])} +{span(block[0][3], block[-1][4])} @@"
        rows = []
        for tag, i, j, k, l in block:
            chunks = [(" ", a[i:j])] if tag == "equal" else [("-", a[i:j]), ("+", b[k:l])]
            for prefix, chunk in chunks:
                for line in chunk:
                    rows.append(prefix + line.removesuffix(b"\n").decode("utf8"))
                    if not line.endswith(b"\n"):
                        rows.append("\\ No newline at end of file")
        result.append({"index": index, "header": head, "lines": rows})
    return result


def equal(x, y):
    return x == y or (x is not None and y is not None and (x.oid, x.mode) == (y.oid, y.mode))


def pairs(a, b):
    return {
        p: (a.get(p), b.get(p))
        for p in sorted(a.keys() | b.keys())
        if not equal(a.get(p), b.get(p))
        and not (p not in a and hasattr(a, "omitted") and a.omitted(p))
        and not (p not in b and hasattr(b, "omitted") and b.omitted(p))
    }


def renames(store, delta, *, unique=False):
    removed = {p: x for p, (x, y) in delta.items() if x and not y}
    added = {p: y for p, (x, y) in delta.items() if y and not x}
    old = {}
    for p, x in removed.items():
        old.setdefault(x.oid, []).append(p)
    if unique:
        # A review may suggest a pairing, but restoration must never pick
        # one of several indistinguishable sources or destinations.
        counts = Counter(e.oid for e in added.values())
        ambiguous = {oid for oid, names in old.items() if len(names) > 1 or counts[oid] > 1}
        removed = {p: x for p, x in removed.items() if x.oid not in ambiguous}
        added = {p: y for p, y in added.items() if y.oid not in ambiguous}
    moves = {}
    for p, y in added.items():
        if old.get(y.oid):
            source = old[y.oid].pop()
            moves[p] = source
            del removed[source]
    # Bound heuristic comparisons; exact moves, including binary ones, are unbounded.
    if len(removed) * (len(added) - len(moves)) <= 200:
        candidates = []
        for src, x in removed.items():
            if x.binary or not 0 < x.size <= 32768:
                continue
            for dst, y in added.items():
                if dst in moves or y.binary or not x.size * 0.5 <= y.size <= min(x.size * 2, 32768):
                    continue
                score = difflib.SequenceMatcher(None, store.get(x), store.get(y)).ratio()
                if score >= 0.60:
                    candidates.append((score, src, dst))
        if unique:
            sources = Counter(src for _, src, _ in candidates)
            destinations = Counter(dst for _, _, dst in candidates)
            candidates = [c for c in candidates if sources[c[1]] == destinations[c[2]] == 1]
        for _, src, dst in sorted(candidates, reverse=True):
            if dst not in moves and src in removed:
                moves[dst] = src
                del removed[src]
    return moves


def stats(files):
    # A write followed by a matching git add is one logical change, with
    # separate actionable representations on disk and in the index.
    unique = {
        (f["path"], f.get("oldPath"), f.get("beforeHash"), f.get("afterHash")): f for f in files
    }
    return {
        "count": len({f["path"] for f in files}),
        "additions": sum(f["additions"] for f in unique.values()),
        "deletions": sum(f["deletions"] for f in unique.values()),
    }


def report(files, warnings):
    return dict(files=files, warnings=warnings, **stats(files))


def describe(store, delta, sources=None, path=None, detail=False, layer=None):
    sources = sources or {}
    moves = renames(store, delta)
    departed = set(moves.values())
    files = []
    for p, (x, y) in delta.items():
        if p in departed or (path is not None and path != p and moves.get(p) != path):
            continue
        old = moves.get(p, p)
        if p in moves:
            x = delta[old][0]
            status = "renamed"
        elif not x:
            status = "added"
        elif not y:
            status = "deleted"
        elif x.oid == y.oid:
            status = "mode"
        else:
            status = "modified"
        source = sources.get(p, "unknown")
        if old != p and sources.get(old, source) != source:
            source = "conflict"
        binary = any(e and e.binary for e in (x, y))
        file = {
            "path": p,
            "status": status,
            "source": source,
            "binary": binary,
            "count": 1,
            "additions": 0,
            "deletions": 0,
            "beforeMode": x.mode if x else None,
            "afterMode": y.mode if y else None,
            "beforeSize": x.size if x else 0,
            "afterSize": y.size if y else 0,
            "beforeHash": x.oid if x else None,
            "afterHash": y.oid if y else None,
        }
        if old != p:
            file["oldPath"] = old
        if layer:
            file["layer"] = layer
        if any(e and not e.available for e in (x, y)):
            file["warning"] = tr("snapshot.unavailable")
        full = detail or path is not None
        if full:
            file.update(before=None, after=None, hunks=[], patch="")
        if not binary and (full or not x or not y or x.oid != y.oid):
            left = store.get(x) if x else b""
            right = store.get(y) if y else b""
            a, b = lines(left), lines(right)
            blocks = groups(a, b)
            for kind, i, j, k, l in itertools.chain.from_iterable(blocks):
                if kind != "equal":
                    file["additions"] += l - k
                    file["deletions"] += j - i
            if full:
                hunks = make_hunks(a, b, blocks)
                patch = [
                    "--- " + ("a/" + old if x else "/dev/null"),
                    "+++ " + ("b/" + p if y else "/dev/null"),
                ]
                for hunk in hunks:
                    patch.extend([hunk["header"], *hunk["lines"]])
                file.update(
                    before=left.decode() if x else None,
                    after=right.decode() if y else None,
                    hunks=hunks,
                    patch="\n".join(patch) + "\n",
                )
        files.append(file)
    return files
