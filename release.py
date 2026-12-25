"""Package only project-owned runtime files (not node_modules or developer state)."""

import gzip
import io
import json
import re
import subprocess
import tarfile
import zipfile
from pathlib import Path

root = Path(__file__).resolve().parent
subprocess.run(["node", "build.mjs"], cwd=root, check=True)
output = root / "dist"
output.mkdir(exist_ok=True)


def write_zip(package, file, target):
    # Do not inherit local mtimes, platform or umask from the checkout.
    entry = zipfile.ZipInfo(target.as_posix(), date_time=(1980, 1, 1, 0, 0, 0))
    entry.create_system = 3
    entry.external_attr = (
        0o100755 if file.name in {"hook.mjs", "task.mjs"} else 0o100644
    ) << 16
    package.writestr(entry, file.read_bytes(), compress_type=zipfile.ZIP_DEFLATED)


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
    "codex": [".codex-plugin/plugin.json", "hooks/hooks.json", "assets", "scripts"],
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
    # Codex registers a marketplace folder. Preserve the relative plugin
    # path used by the Git marketplace so the ZIP works offline as well.
    prefix = Path("codex/plugins/codex") if name == "codex" else Path(name)
    with zipfile.ZipFile(archive, "w", compression=zipfile.ZIP_DEFLATED) as package:
        if name == "codex":
            catalog = Path(".agents/plugins/marketplace.json")
            write_zip(package, root / catalog, Path("codex") / catalog)
        for notice in ("LICENSE", "NOTICE"):
            write_zip(package, root / notice, prefix / notice)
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
                    write_zip(package, file, prefix / file.relative_to(folder))
    with zipfile.ZipFile(archive) as package:
        assert package.testzip() is None
        assert any(e.endswith("bridge.mjs") for e in package.namelist())
    print(archive)

# Ask npm for its packlist, then project just the public manifest and docs
# into the release. Nothing in the checkout is made publishable by this step.
packed = subprocess.check_output(
    ["npm", "pack", "--dry-run", "--ignore-scripts", "--json"],
    cwd=root,
)
# npm 11 returns an array; npm 12 keys the same report by package name.
report = json.loads(packed)
(artifact,) = report.values() if isinstance(report, dict) else report
shipped = {item["path"] for item in artifact["files"]}
required = {
    "package.json",
    "README.md",
    "README.en.md",
    "cli/index.mjs",
    "cli/manage.mjs",
    "cli/web-client.js",
    "cli/web.mjs",
    "plugins/orca/panel.html",
    "plugins/orca/bridge.mjs",
    "plugins/orca/antigravity.mjs",
    "plugins/antigravity/plugin.json",
    "plugins/antigravity/hooks.json",
    "plugins/antigravity/scripts/hook.mjs",
    "plugins/antigravity/scripts/bridge.mjs",
    ".agents/plugins/marketplace.json",
    "plugins/codex/.codex-plugin/plugin.json",
    "plugins/codex/hooks/hooks.json",
    "plugins/codex/scripts/hook.mjs",
    "plugins/codex/scripts/bridge.mjs",
    "plugins/codex/assets/icon.png",
    "plugins/opencode/package.json",
    "plugins/opencode/bridge.mjs",
    "plugins/pi/bridge.mjs",
    "LICENSE",
    "NOTICE",
}
if missing := required - shipped:
    raise ValueError(f"Missing CLI files: {sorted(missing)}")

manifest = json.loads((root / "package.json").read_text())
lock = json.loads((root / "package-lock.json").read_text())["packages"]
for key in ("name", "version", "bin", "dependencies"):
    if lock[""][key] != manifest[key]:
        raise ValueError(f"Out-of-date package-lock.json: {key}")
for dep, version in manifest["dependencies"].items():
    if lock[f"node_modules/{dep}"]["version"] != version:
        raise ValueError(f"Runtime dependency must match the locked version: {dep}")


def public_file(name):
    path = root / name
    if not path.resolve().is_relative_to(root) or path.is_symlink():
        raise ValueError(f"Unsafe package path: {name}")
    if name == "package.json":
        keys = (
            "name",
            "version",
            "description",
            "license",
            "repository",
            "homepage",
            "bugs",
            "keywords",
            "publishConfig",
            "bin",
            "engines",
            "dependencies",
        )
        return (json.dumps({k: manifest[k] for k in keys}, indent=2) + "\n").encode()
    if name == "plugins/opencode/package.json":
        plugin = json.loads(path.read_text())
        plugin.pop("private", None)
        return (json.dumps(plugin, indent=2) + "\n").encode()
    if name in {"README.md", "README.en.md"}:
        repo = manifest["repository"]["url"].removeprefix("git+").removesuffix(".git")
        tag = "v" + manifest["version"]
        raw = repo.replace("https://github.com/", "https://raw.githubusercontent.com/")

        def link(match):
            target = match[1]
            base = raw if target.endswith(".png") else repo + "/blob"
            return f"]({base}/{tag}/{target})"

        text = re.sub(r"\]\((?!#|https?://)([^)]+)\)", link, path.read_text())
        return text.encode()
    return path.read_bytes()


archive = output / "diffreplay-cli.tgz"
with (
    gzip.GzipFile(str(archive), "wb", mtime=0) as compressed,
    tarfile.open(fileobj=compressed, mode="w") as package,
):
    for name in sorted(shipped):
        data = public_file(name)
        entry = tarfile.TarInfo(f"package/{name}")
        entry.mode = (
            0o755
            if name in manifest["bin"].values()
            or name in {"plugins/hooks/hook.mjs", "plugins/hooks/task.mjs"}
            else 0o644
        )
        entry.size = len(data)
        package.addfile(entry, io.BytesIO(data))
print(archive)
