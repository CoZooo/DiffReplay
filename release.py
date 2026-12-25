"""Package only project-owned runtime files (not node_modules or developer state)."""

import json
import subprocess
import zipfile
from pathlib import Path

root = Path(__file__).resolve().parent
subprocess.run(["node", "build.mjs"], cwd=root, check=True)
output = root / "dist"
output.mkdir(exist_ok=True)
for name, entries in {
    "paseo": [
        "assets",
        "OVERVIEW.md",
        "OVERVIEW.zh-CN.md",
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
        "assets",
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
    "antigravity": ["plugin.json", "hooks.json", "assets", "scripts"],
    "hooks": [
        "profiles.mjs",
        "events.mjs",
        "hook.mjs",
        "task.mjs",
        "acp.mjs",
        "bridge.mjs",
    ],
    "pi": ["index.ts", "omp.ts", "tracker.mjs", "prime.mjs", "bridge.mjs"],
}.items():
    folder = root / "plugins" / name
    archive = output / f"diffreplay-{name}.zip"
    with zipfile.ZipFile(archive, "w", compression=zipfile.ZIP_DEFLATED) as package:
        for notice in ("LICENSE", "NOTICE"):
            package.write(root / notice, Path(name) / notice)
        for item in entries:
            path = folder / item
            if not path.exists():
                raise FileNotFoundError(path)
            for file in sorted(path.rglob("*")) if path.is_dir() else [path]:
                if (
                    file.is_file()
                    and not file.is_symlink()
                    and file.suffix
                    in (".ts", ".mts", ".tsx", ".mjs", ".html", ".json", ".png", ".md")
                ):
                    package.write(file, Path(name) / file.relative_to(folder))
    with zipfile.ZipFile(archive) as package:
        assert package.testzip() is None
        assert any(e.endswith("bridge.mjs") for e in package.namelist())
    print(archive)

# Distribute the terminal and browser as a single npm-installable archive.
packed = subprocess.check_output(
    ["npm", "pack", "--ignore-scripts", "--json", "--pack-destination", str(output)],
    cwd=root,
)
artifact = json.loads(packed)[0]
shipped = {item["path"] for item in artifact["files"]}
assert {
    "cli/index.mjs",
    "cli/web-client.js",
    "cli/web.mjs",
    "plugins/orca/panel.html",
    "plugins/orca/bridge.mjs",
    "plugins/orca/antigravity.mjs",
    "plugins/opencode/bridge.mjs",
    "plugins/pi/bridge.mjs",
    "LICENSE",
    "NOTICE",
} <= shipped
print((output / artifact["filename"]).replace(output / "diffreplay-cli.tgz"))
