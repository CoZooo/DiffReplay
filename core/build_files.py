"""编译缓存按目录名、输出路径及文件格式识别，不依赖工作区当前的内容。"""

import re
from functools import lru_cache

# 只列工具专用的目录。build、target、bin、out、obj、dist 等常见名称不能单独判定。
_CACHE_DIRS = {
    ".cache", ".tmp", ".temp", ".gradle", ".kotlin-daemon", ".kotlin-build", ".kotlin-cache", ".cxx", ".externalnativebuild",
    ".bloop", ".bsp-cache", ".scala-build", ".metals-cache", ".sbt-cache", ".lein-classpath", ".idea_modules",
    ".zig-cache", "zig-cache", ".ccache", ".sccache", ".ccls-cache", "cmakefiles", "meson-private", "meson-logs",
    ".ninja_lock", ".scons-cache", "autom4te.cache", ".deps", ".libs",
    ".buildcache", ".build-cache", ".kbuild", ".pch", ".gch", ".vs", ".ipch", "ipch", ".fsharp-cache",
    ".swift-module-cache", "modulecache.noindex", "index.noindex", "intermediates.noindex",
    ".next", ".nuxt", ".svelte-kit", ".parcel-cache", ".turbo", ".vite", ".vite-temp", ".angular-cache", ".webpack-cache",
    ".sass-cache", ".swc", ".esbuild-cache", ".tscache", ".ts-node", ".rollup.cache",
    ".rpt2_cache", ".svelte-kit-cache", ".babel-cache", ".nuxt-cache",
    "__pycache__", ".mypy_cache", ".pytype", ".pyre", ".pybuild", ".cython-cache", ".numba_cache", ".ruff_cache",
    ".pytest_cache", ".hypothesis", ".tox", ".nox", ".pyright_cache", ".nyc_output",
    ".go-build", "go-build-cache", ".gocache", ".cargo-cache", ".rustc-cache", ".dart_tool",
    "bazel-out", "bazel-bin", "bazel-testlogs", "buck-out", ".buckd", ".pants.d", ".pants.workdir",
    ".stack-work", ".cabal-sandbox", "dist-newstyle", ".cpcache", ".shadow-cljs", ".elixir_ls", ".crystal-cache",
    ".phpunit.cache", ".bloop-cache", ".haxelib-cache",
}

_METADATA = {
    "cmakecache.txt", "cmake_install.cmake", "cpackconfig.cmake", "cpacksourceconfig.cmake",
    ".sconsign.dblite", ".sconsign", ".rustc_info.json", ".build-id", ".swift-build-lock",
    ".flutter-plugins", ".flutter-plugins-dependencies", ".packages",
    ".eslintcache", ".stylelintcache", ".tsbuildinfo", ".ninja_deps", ".ninja_log", ".ninja_deps.tmp",
}

# .obj 也可能是模型，.d 和 .pch 可以是源码，不能仅按这些后缀排除。
_INTERMEDIATE_SUFFIXES = (
    ".tmp", ".temp", ".o", ".lo", ".gch", ".ipch", ".ilk", ".idb",
    ".tlog", ".lastbuildstate", ".unsuccessfulbuild", ".obj.d", ".o.d",
    ".class", ".kotlin_module", ".kotlin_metadata", ".salive",
    ".tsbuildinfo", ".pyc", ".pyo", ".rmeta", ".rcgu.bc", ".rcgu.o", ".swiftdeps",
    ".dill", ".hi", ".dyn_hi", ".dyn_o", ".hie", ".cmx", ".cmi",
    ".cmo", ".cmti", ".cmt", ".elc", ".gcno", ".gcda", ".profraw",
    ".cpp.obj", ".c.obj", ".cxx.obj", ".cc.obj", ".cpp.d", ".c.d", ".cc.d",
    ".resgen.cache", ".assemblyreference.cache", ".assets.cache", ".nuget.g.props", ".nuget.g.targets",
)

_CACHE_PATH = re.compile(
    r"(?:^|/)(?:(?:\.angular|\.astro|\.nest|\.nx|\.vercel|\.yarn)/cache"
    r"|\.kotlin/(?:sessions|errors|daemon|caches|kotlin-daemon|incremental|persistent)"
    r"|\.swiftpm/build|\.cargo/registry/cache|\.expo/web/cache"
    r"|\.build/(?:build\.db|workspace-state\.json|artifacts|checkouts|repositories|plugins)"
    r"|\.build/(?:[^/]+/)?(?:debug|release)"
    r"|\.rustup/tmp|\.mix/compile|\.angular/build|\.yarn/unplugged)(?:/|$)"
)
_OUTPUT_PATH = re.compile(
    r"(?:^|/)(?:(?:build|out)/(?:classes|test-classes|kotlin|kotlincompile|intermediates"
    r"|kotlintransforms|kotlincompiler|kspcaches|caches|\.transforms)"
    r"|out/(?:production|test)|build/(?:temp|bdist)\.[^/]+|build/[^/]+\.build"
    r"|(?:build|out|target)/(?:obj|objs|objects|intermediate|tmp|temp|incremental|cache)"
    r"|cmake-build-[^/]+/(?:build\.ninja|rules\.ninja|makefile|testing)"
    r"|target/(?:classes|test-classes|maven-status|maven-archiver|analysis|streams"
    r"|scala-[^/]+/(?:classes|test-classes|zinc|update)|(?:[^/]+/)?(?:debug|release|profiling)"
    r"/(?:incremental|\.fingerprint|deps|build|\.cargo-lock))"
    r"|obj/(?:debug|release|x64|x86|arm64|project\.(?:assets\.json|nuget\.cache)|[^/]+\.nuget\.[^/]+)"
    r"|(?:debug|release|relwithdebinfo|minsizerel)/[^/]+\.(?:tlog|obj|pdb|idb|ilk|pch)"
    r"|(?:build|target|out|obj|cmake-build-[^/]+)/(?:[^/]+/)*[^/]+\.(?:obj|pdb|d|rsp|cache|dep|ifc|pcm|os|su|pch)"
    r"|deriveddata/[^/]+/(?:build|logs|modulecache|index)|(?:unity|library)/bee|_build/(?:dev|prod|test)"
    r"|go-build\d+|go-link-\d+|(?:tmp|temp)/rustc[a-z0-9]{6})(?:/|$)"
)


@lru_cache(maxsize=16384)
def compiler_file(path):
    path = path.lower()
    parts = path.split("/")
    name = parts[-1]
    if name in _METADATA or name.endswith(_INTERMEDIATE_SUFFIXES) or not _CACHE_DIRS.isdisjoint(parts):
        return True
    if _CACHE_PATH.search(path):
        return True
    match = _OUTPUT_PATH.search(path)
    return bool(match and "src" not in path[:match.start()].split("/"))
