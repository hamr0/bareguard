import test from "node:test";
import assert from "node:assert/strict";
import { Gate, PAYLOAD_FIELDS } from "../src/index.js";
import { openAreas } from "./_helpers.js";

// BG-4 — PAYLOAD_FIELDS is re-exported from the package entry (the 0.11.0
// changelog claimed it was; it was only exported from the primitive module) and
// is frozen so it reads as introspection, not a mutate-the-global extension knob.
test("BG-4 — PAYLOAD_FIELDS is exported from the package entry, frozen, complete", () => {
  assert.deepEqual([...PAYLOAD_FIELDS], ["content", "contents"]);
  assert.ok(Object.isFrozen(PAYLOAD_FIELDS), "must be frozen (read-only introspection, not a mutation point)");
  assert.throws(() => { PAYLOAD_FIELDS.push("body"); }, "mutating the shared default must fail loudly");
});

test("safe defaults — DROP TABLE denied without any user config", async () => {
  const gate = new Gate(openAreas({}));
  await gate.init();
  const dec = await gate.check({ type: "bash", cmd: "echo DROP TABLE users" });
  assert.equal(dec.outcome, "deny");
  assert.equal(dec.rule, "content.denyPatterns");
});

test("safe defaults — rm -rf / denied without any user config", async () => {
  const gate = new Gate(openAreas({}));
  await gate.init();
  const dec = await gate.check({ type: "bash", cmd: "rm -rf /home/user" });
  assert.equal(dec.outcome, "deny");
  assert.equal(dec.rule, "content.denyPatterns");
});

test("safe defaults — TRUNCATE TABLE denied", async () => {
  const gate = new Gate(openAreas({}));
  await gate.init();
  const dec = await gate.check({ type: "bash", cmd: "psql -c 'TRUNCATE TABLE accounts'" });
  assert.equal(dec.outcome, "deny");
});

test("safe defaults — destructive verbs trigger ask, no humanChannel → deny+halt", async () => {
  const gate = new Gate(openAreas({}));
  await gate.init();
  const dec = await gate.check({ type: "fetch", url: "https://api.x/delete-account/123" });
  assert.equal(dec.outcome, "deny");
  assert.equal(dec.severity, "halt");
  assert.equal(dec.rule, "content.askPatterns");
  assert.match(dec.reason, /no humanChannel registered/);
});

test("safe defaults — humanChannel approves the destructive verb", async () => {
  const channel = async (event) => {
    assert.equal(event.kind, "ask");
    assert.equal(event.rule, "content.askPatterns");
    return { decision: "allow", reason: "operator approved deletion of user 123" };
  };
  const gate = new Gate(openAreas({ humanChannel: channel }));
  await gate.init();
  const dec = await gate.check({ type: "fetch", url: "https://api.x/delete-account/123" });
  assert.equal(dec.outcome, "allow");
  assert.equal(dec.rule, "humanChannel.allow");
});

test("safe defaults — DELETE FROM with WHERE clause is not hard-denied by denyPatterns (C2 regression)", async () => {
  // The deny pattern must not fire; the ask pattern will fire (expected safe-default),
  // so wire a permissive humanChannel to let it through.
  const channel = async () => ({ decision: "allow", reason: "sql is fine" });
  const gate = new Gate(openAreas({ humanChannel: channel }));
  await gate.init();
  const dec = await gate.check({ type: "bash", cmd: "psql -c 'DELETE FROM users WHERE id=42'" });
  assert.equal(dec.outcome, "allow", "DELETE FROM ... WHERE must not be hard-denied");
  assert.notEqual(dec.rule, "content.denyPatterns", "hard-deny rule must not fire");
});

test("safe defaults — DELETE FROM without WHERE is denied", async () => {
  const gate = new Gate(openAreas({}));
  await gate.init();
  const dec = await gate.check({ type: "bash", cmd: "psql -c 'DELETE FROM users'" });
  assert.equal(dec.outcome, "deny");
  assert.equal(dec.rule, "content.denyPatterns");
});

test("safe defaults — git push --force is denied", async () => {
  const gate = new Gate(openAreas({}));
  await gate.init();
  const dec = await gate.check({ type: "bash", cmd: "git push --force origin" });
  assert.equal(dec.outcome, "deny");
  assert.equal(dec.rule, "content.denyPatterns");
});

// BG-3/F35 — content patterns scan the OPERATION, not the write payload.
// Acceptance triad: DROP TABLE / rm -rf in args.contents → allow; same in a
// command → deny; a structural "method":"DELETE" field → still ask.

// CHANGED (0.19.0): both BG-3 payload tests below now pass an absolute path
// plus a matching `fs.writeScope`, and use `Gate({ fs: {...} })` instead of
// `Gate({})` — fs is deny-by-default, and a relative path is rejected
// outright (`fs.invalidPath`, agent paths are never canonicalized), so the
// original relative "migrations/001.sql" / "src/read.js" paths under an
// empty config would now deny at the fs step for reasons unrelated to what
// these tests check (content payload scoping, not fs scoping).
test("BG-3 — destructive verbs in a write payload (args.contents) do NOT deny", async () => {
  const gate = new Gate(openAreas({ fs: { writeScope: ["/repo"] } }));
  await gate.init();
  const dec = await gate.check({
    type: "write",
    path: "/repo/migrations/001.sql",
    args: { path: "/repo/migrations/001.sql", contents: "DROP TABLE users;\n-- also rm -rf / in a comment" },
  });
  assert.equal(dec.outcome, "allow", "payload bytes must not trigger content.denyPatterns");
  assert.equal(dec.rule, "tools.allowlist");
});

test("BG-3 — code vocabulary in a write payload (args.content) does NOT ask", async () => {
  const gate = new Gate(openAreas({ fs: { writeScope: ["/repo"] } }));
  await gate.init();
  const dec = await gate.check({
    type: "write",
    path: "/repo/src/read.js",
    args: { path: "/repo/src/read.js", content: "// remove the dropped filter; delete stale entries\nfunction purge(){}" },
  });
  assert.equal(dec.outcome, "allow", "payload code vocab must not trigger content.askPatterns");
  assert.equal(dec.rule, "tools.allowlist");
});

test("BG-3 — the SAME destructive command in a command field still denies", async () => {
  const gate = new Gate(openAreas({}));
  await gate.init();
  const dec = await gate.check({ type: "bash", cmd: "psql -c 'DROP TABLE users'" });
  assert.equal(dec.outcome, "deny");
  assert.equal(dec.rule, "content.denyPatterns");
});

test("BG-3 — a structural method:DELETE field still asks (payload strip does not blind it)", async () => {
  const gate = new Gate(openAreas({}));
  await gate.init();
  const dec = await gate.check({
    type: "http",
    url: "https://api.x/records/42",
    args: { method: "DELETE", contents: "harmless body text" },
  });
  assert.equal(dec.outcome, "deny", "no humanChannel → ask escalates to halt-deny");
  assert.equal(dec.rule, "content.askPatterns");
});

test("safe defaults — overridable with empty patterns", async () => {
  const gate = new Gate(openAreas({
    content: { denyPatterns: [], askPatterns: [] },
  }));
  await gate.init();
  const dec = await gate.check({ type: "bash", cmd: "echo DROP TABLE users" });
  // user has explicitly disabled safe defaults; no other rule fires
  assert.equal(dec.outcome, "allow");
  assert.equal(dec.rule, "tools.allowlist");
});
