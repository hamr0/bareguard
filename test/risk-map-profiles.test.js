// The three starter profiles in docs/wiki/agent-risk-map.md are read FROM the page
// and run against a real Gate, so the doc cannot drift from the code (ruling #86).
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { mkdtempSync, rmSync } from "node:fs";
import { Gate } from "../src/index.js";
import { REAL_TMPDIR } from "./_helpers.js";

// The page's placeholder root is swapped for a real resolved temp dir (a scope root must be a
// real, absolute, non-symlink path on every OS); the rest of the JSON stays as on the page.
const ROOT = mkdtempSync(path.join(REAL_TMPDIR, "bareguard-profile-"));
after(() => rmSync(ROOT, { recursive: true, force: true }));
const PLACEHOLDER = "/path/to/project";
const at = (...p) => path.join(ROOT, ...p);
let substituted = 0;
function swap(v) {
  if (typeof v === "string" && v.startsWith(PLACEHOLDER)) { substituted++; return path.join(ROOT, v.slice(PLACEHOLDER.length)); }
  if (Array.isArray(v)) return v.map(swap);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, swap(x)]));
  return v;
}

const page = readFileSync(new URL("../docs/wiki/agent-risk-map.md", import.meta.url), "utf8");

function profile(name) {
  const at = page.indexOf(`**Profile: ${name}**`);
  assert.ok(at >= 0, `profile ${name} is on the page`);
  const m = page.slice(at).match(/```json\r?\n([\s\S]*?)\r?\n```/);
  assert.ok(m, `profile ${name} has a json block`);
  const cfg = JSON.parse(m[1]);
  if (cfg.fs) { const before = substituted; const out = swap(cfg); assert.ok(substituted > before, "placeholder root present on the page"); return out; }
  return cfg;
}
async function gateOf(name) {
  const g = new Gate({ audit: { path: null }, ...profile(name) });
  await g.init();
  return async (a) => { const d = await g.check(a); return `${d.outcome}:${d.rule}`; };
}

test("profile read-only", async () => {
  const c = await gateOf("read-only");
  assert.equal(await c({ type: "read", path: at("in", "a.txt") }), "allow:tools.allowlist");
  assert.equal(await c({ type: "read", path: at("outside", "passwd") }), "deny:fs.readScope");
  assert.equal(await c({ type: "write", path: at("in", "a.txt") }), "deny:fs.writeScope.unset");
  assert.equal(await c({ type: "bash", cmd: "ls" }), "deny:tools.allowlist.exclusive");
  assert.equal(await c({ type: "fetch", url: "https://a.example/" }), "deny:tools.allowlist.exclusive");
});

test("profile coder", async () => {
  const c = await gateOf("coder");
  assert.equal(await c({ type: "bash", cmd: "git status" }), "allow:tools.allowlist");
  assert.equal(await c({ type: "bash", cmd: "npm test" }), "allow:tools.allowlist");
  assert.equal(await c({ type: "bash", cmd: "rm x" }), "deny:bash.allow");
  assert.equal(await c({ type: "bash", cmd: "git status; ls" }), "deny:bash.allow.shellMeta");
  assert.equal(await c({ type: "write", path: at("work", "a.js") }), "allow:tools.allowlist");
  assert.equal(await c({ type: "write", path: at("other", "a.js") }), "deny:fs.writeScope");
  assert.equal(await c({ type: "bash", cmd: "git status", url: "https://a.example/" }), "deny:net.allowDomains");
  assert.equal(await c({ type: "fetch", url: "https://a.example/" }), "deny:net.allowDomains");
});

test("profile web", async () => {
  const c = await gateOf("web");
  assert.equal(await c({ type: "fetch", url: "https://api.example.com/x" }), "allow:tools.allowlist");
  assert.equal(await c({ type: "fetch", url: "https://sub.docs.example.org/x" }), "allow:tools.allowlist");
  assert.equal(await c({ type: "fetch", url: "https://evil.example/" }), "deny:net.allowDomains");
  assert.equal(await c({ type: "fetch", url: "http://localhost/" }), "deny:net.denyPrivateIps");
  assert.equal(await c({ type: "fetch", url: "http://169.254.169.254/" }), "deny:net.denyPrivateIps");
  assert.equal(await c({ type: "bash", cmd: "ls" }), "deny:tools.allowlist.exclusive");
  assert.equal(await c({ type: "read", path: at("outside", "passwd") }), "deny:fs.readScope.unset");
});
