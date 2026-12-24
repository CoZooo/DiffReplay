"""Run from the checkout: python3 -B -m tests.benchmark [files] [turns]."""

import json
import os
import statistics
import subprocess
import sys
import tempfile
import time
from pathlib import Path

from core.engine import run


def benchmark(count, turns, staged=False):
    base = Path(tempfile.mkdtemp(prefix="diff-bench-"))
    os.environ["DIFFREPLAY_HOME"] = str(base / "history")
    root = base / "project"
    root.mkdir()
    for i in range(count):
        folder = root / str(i // 100)
        if i % 100 == 0:
            folder.mkdir()
        (folder / str(i)).write_text(f"// File {i}\n" + "let x = 0;\n" * 50)

    def git(*args):
        subprocess.run(
            ["git", "-c", "core.hooksPath=/dev/null", "-C", str(root), *args], check=True
        )

    if staged:
        git("init", "-q")
        git("add", "--all")
    timings = []
    for i in range(turns):
        start = time.perf_counter()
        t = run(
            root,
            {"op": "begin", "platform": "benchmark", "agent": "a", "session": "s", "turn": str(i)},
        )
        timings.append(time.perf_counter() - start)
        (root / "0" / "0").write_text(f"// Edited {i}\n")
        if staged:
            git("add", "0/0")
        start = time.perf_counter()
        run(root, {"op": "end", "id": t["id"], "status": "completed", "paths": ["0/0"]})
        timings.append(time.perf_counter() - start)
    stats = run(root, {"op": "stats"})
    assert stats["versions"] == count + turns
    assert stats["blobs"] == count + turns
    if staged:
        assert stats["indexVersions"] == count + turns
    print(
        json.dumps(
            {
                **stats,
                "files": count,
                "firstSeconds": round(timings[0], 3),
                "warmMedianSeconds": round(statistics.median(timings[1:]), 3),
                "warmMaxSeconds": round(max(timings[1:]), 3),
                "databaseBytes": sum(
                    p.stat().st_size for p in (base / "history").rglob("*.sqlite3")
                ),
            }
        )
    )


if __name__ == "__main__":
    benchmark(
        int(sys.argv[1]) if len(sys.argv) > 1 else 5000,
        int(sys.argv[2]) if len(sys.argv) > 2 else 10,
        "--git" in sys.argv[3:],
    )
