import { spawn } from "node:child_process";
import { isAbsolute } from "node:path";

// Paseo evaluates server bundles without a source directory. Supply the same
// isolated, in-memory stdlib package to all hosts, independent of their cwd.
const bootstrap = `
import sys,json,zlib,base64,importlib.abc,importlib.util
files=json.loads(zlib.decompress(base64.b64decode(sys.stdin.buffer.readline())))
class Embedded(importlib.abc.MetaPathFinder,importlib.abc.Loader):
    def find_spec(self,name,path,target=None):
        if name=="core" or (name.startswith("core.") and name[5:]+".py" in files):
            return importlib.util.spec_from_loader(name,self,is_package=name=="core")
    def exec_module(self,module):
        key=module.__name__[5:]+".py"
        if key in files:
            exec(compile(files[key],"core/"+key,"exec"),module.__dict__)
sys.meta_path.insert(0,Embedded())
from core.main import cli
cli()
`;
export function run(root, request) {
  return new Promise((resolve, reject) => {
    const lang = locale(request.lang);
    if (!isAbsolute(root)) throw new Error(tr("bridge.path", {}, lang));
    const input = JSON.stringify({ ...request, lang });
    const child = spawn(
      process.env.DIFFREPLAY_PYTHON || "python3",
      ["-I", "-B", "-c", bootstrap, root],
      {
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
        // Keep blocking launch hooks within their host deadline. SQLite
        // rolls back a preflight interrupted before COMMIT.
        timeout:
          request.op === "prepare"
            ? 4000
            : request.event === "prepare"
              ? 2300
              : 0,
      },
    );
    const out = [],
      err = [];
    child.stdout.on("data", (chunk) => out.push(chunk));
    child.stderr.on("data", (chunk) => err.push(chunk));
    child.once("error", (error) =>
      reject(
        error.code === "ENOENT"
          ? new Error(tr("bridge.python", {}, lang))
          : error,
      ),
    );
    child.stdin.on("error", (error) => {
      if (error.code !== "EPIPE") reject(error);
    });
    child.once("close", (code) => {
      if (code !== 0)
        return reject(
          new Error(
            Buffer.concat(err).toString().trim() ||
              tr("bridge.exited", { code }, lang),
          ),
        );
      try {
        resolve(JSON.parse(Buffer.concat(out).toString()));
      } catch (error) {
        reject(error);
      }
    });
    child.stdin.end("__PYTHON_SOURCES__\n" + input);
  });
}
