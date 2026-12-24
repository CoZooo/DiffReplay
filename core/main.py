"""DiffReplay command-line entry point."""

import json
import sys


def cli():
    try:
        from .engine import run

        result = run(sys.argv[1], json.load(sys.stdin.buffer))
        print(json.dumps(result, ensure_ascii=True, separators=(",", ":")))
    except Exception as exc:  # noqa: BLE001 - CLI boundary: never leak a traceback over RPC
        print(str(exc), file=sys.stderr)
        sys.exit(1)


if __name__ == "__main__":
    cli()
