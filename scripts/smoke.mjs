#!/usr/bin/env node
/**
 * signalis-mcp stdio smoke test (dev-only; excluded from the published package).
 *
 * Spawns the built server, performs an MCP `initialize` handshake over stdio,
 * lists tools, asserts the exact expected tool set, then calls tools/call
 * get_index (free, live) and asserts real data returns.
 *
 * Run:  node scripts/smoke.mjs      (from the package root; run `npm run build` first)
 */
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const entry = join(__dirname, "..", "build", "index.js");

const EXPECTED_TOOLS = [
  "get_brief",
  "get_index",
  "get_sample",
  "get_latest",
  "submit_feedback",
  "get_intelligence_history",
  "get_pulse_narratives",
  "get_pulse_narrative",
  "get_pulse_digests",
  "get_pulse_content_recent",
].sort();

const child = spawn("node", [entry], {
  stdio: ["pipe", "pipe", "inherit"],
  env: { ...process.env },
});

const pending = new Map();
let buf = "";
child.stdout.on("data", (chunk) => {
  buf += chunk.toString("utf8");
  let idx;
  while ((idx = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, idx).trim();
    buf = buf.slice(idx + 1);
    if (!line) continue;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      continue;
    }
    if (msg.id !== undefined && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(JSON.stringify(msg.error)));
      else resolve(msg.result);
    }
  }
});

let nextId = 1;
function rpc(method, params) {
  const id = nextId++;
  const payload = JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n";
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    child.stdin.write(payload);
  });
}
function notify(method, params) {
  child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n");
}

function fail(msg) {
  console.error("FAIL  " + msg);
  child.kill();
  process.exit(1);
}

async function main() {
  await rpc("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "signalis-mcp-smoke", version: "0.0.0" },
  });
  notify("notifications/initialized", {});

  const listed = await rpc("tools/list", {});
  const names = (listed.tools || []).map((t) => t.name).sort();
  console.log("TOOLS:", JSON.stringify(names));
  if (JSON.stringify(names) !== JSON.stringify(EXPECTED_TOOLS)) {
    fail(
      "tool set mismatch.\n  expected: " +
        JSON.stringify(EXPECTED_TOOLS) +
        "\n  got:      " +
        JSON.stringify(names),
    );
  }
  console.log("PASS  tools/list matches expected set (" + names.length + " tools)");

  const idx = await rpc("tools/call", { name: "get_index", arguments: {} });
  const text = idx?.content?.[0]?.text ?? "";
  console.log("INDEX:", text.slice(0, 300));
  let ok = false;
  try {
    const j = JSON.parse(text);
    ok = j && typeof j === "object" && !idx.isError;
  } catch {
    /* leave ok=false */
  }
  if (!ok) fail("get_index did not return JSON data");
  console.log("PASS  get_index returned live data");

  child.kill();
  console.log("\nSMOKE PASS");
  process.exit(0);
}

const timer = setTimeout(() => fail("timed out after 30s"), 30_000);
main()
  .catch((e) => fail(String(e)))
  .finally(() => clearTimeout(timer));
