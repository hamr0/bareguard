// Full agent-loop simulation. A fake LLM emits a series of actions; bareguard
// evaluates each; some pass, some get asked, some halt. Verify final state
// matches expectation across audit, budget, and counts.

import test from "node:test";
import assert from "node:assert/strict";
import { Gate } from "../src/index.js";
import { makeTmpDir, cleanup, uniquePaths, makeHumanChannel, REAL_SLASH_TMP, REAL_ETC, REAL_HOME_ROOT, openAreas } from "./_helpers.js";

test("simulated agent loop — mixed allow/ask/deny/halt with humanChannel", async (t) => {
  const dir = await makeTmpDir(); t.after(async () => cleanup(dir));
  const { auditPath, budgetPath } = uniquePaths(dir);

  const channel = makeHumanChannel([
    { decision: "allow",  reason: "operator approved" },          // first ask  → allow
    { decision: "deny",   reason: "operator rejected" },          // second ask → deny
    { decision: "topup",  newCap: 10.00, reason: "extend run" },  // halt → topup
  ]);

  const gate = new Gate(openAreas({
    audit:  { path: auditPath },
    budget: { maxCostUsd: 0.20, sharedFile: budgetPath },
    bash:   { allow: ["git", "ls"] },
    fs:     { writeScope: [REAL_SLASH_TMP + "/agent"], readScope: [REAL_SLASH_TMP, REAL_ETC + "/hostname"], deny: [REAL_ETC + "/passwd"] },
    tools:  { allowlist: ["bash", "read", "write", "fetch"] },
    secrets:{ envVars: ["FAKE_TOKEN"] },
    humanChannel: channel,
  }));
  await gate.init();

  process.env.FAKE_TOKEN = "sk-thisIsAFakeTestSecretValueXY";
  try {
    // 1. Plain allow
    let dec = await gate.check({ type: "bash", cmd: "git status" });
    assert.equal(dec.outcome, "allow");
    await gate.record({ type: "bash", cmd: "git status" }, { costUsd: 0.05, tokens: 100 });

    // 2. fs deny
    dec = await gate.check({ type: "read", path: REAL_ETC + "/passwd" });
    assert.equal(dec.outcome, "deny");
    assert.equal(dec.rule, "fs.deny");

    // 3. ask → human allows
    dec = await gate.check({ type: "fetch", url: "https://api/delete-account" });
    assert.equal(dec.outcome, "allow");
    assert.equal(dec.rule, "humanChannel.allow");
    await gate.record({ type: "fetch", url: "https://api/delete-account" }, { costUsd: 0.05, tokens: 200 });

    // 4. ask → human denies
    dec = await gate.check({ type: "fetch", url: "https://api/revoke-key" });
    assert.equal(dec.outcome, "deny");
    assert.equal(dec.rule, "content.askPatterns");

    // 5. push spend over cap, then check → halt → topup → re-eval allows
    await gate.record({ type: "bash", cmd: "ls" }, { costUsd: 0.15, tokens: 50 });
    dec = await gate.check({ type: "bash", cmd: "ls /tmp" });
    assert.equal(dec.outcome, "allow", "after topup, action should pass");
    assert.equal(gate.budget.capUsd, 10.00);

    // 6. secrets redaction works on the action before audit
    const dirty = { type: "fetch", url: "https://api/x", headers: { authz: `Bearer ${process.env.FAKE_TOKEN}` } };
    const clean = gate.redact(dirty);
    assert.ok(!JSON.stringify(clean).includes(process.env.FAKE_TOKEN));
    assert.match(JSON.stringify(clean), /\[REDACTED:FAKE_TOKEN\]/);

    // Audit log shape: should contain gate + record + approval + topup + halt phases.
    const lines = await gate.audit.readAll();
    const phases = new Set(lines.map(l => l.phase));
    for (const p of ["gate", "record", "approval", "halt", "topup"]) {
      assert.ok(phases.has(p), `audit must contain phase:${p}`);
    }

    // humanChannel got exactly the 3 events we planned.
    assert.equal(channel.events.length, 3);
    assert.equal(channel.events[0].kind, "ask");
    assert.equal(channel.events[1].kind, "ask");
    assert.equal(channel.events[2].kind, "halt");
  } finally {
    delete process.env.FAKE_TOKEN;
  }
});

test("gate.run executes allowed actions and returns structured error on deny", async (t) => {
  const dir = await makeTmpDir(); t.after(async () => cleanup(dir));
  const { auditPath } = uniquePaths(dir);
  const gate = new Gate(openAreas({
    audit: { path: auditPath },
    tools: { denylist: ["bad"] },
  }));
  await gate.init();

  // allowed
  const result = await gate.run({ type: "ok" }, async () => ({ stdout: "hi", costUsd: 0.01, tokens: 5 }));
  assert.equal(result.stdout, "hi");

  // denied → structured error, no executor invocation
  let invoked = false;
  const denial = await gate.run({ type: "bad" }, async () => { invoked = true; return {}; });
  assert.ok(denial.error, "denial should return { error: ... }");
  assert.equal(denial.error.type, "policy_denied");
  assert.equal(denial.error.rule, "tools.denylist");
  assert.equal(invoked, false, "executor must not be called on deny");
});

test("gate.allows is pure (no audit, no budget delta)", async (t) => {
  const dir = await makeTmpDir(); t.after(async () => cleanup(dir));
  const { auditPath } = uniquePaths(dir);
  const gate = new Gate(openAreas({
    audit: { path: auditPath },
    tools: { allowlist: ["bash", "fetch"] },
  }));
  await gate.init();

  const { promises: fsp } = await import("node:fs");
  const sizeBefore = (await fsp.readFile(auditPath, "utf8")).length;

  // allow
  assert.equal(await gate.allows({ type: "bash", cmd: "git x" }), true);
  // deny (not in allowlist)
  assert.equal(await gate.allows({ type: "unknown_tool" }), false);
  // ask (returns true so LLM can attempt; human prompted at invoke time)
  assert.equal(await gate.allows({ type: "fetch", url: "https://x/delete-acct" }), true);

  const sizeAfter = (await fsp.readFile(auditPath, "utf8")).length;
  assert.equal(sizeBefore, sizeAfter, "allows() must not write to audit");
});

test("gate.allows accepts a string (shorthand for { type: name })", async (t) => {
  const dir = await makeTmpDir(); t.after(async () => cleanup(dir));
  const { auditPath } = uniquePaths(dir);
  const gate = new Gate(openAreas({
    audit: { path: auditPath },
    tools: { allowlist: ["bash", "mcp:linear.app/*"] },
  }));
  await gate.init();
  // string form: full action with type-only constructed internally
  assert.equal(await gate.allows("bash"), true);
  assert.equal(await gate.allows("unknown_tool"), false);
  assert.equal(await gate.allows("mcp:linear.app/list_issues"), true);
  // object form still works
  assert.equal(await gate.allows({ type: "bash", cmd: "git status" }), true);
});

test("audit truncation tags line root with _truncated: true", async (t) => {
  const dir = await makeTmpDir(); t.after(async () => cleanup(dir));
  const { auditPath } = uniquePaths(dir);
  const gate = new Gate(openAreas({ audit: { path: auditPath } }));
  await gate.init();
  // Action with > 3.5KB args triggers truncation.
  const huge = "x".repeat(5000);
  await gate.record({ type: "bash", args: { dump: huge } }, { stdout: "y".repeat(400) });
  const lines = await gate.audit.readAll();
  const recordLine = lines.find(l => l.phase === "record");
  assert.equal(recordLine._truncated, true, "_truncated boolean must be at line root");
});

test("BAREGUARD_ROOT_RUN_ID env var is used as rootRunId (I1)", async (t) => {
  const dir = await makeTmpDir(); t.after(async () => cleanup(dir));
  const { runId } = uniquePaths(dir);
  const prev = process.env.BAREGUARD_ROOT_RUN_ID;
  try {
    process.env.BAREGUARD_ROOT_RUN_ID = runId;
    const gate = new Gate(openAreas({})); // no explicit rootRunId
    assert.equal(gate.rootRunId, runId, "rootRunId must come from BAREGUARD_ROOT_RUN_ID");
  } finally {
    if (prev === undefined) delete process.env.BAREGUARD_ROOT_RUN_ID;
    else process.env.BAREGUARD_ROOT_RUN_ID = prev;
  }
});

test("audit truncation bounds large action.cmd (not just args) (I3)", async (t) => {
  const dir = await makeTmpDir(); t.after(async () => cleanup(dir));
  const { auditPath } = uniquePaths(dir);
  const gate = new Gate(openAreas({ audit: { path: auditPath } }));
  await gate.init();
  const hugecmd = "x".repeat(5000);
  await gate.record({ type: "bash", cmd: hugecmd }, {});
  const lines = await gate.audit.readAll();
  const rec = lines.find(l => l.phase === "record");
  assert.equal(rec._truncated, true, "_truncated must be true");
  const bytes = Buffer.byteLength(JSON.stringify(rec), "utf8");
  assert.ok(bytes <= 3500, `line must be ≤ 3500 bytes, got ${bytes}`);
});

test("fs.deny uses path-segment matching, not substring (m2)", async (t) => {
  const dir = await makeTmpDir(); t.after(async () => cleanup(dir));
  const { auditPath } = uniquePaths(dir);
  // CHANGED (0.19.0): fs is now deny-by-default, so a `readScope` covering
  // both paths is required for d3 to reach "allow" — under the old baseline
  // an unset readScope had "no opinion" and allowed by default.
  const gate = new Gate(openAreas({
    audit: { path: auditPath },
    fs:    { deny: [REAL_ETC], readScope: [REAL_ETC, REAL_HOME_ROOT] },
  }));
  await gate.init();

  const d1 = await gate.check({ type: "read", path: REAL_ETC + "/passwd" });
  assert.equal(d1.outcome, "deny", "/etc/passwd must be denied");

  const d2 = await gate.check({ type: "read", path: REAL_ETC + "/ssl/cert.pem" });
  assert.equal(d2.outcome, "deny", "/etc/ssl/cert.pem must be denied");

  const d3 = await gate.check({ type: "read", path: REAL_HOME_ROOT + "/user/etc-backup/file.txt" });
  assert.equal(d3.outcome, "allow", "/home/user/etc-backup must NOT match deny entry '/etc'");
});

test("missing humanChannel emits a one-time WARN and denies + halts", async (t) => {
  const dir = await makeTmpDir(); t.after(async () => cleanup(dir));
  const { auditPath } = uniquePaths(dir);
  const gate = new Gate(openAreas({ audit: { path: auditPath } /* no humanChannel */ }));
  await gate.init();
  // Capture stderr to assert the warning fires once.
  const origWrite = process.stderr.write.bind(process.stderr);
  let captured = "";
  process.stderr.write = (chunk, ...rest) => { captured += chunk.toString(); return true; };
  try {
    const d1 = await gate.check({ type: "fetch", url: "https://x/delete-acct" });
    const d2 = await gate.check({ type: "fetch", url: "https://x/revoke-something" });
    assert.equal(d1.outcome, "deny");
    assert.equal(d1.severity, "halt");
    assert.match(d1.reason, /no humanChannel registered/);
    assert.equal(d2.outcome, "deny");
    // WARN should fire exactly once across both
    const warnCount = (captured.match(/\[bareguard\] WARN/g) || []).length;
    assert.equal(warnCount, 1, `expected 1 WARN, saw ${warnCount}`);
  } finally {
    process.stderr.write = origWrite;
  }
});
