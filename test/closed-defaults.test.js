// Ruling #86: closed defaults. Unset tools.allowlist / bash.allow / net.allowDomains
// ASK (a deny with no humanChannel wired); a sole ["*"] opens an area on purpose;
// net.denyPrivateIps is ON unless `false`. These tests build BARE gates on purpose
// (no openAreas helper): they are the tests of the closed defaults.
import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { Gate } from "../src/index.js";
import { REAL_TMPDIR } from "./_helpers.js";

const mk = async (cfg = {}) => {
  const g = new Gate({ audit: { path: null }, ...cfg });
  await g.init();
  return g;
};
const OPEN = { tools: { allowlist: ["*"] }, bash: { allow: ["*"] }, net: { allowDomains: ["*"], denyPrivateIps: false } };
const UNSET = ["tools.allowlist.unset", "bash.allow.unset", "net.allowDomains.unset"];

test("empty gate, no humanChannel: every unset area denies with its own .unset rule", async () => {
  const g = await mk();
  const rule = async (a) => { const d = await g.check(a); assert.equal(d.outcome, "deny", JSON.stringify(a)); return d.rule; };
  assert.equal(await rule({ type: "bash", cmd: "python -c 1" }), "bash.allow.unset");
  assert.equal(await rule({ type: "bash" }), "bash.allow.unset");
  assert.equal(await rule({ type: "fetch", url: "https://evil.example/x" }), "net.allowDomains.unset");
  assert.equal(await rule({ type: "custom", args: { url: "https://evil.example/" } }), "net.allowDomains.unset");
  assert.equal(await rule({ type: "send_email", tool: "send_email" }), "tools.allowlist.unset");
  assert.equal(await rule({ type: "mcp:linear.app/delete_comment" }), "tools.allowlist.unset");
  assert.equal(await rule({ type: "spawn" }), "tools.allowlist.unset");
  assert.equal(await rule({ type: "defer" }), "tools.allowlist.unset");
  assert.equal(await rule({}), "tools.allowlist.unset");
  assert.equal(await rule({ type: "llm" }), "tools.allowlist.unset");
  // fs is decided and unchanged: deny, fs.*.unset
  assert.equal(await rule({ type: "read", path: path.join(REAL_TMPDIR, "a") }), "fs.readScope.unset");
  assert.equal(await rule({ type: "write", path: path.join(REAL_TMPDIR, "b") }), "fs.writeScope.unset");
  // a budget-only gate is the same table
  const b = await mk({ budget: { maxCostUsd: 5 } });
  assert.equal((await b.check({ type: "send_email" })).rule, "tools.allowlist.unset");
});

test("an unset ask with a humanChannel: the event names the rule; allow lets ONE action through, deny stays a deny", async () => {
  const events = [];
  let reply = { decision: "allow" };
  const g = await mk({ humanChannel: async (e) => { events.push(e); return reply; } });
  for (const [action, rule] of [
    [{ type: "bash", cmd: "ls" }, "bash.allow.unset"],
    [{ type: "fetch", url: "https://a.example/" }, "net.allowDomains.unset"],
    [{ type: "send_email" }, "tools.allowlist.unset"],
  ]) {
    reply = { decision: "allow" };
    const ok = await g.check(action);
    assert.deepEqual([ok.outcome, ok.rule], ["allow", "humanChannel.allow"], rule);
    const last = events.at(-1);
    assert.deepEqual([last.kind, last.rule, last.severity], ["ask", rule, "action"]);
    reply = { decision: "deny", reason: "no" };
    const no = await g.check(action);
    assert.deepEqual([no.outcome, no.rule], ["deny", rule]);
  }
  // one action only: the same action asks again
  const before = events.length;
  reply = { decision: "allow" };
  await g.check({ type: "send_email" }); await g.check({ type: "send_email" });
  assert.equal(events.length - before, 2);
});

test("the unset ask is audited as gate askHuman + approval, like any ask", async () => {
  const g = await mk({ humanChannel: async () => ({ decision: "allow" }) });
  await g.check({ type: "send_email" });
  const lines = await g.readAudit();
  assert.ok(lines.some((l) => l.phase === "gate" && l.decision === "askHuman" && l.rule === "tools.allowlist.unset"));
  assert.ok(lines.some((l) => l.phase === "approval" && l.decision === "allow"));
});

test('sole ["*"] opens each area; the floor under it still runs', async () => {
  const g = await mk(OPEN);
  assert.equal((await g.check({ type: "bash", cmd: "git status; ls | wc -l" })).outcome, "allow", "no shellMeta check under *");
  assert.equal((await g.check({ type: "fetch", url: "https://anywhere.example/" })).outcome, "allow");
  assert.equal((await g.check({ type: "send_email" })).outcome, "allow");
  assert.equal((await g.check({ type: "bash", cmd: "rm -rf /" })).rule, "content.denyPatterns", "safe defaults stay on");
  const w = await mk({ ...OPEN, bash: { allow: ["*"], denyPatterns: [/curl/] } });
  assert.equal((await w.check({ type: "bash", cmd: "curl x" })).rule, "bash.denyPatterns");
});

test('mixed "*" is refused at construct and denies <key>.invalid at runtime', async () => {
  assert.throws(() => new Gate({ bash: { allow: ["*", "git"] } }), /bash\.allow/);
  assert.throws(() => new Gate({ net: { allowDomains: ["a.com", "*"] } }), /net\.allowDomains/);
  const cfg = { audit: { path: null }, tools: { allowlist: ["*"] }, bash: { allow: ["git"] }, net: { allowDomains: ["a.com"], denyPrivateIps: false } };
  const g = await mk(cfg);
  cfg.bash.allow = ["*", "git"]; cfg.net.allowDomains = ["*", "a.com"];
  assert.equal((await g.check({ type: "bash", cmd: "git status" })).rule, "bash.allow.invalid");
  assert.equal((await g.check({ type: "fetch", url: "https://a.com/" })).rule, "net.allowDomains.invalid");
});

test("net.denyPrivateIps defaults ON; only false turns it off", async () => {
  const hosts = ["http://169.254.169.254/", "http://localhost/", "http://127.0.0.2/", "http://[::1]/", "http://10.0.0.1/"];
  for (const cfg of [{ net: { allowDomains: ["*"] } }, { net: { allowDomains: ["*"], denyPrivateIps: true } }]) {
    const g = await mk({ tools: { allowlist: ["*"] }, ...cfg });
    for (const url of hosts) assert.equal((await g.check({ type: "fetch", url })).rule, "net.denyPrivateIps", url);
    assert.equal((await g.check({ type: "fetch", url: "https://public.example/" })).outcome, "allow");
  }
  const off = await mk({ tools: { allowlist: ["*"] }, net: { allowDomains: ["*"], denyPrivateIps: false } });
  for (const url of hosts) assert.equal((await off.check({ type: "fetch", url })).outcome, "allow", url);
  // deny (not ask) even with NO allowDomains and a humanChannel that would allow
  const asked = [];
  const g = await mk({ tools: { allowlist: ["*"] }, humanChannel: async (e) => { asked.push(e.rule); return { decision: "allow" }; } });
  const d = await g.check({ type: "fetch", url: "http://localhost/" });
  assert.deepEqual([d.outcome, d.rule, asked.length], ["deny", "net.denyPrivateIps", 0]);
  // a hostname check only: a public NAME is not resolved
  assert.equal((await off.check({ type: "fetch", url: "https://resolves-to-10-x.example/" })).outcome, "allow");
  const on = await mk({ tools: { allowlist: ["*"] }, net: { allowDomains: ["*"] } });
  assert.equal((await on.check({ type: "fetch", url: "https://resolves-to-10-x.example/" })).outcome, "allow");
});

test("rwx mode: the tools rule is skipped, the net rule applies", async () => {
  const rwx = { agent: "a", agents: { a: "r--" }, tools: { read_file: "r" } };
  const g = await mk({ rwx });
  const ok = await g.check({ type: "read_file" });
  assert.equal(ok.outcome, "allow");
  assert.notEqual(ok.rule, "tools.allowlist.unset");
  assert.equal((await g.check({ type: "unlisted_tool" })).rule, "rwx.unlisted", "rwx still denies by absence");
  const n = await g.check({ type: "read_file", url: "https://a.example/" });
  assert.deepEqual([n.outcome, n.rule], ["deny", "net.allowDomains.unset"]);
  const open = await mk({ rwx, net: { allowDomains: ["*"] } });
  assert.equal((await open.check({ type: "read_file", url: "https://a.example/" })).outcome, "allow");
});

test("a deny elsewhere wins over a held unset ask", async () => {
  const asked = [];
  const g = await mk({ tools: { allowlist: ["read"] }, humanChannel: async (e) => { asked.push(e.rule); return { decision: "allow" }; } });
  // bash.allow is unset, but the allowlist excludes bash: deny, no ask raised
  const d = await g.check({ type: "bash", cmd: "ls" });
  assert.deepEqual([d.outcome, d.rule, asked.length], ["deny", "tools.allowlist.exclusive", 0]);
  const e = await mk({ tools: { allowlist: ["*"], denylist: ["fetch"] } });
  assert.equal((await e.check({ type: "fetch", url: "https://a.example/" })).rule, "tools.denylist");
});

test("gate.allows(): false when the only blocker is an unset ask; an existing ask rule is unchanged", async () => {
  const g = await mk();
  assert.equal(await g.allows("anything"), false);
  assert.equal(await g.allows({ type: "bash", cmd: "ls" }), false);
  assert.equal(await g.allows({ type: "fetch", url: "https://a.example/" }), false);
  assert.equal(await g.allows({}), false);
  // bash with allow set but tools unset: still false (tools.allowlist.unset)
  const t = await mk({ bash: { allow: ["*"] }, net: { allowDomains: ["*"] } });
  assert.equal(await t.allows({ type: "bash", cmd: "ls" }), false);
  assert.equal(await t.allows("read_thing"), false);
  // opened: true
  const o = await mk(OPEN);
  assert.equal(await o.allows("anything"), true);
  assert.equal(await o.allows({ type: "bash", cmd: "ls" }), true);
  // released behaviour: an ask from an EXISTING rule still counts as allowed
  const ask = await mk({ ...OPEN, content: { askPatterns: [/needs-a-human/] } });
  const a = { type: "send_email", text: "needs-a-human" };
  assert.equal((await ask.check({ ...a })).outcome, "deny", "no channel: the ask denies on check()");
  assert.equal(await ask.allows(a), true, "allows() keeps treating an existing ask as allowed");
  const fl = await mk({ ...OPEN, flags: { type: { bash: "ask" } } });
  assert.equal(await fl.allows({ type: "bash", cmd: "ls" }), true);
  // a deny is still false
  assert.equal(await mk({ ...OPEN, tools: { allowlist: ["*"], denylist: ["bad"] } }).then((x) => x.allows("bad")), false);
});

test("allows() hides an unset area from a directory-grep style caller but never raised an ask", async () => {
  const asked = [];
  const g = await mk({ humanChannel: async (e) => { asked.push(e); return { decision: "allow" }; } });
  assert.equal(await g.allows({ type: "read", path: path.join(REAL_TMPDIR, "x") }), false);
  assert.equal(await g.allows("send_email"), false);
  assert.equal(asked.length, 0, "allows() never calls the humanChannel");
});

test("gate.record({type:'llm'}) is unaffected by the closed defaults", async () => {
  const g = await mk({ budget: { maxCostUsd: 5 } });
  await g.record({ type: "llm" }, { costUsd: 0.01, tokens: { input: 1, output: 1 } });
  assert.ok((await g.readAudit()).some((l) => l.phase === "record"));
});

test("rule names are the documented three", () => {
  assert.deepEqual(UNSET.length, 3);
});

test("an approved step-4 ask cannot skip an unset ask: the unset ask is raised first", async () => {
  const rules = [];
  const g = await mk({
    tools: { allowlist: ["*"] },
    bash: { classify: true },
    humanChannel: async (e) => { rules.push(e.rule); return { decision: "allow" }; },
  });
  const d = await g.check({ type: "bash", cmd: "rm -rf build" });
  assert.equal(d.outcome, "allow");
  assert.deepEqual(rules, ["bash.allow.unset"]);
});

test("a humanChannel that answers terminate turns an unset ask into a terminate", async () => {
  const g = await mk({ humanChannel: async () => ({ decision: "terminate", reason: "unset" }) });
  const d = await g.check({ type: "send_email" });
  assert.deepEqual([d.outcome, d.rule], ["deny", "gate.terminated"]);
  assert.equal(g.terminated, true);
});

test("ONE ask names every unset area; a single allow covers all named", async () => {
  const events = [];
  const g = await mk({ humanChannel: async (e) => { events.push(e); return { decision: "allow" }; } });
  const d = await g.check({ type: "bash", cmd: "curl x", url: "https://a.example/" });
  assert.equal(d.outcome, "allow");
  assert.equal(events.length, 1, "exactly one ask for one action");
  const e = events[0];
  assert.equal(e.rule, "bash.allow.unset", "rule = the first unset rule (bash, net, tools order)");
  assert.deepEqual(e.unset, ["bash.allow.unset", "net.allowDomains.unset", "tools.allowlist.unset"]);
  for (const r of e.unset) assert.ok(e.reason.includes(r), `reason names ${r}`);
  const line = (await g.readAudit()).find((l) => l.phase === "gate" && l.decision === "askHuman");
  assert.deepEqual(line.unset, e.unset);
  assert.equal(line.rule, "bash.allow.unset");
  // a single unset area keeps the plain shape: no `unset` field
  const one = [];
  const h = await mk({ tools: { allowlist: ["*"] }, bash: { allow: ["*"] }, humanChannel: async (x) => { one.push(x); return { decision: "allow" }; } });
  await h.check({ type: "fetch", url: "https://a.example/" });
  assert.equal(one[0].rule, "net.allowDomains.unset");
  assert.equal(one[0].unset, undefined);
  // allows() is still false for the combined ask
  assert.equal(await g.allows({ type: "bash", cmd: "x", url: "https://a.example/" }), false);
});

test("an rwx ask coinciding with a net unset ask is ONE ask the human sees both of", async () => {
  const events = [];
  const rwx = { agent: "a", agents: { a: "r--" }, tools: { deploy: "x" }, askUnheld: ["x"] };
  const g = await mk({ rwx, humanChannel: async (e) => { events.push(e); return { decision: "allow" }; } });
  const d = await g.check({ type: "deploy", url: "https://a.example/" });
  assert.equal(d.outcome, "allow");
  assert.equal(events.length, 1);
  assert.equal(events[0].rule, "net.allowDomains.unset");
  assert.deepEqual(events[0].also, ["rwx.ask"]);
  assert.match(events[0].reason, /rwx\.ask/);
  assert.equal(events[0].rwxLetter, "x");
  // without the net unset, the rwx ask alone is unchanged
  const ev2 = [];
  const g2 = await mk({ rwx, net: { allowDomains: ["*"] }, humanChannel: async (e) => { ev2.push(e); return { decision: "allow" }; } });
  await g2.check({ type: "deploy", url: "https://a.example/" });
  assert.equal(ev2[0].rule, "rwx.ask");
  assert.equal(ev2[0].unset, undefined);
});

test("the classify tier rides the unset ask (same classification/tier fields), and never gets skipped", async () => {
  const events = [];
  const g = await mk({
    tools: { allowlist: ["*"] }, bash: { classify: true },
    humanChannel: async (e) => { events.push(e); return { decision: "deny", reason: "no" }; },
  });
  const d = await g.check({ type: "bash", cmd: "rm -rf ~" });
  assert.deepEqual([d.outcome, d.rule], ["deny", "bash.allow.unset"]);
  assert.equal(events.length, 1);
  assert.deepEqual([events[0].classification, events[0].tier], ["super_destructive", 3]);
  assert.deepEqual(events[0].also, ["bash.classify"]);
  assert.match(events[0].reason, /tier 3/);
  // a safe command: unset ask only, no tier
  events.length = 0;
  await g.check({ type: "bash", cmd: "ls" });
  assert.equal(events[0].classification, undefined);
  assert.equal(events[0].also, undefined);
  // a content ask coinciding is named too
  const ev = [];
  const c = await mk({ tools: { allowlist: ["*"] }, content: { askPatterns: [/needs-a-human/] }, humanChannel: async (e) => { ev.push(e); return { decision: "allow" }; } });
  await c.check({ type: "bash", cmd: "echo needs-a-human" });
  assert.equal(ev.length, 1);
  assert.deepEqual(ev[0].also, ["content.askPatterns"]);
});

test("net.denyPrivateIps: localhost forms (trailing dot, case, *.localhost) deny; look-alikes do not", async () => {
  const g = await mk({ tools: { allowlist: ["*"] }, net: { allowDomains: ["*"] } });
  for (const url of ["http://localhost./", "http://LOCALHOST./", "http://foo.localhost/", "http://a.b.localhost./", "http://FOO.Localhost/x"]) {
    assert.equal((await g.check({ type: "fetch", url })).rule, "net.denyPrivateIps", url);
  }
  for (const url of ["http://localhost.example.com/", "http://notlocalhost/", "http://localhostx.com/", "http://example.com/"]) {
    const d = await g.check({ type: "fetch", url });
    assert.notEqual(d.rule, "net.denyPrivateIps", url);
    assert.equal(d.outcome, "allow", url);
  }
});
