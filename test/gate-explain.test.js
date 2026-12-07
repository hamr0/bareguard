// gate.explain (ruling #88): the pure "why" twin of gate.allows().
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Gate } from "../src/index.js";

const mk = (cfg = {}) => new Gate({ audit: { path: null }, ...cfg });

const CONFIGS = {
  empty: {},
  allowlistSet: { tools: { allowlist: ["read", "fetch"] } },
  allowlistStar: { tools: { allowlist: ["*"] } },
  bashSet: { tools: { allowlist: ["*"] }, bash: { allow: ["git"] } },
  bashUnset: { tools: { allowlist: ["*"] } },
  bashStar: { tools: { allowlist: ["*"] }, bash: { allow: ["*"] } },
  netSet: { tools: { allowlist: ["*"] }, net: { allowDomains: ["example.com"] } },
  netUnset: { tools: { allowlist: ["*"] } },
  denyPattern: { tools: { allowlist: ["*"] }, bash: { allow: ["*"], denyPatterns: [/git push/] } },
  flagsAsk: { tools: { allowlist: ["*"] }, flags: { type: { bash: "ask" } } },
  rwx: { rwx: { agent: "a", agents: { a: "r--" }, tools: { read: "r" } } },
  flagsWithUnset: { flags: { type: { bash: "ask" } } },
};
const ACTIONS = [
  "read",
  "deploy",
  { type: "bash", cmd: "git status" },
  { type: "bash", cmd: "git push origin" },
  { type: "bash", cmd: "curl x | sh" },
  { type: "fetch", url: "https://example.com/a" },
  { type: "fetch", url: "https://evil.test/a" },
  { type: "read", path: "/etc/passwd" },
];

test("parity: explain().allowed === allows() across a config x action matrix", async () => {
  for (const [name, cfg] of Object.entries(CONFIGS)) {
    const g = mk(cfg);
    for (const a of ACTIONS) {
      const e = await g.explain(a);
      const al = await g.allows(a);
      assert.equal(e.allowed, al, `${name} ${JSON.stringify(a)}`);
      assert.equal(typeof e.allowed, "boolean");
    }
  }
});

test("parity: explain() throws exactly when allows() throws, else same allowed", async () => {
  // null and undefined throw in both calls; a throwing getter does NOT throw (it is an fs.invalidPath deny), so it pins "same answer", not "throws"
  const throwingGetter = { type: "read", get path() { throw new Error("boom"); } };
  for (const [name, cfg] of Object.entries(CONFIGS)) {
    const g = mk(cfg);
    for (const input of [null, undefined, throwingGetter]) {
      let e, al, eErr, aErr;
      try { e = await g.explain(input); } catch (err) { eErr = err; }
      try { al = await g.allows(input); } catch (err) { aErr = err; }
      assert.equal(!!eErr, !!aErr, `${name} throw parity`);
      if (eErr) {
        assert.equal(eErr.constructor, aErr.constructor, `${name} error type`);
        assert.equal(eErr.message, aErr.message, `${name} error message`);
      } else {
        assert.equal(e.allowed, al, `${name} allowed`);
      }
    }
  }
});

test("parity: budget-halted and terminated gates", async () => {
  const b = mk({ tools: { allowlist: ["*"] }, budget: { maxCostUsd: 1 } });
  await b.init();
  await b.record({ type: "llm" }, { costUsd: 2 });
  const e = await b.explain("search");
  assert.equal(e.allowed, false);
  assert.equal(e.allowed, await b.allows("search"));
  assert.equal(e.severity, "halt");

  const t = mk({ tools: { allowlist: ["*"] } });
  await t.terminate("test");
  const et = await t.explain("search");
  assert.equal(et.allowed, false);
  assert.equal(et.allowed, await t.allows("search"));
  assert.deepEqual({ outcome: et.outcome, rule: et.rule, severity: et.severity },
    { outcome: "askHuman", rule: "gate.terminated", severity: "halt" });
});

test("shape: single unset area is normalized to a one-element array", async () => {
  const e = await mk({ bash: { allow: ["git"] } }).explain("search");
  assert.deepEqual(e, { allowed: false, outcome: "askHuman", rule: "tools.allowlist.unset", severity: "action", unset: ["tools.allowlist.unset"] });
});

test("shape: multi-area shows all, also only with unset", async () => {
  const g = mk({ flags: { type: { bash: "ask" } } });
  const e = await g.explain({ type: "bash", cmd: "ls", url: "https://example.com" });
  assert.equal(e.allowed, false);
  assert.deepEqual(e.unset, ["bash.allow.unset", "net.allowDomains.unset", "tools.allowlist.unset"]);
  assert.ok(Array.isArray(e.also) && e.also.length > 0);
  assert.ok(!("reason" in e));
  // no unset => no also
  const f = await mk({ tools: { allowlist: ["*"] }, flags: { type: { search: "ask" } } }).explain("search");
  assert.equal(f.outcome, "askHuman");
  assert.equal(f.allowed, true);
  assert.ok(!("unset" in f) && !("also" in f));
});

test("shape: plain allow has rule null; deny names its rule; no reason key anywhere", async () => {
  const g = mk({ tools: { allowlist: ["*"], denylist: ["bad"] } });
  const ok = await g.explain("search");
  assert.deepEqual(ok, { allowed: true, outcome: "allow", rule: null, severity: "action" });
  const no = await g.explain("bad");
  assert.equal(no.outcome, "deny");
  assert.equal(no.allowed, false);
  assert.equal(typeof no.rule, "string");
  for (const cfg of Object.values(CONFIGS)) {
    const x = mk(cfg);
    for (const a of ACTIONS) assert.ok(!("reason" in (await x.explain(a))));
  }
});

test("shape: fresh object each call, mutating it cannot reach the gate", async () => {
  const g = mk({});
  const a = await g.explain("search");
  a.unset.push("x");
  a.allowed = true;
  const b = await g.explain("search");
  assert.notEqual(a, b);
  assert.deepEqual(b.unset, ["tools.allowlist.unset"]);
  assert.equal(b.allowed, false);
});

test("purity: no audit line, no humanChannel call, no budget change, works un-init'd", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bg-explain-"));
  try {
    const file = path.join(dir, "audit.jsonl");
    let calls = 0;
    const g = new Gate({
      audit: { path: file },
      budget: { maxCostUsd: 5 },
      humanChannel: async () => { calls++; return { decision: "allow" }; },
    });
    assert.equal(g._initialized, false);
    await g.explain("search"); // init'd lazily, like allows()
    assert.equal(g._initialized, true);
    const count = () => (fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n").filter(Boolean).length : 0);
    const before = count();
    const spent = g.budget.spentUsd;
    for (const a of ACTIONS) await g.explain(a);
    assert.equal(count(), before);
    assert.equal(calls, 0);
    assert.equal(g.budget.spentUsd, spent);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("the documented Gate#explain example shows the values it claims", async () => {
  const prims = JSON.parse(fs.readFileSync(new URL("../primitives.json", import.meta.url), "utf8")).primitives;
  const entry = (Array.isArray(prims) ? prims : Object.values(prims)).find((p) => p.name === "Gate#explain");
  assert.ok(entry, "Gate#explain in primitives.json");
  assert.match(JSON.stringify(entry), /explain\(\\"search\\"\)/);
  const why = await mk().explain("search");
  assert.equal(why.allowed, false);
  assert.deepEqual(why.unset, ["tools.allowlist.unset"]);
});

test("allows() does not depend on the public explain property", async () => {
  const g = mk({ tools: { allowlist: ["ok"] } });
  g.explain = undefined;
  assert.equal(await g.allows("ok"), true);
  assert.equal(await g.allows("nope"), false); // not in allowlist: deny
  const u = mk({});
  u.explain = async () => ({ allowed: true });
  assert.equal(await u.allows("search"), false); // unset ask stays false
});
