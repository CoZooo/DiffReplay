import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const registry = "getpaseo/plugins";
const api = "https://api.github.com/repos/" + registry;
const web = "https://github.com/" + registry;
const repository = "CoZooo/DiffReplay";
const pluginPath = "plugins/paseo";
const remote = "https://github.com/" + repository;
const sourcePath = "plugins/cozooo/diffreplay.json";
const stable = /^v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/;
const sha = /^[0-9a-f]{40}$/;

// Read the issues collection (which includes PRs), not the eventually indexed
// search API. A retry can happen immediately after an interrupted POST.
async function issues(request, filter) {
  const entries = [];
  for (let page = 1; ; page++) {
    const batch = await request(`issues?${filter}&per_page=100&page=${page}`);
    if (!Array.isArray(batch)) throw Error("Unknown issue list format");
    entries.push(
      ...batch.filter(
        ({ title, body }) =>
          /\bdiff ?replay\b/i.test(title) || /github\.com\/cozooo\/diffreplay\b/i.test(body),
      ),
    );
    if (batch.length < 100) return entries;
  }
}

function link({ number, pull_request }) {
  if (!Number.isSafeInteger(number)) throw Error("Invalid GitHub issue number");
  return `[#${number}](${web}/${pull_request ? "pull" : "issues"}/${number})`;
}

export async function submitPaseo(env, send = fetch) {
  const { GITHUB_REPOSITORY: repo, RELEASE_TAG: tag, RELEASE_SHA: commit } = env;
  if (repo !== repository || !stable.test(tag) || !sha.test(commit))
    throw Error("Expected CoZooo/DiffReplay, a stable vX.Y.Z tag and its full commit SHA.");

  const token = env.PASEO_TOKEN?.trim();
  const dry = env.DRY_RUN !== "false";
  const title = "Diff Replay " + tag;
  const source = `${remote}/tree/${tag}/${pluginPath}`;
  // Match getpaseo/plugins' submit-plugin.yml: Source is a single-line input.
  const body = [
    "### Source",
    "",
    source,
    "",
    "### Categories",
    "",
    "- [ ] Daemon management",
    "- [ ] Themes",
    "- [ ] Providers",
    "- [ ] Orchestration",
    "- [x] Git",
    "- [x] Workspaces",
    "- [ ] Sidebar",
    "- [ ] Extras",
    "- [x] Utils",
  ].join("\n");
  const form = new URLSearchParams({ template: "submit-plugin.yml", title, source });
  const manual = `[Open the submission form](${web}/issues/new?${form}). Check Git, Workspaces and Utils.\n\n${body}`;
  function report(status, message) {
    const heading = `### Paseo · ${tag}${dry ? " (dry run)" : ""}`;
    const summary = heading + "\n\n" + message + "\n";
    if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, summary);
    console.log(summary);
    return status;
  }

  async function request(path, issue) {
    const headers = { Accept: "application/vnd.github+json" };
    if (token && !dry) headers.Authorization = "Bearer " + token;
    if (issue) headers["Content-Type"] = "application/json";
    // No redirection or POST retries: GitHub may have accepted the request.
    const response = await send(api + "/" + path, {
      method: issue ? "POST" : "GET",
      headers,
      body: issue ? JSON.stringify(issue) : undefined,
      signal: AbortSignal.timeout(15000),
      redirect: "error",
    });
    if (response.status === 404 && path.startsWith("contents/")) return null;
    if (!response.ok) throw Error("GitHub HTTP " + response.status);
    return response.json();
  }

  try {
    const file = await request("contents/" + sourcePath + "?ref=main");
    const record = file && JSON.parse(Buffer.from(file.content, "base64").toString("utf8"));
    if (record) {
      const artifact = record.artifact;
      if (
        artifact?.kind !== "git" ||
        artifact.pluginPath !== pluginPath ||
        artifact.remote?.replace(/\.git$/, "").toLowerCase() !== remote.toLowerCase() ||
        !sha.test(artifact.commit)
      )
        throw Error("Unexpected Paseo listing identity");
      const listing = `[Registry record](${web}/blob/main/${sourcePath})`;
      if (artifact.commit === commit) return report("listed", `${listing} already pins ${commit}.`);
      if (
        artifact.tag &&
        stable.test(artifact.tag) &&
        artifact.tag.localeCompare(tag, "en", { numeric: true }) >= 0
      )
        return report(
          "skip",
          `${listing} already lists this tag or a newer one. Check its commit manually.`,
        );
    }

    const active = await issues(request, "state=open");
    if (active.length)
      return report(
        "pending",
        `Existing review: ${active.map(link).join(", ")}. Rerun after review if ${commit} is still unlisted.`,
      );

    const previous = await issues(request, "state=closed&creator=CoZooo");
    const duplicate = previous.find((item) => {
      const content = (item.body || "").toLowerCase();
      return (
        content.includes(commit) ||
        content.includes(source.toLowerCase()) ||
        item.title.toLowerCase().split(/\s+/).includes(tag)
      );
    });
    if (duplicate)
      return report(
        "closed",
        `A submission for this release was already closed: ${link(duplicate)}. Review the outcome there.`,
      );

    if (!record)
      return report(
        "missing",
        "No existing Git listing found. Check the original submission before proceeding.\n\n" +
          manual,
      );
    if (dry || !token)
      return report(
        "manual",
        (dry ? "Preview only." : "No PASEO_TOKEN configured.") + "\n\n" + manual,
      );

    const created = await request("issues", { title, body });
    return report("submitted", "Submitted for review: " + link(created));
  } catch (error) {
    report(
      "error",
      "Check [existing submissions](" + web + "/issues?q=DiffReplay) before retrying.\n\n" + manual,
    );
    throw error;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  await submitPaseo(process.env);
