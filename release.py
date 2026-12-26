"""Package only project-owned runtime files (not node_modules or developer state)."""

import gzip
import io
import json
import re
import subprocess
import tarfile
import zipfile
from pathlib import Path
from urllib.parse import urljoin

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
    "antigravity": ["plugin.json", "hooks.json", "mcp_config.json", "assets", "scripts"],
    "codex": [".codex-plugin/plugin.json", ".mcp.json", "hooks/hooks.json", "assets", "scripts"],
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
    if name != "paseo":
        entries.append("skills/diffreplay/SKILL.md")
        if name not in ("antigravity", "codex"):
            entries.append("mcp.mjs")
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
        for file in ("bridge.mjs", "mcp.mjs", "skills/diffreplay/SKILL.md"):
            if not any(e.endswith("/" + file) for e in package.namelist()):
                raise ValueError(f"{name}: missing {file}")
    print(archive)


# Use npm's file selection but keep the development packages private.
def npm_files(folder):
    packed = subprocess.check_output(
        ["npm", "pack", "--dry-run", "--ignore-scripts", "--json"],
        cwd=folder,
    )
    # npm 11 returns an array; npm 12 keys the same report by package name.
    report = json.loads(packed)
    (artifact,) = report.values() if isinstance(report, dict) else report
    paths = {item["path"] for item in artifact["files"]}
    for name in paths:
        path = folder / name
        if path.resolve() != path or not path.is_relative_to(folder):
            raise ValueError(f"Unsafe package path: {name}")
    return paths


def write_npm(archive, paths, contents, executables=()):
    with (
        gzip.GzipFile(str(archive), "wb", mtime=0) as compressed,
        tarfile.open(fileobj=compressed, mode="w") as package,
    ):
        for name in sorted(paths):
            data = contents(name)
            entry = tarfile.TarInfo(f"package/{name}")
            entry.mode = 0o755 if name in executables else 0o644
            entry.size = len(data)
            package.addfile(entry, io.BytesIO(data))
    print(archive)


shipped = npm_files(root)
required = {
    "package.json",
    "README.md",
    "README.en.md",
    "cli/index.mjs",
    "cli/manage.mjs",
    "cli/agy-releases.mjs",
    "cli/updates.mjs",
    "cli/versions.mjs",
    "cli/mcp.mjs",
    "cli/skill.mjs",
    "skills/diffreplay/SKILL.md",
    "docs/mcp.md",
    "docs/en/mcp.md",
    "cli/web-client.js",
    "cli/web.mjs",
    "plugins/orca/panel.html",
    "plugins/orca/bridge.mjs",
    "plugins/orca/antigravity.mjs",
    "plugins/antigravity/plugin.json",
    "plugins/antigravity/mcp_config.json",
    "plugins/codex/.mcp.json",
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
for adapter in ("codex", "antigravity", "opencode", "pi", "hooks", "orca"):
    script = "scripts/mcp.mjs" if adapter in ("codex", "antigravity") else "mcp.mjs"
    required.update({f"plugins/{adapter}/{script}", f"plugins/{adapter}/skills/diffreplay/SKILL.md"})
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


def readme(name):
    repo = manifest["repository"]["url"].removeprefix("git+").removesuffix(".git")
    tag = "v" + manifest["version"]
    raw = repo.replace("https://github.com/", "https://raw.githubusercontent.com/")

    def link(match):
        target = match[1]
        base = raw if target.endswith(".png") else repo + "/blob"
        return f"]({urljoin(f'{base}/{tag}/{name}', target)})"

    return re.sub(r"\]\((?!#|https?://)([^)]+)\)", link, (root / name).read_text()).encode()


def public_file(name):
    path = root / name
    if name == "cli/agy-releases.mjs":
        return subprocess.check_output(
            ["node", ".github/scripts/agy-releases.mjs", "--package"], cwd=root
        )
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
        return readme(name)
    return path.read_bytes()


write_npm(
    output / "diffreplay-cli.tgz",
    shipped,
    public_file,
    {*manifest["bin"].values(), "plugins/hooks/hook.mjs", "plugins/hooks/task.mjs"},
)


paseo = root / "plugins/paseo"
plugin = json.loads((paseo / "package.json").read_text())
info = json.loads((paseo / "paseo-plugin.json").read_text())
if (
    plugin["name"] != "diffreplay-paseo"
    or plugin["version"] != manifest["version"]
    or info["id"] != "diffreplay"
):
    raise ValueError("Unexpected Paseo package identity")
if plugin.get("dependencies") or plugin.get("optionalDependencies"):
    raise ValueError("Paseo runtime dependencies require a published lockfile")

# Both formats must ship the same plugin code and media. npm omits the
# TypeScript project and development lockfile, and adds its own README.
paseo_files = npm_files(paseo) | {"README.md"}
with zipfile.ZipFile(output / "diffreplay-paseo.zip") as package:
    expected = {name.removeprefix("paseo/") for name in package.namelist()}
expected -= {"package-lock.json", "tsconfig.json"}
expected.update({"providers.json", "README.md", info["icon"], *info["media"]})
for locale, translation in info["translations"].items():
    expected.add(f"OVERVIEW.{locale}.md")
    expected.update(translation.get("media", []))
if expected != paseo_files:
    raise ValueError(
        f"Unexpected Paseo file differences: {sorted(expected ^ paseo_files)}"
    )


def paseo_file(name):
    if name == "README.md":
        return readme("docs/paseo.md")
    if name != "package.json":
        return (paseo / name).read_bytes()
    metadata = {
        "name": plugin["name"],
        "version": plugin["version"],
        "description": info["description"],
        "license": plugin["license"],
        "repository": {**manifest["repository"], "directory": "plugins/paseo"},
        "homepage": manifest["homepage"],
        "bugs": manifest["bugs"],
        "keywords": ["paseo", "paseo-plugin", "code-review", "diff", "checkpoints"],
        "publishConfig": manifest["publishConfig"],
    }
    return (json.dumps(metadata, indent=2) + "\n").encode()


write_npm(output / "diffreplay-paseo.tgz", paseo_files, paseo_file)
