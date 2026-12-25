#!/usr/bin/env node
import { config, profiles } from "./profiles.mjs";
import { receive } from "./events.mjs";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";

async function enabled(profile) {
  if (process.env.DIFFREPLAY_HOST_CAPTURE === "1") return false;
  if (process.argv[4] !== "--managed") return true;
  const marker = process.argv[5] || profile;
  if (marker !== profile && !(profile === "codex" && /^codex-[a-f0-9]{12}$/.test(marker))) return false;
  const state = JSON.parse(
    await readFile(new URL("../" + marker + ".json", import.meta.url), "utf8"),
  );
  const host = process.env.DIFFREPLAY_PLATFORM;
  if (host) return state.hosts.includes(host);
  return state.hosts.includes("cli") ||
    (profile === "antigravity" && state.hosts.includes("orca"));
}

const [, , profile, event] = process.argv;
// Derive the source from the entry point, never from a tool's payload.
const source =
  process.argv[4] === "--native" ? "native" :
  process.argv[4] === "--managed" ? "managed" : "manual";
process.env.DIFFREPLAY_HOOK_SOURCE =
  source + ":" + createHash("sha256").update(import.meta.url).digest("hex").slice(0, 12);
if (profile === "--config") {
  const value = config(event, process.argv[4] === "--managed");
  console.log(
    typeof value === "string" ? value : JSON.stringify(value, null, 2),
  );
} else if (profile === "--list") {
  console.log(Object.keys(profiles).join("\n"));
} else {
  try {
    const data = [];
    if (profile !== "jcode") {
      for await (const chunk of process.stdin) {
        data.push(chunk);
        // Some ACP launchers keep stdin open until the hook answers.
        if (
          profile === "antigravity" &&
          chunk.toString().trimEnd().endsWith("}")
        ) {
          try {
            JSON.parse(Buffer.concat(data).toString());
            break;
          } catch {
            /* wait for the rest of the outer object */
          }
        }
      }
    }
    const raw =
      profile === "jcode"
        ? process.env.JCODE_HOOK_PAYLOAD
        : Buffer.concat(data).toString();
    const result =
      (!profile || (await enabled(profile))) &&
      (await receive(profile, event, JSON.parse(raw || "{}")));
    if (!profile) console.log(JSON.stringify(result ?? null));
  } catch (error) {
    console.error("[Diff Replay]", error.message);
    if (!profile) process.exitCode = 1;
  }
  if (profile === "antigravity") {
    if (event !== "PreToolUse")
      console.log(event === "Stop" ? '{"decision":""}' : "{}");
  } else if (profile && profile !== "jcode")
    console.log(
      profile === "cursor" && event === "beforeSubmitPrompt"
        ? '{"continue":true}'
        : "{}",
    );
}
