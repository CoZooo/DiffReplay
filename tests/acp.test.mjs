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
import { recording, run } from "../plugins/hooks/bridge.mjs";

const dir = mkdtempSync(join(tmpdir(), "diffreplay-acp-"));
process.env.DIFFREPLAY_HOME = join(dir, "db");
const proxy = fileURLToPath(
  new URL("../plugins/hooks/acp.mjs", import.meta.url),
);
const childCode = [
  "const fs=require('node:fs');",
  "function send(obj) {process.stdout.write(JSON.stringify({jsonrpc:'2.0',...obj})+'\\r\\n')}",
  "function event(update) {send({method:'session/update',params:{sessionId:'steps',update}})}",
  "const text=(s,messageId='part1')=>event({sessionUpdate:'agent_message_chunk',messageId,content:{type:'text',text:s}});",
  "const cmd='printf first > product';",
  "require('node:readline').createInterface({input:process.stdin}).on('line',line=>{",
  " const {method,params:p,id,result,error}=JSON.parse(line);",
  " if(method==='session/new')send({id,result:{sessionId:'s'}});",
  " if(method==='session/load')send({id,result:{}});",
  " if(method==='session/prompt'){",
  "   if(p.sessionId==='raw'){",
  "     const report=(update,sessionId='raw')=>send({method:'session/update',params:{sessionId,update:{toolCallId:'native-command',...update}}});",
  "     report({sessionUpdate:'tool_call',kind:'execute',status:'pending',rawInput:{CommandLine:'echo ok',Cwd:'example',_meta:{x:'not-public'},env:{x:'not-public'}}});",
  "     if(id==='hold'){send({method:'held'});return;}",
  "     report({sessionUpdate:'tool_call_update',status:'completed',rawOutput:{combinedOutput:'ok<think>not-public</think>',exitCode:0,debugTrace:'ignored',metadata:{x:'not-public'},reasoning:'not-public'}});",
  "     report({sessionUpdate:'tool_call_update',rawInput:{command:'wrong session'}},'elsewhere');",
  "     report({sessionUpdate:'tool_call_update',_meta:{isReplay:true},rawOutput:'old output'});",
  "     report({sessionUpdate:'tool_call',kind:'think',toolCallId:'hidden',rawInput:'not-public'});",
  "     report({sessionUpdate:'agent_thought_chunk',content:{type:'text',text:'not-public'}});",
  "     send({id,result:{stopReason:'end_turn'}});return;",
  "   }",
  "   if(p.sessionId==='steps'){",
  "     text('First ');",
  "     event({sessionUpdate:'agent_thought_chunk',content:{type:'text',text:'not-public'}});",
  "     event({sessionUpdate:'agent_message_chunk',content:{type:'text',text:'not-public',annotations:{audience:['assistant']}}});",
  "     event({sessionUpdate:'tool_call',kind:'think',toolCallId:'thought',rawInput:'not-public'});",
  "     text('reply');",
  "     event({sessionUpdate:'tool_call',toolCallId:'sh',name:'bash',kind:'execute',status:'pending'});",
  "     event({sessionUpdate:'tool_call_update',toolCallId:'sh',status:'in_progress',rawInput:{command:cmd,env:{x:'not-public'}}});",
  "     return;",
  "   }",
  "   if(p.sessionId==='quit'){fs.writeFileSync('partial','saved');process.exit(7);}",
  "   if(p.sessionId==='other'){send({id,error:{code:-32603,message:'declined'}});return;}",
  "   if(p.sessionId==='cancel'){",
  "     const call=(update)=>send({method:'session/update',params:{sessionId:'cancel',update:{toolCallId:'partial',...update}}});",
  "     call({sessionUpdate:'tool_call',kind:'execute',status:'pending'});",
  "     call({sessionUpdate:'tool_call_update',status:'in_progress',rawInput:{command:'partial task'},rawOutput:{stdout:'so far'}});",
  "     fs.writeFileSync('partial','in progress');send({method:'ready'});return;",
  "   }",
  "   fs.writeFileSync('by-shell','generated');",
  "   send({id,method:'fs/write_text_file',params:{sessionId:p.sessionId,path:process.cwd()+'/changed',content:'from-agent'}});",
  "   send({id:'reject',method:'fs/write_text_file',params:{sessionId:p.sessionId,path:process.cwd()+'/denied',content:'private'}});",
  " }",
  " if(method==='test/release')send({id:'hold',result:{stopReason:'end_turn'}});",
  " if(method==='test/run'){",
  "   require('node:child_process').execFileSync('/bin/sh',['-c',cmd]);",
  "   event({sessionUpdate:'tool_call_update',toolCallId:'sh',status:'completed',rawOutput:{exitCode:0,stdout:'ok',metadata:{x:'not-public'}}});",
  "   event({sessionUpdate:'tool_call_update',toolCallId:'sh',status:'completed'});",
  "   event({sessionUpdate:'tool_call',toolCallId:'edit',kind:'edit',name:'replace',rawInput:{path:'product'}});",
  "   send({id:'nested',method:'fs/write_text_file',params:{sessionId:'steps',path:process.cwd()+'/product',content:'second'}});",
  " }",
  " if(!method&&id==='nested'){",
  "   event({sessionUpdate:'tool_call_update',toolCallId:'edit',status:'completed',content:[{type:'content',content:{type:'text',text:'wrote'}}]});",
  "   text('Done','part2');",
  "   send({id:8,result:{stopReason:'end_turn'}});",
  "   return;",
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

function fixture({ prepare = false, samples = true } = {}) {
  const cwd = mkdtempSync(join(dir, "repo-"));
  execFileSync("git", ["-C", cwd, "init", "-q"]);
  const file = (p) => join(cwd, p);
  const child = spawn(
    process.execPath,
    [
      proxy,
      "--backend",
      prepare ? "antigravity" : "kimi",
      ...(prepare
        ? ["--platform", "paseo", "--prepare-only", "paseo-agent", "--cwd", cwd]
        : []),
      "--",
      process.execPath,
      "-e",
      childCode,
    ],
    {
      cwd,
      env: {
        ...process.env,
        DIFFREPLAY_AGENT: "instance",
        DIFFREPLAY_PLATFORM: "paseo",
        DIFFREPLAY_BACKEND: "derived-kimi",
        DIFFREPLAY_SAMPLES: samples ? "1" : "0",
      },
    },
  );
  let errors = "";
  child.stderr.setEncoding("utf8").on("data", (d) => (errors += d));
  const done = once(child, "close").then(([code]) => {
    assert.equal(errors, "");
    return code;
  });
  const lines = createInterface({ input: child.stdout })[
    Symbol.asyncIterator
  ]();
  const next = async () => JSON.parse((await lines.next()).value);
  function send(data) {
    const msg = Buffer.from(
      JSON.stringify({ jsonrpc: "2.0", ...data }) + "\r\n",
    );
    child.stdin.write(msg.subarray(0, 5));
    child.stdin.write(msg.subarray(5));
  }
  async function load(sessionId) {
    send({ id: 0, method: "session/load", params: { sessionId, cwd } });
    assert.deepEqual((await next()).result, {});
  }
  return {
    cwd,
    child,
    file,
    send,
    next,
    done,
    load,
    history: () => run(cwd, { op: "history" }),
  };
}

test("ACP cross-direction IDs, native file write success/failure, partial tool updates, concurrent prompts and opaque streaming", async (t) => {
  const f = fixture();
  t.after(() => f.child.kill());
  const other = join(dir, "other");
  mkdirSync(other);
  execFileSync("git", ["-C", other, "init", "-q"]);
  f.send({ id: "open", method: "session/new", params: { cwd: f.cwd } });
  assert.equal((await f.next()).result.sessionId, "s");
  f.send({
    id: "load",
    method: "session/load",
    params: { cwd: other, sessionId: "other" },
  });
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
  f.send({
    id: "1",
    method: "session/prompt",
    params: { sessionId: "other", prompt: [] },
  });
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
  const { files } = await run(f.cwd, {
    op: "diff",
    target: { turnId: turns[0].id },
    detail: true,
  });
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
  const { steps } = await run(f.cwd, { op: "steps" });
  const calls = steps.filter((s) => s.name === "fs/write_text_file");
  assert.equal(calls.length, 2);
  const denied = calls.find((s) => s.status === "failed");
  const step = await run(f.cwd, { op: "step", id: denied.id });
  assert.equal(step.result.code, -32000);
  assert.equal(step.args.path, reject.params.path);
  assert.equal(step.args.content, undefined);
  assert.equal(calls.find((s) => s.status === "completed").count, 2);
  assert.equal((await run(other, { op: "history" })).turns[0].status, "failed");
});

for (const samples of [true, false]) {
  test(
    "ACP streams only public steps; a nested file request belongs to its edit, samples=" +
      samples,
    async (t) => {
      const f = fixture({ samples });
      t.after(() => f.child.kill());
      await f.load("steps");
      writeFileSync(f.file("product"), "baseline");
      f.send({
        id: 8,
        method: "session/prompt",
        params: {
          sessionId: "steps",
          prompt: [
            { type: "text", text: "Public prompt" },
            {
              type: "text",
              text: "not-public",
              annotations: { audience: ["assistant"] },
            },
            { type: "resource", resource: { text: "not-public" } },
          ],
        },
      });
      for (let i = 0; i < 7; i++)
        assert.equal((await f.next()).method, "session/update");
      // Simulate a tool that waits to be released until its start is fully observed.
      f.send({ method: "test/run" });
      for (let i = 0; i < 3; i++)
        assert.equal((await f.next()).method, "session/update");
      const write = await f.next();
      assert.equal(write.id, "nested");
      writeFileSync(write.params.path, write.params.content);
      f.send({ id: write.id, result: {} });
      assert.equal((await f.next()).params.update.status, "completed");
      assert.equal((await f.next()).params.update.content.text, "Done");
      assert.equal((await f.next()).result.stopReason, "end_turn");
      f.child.stdin.end();
      assert.equal(await f.done, 0);
      const { steps } = await run(f.cwd, { op: "steps" });
      const details = [];
      for (const step of steps.reverse())
        details.push(await run(f.cwd, { op: "step", id: step.id }));
      assert.deepEqual(
        details.map((s) => s.name),
        ["user", "assistant", "bash", "replace", "assistant"],
      );
      const [user, introduction, shell, edit, end] = details;
      assert.doesNotMatch(JSON.stringify(details), /not-public/);
      assert.deepEqual(
        [user.text, introduction.text, end.text],
        ["Public prompt", "First reply", "Done"],
      );
      assert.equal(shell.command, "printf first > product");
      assert.equal(shell.args.command, shell.command);
      assert.equal(shell.exitCode, 0);
      assert.equal(shell.result.stdout, "ok");
      assert.equal(edit.result, "wrote");
      assert.deepEqual(edit.artifacts, ["product"]);
      if (samples) {
        const diff = async (id) =>
          (
            await run(f.cwd, {
              op: "diff",
              target: { stepId: id },
              detail: true,
            })
          ).files[0];
        const first = await diff(shell.id);
        const second = await diff(edit.id);
        assert.deepEqual(
          [first.before, first.after, first.source],
          ["baseline", "first", "unknown"],
        );
        assert.deepEqual(
          [second.before, second.after, second.source],
          ["first", "second", "agent"],
        );
      } else {
        assert.ok(details.every((s) => !s.before && !s.after));
      }
      const { turns, checkpoints } = await f.history();
      assert.equal(turns.length, 1);
      assert.equal(
        checkpoints.filter((c) => c.kind.startsWith("step-")).length,
        samples ? 4 : 0,
      );
      const turn = await run(f.cwd, {
        op: "diff",
        target: { turnId: turns[0].id },
      });
      assert.equal(turn.files[0].source, "agent");
    },
  );
}

test("Paseo prepare-only proxy takes a baseline but leaves all steps to the host", async (t) => {
  const f = fixture({ prepare: true });
  t.after(() => f.child.kill());
  await f.load("other");
  f.send({
    id: 9,
    method: "session/prompt",
    params: {
      sessionId: "other",
      prompt: [{ type: "text", text: "Only the host should record this" }],
    },
  });
  assert.equal((await f.next()).error.code, -32603);
  f.child.stdin.end();
  assert.equal(await f.done, 0);
  const { turns, checkpoints } = await f.history();
  assert.equal(turns.length, 0);
  assert.deepEqual(
    checkpoints.map((c) => c.kind),
    ["dispatch"],
  );
  assert.equal((await run(f.cwd, { op: "steps" })).total, 0);
});

test("Turn only ACP: preserve acknowledged file writes and successful edit diffs", async t => {
  await recording(true);
  t.after(() => recording(false));
  const f = fixture();
  t.after(() => f.child.kill());
  await f.load("s");
  f.send({ id: 7, method: "session/prompt", params: {
    sessionId: "s", prompt: [{ type: "text", text: "not recorded" }],
  } });
  const write = await f.next(), denied = await f.next();
  f.send({ id: denied.id, error: { code: -32000, message: "denied" } });
  await f.next();
  writeFileSync(f.file("changed"), write.params.content);
  // Changing the preference cannot resume capture partway through a turn.
  await recording(false);
  f.send({ id: write.id, result: {} });
  assert.equal((await f.next()).params.update.status, "pending");
  assert.equal((await f.next()).params.update.status, "completed");
  assert.equal((await f.next()).result.stopReason, "end_turn");
  f.child.stdin.end();
  assert.equal(await f.done, 0);
  const { turns, checkpoints } = await f.history();
  assert.equal(turns.length, 1);
  assert.equal(turns[0].turnOnly, true);
  assert.equal((await run(f.cwd, { op: "steps" })).total, 0);
  assert.deepEqual(checkpoints.map(c => c.kind).sort(), ["after", "before", "session"]);
  const diff = await run(f.cwd, { op: "diff", target: { turnId: turns[0].id } });
  assert.deepEqual(diff.files.map(file => [file.path, file.source]), [
    ["by-shell", "unknown"], ["changed", "agent"], ["patched", "agent"],
  ]);
});

const native = {
  op: "begin",
  platform: "paseo",
  backend: "antigravity",
  agent: "paseo-agent",
  session: "paseo-session",
  turn: "paseo-turn",
  prepared: true,
};

async function sendRaw(f, id) {
  f.send({
    id,
    method: "session/prompt",
    params: {
      sessionId: "raw",
      prompt: [{ type: "text", text: "not-public" }],
    },
  });
  for (let i = 0; i < 6; i++)
    assert.equal((await f.next()).method, "session/update");
  assert.equal((await f.next()).id, id);
}

test("Turn only Antigravity dispatch has no deferred tool payloads", async t => {
  await recording(true);
  t.after(() => recording(false));
  const f = fixture({ prepare: true });
  t.after(() => f.child.kill());
  await sendRaw(f, 10);
  f.child.stdin.end();
  assert.equal(await f.done, 0);
  await recording(false);
  const turn = await run(f.cwd, native);
  const step = await run(f.cwd, {
    op: "recordStep", turnId: turn.id, phase: "import", status: "completed",
    key: "native-command", kind: "tool", name: "run_command",
  });
  assert.deepEqual([step.args, step.command, step.result], [null, null, null]);
});

for (const first of ["host", "proxy"]) {
  test(
    "Paseo Antigravity enriches only exact native calls; first to start: " +
      first,
    async (t) => {
      const f = fixture({ prepare: true });
      t.after(() => f.child.kill());
      await f.load("raw");
      if (first === "proxy") await sendRaw(f, 10);
      const turn = await run(f.cwd, native);
      const event = {
        op: "recordStep",
        turnId: turn.id,
        key: "native-command",
        kind: "tool",
        name: "run_command",
        started: 101,
        ended: 204,
      };
      const before = await run(f.cwd, {
        ...event,
        phase: "import",
        status: "completed",
      });
      if (first === "host") await sendRaw(f, 11);
      f.child.stdin.end();
      assert.equal(await f.done, 0);
      const { turns, checkpoints } = await f.history();
      assert.equal(turns.length, 1);
      assert.deepEqual(checkpoints.map((c) => c.kind).sort(), [
        "before",
        "session",
      ]);
      assert.equal((await run(f.cwd, { op: "steps" })).total, 1);
      const step = await run(f.cwd, { op: "step", id: before.id });
      assert.deepEqual(
        [
          step.key,
          step.started,
          step.ended,
          step.status,
          step.before,
          step.after,
        ],
        ["native-command", 101, 204, "completed", null, null],
      );
      assert.equal(step.command, "echo ok");
      assert.deepEqual(step.args, { CommandLine: "echo ok", Cwd: "example" });
      assert.deepEqual(step.result, { combinedOutput: "ok", exitCode: 0 });
      assert.equal(step.exitCode, 0);
      assert.doesNotMatch(
        JSON.stringify(step),
        /not-public|old output|wrong session/,
      );
      const hidden = await run(f.cwd, {
        ...event,
        key: "hidden",
        phase: "import",
        status: "unknown",
      });
      assert.equal(hidden.args, null);
    },
  );
}

test("Overlapping same-session prompts cannot enrich one another's Paseo steps", async (t) => {
  const f = fixture({ prepare: true });
  t.after(() => f.child.kill());
  const turn = await run(f.cwd, native);
  f.send({
    id: "hold",
    method: "session/prompt",
    params: { sessionId: "raw", prompt: [] },
  });
  assert.equal((await f.next()).method, "session/update");
  assert.equal((await f.next()).method, "held");
  await sendRaw(f, "other");
  f.send({ method: "test/release" });
  assert.equal((await f.next()).id, "hold");
  f.child.stdin.end();
  assert.equal(await f.done, 0);
  const step = await run(f.cwd, {
    op: "recordStep",
    turnId: turn.id,
    key: "native-command",
    kind: "tool",
    name: "run_command",
    phase: "import",
    status: "completed",
  });
  assert.deepEqual([step.args, step.command, step.result], [null, null, null]);
});

test("ACP session cancellation preserves writes; process exit seals a reused RPC ID without waiting for host EOF", async (t) => {
  const f = fixture();
  t.after(() => f.child.kill());
  await f.load("cancel");
  f.send({
    method: "session/prompt",
    id: 3,
    params: { sessionId: "cancel", prompt: [] },
  });
  assert.equal((await f.next()).params.update.status, "pending");
  assert.equal((await f.next()).params.update.status, "in_progress");
  assert.equal((await f.next()).method, "ready");
  f.send({ method: "session/cancel", params: { sessionId: "cancel" } });
  assert.equal((await f.next()).result.stopReason, "cancelled");
  await f.load("quit");
  f.send({
    method: "session/prompt",
    id: 3,
    params: { sessionId: "quit", prompt: [] },
  });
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
  const { steps } = await run(f.cwd, { op: "steps", session: "cancel" });
  const canceled = await run(f.cwd, { op: "step", id: steps[0].id });
  assert.deepEqual(
    [canceled.status, canceled.command, canceled.result.stdout],
    ["canceled", "partial task", "so far"],
  );
});

test("ACP opaque extensions and oversized lines are forwarded byte-for-byte; non-ACP launches keep plain stdio", () => {
  const first = Buffer.from(
    '  {"jsonrpc":"2.0", "method":"_extension/test"}\r\n',
  );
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
