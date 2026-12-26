import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from core.workspace import Workspace, git

INTERMEDIATES = (
    "plugin/.kotlin/sessions/kotlin-compiler-959431.salive",
    "android/.GRADLE/8.8/executionHistory/executionHistory.bin",
    "android/app/build/intermediates/javac/debug/classes/App.class",
    "server/target/test-classes/example/ServerTest.class",
    "web/.next/cache/webpack/client-development/0.pack",
    "web/.vite/deps/_metadata.json",
    "web/tsconfig.TSBUILDINFO",
    "native/cmake-build-debug/CMakeFiles/app.dir/src/main.cpp.obj",
    "native/cmake-build-debug/CMakeCache.txt",
    "native/out/.ninja_deps",
    "ios/DerivedData/App-abc/Build/Intermediates.noindex/App.build/Objects-normal/main.o",
    "swift/.build/arm64-apple-macosx/debug/App.build/main.swiftdeps",
    "rust/target/debug/incremental/app-abc/s-123/dep-graph.bin",
    "rust/target/release/.fingerprint/app-abc/bin-app.json",
    "dotnet/obj/Debug/net8.0/App.AssemblyInfo.cs",
    "dotnet/obj/project.assets.json",
    "python/__pycache__/app.cpython-312.pyc",
    "python/app.pyc",
    "mobile/.dart_tool/flutter_build/abc/app.dill",
    "go/.cache/go-build/ab/abcdef-d",
    "bazel-out/k8-fastbuild/bin/app/_objs/app/main.o",
    "app/src/renderer/.cache/esbuild/data.json",
    "build/temp.linux-x86_64-cpython-312/src/extension.o",
    "submodule/platform/obj/Release/net8.0/refint/App.dll",
    "native/obj/generated/main.obj",
    "build/debug/Prefix.pch",
    "frontend/.turbo/cache/task.tar.zst",
    "app/build/tmp/copy/cache.txt",
    "api/target/x86_64-unknown-linux-gnu/debug/deps/libapp.rlib",
    "module/.zig-cache/o/abc/sources.txt",
    "service/.tmp/generated.txt",
    "submodule/gen/project.tmp",
    "client/node/.angular/cache/18.2.0/a/data.bin",
    "packages/api/obj/project.nuget.cache",
    "lib/target/scala-3.3.1/zinc/inc_compile.zip",
)

PROJECT_FILES = (
    "plugin/src/main/kotlin/Build.kt",
    "plugin/project.gradle.kts",
    "plugin/gradle.lockfile",
    "native/CMakeLists.txt",
    "rust/build.rs",
    "rust/Cargo.lock",
    "web/package-lock.json",
    "mobile/pubspec.lock",
    "go/go.sum",
    "BUILD.bazel",
    "src/build/compile.ts",
    "src/build/classes/Builder.kt",
    "server/src/target/classes/Target.java",
    "src/obj/Scene.cs",
    "src/assets/mesh.obj",
    "plugin/.kotlin/sessions-support/Utils.kt",
    "native/CMakeFilesHelpers/FindLibrary.cmake",
    "web/tsconfig.tsbuildinfo.json",
    "plugin/build/libs/plugin.jar",
    "web/dist/index.js",
    "dotnet/bin/Release/net8.0/App.dll",
    "rust/target/release/cli",
    "target/src/main.cpp",
    "deps/README.md",
    "config.cmake",
    "modules/d/source/main.d",
    "src/assets/audio.pcm",
    "src/assets/model.ifc",
    "apps/ios/Package.swift",
    "apps/ios/Prefix.pch",
    "tooling/build.gradle.kts",
    "cmake/Config.cmake.in",
    "go.mod",
)


class CompilerPaths(unittest.TestCase):
    def setUp(self):
        base = Path(tempfile.mkdtemp(prefix="diffreplay-compiler-")).resolve()
        self.root = base / "project"
        self.root.mkdir()
        env = patch.dict(os.environ, DIFFREPLAY_HOME=str(base / "history"))
        env.start()
        self.addCleanup(env.stop)

    def workspace(self):
        workspace = Workspace(self.root)
        self.addCleanup(workspace.db.close)
        return workspace

    def populate(self):
        for path in INTERMEDIATES + PROJECT_FILES:
            file = self.root / path
            file.parent.mkdir(parents=True, exist_ok=True)
            file.write_text(path)

    def test_explicit_paths_without_files_on_disk(self):
        workspace = self.workspace()
        for path in INTERMEDIATES:
            with self.subTest(path=path):
                self.assertFalse(workspace.allowed(path))
        for path in PROJECT_FILES:
            with self.subTest(path=path):
                self.assertTrue(workspace.allowed(path))

    def test_filesystem_scan(self):
        self.populate()
        workspace = self.workspace()
        self.assertFalse(workspace.git)
        self.assertEqual(set(workspace.scan()), set(PROJECT_FILES))

    def test_git_scan_before_and_after_staging(self):
        git(self.root, "init", "-q")
        git(self.root, "config", "core.excludesFile", os.devnull)
        self.populate()
        workspace = self.workspace()
        self.assertTrue(workspace.git)
        self.assertEqual(set(workspace.scan()), set(PROJECT_FILES))
        git(self.root, "add", "-f", "--", ".")
        self.assertEqual(set(workspace.scan()), set(PROJECT_FILES))
