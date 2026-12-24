"""Package only project-owned runtime files (not node_modules or developer state)."""

import subprocess
import zipfile
from pathlib import Path

root = Path(__file__).resolve().parent
subprocess.run(["node", "build.mjs"], cwd=root, check=True)
output = root / "dist"
output.mkdir(exist_ok=True)
for name, entries in {
    "paseo": [
        "client",
        "shared",
        "server",
        "index.server.ts",
        "index.client.tsx",
        "paseo-plugin.json",
        "package.json",
        "tsconfig.json",
        "package-lock.json",
    ],
    "orca": [
        "orca-plugin.json",
        "worker.mjs",
        "worker-i18n.mjs",
        "tracking.mjs",
        "evidence.mjs",
        "antigravity.mjs",
        "panel.html",
        "bridge.mjs",
    ],
    "opencode": ["package.json", "index.mjs", "bridge.mjs"],
    "antigravity": ["plugin.json", "hooks.json", "scripts"],
    "hooks": ["profiles.mjs", "events.mjs", "hook.mjs", "task.mjs", "acp.mjs", "bridge.mjs"],
    "pi": ["index.ts", "omp.ts", "tracker.mjs", "prime.mjs", "bridge.mjs"],
}.items():
    folder = root / "plugins" / name
    archive = output / f"diffreplay-{name}.zip"
    with zipfile.ZipFile(archive, "w", compression=zipfile.ZIP_DEFLATED) as package:
        for item in entries:
            path = folder / item
            if not path.exists():
                raise FileNotFoundError(path)
            for file in sorted(path.rglob("*")) if path.is_dir() else [path]:
                if (
                    file.is_file()
                    and not file.is_symlink()
                    and file.suffix in (".ts", ".mts", ".tsx", ".mjs", ".html", ".json")
                ):
                    package.write(file, Path(name) / file.relative_to(folder))
    with zipfile.ZipFile(archive) as package:
        assert package.testzip() is None
        assert any(e.endswith("bridge.mjs") for e in package.namelist())
    print(archive)
