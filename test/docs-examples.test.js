// Gate examples in docs/product/usage-guide.md and harness-cookbook.md, run against a
// real Gate under the closed defaults (ruling #86). The configs below mirror the
// examples; the first test pins that the doc text still carries each opener line so
// an edit of either side shows up here.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { Gate } from "../src/index.js";
import { REAL_TMPDIR } from "./_helpers.js";

const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
const usage = read("../docs/product/usage-guide.md");
const cook = read("../docs/product/harness-cookbook.md");

test("the docs carry the openers these tests mirror", () => {
  for (const line of [
    'tools:  { allowlist: ["*"] },                 // say what is open',
    'tools: { allowlist: ["*"] },                            // closed defaults: say what is open,',
    'net:   { allowDomains: ["*"] },                         // or the ask below is the unset one',
    'tools:  { allowlist: ["shell_exec", "shell_read"] },',
    'fs:     { readScope: ["/path/to/project"], writeScope: ["/path/to/project"] },',
    'tools: { allowlist: ["*"] },            // an unset area would be a cached ask too',
  ]) assert.ok(usage.includes(line), line);
  for (const line of [
    'net:     { allowDomains: ["api.example.com"] },',
    'tools: { ...FLOOR.tools, allowlist: [...FLOOR_TOOLS, "bash"] },',
    'allow: ["*"],                                     // closed defaults',
  ]) assert.ok(cook.includes(line), line);
});

const mk = async (cfg) => { const g = new Gate({ audit: { path: null }, ...cfg }); await g.init(); return g; };

test("usage-guide: gateForChat — an opened gate allows a plain action, no ask", async () => {
  let asks = 0;
  const g = await mk({ budget: { maxCostUsd: 1 }, tools: { allowlist: ["*"] }, humanChannel: async () => { asks++; return { decision: "deny" }; } });
  assert.equal((await g.check({ type: "anything" })).outcome, "allow");
  assert.equal(asks, 0);
});

test("usage-guide: test idiom — deny-lambda, 3 audit entries, and the ask is the delete ask", async () => {
  const rules = [];
  const g = await mk({ tools: { allowlist: ["*"] }, net: { allowDomains: ["*"] }, humanChannel: async (e) => { rules.push(e.rule); return { decision: "deny" }; } });
  const dec = await g.check({ type: "fetch", url: "https://api/delete-acct" });
  assert.equal(dec.outcome, "deny");
  assert.equal(g.audit.entries.length, 3);
  assert.deepEqual(rules, ["content.askPatterns"], "the ask is the content ask, not an unset ask");
});

test("usage-guide: wireGate example gate — tool names on the menu, bash and fs as written", async () => {
  const g = await mk({
    limits: { maxToolRounds: 30 }, tools: { allowlist: ["shell_exec", "shell_read"] },
    bash: { allow: ["git", "ls"] }, fs: { readScope: [REAL_TMPDIR], writeScope: [REAL_TMPDIR] },
    humanChannel: async () => ({ decision: "deny" }),
  });
  assert.equal((await g.check({ type: "bash", tool: "shell_exec", cmd: "git status" })).outcome, "allow");
  assert.equal((await g.check({ type: "read", tool: "shell_read", path: path.join(REAL_TMPDIR, "x") })).outcome, "allow");
  assert.equal((await g.check({ type: "bash", tool: "shell_exec", cmd: "rm x" })).rule, "bash.allow");
  assert.equal(await g.allows("shell_exec"), true);
  assert.equal(await g.allows({ type: "fetch", tool: "web_fetch", url: "https://a.example/" }), false);
});

const FLOOR_TOOLS = ["search", "read", "fetch", "bookFlight", "sendEmail"];
const FLOOR = {
  tools: { allowlist: FLOOR_TOOLS, denylist: ["wireMoney"] }, content: {},
  net: { allowDomains: ["api.example.com"] }, budget: { maxCostUsd: 5 },
};

test("cookbook: FLOOR — fetch to the named host allows without an ask, off-host denies", async () => {
  let asks = 0;
  const g = await mk({ ...FLOOR, humanChannel: async () => { asks++; return { decision: "deny" }; } });
  assert.equal((await g.check({ type: "fetch", url: "https://api.example.com/x" })).outcome, "allow");
  assert.equal((await g.check({ type: "fetch", url: "https://evil.example/" })).rule, "net.allowDomains");
  assert.equal((await g.check({ type: "wireMoney" })).rule, "tools.denylist");
  assert.equal((await g.check({ type: "bash", cmd: "ls" })).rule, "tools.allowlist.exclusive");
  assert.equal(asks, 0);
});

test("cookbook: always-confirm bash — every bash asks via flags, no unset ask", async () => {
  const events = [];
  const g = await mk({
    ...FLOOR, tools: { ...FLOOR.tools, allowlist: [...FLOOR_TOOLS, "bash"] },
    bash: { allow: ["ls", "echo"] }, flags: { type: { bash: "ask" } },
    humanChannel: async (e) => { events.push(e); return { decision: "allow" }; },
  });
  assert.equal((await g.check({ type: "bash", cmd: "ls" })).outcome, "allow");
  assert.equal(events.length, 1);
  assert.equal(events[0].rule, "flags.type");
  assert.equal((await g.check({ type: "bash", cmd: "rm x" })).rule, "bash.allow");
});

test("cookbook: bash.classify example — tier 3 / tier 2 ask, ls is silent, rm -rf / is denied first", async () => {
  const tiers = [];
  const g = await mk({
    ...FLOOR, tools: { ...FLOOR.tools, allowlist: [...FLOOR_TOOLS, "bash"] },
    bash: { allow: ["*"], classify: true, extraSuperDestructive: [/\bcompanyctl\s+wipe-prod\b/] },
    humanChannel: async (e) => { tiers.push(e.tier); return { decision: "allow" }; },
  });
  await g.check({ type: "bash", cmd: "dd of=/dev/sda" });
  await g.check({ type: "bash", cmd: "rm report.txt" });
  await g.check({ type: "bash", cmd: "ls" });
  await g.check({ type: "bash", cmd: "git status" });
  assert.deepEqual(tiers, [3, 2]);
  assert.equal((await g.check({ type: "bash", cmd: "rm -rf /" })).rule, "content.denyPatterns");
});
