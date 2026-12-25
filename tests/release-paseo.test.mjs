import { test } from "node:test";
import assert from "node:assert/strict";
import { submitPaseo } from "../.github/scripts/paseo.mjs";

const env = {
  GITHUB_REPOSITORY: "CoZooo/DiffReplay",
  RELEASE_SHA: "a".repeat(40),
  RELEASE_TAG: "v1.0.2",
  PASEO_TOKEN: "mock-only",
  DRY_RUN: "false",
};
const artifact = {
  kind: "git",
  remote: "https://github.com/cozooo/diffreplay.git",
  pluginPath: "plugins/paseo",
  commit: "b".repeat(40),
  tag: "v1.0.1",
};
const source = "https://github.com/CoZooo/DiffReplay/tree/v1.0.2/plugins/paseo";
const submission = `### Source

${source}

### Categories

- [ ] Daemon management
- [ ] Themes
- [ ] Providers
- [ ] Orchestration
- [x] Git
- [x] Workspaces
- [ ] Sidebar
- [ ] Extras
- [x] Utils`;

function registry(t, { listing = artifact, open = [], closed = [], status = 201 } = {}) {
  const posts = [],
    messages = [],
    auth = [];
  t.mock.method(console, "log", (msg) => messages.push(msg));
  async function send(url, { redirect, method, headers, body }) {
    assert.equal(redirect, "error");
    assert.ok(url.startsWith("https://api.github.com/repos/getpaseo/plugins/"));
    auth.push(headers.Authorization);
    const { pathname, searchParams } = new URL(url);
    if (method === "POST") {
      assert.equal(pathname, "/repos/getpaseo/plugins/issues");
      posts.push(JSON.parse(body));
      return Response.json({ number: 7812 }, { status });
    }
    if (pathname.includes("contents/")) {
      if (!listing) return Response.json({}, { status: 404 });
      const content = Buffer.from(JSON.stringify({ artifact: listing })).toString("base64");
      return Response.json({ content });
    }
    const rows = searchParams.get("state") === "open" ? open : closed;
    const page = Number(searchParams.get("page"));
    return Response.json(rows.slice(100 * (page - 1), 100 * page));
  }
  return { posts, auth, messages, send };
}

test("Paseo: match the issue form with one tagged source URL and do not repost on retry", async (t) => {
  const open = [];
  const { posts, auth, send } = registry(t, { open });
  assert.equal(await submitPaseo(env, send), "submitted");
  assert.ok(auth.every((value) => value === "Bearer mock-only"));
  assert.deepEqual(posts, [
    {
      title: "Diff Replay v1.0.2",
      body: submission,
    },
  ]);
  open.push({ number: 7812, ...posts[0] });
  assert.equal(await submitPaseo(env, send), "pending");
  assert.equal(posts.length, 1);
});

test("Paseo: a pending first submission or review takes precedence over a missing registry file", async (t) => {
  const open = Array(100).fill({ title: "Other plugin" });
  open.push({ number: 7277, title: "Review DiffReplay", pull_request: {} });
  const { posts, messages, send } = registry(t, { listing: null, open });
  assert.equal(await submitPaseo(env, send), "pending");
  assert.match(messages[0], /plugins\/pull\/7277/);
  open.pop();
  open.push({ number: 7276, title: "Submission", body: source.replace("v1.0.2", "master") });
  assert.equal(await submitPaseo(env, send), "pending");
  assert.match(messages[1], /plugins\/issues\/7276/);
  open.pop();
  assert.equal(await submitPaseo(env, send), "missing");
  assert.equal(posts.length, 0);
});

test("Paseo: dry run and missing credentials never post and include the manual form", async (t) => {
  const { posts, send, messages, auth } = registry(t);
  for (const flags of [{ DRY_RUN: "true" }, { DRY_RUN: undefined }, { PASEO_TOKEN: "" }]) {
    assert.equal(await submitPaseo({ ...env, ...flags }, send), "manual");
  }
  assert.ok(auth.every((value) => !value));
  assert.ok(
    messages.every((msg) =>
      msg.includes(encodeURIComponent(source)) && msg.includes(submission) && !msg.includes("mock-only"),
    ),
  );
  assert.equal(posts.length, 0);
});

test("Paseo: do not reopen closed submissions for this release", async (t) => {
  const closed = [{ title: "DiffReplay", number: 1234, body: "### Source\n\n" + source }];
  const { posts, send } = registry(t, { closed });
  assert.equal(await submitPaseo(env, send), "closed");
  closed[0].body = "Commit: " + env.RELEASE_SHA;
  assert.equal(await submitPaseo(env, send), "closed");
  assert.equal(posts.length, 0);
});

test("Paseo: skip accepted commits, same or newer tags; reject wrong sources and invalid inputs", async (t) => {
  const listing = { ...artifact, commit: env.RELEASE_SHA };
  const { posts, send } = registry(t, { listing });
  assert.equal(await submitPaseo(env, send), "listed");
  listing.commit = artifact.commit;
  for (listing.tag of [env.RELEASE_TAG, "v1.0.10"]) {
    assert.equal(await submitPaseo(env, send), "skip");
  }
  listing.pluginPath = "plugins/other";
  await assert.rejects(submitPaseo(env, send), /identity/);
  for (const bad of [
    { GITHUB_REPOSITORY: "fork/repo" },
    { RELEASE_TAG: "v1.2.3\n### Source" },
    { RELEASE_SHA: "a" },
  ]) {
    await assert.rejects(submitPaseo({ ...env, ...bad }, send), /Expected/);
  }
  assert.equal(posts.length, 0);
});

test("Paseo: ambiguous POST failures provide a manual fallback and never repost", async (t) => {
  const { posts, messages, send } = registry(t, { status: 503 });
  await assert.rejects(submitPaseo(env, send), /HTTP 503/);
  assert.equal(posts.length, 1);
  assert.match(messages[0], /existing submissions/);
});
