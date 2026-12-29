// Test helpers — shared across test files.

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { realpathSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";

// Scope roots must not be (or sit under) a symlink (0.19.2), and os.tmpdir()
// is one on macOS (/var -> /private/var) — so every tmp dir used as an fs scope
// root is created under the REAL tmpdir.
export const REAL_TMPDIR = realpathSync(tmpdir());

// Falls back to the input path when it does not exist (e.g. Windows has no /tmp).
function realOr(p) { try { return realpathSync(p); } catch { return p; } }

// A real (non-symlink) path for the system temp dir, for tests that scope to
// "/tmp" literally: /tmp itself is a symlink on macOS (-> /private/tmp).
export const REAL_SLASH_TMP = realOr("/tmp");

// Same for "/etc" (-> /private/etc on macOS) and "/home".
export const REAL_ETC = realOr("/etc");
export const REAL_HOME_ROOT = realOr("/home");

export async function makeTmpDir(prefix = "bareguard-test-") {
  return await mkdtemp(path.join(REAL_TMPDIR, prefix));
}

export async function cleanup(dir) {
  await rm(dir, { recursive: true, force: true });
}

export function uniquePaths(tmpDir) {
  const id = randomUUID();
  return {
    auditPath:  path.join(tmpDir, `audit-${id}.jsonl`),
    budgetPath: path.join(tmpDir, `budget-${id}.json`),
    runId: id,
  };
}

// A simple programmable humanChannel for tests.
export function makeHumanChannel(plan) {
  // plan is an array of decisions — one per ask/halt event
  const events = [];
  let i = 0;
  const channel = async (event) => {
    events.push(event);
    if (i >= plan.length) {
      throw new Error(`humanChannel ran out of plan after ${plan.length} events; event: ${JSON.stringify(event)}`);
    }
    const next = plan[i++];
    return typeof next === "function" ? next(event) : next;
  };
  channel.events = events;
  channel.reset = () => { i = 0; events.length = 0; };
  return channel;
}

// Growth-ratio timing pair. A concurrent test file can steal the CPU mid-measurement, so a noisy pair is measured again (up to 4 pairs):
// linear passes on any clean pair, a quadratic fails every pair. A pair is not retried once the base run is under 10 ms (too fast to
// measure a ratio; the caller falls back to an absolute bound) or the ratio is under 4 or the larger run is past 2 s (far beyond noise).
// m1/m2 return milliseconds (sync or async); returns the last {t1, t2}.
export async function measurePair(m1, m2) {
  let t1 = 0, t2 = 0;
  for (let attempt = 0; attempt < 4; attempt++) {
    t1 = await m1();
    t2 = await m2();
    if (t1 < 10 || t2 / t1 < 4 || t2 > 2000) break;
  }
  return { t1, t2 };
}

// Ruling #86: bareguard's defaults are closed (unset tools.allowlist / bash.allow /
// net.allowDomains ASK, and a private host denies unless `denyPrivateIps:false`).
// Tests that exercise something OTHER than those defaults say what is open, via
// this helper: it fills ONLY the keys the test left unset, in place (the caller's
// object is returned, so a test that mutates its config after construct still
// shares the reference). Tests OF the closed defaults construct a bare Gate.
export function openAreas(cfg = {}) {
  const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
  const sect = (k) => {
    if (cfg[k] === undefined) cfg[k] = {};
    return isObj(cfg[k]) ? cfg[k] : null;
  };
  if (cfg.rwx == null) {
    const t = sect("tools"); if (t && t.allowlist === undefined) t.allowlist = ["*"];
    const b = sect("bash");  if (b && b.allow === undefined) b.allow = ["*"];
  }
  const n = sect("net");
  if (n) {
    if (n.allowDomains === undefined) n.allowDomains = ["*"];
    if (n.denyPrivateIps === undefined) n.denyPrivateIps = false;
  }
  return cfg;
}

/**
 * How much string reading `fn` (synchronous) does: one unit per charCodeAt / codePointAt, and for indexOf / startsWith the units a
 * search must look at (the distance it moved plus the needle). Deterministic, so a cost test does not depend on the machine's speed.
 * @param {() => void} fn
 * @returns {{calls: number, units: number}}
 */
export function countStringWork(fn) {
  const P = String.prototype;
  const { charCodeAt, codePointAt, indexOf, startsWith } = P;
  let calls = 0;
  let units = 0;
  P.charCodeAt = function (i) { calls++; units++; return charCodeAt.call(this, i); };
  P.codePointAt = function (i) { calls++; units++; return codePointAt.call(this, i); };
  P.indexOf = function (needle, from = 0) {
    const r = indexOf.call(this, needle, from);
    calls++; units += Math.max(0, (r === -1 ? this.length : r) - from) + needle.length;
    return r;
  };
  P.startsWith = function (needle, from) { calls++; units += needle.length; return startsWith.call(this, needle, from); };
  try {
    fn();
  } finally {
    Object.assign(P, { charCodeAt, codePointAt, indexOf, startsWith });
  }
  return { calls, units };
}
