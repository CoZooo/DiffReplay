// Round-trip real stdio JSON-RPC through the proxy and exercise the on-disk tracker.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { run } from "../plugins/hooks/bridge.mjs";

const dir = mkdtempSync(join(tmpdir(), "diffreplay-acp-"));
process.env.DIFFREPLAY_HOME = join(dir, "db");
const proxy = fileURLToPath(new URL("../plugins/hooks/acp.mjs", import.meta.url));
const childCode = [
  "const fs=require('node:fs');",
  "function send(obj) {process.stdout.write(JSON.stringify({jsonrpc:'2.0',...obj})+'\\r\\n')}",
  "require('node:readline').createInterface({input:process.stdin}).on('line',line=>{",
  " const {method,params:p,id,result,error}=JSON.parse(line);",
  " if(method==='session/new')send({id,result:{sessionId:'s'}});",
  " if(method==='session/load')send({id,result:{}});",
  " if(method==='session/prompt'){",
  "   if(p.sessionId==='quit'){fs.writeFileSync('partial','saved');process.exit(7);}",
  "   if(p.sessionId==='other'){send({id,error:{code:-32603,message:'declined'}});return;}",
  "   if(p.sessionId==='cancel'){fs.writeFileSync('partial','in progress');send({method:'ready'});return;}",
  "   fs.writeFileSync('by-shell','generated');",
  "   send({id,method:'fs/write_text_file',params:{sessionId:p.sessionId,path:process.cwd()+'/changed',content:'from-agent'}});",
  "   send({id:'reject',method:'fs/write_text_file',params:{sessionId:p.sessionId,path:process.cwd()+'/denied',content:'private'}});",
  " }",
  " if(method==='session/cancel')send({id:3,result:{stopReason:'cancelled'}});",
  " if(!method&&error)send({method:'ack',params:{code:error.code}});",
  " if(!method&&result){",
  "   fs.writeFileSync('patched','new');",
  "   const update = payload=>send({method:'session/update',params:{sessionId:'s',update:{toolCallId:'t',...payload}}});",
  "   update({sessionUpdate:'tool_call',kind:'edit',status:'pending',content:[{type:'diff',path:process.cwd()+'/patched',newText:'new'}]});",
  "   update({sessionUpdate:'tool_call_update',status:'completed'});",
  "   send({id,result:{stopReason:'end_turn'}});",
  " }",
  " if(method==='echo')send({id,result:p});",
  "})",
].join("\n");

function fixture() {
  const cwd = mkdtempSync(join(dir, "repo-"));
  execFileSync("git", ["-C", cwd, "init", "-q"]);
  const file = (p) => join(cwd, p);
  const child = spawn(
    process.execPath,
    [proxy, "--backend", "kimi", "--", process.execPath, "-e", childCode],
    {
      cwd,
      env: {
        ...process.env,
        DIFFREPLAY_AGENT: "instance",
        DIFFREPLAY_PLATFORM: "paseo",
        DIFFREPLAY_BACKEND: "derived-kimi",
      },
    },
  );
  let errors = "";
  child.stderr.setEncoding("utf8").on("data", (d) => (errors += d));
  const done = once(child, "close").then(([code]) => {
    assert.equal(errors, "");
    return code;
  });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const next = async () => JSON.parse((await lines.next()).value);
  function send(data) {
    const msg = Buffer.from(JSON.stringify({ jsonrpc: "2.0", ...data }) + "\r\n");
    child.stdin.write(msg.subarray(0, 5));
    child.stdin.write(msg.subarray(5));
  }
  async function load(sessionId) {
    send({ id: 0, method: "session/load", params: { sessionId, cwd } });
    assert.deepEqual((await next()).result, {});
  }
  return { cwd, child, file, send, next, done, load, history: () => run(cwd, { op: "history" }) };
}

test("ACP cross-direction IDs, native file write success/failure, partial tool updates, concurrent prompts and opaque streaming", async (t) => {
  const f = fixture();
  t.after(() => f.child.kill());
  const other = join(dir, "other");
  mkdirSync(other);
  execFileSync("git", ["-C", other, "init", "-q"]);
  f.send({ id: "open", method: "session/new", params: { cwd: f.cwd } });
  assert.equal((await f.next()).result.sessionId, "s");
  f.send({ id: "load", method: "session/load", params: { cwd: other, sessionId: "other" } });
  await f.next();
  const opaque = { text: "✦".repeat(100000) };
  f.send({ id: "echo", method: "echo", params: opaque });
  assert.deepEqual((await f.next()).result, opaque);
  writeFileSync(f.file("changed"), "before");
  f.send({
    id: 1,
    method: "session/prompt",
    params: { sessionId: "s", prompt: [{ type: "text", text: "private" }] },
  });
  const write = await f.next(),
    reject = await f.next();
  assert.equal(write.id, 1);
  assert.equal(reject.id, "reject");
  // Same lexical ID, different JSON type, distinct workspace, earlier response.
  f.send({ id: "1", method: "session/prompt", params: { sessionId: "other", prompt: [] } });
  assert.equal((await f.next()).error.code, -32603);
  writeFileSync(f.file("denied"), "manual");
  f.send({ id: reject.id, error: { code: -32000, message: "client refused" } });
  assert.equal((await f.next()).params.code, -32000);
  writeFileSync(f.file("changed"), write.params.content);
  f.send({ id: write.id, result: {} });
  assert.equal((await f.next()).params.update.status, "pending");
  assert.equal((await f.next()).params.update.status, "completed");
  assert.equal((await f.next()).result.stopReason, "end_turn");
  f.child.stdin.end();
  assert.equal(await f.done, 0);
  const { turns } = await f.history();
  assert.equal(turns.length, 1);
  assert.equal(turns[0].platform, "paseo");
  assert.equal(turns[0].backend, "derived-kimi");
  assert.equal(turns[0].agent, "instance");
  assert.equal(turns[0].status, "completed");
  const { files } = await run(f.cwd, { op: "diff", target: { turnId: turns[0].id }, detail: true });
  assert.deepEqual(
    files.map((x) => [x.path, x.source]),
    [
      ["by-shell", "unknown"],
      ["changed", "agent"],
      ["denied", "unknown"],
      ["patched", "agent"],
    ],
  );
  assert.equal(files[1].before, "before");
  assert.equal((await run(other, { op: "history" })).turns[0].status, "failed");
});

test("ACP session cancellation preserves writes; process exit seals a reused RPC ID without waiting for host EOF", async (t) => {
  const f = fixture();
  t.after(() => f.child.kill());
  await f.load("cancel");
  f.send({ method: "session/prompt", id: 3, params: { sessionId: "cancel", prompt: [] } });
  assert.equal((await f.next()).method, "ready");
  f.send({ method: "session/cancel", params: { sessionId: "cancel" } });
  assert.equal((await f.next()).result.stopReason, "cancelled");
  await f.load("quit");
  f.send({ method: "session/prompt", id: 3, params: { sessionId: "quit", prompt: [] } });
  assert.equal(await f.done, 7);
  assert.equal(readFileSync(f.file("partial"), "utf8"), "saved");
  const { turns } = await f.history();
  assert.deepEqual(
    turns.map((x) => [x.status, x.count]),
    [
      ["interrupted", 1],
      ["canceled", 1],
    ],
  );
});

test("ACP opaque extensions and oversized lines are forwarded byte-for-byte; non-ACP launches keep plain stdio", () => {
  const first = Buffer.from('  {"jsonrpc":"2.0", "method":"_extension/test"}\r\n');
  const frame = Buffer.concat([
    first,
    Buffer.alloc(8 * 1024 * 1024 + 1, 65),
    Buffer.from("\ninvalid-json\r\nend"),
  ]);
  const echoed = execFileSync(
    process.execPath,
    [proxy, "--", process.execPath, "-e", "process.stdin.pipe(process.stdout)"],
    {
      input: frame,
      maxBuffer: frame.length + 512,
      timeout: 10000,
    },
  );
  assert.ok(frame.equals(echoed));
  const direct = execFileSync(process.execPath, [
    proxy,
    "--only",
    "acp",
    "--",
    process.execPath,
    "--version",
  ]);
  assert.equal(direct.toString().trim(), process.version);
});
