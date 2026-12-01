// tools primitive (PRD §8 row 7). Three rules:
//   - tools.denylist        — step 1
//   - tools.denyArgPatterns — step 3 (action-type deny)
//   - tools.allowlist       — step 5 (scope check); set+match allow, set+miss deny

import { matchAny } from "../glob.js";
import { resolveIdentity, resolveDenyKeys } from "./tool-identity.js";
import { findInvalidIndex } from "./config-validate.js";

/**
 * Step-1 deny: action type matches a glob in the denylist.
 * @param {object} action action being evaluated
 * @param {string} action.type tool/action type name
 * @param {string} [action.tool] optional tool identity, distinct from `type`; a deny matches if EITHER `type` OR `tool` is on the list (adding `tool` never loosens a deny)
 * @param {object} [cfg] tools config
 * @param {string[]} [cfg.denylist] glob patterns of denied tool types
 * @returns {{outcome:string,severity:string,rule:string,reason:string}|null} deny decision, or null if no match
 */
export function toolsDenylistCheck(action, cfg = {}) {
  const list = cfg.denylist;
  if (list === undefined || list === null) return null;
  // `cfg` is held by reference, so a caller can swap the value out after the
  // constructor validated it (same TOCTOU as `tools.allowlist`/
  // `denyArgPatterns` below). A deny rule the gate cannot evaluate must fail
  // CLOSED, not silently no-op (`.length === 0` on a truthy non-array is
  // usually `undefined`, which is falsy, so a bare `if (!cfg.denylist ...)`
  // let a non-array denylist read as "not configured").
  if (!Array.isArray(list)) {
    return {
      outcome: "deny", severity: "action", rule: "tools.denylist.invalid",
      reason: `tools.denylist is not an array (type ${typeof list})`,
    };
  }
  if (list.length === 0) return null;
  // A direct call with raw config can carry a bad element (construct time
  // would have thrown) — fail closed rather than let `matchAny` crash mid-check.
  const badIdx = findInvalidIndex(list, "string");
  if (badIdx !== -1) {
    return {
      outcome: "deny", severity: "action", rule: "tools.denylist.invalid",
      reason: `tools.denylist[${badIdx}] is not a string (type ${typeof list[badIdx]})`,
    };
  }
  // `tool` present alongside `type` widens the deny surface — matches if
  // EITHER key hits (never loosens an existing deny).
  const dk = resolveDenyKeys(action);
  if (!dk.ok) return dk.decision;
  for (const key of dk.keys) {
    if (matchAny(key, list)) {
      return { outcome: "deny", severity: "action", rule: "tools.denylist", reason: `${key} on denylist` };
    }
  }
  return null;
}

/**
 * Step-3 deny: serialized action matches a per-type denyArgPattern RegExp.
 * @param {object} action action being evaluated (serialized via JSON.stringify)
 * @param {string} action.type tool/action type name
 * @param {object} [cfg] tools config
 * @param {Object<string, RegExp[]>} [cfg.denyArgPatterns] map of action type → RegExp list tested against the serialized action
 * @returns {{outcome:string,severity:string,rule:string,reason:string}|null} deny decision, or null if no match
 */
export function toolsDenyArgsCheck(action, cfg = {}) {
  const map = cfg.denyArgPatterns;
  if (!map) return null;
  // `map` itself must be a plain object (not an array, a string, …) — the
  // SECTION-shape class (same as gate.js's `assertArrayShapedConfig`, which
  // already validates this at construction), not the per-entry array-shape
  // class checked below. `cfg` is held by reference, so a caller can swap the
  // whole `denyArgPatterns` value out after the constructor validated it. A
  // truthy non-object `map` (a string, or even an array) reaches
  // `map[action.type]`, a named-property read that is always `undefined` on
  // both — so a configured deny silently never fires. Reuses the existing
  // `tools.denyArgPatterns.invalid` rule: same "this config is unusable"
  // semantics as the per-tool leaf check below, just at the section level.
  if (typeof map !== "object" || Array.isArray(map)) {
    return {
      outcome: "deny", severity: "action", rule: "tools.denyArgPatterns.invalid",
      reason: `tools.denyArgPatterns is not an object (type ${Array.isArray(map) ? "array" : typeof map})`,
    };
  }
  // Apply patterns keyed under BOTH `type` and `tool` (union) — deny surface
  // only ever widens when `tool` is added, same polarity as the denylist above.
  const dk = resolveDenyKeys(action);
  if (!dk.ok) return dk.decision;
  let argStr;
  try { argStr = JSON.stringify(action); }
  catch { return null; }
  for (const key of dk.keys) {
    const patterns = map[key];
    if (patterns === undefined || patterns === null) continue;
    // Present but unusable: cfg is held by reference, so a caller can swap the
    // value out after the constructor validated it. A deny rule the gate cannot
    // evaluate must fail CLOSED, not vanish and not throw out of check().
    if (!Array.isArray(patterns)) {
      return {
        outcome: "deny", severity: "action", rule: "tools.denyArgPatterns.invalid",
        reason: `tools.denyArgPatterns.${key} is not an array (type ${typeof patterns})`,
      };
    }
    const badIdx = findInvalidIndex(patterns, "regexp");
    if (badIdx !== -1) {
      return {
        outcome: "deny", severity: "action", rule: "tools.denyArgPatterns.invalid",
        reason: `tools.denyArgPatterns.${key}[${badIdx}] is not a RegExp (type ${typeof patterns[badIdx]})`,
      };
    }
    for (const re of patterns) {
      if (re.test(argStr)) {
        return {
          outcome: "deny", severity: "action", rule: "tools.denyArgPatterns",
          reason: `${key} args match ${re}`,
        };
      }
    }
  }
  return null;
}

/**
 * Step-5 scope check: with an allowlist set, allow on match and deny on miss.
 * @param {object} action action being evaluated
 * @param {string} action.type tool/action type name
 * @param {object} [cfg] tools config
 * @param {string[]} [cfg.allowlist] glob patterns of allowed tool types. `[]` is a
 *   scope of nothing (denies all); a non-array denies with `tools.allowlist.invalid`.
 *   Unset (`undefined`/`null`) asks with rule `tools.allowlist.unset` (a deny when no humanChannel is wired); `["*"]` opens every tool.
 * @param {{rwx?:boolean}} [opts] `rwx: true` returns null when unset (rwx mode is deny-by-absence on its own)
 * @returns {{outcome:string,severity:string,rule:string,reason:(string|null)}|null} allow/deny/ask decision, or null (unset in rwx mode)
 */
export function toolsAllowlistCheck(action, cfg = {}, opts = {}) {
  const list = cfg.allowlist;
  // An ABSENT allowlist means "scope not configured" (no opinion). Anything
  // present is a configured scope and must produce a decision:
  //   - `[]` is a scope of nothing -> deny everything. Folding it into "not
  //     configured" made the tightest possible scope fail OPEN to default allow.
  //   - a non-array is a scope we cannot read -> deny, same as the shape checks
  //     in fs.invalidPath / net.invalidUrl / bash.invalidCmd. Testing truthiness
  //     instead let `""`/`0`/`false`/`NaN` read as absent (a config-templating
  //     bug fails OPEN) and let a truthy non-array throw out of the gate.
  if (list === undefined || list === null) {
    if (opts?.rwx) return null;
    const id0 = resolveIdentity(action);
    if (!id0.ok) return id0.decision;
    return { outcome: "askHuman", severity: "action", rule: "tools.allowlist.unset", reason: `tools.allowlist is not set; say which tools may run (tools.allowlist: ["read", ...] or ["*"] to open all)` };
  }
  if (!Array.isArray(list)) {
    return {
      outcome: "deny", severity: "action", rule: "tools.allowlist.invalid",
      reason: `tools.allowlist is not an array (type ${typeof list})`,
    };
  }
  const badIdx = findInvalidIndex(list, "string");
  if (badIdx !== -1) {
    return {
      outcome: "deny", severity: "action", rule: "tools.allowlist.invalid",
      reason: `tools.allowlist[${badIdx}] is not a string (type ${typeof list[badIdx]})`,
    };
  }
  // Identity = action.tool ?? action.type (single key — the ALLOW side
  // narrows, so it uses the specific identity, not a union).
  const id = resolveIdentity(action);
  if (!id.ok) return id.decision;
  if (matchAny(id.identity, list)) {
    return { outcome: "allow", severity: "action", rule: "tools.allowlist", reason: null };
  }
  return {
    outcome: "deny", severity: "action", rule: "tools.allowlist.exclusive",
    reason: `${id.identity} not in allowlist`,
  };
}
