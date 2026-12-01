// The three starter profiles in docs/wiki/agent-risk-map.md are read FROM the page
// and run against a real Gate, so the doc cannot drift from the code (ruling #86).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Gate } from "../src/index.js";

const page = readFileSync(new URL("../docs/wiki/agent-risk-map.md", import.meta.url), "utf8");

function profile(name) {
  const at = page.indexOf(`**Profile: ${name}**`);
  assert.ok(at >= 0, `profile ${name} is on the page`);
  const m = page.slice(at).match(/```json\n([\s\S]*?)\n```/);
  assert.ok(m, `profile ${name} has a json block`);
  return JSON.parse(m[1]);
}
async function gateOf(name) {
  const g = new Gate({ audit: { path: null }, ...profile(name) });
  await g.init();
  return async (a) => { const d = await g.check(a); return `${d.outcome}:${d.rule}`; };
}

test("profile read-only", async () => {
  const c = await gateOf("read-only");
  assert.equal(await c({ type: "read", path: "/srv/agent/in/a.txt" }), "allow:tools.allowlist");
  assert.equal(await c({ type: "read", path: "/etc/passwd" }), "deny:fs.readScope");
  assert.equal(await c({ type: "write", path: "/srv/agent/in/a.txt" }), "deny:fs.writeScope.unset");
  assert.equal(await c({ type: "bash", cmd: "ls" }), "deny:tools.allowlist.exclusive");
  assert.equal(await c({ type: "fetch", url: "https://a.example/" }), "deny:tools.allowlist.exclusive");
});

test("profile coder", async () => {
  const c = await gateOf("coder");
  assert.equal(await c({ type: "bash", cmd: "git status" }), "allow:tools.allowlist");
  assert.equal(await c({ type: "bash", cmd: "npm test" }), "allow:tools.allowlist");
  assert.equal(await c({ type: "bash", cmd: "rm x" }), "deny:bash.allow");
  assert.equal(await c({ type: "bash", cmd: "git status; ls" }), "deny:bash.allow.shellMeta");
  assert.equal(await c({ type: "write", path: "/srv/agent/work/a.js" }), "allow:tools.allowlist");
  assert.equal(await c({ type: "write", path: "/srv/agent/other/a.js" }), "deny:fs.writeScope");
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
  assert.equal(await c({ type: "read", path: "/etc/passwd" }), "deny:fs.readScope.unset");
});
