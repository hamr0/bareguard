// Gate — the orchestrator. Single decision path through PRE-EVAL halt checks
// then the 6-step eval order (PRD v0.5 §3). Calls humanChannel for ask/halt
// events; applies the human decision atomically; returns terminal allow/deny.

import { randomUUID } from "node:crypto";
import { Audit, defaultAuditPath } from "./primitives/audit.js";
import { Budget, sanitizeSpend } from "./primitives/budget.js";
import { Limits } from "./primitives/limits.js";
import { redact, makeRedactor } from "./primitives/secrets.js";
import { bashCheck } from "./primitives/bash.js";
import { bashClassifyCheck } from "./primitives/classify.js";
import { fsCheck, assertFsScopeRoots } from "./primitives/fs.js";
import { netCheck } from "./primitives/net.js";
import {
  toolsDenylistCheck, toolsDenyArgsCheck, toolsAllowlistCheck,
} from "./primitives/tools.js";
import { assertRwxConfig, rwxCheck, matchRwxLetter, resolveAgentLetters, clampLetters, normalizeEntry } from "./primitives/rwx.js";
import { looseIdentity } from "./primitives/tool-identity.js";
import { isPlainObject } from "./primitives/plain-object.js";
import { clipKey } from "./primitives/clip-key.js";
import { dropKeysToFit, META_BYTE_CAP } from "./primitives/bound-keys.js";
import { assertArrayElementTypes, findInvalidIndex, findBlankStringIndex } from "./primitives/config-validate.js";
import { contentDenyCheck, contentAskCheck } from "./primitives/content.js";
import { flagsDenyCheck, flagsAskCheck } from "./primitives/flags.js";
import { deferRateCheck } from "./primitives/defer-rate.js";
import { spawnRateCheck } from "./primitives/spawn-rate.js";
// rubric (Module 2). A STATIC import, not a lazy one: the constructor must verify the
// signed rubric synchronously (tamper/unsigned = construct throw) and an ES module
// cannot be lazy-loaded synchronously. rubric.js is pure (node:crypto only, no judge
// code), and nothing below touches it unless `config.rubric` is set.
import { createRubric, checkStep as rubricCheckStep } from "./primitives/rubric.js";
import { readRubricConfig, newRubricState, rebuildRubricState, acceptKey, baselineKey, auditView, auditGaps } from "./primitives/rubric-state.js";

const MAX_TOPUP_ITERATIONS = 5;

// §23.21 fleet-brand — a GLOBAL-REGISTRY symbol (`Symbol.for`, not `Symbol()`)
// so it resolves to the IDENTICAL symbol across separate copies of this
// package in the same process (e.g. two different versions/installs of
// `bareguard` deduped differently by two dependencies of a fleet-managing
// app). `addToGates` brand-checks against this instead of `instanceof Gate`,
// because `instanceof` fails across module copies even for a genuine `Gate`
// instance from a second `bareguard` install — that second, equally-real
// Gate would otherwise be rejected outright and NO gate in the batch would
// be attempted (addToGates validates every element before touching any
// gate). Set once, in the constructor, as a non-enumerable own property so
// it never shows up in a `for...in`/`Object.keys`/JSON-serialization of a
// Gate instance.
const GATE_BRAND = Symbol.for("bareguard.Gate");

function structuredError(decision, action) {
  return {
    error: {
      type: "policy_denied",
      rule: decision.rule,
      severity: decision.severity,
      reason: decision.reason ?? null,
      action_summary: actionSummary(action),
    },
  };
}

function actionSummary(action) {
  if (!action) return "(no action)";
  try {
    const s = JSON.stringify(action);
    return s.length > 200 ? s.slice(0, 197) + "..." : s;
  } catch {
    return `[unserializable action.type=${action.type}]`;
  }
}

/**
 * Normalize an action to OWN properties only — a null-prototype shallow copy
 * (plus a null-proto `args`). Every eval step reads `action.<field>` or
 * `action.args.<field>` directly, so without this a polluted `Object.prototype`
 * (e.g. `Object.prototype.type = "bash"`) could inject a field the action never
 * declared and flip a decision — including deny→allow on the allowlist. Applied
 * once at each public entry (`check`/`allows`/`record`/`run`) so the decision,
 * the audit line, the humanChannel event, and what `run` executes all see the
 * same inheritance-free action. Shallow (top-level + `args`) is sufficient: no
 * primitive reads deeper. ~0.2µs/call; idempotent. Complete-mediation, applied
 * at the chokepoint — no primitive needs to change.
 * @param {import("./types.js").Action} action the action to normalize
 * @returns {import("./types.js").Action} a null-prototype shallow copy (own props preserved)
 */
// `Object.assign` READS every own enumerable property, which invokes getters —
// so a field defined as a getter that throws killed this function, and with it
// `check()`, before a single eval step ran. Copy key by key instead and mark the
// one field that cannot be read, so the other fields still reach the floors: a
// broken `action.debug` must not stop `bash.denyPatterns` seeing `args.command`.
// Marked rather than dropped — a dropped key is indistinguishable from a key the
// caller never sent, and this is the one shape where the gate genuinely does not
// know what it was handed.
const UNREADABLE = "[UNREADABLE]";
function copyOwnSafely(src) {
  const out = Object.create(null);
  for (const k of Object.keys(src)) {
    try { out[k] = src[k]; } catch { out[k] = UNREADABLE; }
  }
  return out;
}

/**
 * Deep, decoupled, never-throwing clone used only as {@link Gate#readAudit}'s
 * last-resort per-line fallback — reached when a whole-array/whole-line JSON
 * round-trip fails, which in fileless mode is the ONLY way an unserializable
 * value (a BigInt, a circular reference, a throwing getter/`toJSON`) can
 * reach a caller here: `Audit.emit()` pushes the caller's raw `action`/
 * `result` object straight into `this.entries` with no degrade step (that
 * degrade only runs in FILE mode's `emit()`), so a live in-memory line can
 * hold exactly those values. A plain `JSON.parse(JSON.stringify(...))`
 * throws on all three; the previous fallback, `{ ...line }`, "recovered" by
 * handing back the SAME nested `action`/`result` OBJECT the live log holds —
 * a caller mutating that "copy" was mutating the live audit line, breaking
 * the README/bareguard.context.md promise that mutating a `readAudit()` line
 * "can never affect the gate's live audit state."
 *
 * Walks own-enumerable keys by hand — it never invokes a hostile `toJSON`,
 * because it never calls `JSON.stringify` on the untrusted value — one key
 * at a time inside its own try/catch, so a single throwing getter can only
 * sink that one field rather than the whole line (same posture as
 * {@link copyOwnSafely}). It reproduces `JSON.stringify`'s own semantics for
 * everything else, so the fallback's output is the SAME shape the JSON fast
 * path would have produced had it not thrown: a `BigInt` is rendered to its
 * string form (JSON has no BigInt literal); a function, `Symbol`, or
 * `undefined` value is OMITTED as an object property and rendered as `null`
 * inside an array — never passed through by reference, so the clone can
 * never hand a caller something that would let `JSON.stringify` on the
 * returned line invoke caller code. Only a TRUE cycle — an object that is
 * its own ancestor on the current recursion path — is cut and replaced with
 * `"[Circular]"`; an object referenced twice in non-ancestor positions (e.g.
 * two fields sharing one sub-object) is cloned independently both times, via
 * an `ancestors` set that's added-to before recursing into a value and
 * removed from (in a `finally`, so a throw can't leave it stale) once that
 * value's subtree is done. A chain nested past {@link MAX_CLONE_DEPTH} is cut
 * and replaced with `"[MaxDepthExceeded]"` rather than risk a stack-
 * overflowing `RangeError` escaping the recursion. `__proto__` is dropped as
 * an own key at every depth — the same treatment {@link boundMeta}/
 * {@link deepCopyRwx} give reply-derived/operator-authored data respectively.
 * @param {*} v value to clone
 * @param {Set<object>} [ancestors] the current recursion path; callers omit it
 * @param {number} [depth] current recursion depth; callers omit it
 * @returns {*} a fully decoupled clone; never throws
 */
const MAX_CLONE_DEPTH = 2000;
function safeDeepClone(v, ancestors = new Set(), depth = 0) {
  if (v === null || typeof v !== "object") {
    if (typeof v === "bigint") return v.toString();
    // JSON semantics: a function/symbol/undefined VALUE has no JSON form.
    // The caller (object-key vs array-index loop below) decides whether
    // that means "omit the key" or "null in this slot".
    if (typeof v === "function" || typeof v === "symbol" || typeof v === "undefined") return undefined;
    return v;
  }
  if (depth > MAX_CLONE_DEPTH) return "[MaxDepthExceeded]";
  if (ancestors.has(v)) return "[Circular]";
  ancestors.add(v);
  try {
    let keys;
    try { keys = Object.keys(v); } catch { return UNREADABLE; }
    let isArr;
    try { isArr = Array.isArray(v); } catch { isArr = false; }
    const out = isArr ? [] : {};
    for (const k of keys) {
      if (k === "__proto__") continue;
      let cloned;
      try { cloned = safeDeepClone(v[k], ancestors, depth + 1); } catch { cloned = UNREADABLE; }
      if (isArr) {
        out[k] = cloned === undefined ? null : cloned;
      } else if (cloned !== undefined) {
        out[k] = cloned;
      }
    }
    return out;
  } finally {
    ancestors.delete(v);
  }
}

function safeAction(action) {
  if (action == null || typeof action !== "object") return action;
  // `Object.keys` itself can throw on a revoked Proxy — there is no readable
  // action left at that point, so hand back an empty own-props object and let
  // the floors decide on nothing (tools' closed allowlist denies an absent
  // `type`), rather than throwing out of the gate.
  let safe;
  try { safe = copyOwnSafely(action); } catch { return Object.create(null); }
  let args;
  try { args = action.args; } catch { args = undefined; }
  if (args != null && typeof args === "object") {
    try { safe.args = copyOwnSafely(args); } catch { safe.args = UNREADABLE; }
  }
  return safe;
}

/**
 * Pure Axis-B routing (§6.6/§8.2.2): a fact's surface flag × the gated action's
 * reversibility × the operator's escalation knob → where the fact goes. No LLM,
 * no side effects (bareguard never runs an LLM; it checks deterministic facts
 * against declared, enumerated rules). `surface` comes from the caller-computed judge verdict
 * (`broke` ⇒ true); `reversible` is read from the GATED ACTION's type via the
 * operator's config — never the fact, the agent, or the model.
 * @param {boolean} surface  true if the answer did NOT honor the request
 * @param {boolean} reversible  true if the gated action's type is operator-declared undoable
 * @param {"strict"|"relaxed"} [knob]  operator knob; default "strict"
 * @returns {"pass"|"annotate-floor-ask"|"HITL"|"log"}
 *   pass = audit only · annotate-floor-ask = rides A's already-happening stop ·
 *   HITL = rides A's next ask · log = audit + agent-feedback only (no human)
 * @when Only when you are building the Axis-B path by hand and need to know where a fact WOULD go before you pay to compute it. `gate.annotate()` already routes internally, so most callers never call this directly.
 * @category axis-b
 * @fails Never throws and has no side effects — it is a pure four-way lookup over three booleans. Any `knob` value other than `"strict"` behaves as `"relaxed"`.
 * @example
 * import { routeAnnotation } from "bareguard";
 * routeAnnotation(true, false);            // "annotate-floor-ask" — irreversible + broke
 * routeAnnotation(true, true, "relaxed"); // "log" — reversible + broke, no human
 */
export function routeAnnotation(surface, reversible, knob = "strict") {
  if (!surface) return reversible ? "pass" : "annotate-floor-ask"; // honored
  if (!reversible) return "annotate-floor-ask";        // irreversible broke: rides A's stop
  return knob === "strict" ? "HITL" : "log";           // reversible broke: strict rides, relaxed logs
}

/**
 * Why a fact cannot be read as an annotation — or `null` when it is well-formed.
 * The rule is one line: `surface` must be an EXPLICIT boolean. It is the only
 * load-bearing (and only non-optional) field, so a caller who sets it is speaking
 * the contract and a caller who doesn't is speaking a different dialect — an array,
 * the retired pre-E6 sketch, `{}`, or a typo. Without the rule all of those
 * normalize to a fact byte-identical to a legitimate `honored` one, i.e. "I could
 * not read what you sent" and "everything was fine" share a value (fail-open).
 * Takes `surface` as an ARGUMENT rather than re-reading it: the value validated
 * here must be the identical value that gets stored, or a getter answering
 * differently on a second read slips past the check (see normalizeAnnotation).
 * Reading it can also throw (a getter, a Proxy trap, a revoked Proxy), so the
 * read and this check both sit inside readAnnotation's try/catch.
 * @param {*} fact
 * @param {*} surface  the already-read `fact.surface`
 * @returns {"not-an-object"|"array"|"missing-surface"|null}
 */
function annotationDefect(fact, surface) {
  if (fact == null || typeof fact !== "object") return "not-an-object";
  if (Array.isArray(fact)) return "array";           // typeof [] === "object"
  if (typeof surface !== "boolean") return "missing-surface";
  return null;
}

/**
 * Normalize a well-formed fact, bounding each field at the source so an annotate
 * audit line stays well under the audit's PIPE_BUF line cap (atomic shared-file
 * appends): `where`/`meta` are reply-derived and otherwise unbounded. This also
 * bounds what reaches the human/agent — `where` is a one-line summary by design.
 * Every read here is caller-controlled and may throw, so it runs inside
 * {@link readAnnotation}'s try/catch — which is also where `surface` was read.
 * @param {*} fact
 * @param {*} surface  `fact.surface` as already read by {@link readAnnotation};
 *   taken as a parameter, never re-read, so the validated value is the stored one
 * @returns {import("./types.js").Annotation}
 */
function normalizeAnnotation(fact, surface) {
  // Each caller field is read into a local ONCE and only the local is used after.
  // Re-reading `fact.x` to test it and again to store it is a TOCTOU seam: a getter
  // that answers differently on the second call validates as one value and lands as
  // another. `surface` is the dangerous one — `=== true` coerces silently, so the
  // divergence is toward `false`/"honored"/invisible, i.e. the exact fail-open this
  // rejection rule exists to close, reachable straight through the guard.
  const verdict = fact.verdict;
  const where   = fact.where;
  return {
    surface: surface === true,
    verdict: typeof verdict === "string" ? verdict.slice(0, 80)  : null,
    where:   typeof where   === "string" ? where.slice(0, 300)   : null,
    meta:    boundMeta(fact.meta),
  };
}

/**
 * Read a caller-supplied annotation fact WITHOUT EVER THROWING — the single place
 * every property of `fact` is touched. Both the shape check and the normalization
 * live inside the guard, because a getter / Proxy trap can throw on any of them
 * (`surface` during the check, `verdict`/`where`/`meta` during the normalize);
 * guarding only the first is a half-fix that still breaks the agent loop. A throw
 * becomes the `"unreadable"` defect and the fact is rejected WHOLE — half-read is
 * not "everything was fine", the same conflation the rejection rule exists to kill.
 * @param {*} fact
 * @returns {{defect: "not-an-object"|"array"|"missing-surface"|"unreadable", norm: null}
 *   | {defect: null, norm: import("./types.js").Annotation}}
 */
function readAnnotation(fact) {
  try {
    // `surface` is read here, ONCE, and the same value is both validated and stored.
    const surface = fact == null ? undefined : fact.surface;
    const defect = annotationDefect(fact, surface);
    return defect ? { defect, norm: null } : { defect: null, norm: normalizeAnnotation(fact, surface) };
  } catch {
    return { defect: "unreadable", norm: null };
  }
}

/**
 * The annotation buffer's fixed capacity (ruling #71). Deliberately NOT exported:
 * a published cap would make a future tightening a breaking change.
 * @type {number}
 */
const ANNOTATION_BUFFER_CAP = 256;

/**
 * Bound an annotation `meta` object so an annotate audit line can't exceed the
 * audit's atomic-append cap. Non-objects → null; unserializable → a small marker.
 * Over {@link META_BYTE_CAP} (1000 bytes) a plain object loses whole TOP-LEVEL
 * keys, largest serialized first, until the survivors plus the markers fit
 * (ruling #71, {@link dropKeysToFit}): the result is the surviving keys +
 * `_truncated: true` + `bytes` (the original size) + `_droppedKeys` (names).
 * Strings are never cut. An array `meta`, or one where nothing fits, ends as
 * `{_truncated, bytes}` alone. A caller key named like a marker is removed first,
 * so a caller can never forge a "not truncated" result.
 * Under the cap the fact carries a DECOUPLED COPY, not the caller's object — the
 * caller keeps their original and can mutate it freely without moving the bound.
 * @param {*} meta
 * @returns {object|null}
 */
function boundMeta(meta) {
  if (meta == null || typeof meta !== "object") return null;
  try {
    const json = JSON.stringify(meta);
    const bytes = Buffer.byteLength(json, "utf8");
    // DECOUPLE from the caller's object. Returning `meta` itself made the cap
    // undoable: a judge that kept appending evidence to the object it had already
    // handed over grew the drained/event fact past 1000 bytes AFTER the bound ran,
    // while the audit row (serialized at emit time) kept the small version — so the
    // two sinks silently disagreed. A round-trip through the JSON we already
    // computed costs nothing extra and makes the bound a fact, not a request.
    // Drop any `__proto__` KEY while copying, at every depth. `JSON.parse` creates
    // it as an ordinary own property rather than setting the prototype, so it is
    // inert here — but it stays inert only until a consumer merges the fact
    // (`Object.assign({}, fact.meta)`, a spread), which DOES set the prototype of
    // the merged object. `meta` is reply-derived, i.e. the least trusted data in
    // the gate, so it gets the same treatment `safeAction()` gives an action.
    const copy = JSON.parse(json, (k, v) => (k === "__proto__" ? undefined : v));
    // A `meta` whose toJSON yields a scalar (e.g. a bare Date) cannot be carried
    // structurally at all; that is the existing total-loss marker, not a new one.
    if (copy === null || typeof copy !== "object") return { _unserializable: true };
    // The key drop works on the decoupled copy and reports the ORIGINAL size.
    return bytes > META_BYTE_CAP ? dropKeysToFit(copy, META_BYTE_CAP, { bytes }) : copy;
  } catch {
    return { _unserializable: true };
  }
}

/**
 * §23.21: the size cap `gate.add()` enforces on `rwx.tools`. Landing exactly
 * at this many keys is fine; only a batch that would push the map PAST it
 * refuses (throws, nothing lands) — there is no separate gate-wide
 * poisoned-past-cap state, since `add()` is the only way the map grows.
 * @type {number}
 */
const RWX_TOOLS_CAP = 10000;

/**
 * Letter rank for `gate.add()`'s tighten-only check (§23.21): a letter can
 * only rise, never fall (`r` < `w` < `x`).
 * @type {Readonly<{r:number,w:number,x:number}>}
 */
const RWX_LETTER_RANK = Object.freeze({ r: 0, w: 1, x: 2 });

/**
 * Deep, decoupled copy of an already construct-time-validated `rwx` config
 * (§23.21) — closes the live-reference hole where mutating the caller's
 * original `rwx.tools`/`bash`/`agents` object AFTER construction changed a
 * running gate's decisions (every eval step reads `this.cfg.rwx` by
 * reference). A JSON round-trip is sufficient because `assertRwxConfig` has
 * already required every legal `rwx` value to be JSON-shaped (strings, or
 * plain `{letter,marker}` objects); `__proto__` is stripped at every depth
 * in the reviver, the same treatment {@link boundMeta} gives reply-derived
 * `meta`. `rwx` is operator-authored config (not agent-reachable input), so
 * a construct-time throw on an unserializable value (e.g. a circular
 * reference) is the right failure mode — the same posture as every other
 * construct-time config validator in this file.
 * @param {object} rwx already-validated rwx config
 * @returns {object} a decoupled deep copy
 */
function deepCopyRwx(rwx) {
  try {
    return JSON.parse(JSON.stringify(rwx), (k, v) => (k === "__proto__" ? undefined : v));
  } catch (err) {
    throw new Error(`invalid bareguard config: rwx could not be deep-copied at construct time (${err.message})`);
  }
}

/**
 * Best-effort key list for an `add()` batch that failed before it could be
 * safely snapshotted (a bad shape, or a rejection raised before `add()` even
 * reads `entries`) — used only for the `rwx.add_rejected` audit line's
 * `keys` field, never for anything that decides what lands. Never throws.
 * @param {*} entries the raw `add()` argument
 * @returns {string[]}
 */
function attemptedRwxKeys(entries) {
  try { return (entries && typeof entries === "object") ? Object.keys(entries) : []; }
  catch { return []; }
}

/**
 * §23.21 decision 5 (check()/add() race fix) — a JSON-stable snapshot of the
 * ONE tools-map entry a given action would match, or a sentinel for "not
 * applicable": `undefined` for a `bash` action (`add()` only ever touches
 * `rwx.tools`, never `rwx.bash`, so a bash action's match can never have
 * changed — structurally exempt) or when `rwxCfg` isn't usable; `null` for
 * an action type absent from the tools map ("unlisted"). Module-level (not
 * a `check()`-local closure) so it can be called from BOTH `check()` (the
 * default, top-of-iteration baseline) and `_stepEval` (the precise,
 * same-tick overwrite taken exactly when step 5 reads the map) — see
 * `check()`'s race-snapshot comment for why both call sites exist.
 * @param {*} rwxCfg `cfg.rwx`
 * @param {object} action the action being evaluated
 * @returns {string|null|undefined}
 */
function rwxToolsEntrySnapshot(rwxCfg, action) {
  if (action?.type === "bash") return undefined;
  if (!isPlainObject(rwxCfg)) return null;
  const toolsMap = isPlainObject(rwxCfg.tools) ? rwxCfg.tools : {};
  // Same row `rwxCheck` itself reads: action.tool ?? action.type (loose —
  // never throws, an unusable `tool` falls back to `type`; a genuinely bad
  // `tool` value denies via `rwxCheck`'s own check, not this snapshot, which
  // exists purely to detect a concurrent `add()` racing an ALLOW).
  const identity = looseIdentity(action);
  if (!Object.prototype.hasOwnProperty.call(toolsMap, identity)) return null; // "absent"
  // A JSON-stable string is enough to compare "did THIS key's raw value
  // change at all" — the exact shape doesn't matter, only equality.
  try { return JSON.stringify(toolsMap[identity]); }
  catch { return "[unserializable]"; }
}

/**
 * The single chokepoint every agent action passes through. Construct once per
 * run, `await gate.init()`, then call {@link Gate#check} / {@link Gate#record}
 * (or {@link Gate#run}) for each action. Runs PRE-EVAL halt checks then the
 * 6-step eval order, resolves ask/halt events via `humanChannel`, and returns
 * terminal allow/deny decisions. See README.md and bareguard.context.md for
 * wiring recipes.
 */

/**
 * Config keys that MUST be arrays when present. A non-array in any of them was
 * never validated, and produced four different silent wrongs: a replaced
 * safe-default deny floor (fail OPEN), a string iterated per-character so one
 * entry matched everything (deny ALL), a throw out of the gate mid-action, or a
 * runtime deny. Validate once, loudly, where the operator can see it — matching
 * `budget`, which already throws on an invalid resource cap or softRatio.
 * @type {ReadonlyArray<[string, string]>}
 */
// `fs.deny`/`fs.readScope`/`fs.writeScope` are validated separately, by
// `resolveFsConfig` (fs-config.js) — a richer, path-specific validator
// (tilde expansion, absolute-only, per-index messages) called from the
// constructor right below this table, not folded into the generic
// section/array-shape + element-type checks here.
const ARRAY_SHAPED_CONFIG = Object.freeze([
  ["tools", "allowlist"], ["tools", "denylist"],
  ["content", "denyPatterns"], ["content", "askPatterns"],
  ["net", "allowDomains"],
  ["bash", "allow"], ["bash", "denyPatterns"],
  ["bash", "extraDestructive"], ["bash", "extraSuperDestructive"],
  ["secrets", "keys"], ["secrets", "patterns"], ["secrets", "envVars"],
  ["axisB", "reversible"],
]);

/**
 * Throw if any array-shaped config key is present but not an array.
 * `undefined`/`null` mean "not configured" and are left alone; `[]` is a legal
 * array (an empty scope, or the documented pure-allow opt-out).
 * @param {object} config gate config
 * @returns {void}
 */
function assertArrayShapedConfig(config) {
  // `tools.denyArgPatterns` is the one config surface that is a MAP of arrays
  // rather than an array, so the flat [section, key] model above cannot express
  // it. Its per-tool values are as array-shaped as any key in that list, and the
  // natural authoring slip — one pattern, forgotten wrapper — threw
  // `patterns is not iterable` out of check() mid-action.
  const dap = config?.tools?.denyArgPatterns;
  if (dap !== undefined && dap !== null) {
    if (!isPlainObject(dap)) {
      throw new Error(
        `invalid bareguard config: tools.denyArgPatterns must be an object mapping tool name to an array of patterns, got ${Array.isArray(dap) ? "array" : typeof dap === "object" ? dap.constructor?.name ?? "object" : typeof dap}`,
      );
    }
    for (const [tool, patterns] of Object.entries(dap)) {
      if (patterns === undefined || patterns === null) continue;
      if (!Array.isArray(patterns)) {
        // The key is interpolated into the message, so bound it. A config key
        // can be built programmatically from an upstream tool registry, and a
        // thrown Error is NOT routed through the audit redactor — an unbounded
        // key would carry arbitrary caller data into whatever logs construction
        // failures. Measured unbounded: a 2,000,000-char key produced a
        // 2,000,077-char message.
        throw new Error(
          `invalid bareguard config: tools.denyArgPatterns.${clipKey(tool)} must be an array, got ${typeof patterns}`,
        );
      }
      // Each per-tool list is RegExp-shaped, same element-type class as
      // `content.denyPatterns`/`bash.denyPatterns` below — not expressible in
      // the flat [section, key] table (this key is nested under a caller-named
      // tool), so checked inline here instead.
      const badIdx = findInvalidIndex(patterns, "regexp");
      if (badIdx !== -1) {
        throw new Error(
          `invalid bareguard config: tools.denyArgPatterns.${clipKey(tool)}[${badIdx}] must be a RegExp, got ${typeof patterns[badIdx]}`,
        );
      }
    }
  }

  // `flags` is the second MAP-shaped config surface (§8.2, litectx's gate for
  // poisoned memory writes) and — unlike `denyArgPatterns` — had NO
  // construction-time check at all before this: `new Gate({ flags: "oops" })`
  // constructed silently and then every `flags.*` rule silently no-opped
  // forever (see `flagsCheck`'s runtime guard for the full story). Two levels
  // to validate, same as `denyArgPatterns`: the top-level map itself, and each
  // field's nested value→outcome map (`{ provenance: "deny" }` is a natural
  // authoring slip for `{ provenance: { web: "deny" } }` and is just as silent
  // a no-op as the top-level case).
  const flagsCfg = config?.flags;
  if (flagsCfg !== undefined && flagsCfg !== null) {
    if (!isPlainObject(flagsCfg)) {
      throw new Error(
        `invalid bareguard config: flags must be an object mapping field name to a value->outcome map, got ${Array.isArray(flagsCfg) ? "array" : typeof flagsCfg === "object" ? flagsCfg.constructor?.name ?? "object" : typeof flagsCfg}`,
      );
    }
    for (const [field, valueMap] of Object.entries(flagsCfg)) {
      if (valueMap === undefined || valueMap === null) continue;
      if (!isPlainObject(valueMap)) {
        // Key bounded before interpolation — same reasoning as `denyArgPatterns.${clipKey(tool)}` above.
        throw new Error(
          `invalid bareguard config: flags.${clipKey(field)} must be an object mapping value to "deny"|"ask", got ${Array.isArray(valueMap) ? "array" : typeof valueMap === "object" ? valueMap.constructor?.name ?? "object" : typeof valueMap}`,
        );
      }
    }
  }

  for (const [section, key] of ARRAY_SHAPED_CONFIG) {
    const s = config?.[section];
    if (s === undefined || s === null) continue;
    // A section that is present but not a plain object (a string, a number, an
    // array, or an exotic object like `Map`/`Set`/`Date`) used to be treated
    // the same as "not configured" — `continue`d past silently. First found
    // with a string (`typeof s !== "object"` is also true for the legitimate
    // "absent" case): `new Gate({ tools: "search", fs: "/etc" })` constructed
    // with no error and then evaluated every action as `rule:"default",
    // outcome:"allow"`. Then found AGAIN with a `Map` after the string fix
    // shipped (`typeof` a Map is `"object"` and it is not an `Array`, so the
    // old `typeof s !== "object" || Array.isArray(s)` check let it straight
    // through): `s[key]` on a string OR a Map both read as a named property
    // lookup that is always `undefined` (a Map's entries are not its own
    // properties), so the leaf-level check below never sees either shape at
    // all — full fail-OPEN for a config typo either way. `isPlainObject`
    // closes the whole family in one check instead of enumerating bad types
    // one at a time. Same shape check `tools.denyArgPatterns`/`flags` use above.
    if (!isPlainObject(s)) {
      throw new Error(
        `invalid bareguard config: ${section} must be a plain object, got ${Array.isArray(s) ? "array" : typeof s === "object" ? s.constructor?.name ?? "object" : typeof s}`,
      );
    }
    const v = s[key];
    if (v === undefined || v === null) continue;
    if (!Array.isArray(v)) {
      throw new Error(
        `invalid bareguard config: ${section}.${key} must be an array, got ${typeof v}`,
      );
    }
    // ELEMENT-type check (item 6): the array-shape check above only asks "is
    // this an array at all" — it says nothing about what's INSIDE it. A bad
    // element (a number in `tools.allowlist`, a string in
    // `content.denyPatterns`) used to reach the matching code untouched and
    // throw mid-`check()` (killing the gate for every later action) or, for
    // `secrets.*`, get silently swallowed by `redact()`'s never-throw guard —
    // see CONTRACT.md §A and `config-validate.js`. Throwing here, loud and
    // early, closes the whole class in one place instead of one primitive at
    // a time.
    assertArrayElementTypes(section, key, v);
    // `bash.allow`-only tightening (0.19.1): a blank/whitespace-only entry is
    // uniquely dangerous for this ONE key (`cmd.startsWith("")` matches every
    // command) — see `findBlankStringIndex`'s doc comment for why this isn't
    // folded into the shared element-type table and doesn't apply to any
    // other array-shaped key.
    if ((section === "bash" && key === "allow") || (section === "net" && key === "allowDomains")) {
      if (v.includes("*") && v.length !== 1) {
        throw new Error(
          `invalid bareguard config: ${section}.${key} "*" must be the only entry (it opens the area on purpose), got ${JSON.stringify(v)}`,
        );
      }
    }
    if (section === "bash" && key === "allow") {
      const blankIdx = findBlankStringIndex(v);
      if (blankIdx !== -1) {
        throw new Error(
          `invalid bareguard config: bash.allow[${blankIdx}] must be a non-empty, non-whitespace command prefix, got ${JSON.stringify(v[blankIdx])}`,
        );
      }
    }
  }
}

// Ruling #86: the three "area not said" asks. Frozen rule names (SemVer surface).
const UNSET_RULES = Object.freeze(["tools.allowlist.unset", "bash.allow.unset", "net.allowDomains.unset"]);
/** @param {{outcome?:string,rule?:string}|null|undefined} d @returns {boolean} */
function isUnsetAsk(d) {
  return !!d && d.outcome === "askHuman" && UNSET_RULES.includes(/** @type {string} */ (d.rule));
}

export class Gate {
  /**
   * @param {import("./types.js").GateConfig & { _clock?: () => number }} [config]
   *   Gate configuration. `_clock` is a millisecond clock override for tests.
   * @signature new Gate(config?: GateConfig)
   * @when Start here — this IS the chokepoint. Construct one per agent run, `await init()`, then `check()` every action before it runs and `record()` what it cost. Every other export in this package is a piece of this or a helper around it.
   * @category gate
   * @fails Throws at CONSTRUCTION on malformed config — a section that is not a plain object, or an array-shaped key (`tools.allowlist`, `bash.denyPatterns`, …) that is not an array. A config typo fails CLOSED rather than silently gating nothing. After construction a policy stop is a returned `outcome`, never a throw; `check()` resolves to a terminal allow/deny and never returns `askHuman` (it resolves that internally through `humanChannel`).
   * @example
   * import { Gate } from "bareguard";
   * const gate = new Gate({
   *   tools:  { allowlist: ["bash", "read"] },
   *   bash:   { allow: ["git", "ls"] },
   *   budget: { maxCostUsd: 5.00 },
   *   humanChannel: async (event) => ({ decision: "allow" }),
   * });
   * await gate.init();
   * const action = { type: "bash", args: { command: "git status" } };
   * const decision = await gate.check(action);
   * if (decision.outcome === "allow") await gate.record(action, { costUsd: 0.01 });
   */
  constructor(config = {}) {
    // §23.21 fleet-brand (see GATE_BRAND above): non-enumerable so it is
    // invisible to for...in/Object.keys/JSON.stringify — purely an internal
    // marker `addToGates` (and any future cross-copy helper) can check for.
    Object.defineProperty(this, GATE_BRAND, {
      value: true, enumerable: false, configurable: false, writable: false,
    });
    assertArrayShapedConfig(config);
    // fs.deny/readScope/writeScope: one validator (fs-config.js), the same
    // one fsCheck() calls at eval time — throws loudly at construct on any
    // bad entry (non-string, "~user" form, relative path, …) instead of
    // waiting for the first action to surface it as a runtime deny.
    if (config.fs !== undefined && config.fs !== null) assertFsScopeRoots(config.fs);
    assertRwxConfig(config); // §23.2: rwx is a second mode, mutually exclusive with tools.allowlist/bash.allow
    // §23.21: the gate copies `rwx` at construct time, deep and decoupled —
    // every other section is still held by reference (unchanged), but rwx
    // alone gets this treatment because `gate.add()` needs a private map it
    // owns to mutate, and because a caller mutating their own `rwx.tools`
    // object post-construct must no longer be able to flip a running gate's
    // decisions (the hole §23.21 exists to close). `config` itself is never
    // mutated by `add()` — only this private copy is.
    this.cfg = config.rwx != null ? { ...config, rwx: deepCopyRwx(config.rwx) } : config;
    // rubric (Module 2): `config.rubric = { spec, sha256, advanceOn }`. Verified HERE,
    // loudly: a bad shape, an unsigned/tampered spec or a sha mismatch throws. The
    // verified rubric is held privately (`_rb`); `cfg.rubric` is only re-read at
    // check() time to catch a post-construct swap (`rubric.invalid`). maxReds and
    // onExhausted come ONLY from the signed spec - one source - so a top-level key
    // of either name is refused rather than silently ignored.
    this._rb = null;
    for (const k of ["maxReds", "onExhausted"]) {
      if (config[k] !== undefined) {
        throw new Error(`invalid bareguard config: ${k} is not a gate key; it is part of the SIGNED rubric spec (rubric.spec.${k})`);
      }
    }
    if (config.rubric !== undefined && config.rubric !== null) {
      const rc = readRubricConfig(config.rubric);
      if (!rc.ok) throw new Error(`invalid bareguard config: ${rc.why}`);
      const verified = createRubric(config.rubric.spec, { sha256: config.rubric.sha256 });
      this._rb = newRubricState(verified, config.rubric.sha256);
    }
    this.runId = config.runId ?? randomUUID();
    this.parentRunId = config.parentRunId ?? process.env.BAREGUARD_PARENT_RUN_ID ?? null;
    this.spawnDepth = config.spawnDepth ?? +(process.env.BAREGUARD_SPAWN_DEPTH ?? 0);
    this.rootRunId = config.rootRunId ?? process.env.BAREGUARD_ROOT_RUN_ID ?? this.parentRunId ?? this.runId;

    // audit.path: null is an explicit opt-in to fileless in-memory mode
    // (B4, v0.4). Use `audit.path === undefined`-style fall-through to env
    // / default; only an explicit `null` triggers fileless.
    const auditPath = (config.audit && "path" in config.audit)
      ? config.audit.path
      : (process.env.BAREGUARD_AUDIT_PATH ?? defaultAuditPath(this.rootRunId));
    this._clock = config._clock ?? (() => Date.now());
    this.audit = new Audit({
      filePath: auditPath, runId: this.runId,
      parentRunId: this.parentRunId, spawnDepth: this.spawnDepth,
      rootRunId: this.rootRunId, clock: this._clock,
      // Auto-redact persisted action/result. The key-aware backstop (BG-1) is
      // DEFAULT-ON, so even a caller that never sets `secrets` won't leak a
      // `_ctx.provider.apiKey` to disk; explicit `secrets` layers on top. Eval
      // still sees the real action (redaction is audit-only). `null` only when
      // the backstop is explicitly disabled with no other secrets config.
      redact: makeRedactor(config.secrets),
    });
    // `gate.audit` is the LIVE `Audit` instance this gate records to — kept
    // as a plain, pre-existing public property (unchanged, not renamed) for
    // backward compatibility, but it is internal plumbing, NOT the
    // documented replay path: `Audit` carries a public `emit()`, so any
    // caller holding a `Gate` reference could always write a line straight
    // onto `gate.audit` that never went through `check()`/`add()`'s own
    // validation — `gate.audit.readAll()` would then hand that forged line
    // back indistinguishably from a real one. The documented, read-only path
    // for a caller that needs to read its own audit log back programmatically
    // — e.g. the §23.21 replay contract ("every allow line traces to the
    // tools map at that log position") — is {@link Gate#readAudit}, which
    // returns a DECOUPLED copy and offers no write method of its own. This
    // does not make `gate.audit` any less reachable than before, and does
    // not stop code that already holds a `Gate` reference from writing to it
    // directly (the same trust boundary `add()` itself sits behind — the
    // audit log records what the GATE did; code with gate access is
    // trusted); `readAudit()` simply hands out no write path. See
    // README.md's rwx section and bareguard.context.md for the full contract.
    const sharedFile = config.budget?.sharedFile ?? process.env.BAREGUARD_BUDGET_FILE ?? null;
    this.budget = new Budget({ ...config.budget, sharedFile });
    this.limits = new Limits({ ...config.limits, startingDepth: this.spawnDepth });

    this.humanChannel = config.humanChannel ?? null;
    this.humanChannelTimeoutMs = config.humanChannelTimeoutMs ?? null;
    this.terminated = false;
    this._initialized = false;
    // Memoized in-flight init() promise: two concurrent first callers (e.g.
    // two `check()`s racing on the `!this._initialized` guard) must share
    // ONE init run, not each kick off their own audit.init()/budget.init()
    // (the latter's cold-start rebuild reads the whole audit log and writes
    // the shared budget file — two concurrent runs are a lost-update race,
    // not a safe no-op). Cleared on failure so the next call retries fresh;
    // every waiter on a failed init sees the SAME rejection.
    this._initPromise = null;
    // Axis B (§6.6/§8.2): buffered return-time-judge facts awaiting a human ask
    // to ride / an agent-feedback drain. Empty unless the caller calls annotate().
    this._annotations = [];
    // Cumulative evictions from the bounded buffer (see annotate); never reset by a drain.
    this._annotationsDropped = 0;
    // §23.21 decision 5: bumped once per successfully-landed `add()` batch.
    // `check()` snapshots this before awaiting a human decision and, if it
    // changed by the time a human "allow" is about to be returned, re-checks
    // rwx fresh (the check()/add() race fix) — gated on this counter so the
    // common case (no concurrent add()) costs nothing and an ordinary
    // `askOn:"loose"` ask-then-allow stays byte-identical.
    this._addGeneration = 0;
    // §23.21 "check and audit in the same logical order" — ONE ordering
    // lock, shared by `add()` (its whole `_addOnce`: validate → audit →
    // mutate) and by `check()`'s final commit (`_commitDecision`: possibly
    // downgrade an allow → write exactly one final audit line). Uncontended
    // acquisition proceeds immediately (a promise chain whose head is
    // already resolved); contended acquisition waits its turn, in call
    // order. A throw from the locked function never wedges it — see
    // `_withLock`'s own `finally`. This is what makes the audit log's line
    // order the TRUE order: whichever of a `check()`'s final commit or an
    // `add()`'s mutation acquires the lock first is unambiguously "first,"
    // and the other sees its effects (or doesn't) consistently with that.
    this._gateLock = Promise.resolve();
  }

  /**
   * §23.21 "check and audit in the same logical order" — run `fn` with
   * exclusive access to the gate's ordering lock. Every caller links onto
   * the previous caller's queue token and awaits it before running its own
   * `fn`; the token this call hands to the NEXT caller always resolves —
   * never rejects — regardless of whether `fn` threw, so one failing call
   * can never wedge the lock for whatever comes after it. Shared by `add()`
   * (`_addOnce` runs inside it) and `check()`'s final commit
   * (`_commitDecision` runs inside it) — nothing else acquires it.
   * @template T
   * @param {() => (T|Promise<T>)} fn
   * @returns {Promise<T>}
   */
  async _withLock(fn) {
    const previous = this._gateLock;
    let releaseNext = (_value) => {}; // always overwritten synchronously below; the no-op default is only to satisfy TS's definite-assignment check
    this._gateLock = new Promise((resolve) => { releaseNext = resolve; });
    await previous;
    try {
      return await fn();
    } finally {
      releaseNext();
    }
  }

  /**
   * Initialize audit and budget subsystems (idempotent; auto-called by check/allows/record/etc.).
   * Concurrent first callers share a single in-flight init (memoized on
   * `_initPromise`) rather than each independently running audit.init()/
   * budget.init() — the latter's cold-start rebuild reads the whole audit
   * log and writes the shared budget file, so two concurrent runs race on
   * that write instead of being a safe no-op. A failed init clears the
   * memo so the next call retries; every waiter on that failed init sees
   * the same rejection.
   * @returns {Promise<void>}
   */
  async init() {
    if (this._initialized) return;
    if (this._initPromise) return this._initPromise;
    this._initPromise = (async () => {
      await this.audit.init();
      await this.budget.init({
        rebuildFromAudit: async () => {
          const rebuilt = await this._rebuildBudgetFromAudit();
          this.limits.turns = rebuilt.turns;
          this.limits.toolRounds = rebuilt.toolRounds;
          return rebuilt;
        },
      });
      if (this._rb) rebuildRubricState(this._rb, await this.audit.readAll(), this.runId);
      this._initialized = true;
    })().catch((err) => {
      this._initPromise = null;
      throw err;
    });
    return this._initPromise;
  }

  async _rebuildBudgetFromAudit() {
    const lines = await this.audit.readAll();
    let spentUsd = 0, spentTokens = 0, capUsd = null, capTokens = null, turns = 0, toolRounds = 0;
    for (const l of lines) {
      if (l.phase === "record" && l.result) {
        // Reconstruct spend through the SAME sanitizer live accrual uses, so the
        // rebuild can't diverge: it clamps negatives (else the cap under-counts after
        // a restart) and honors pricing/non-finite (else it over-counts an unpriced
        // round). One source of truth — sanitizeSpend.
        const { dUsd, dTok } = sanitizeSpend(l.result);
        spentUsd    += dUsd;
        spentTokens += dTok;
        turns++;
        if (l.action && l.action.type !== "llm") toolRounds++;
      }
      if (l.phase === "topup") {
        if (l.dimension === "costUsd") capUsd    = l.newCap;
        if (l.dimension === "tokens")  capTokens = l.newCap;
      }
    }
    return { spentUsd, spentTokens, capUsd, capTokens, turns, toolRounds };
  }

  // PRE-EVAL: cross-cutting halt checks (budget exhaustion, maxTurns, terminated).
  _haltCheck() {
    if (this.terminated) {
      return {
        outcome: "askHuman", severity: "halt",
        rule: "gate.terminated", reason: "gate has been terminated",
      };
    }
    return this.budget.check() ?? this.limits.preCheck() ?? null;
  }

  // STEP 1-6 (PRD v0.5 §3). First terminal wins.
  /**
   * @param {object} action
   * @param {{gen:number, entry:(string|null|undefined)}} [raceSnapshot]
   *   §23.21 decision 5 out-parameter, mutated in place. `check()` seeds it
   *   with a default (the top-of-iteration generation + entry, used as-is
   *   when step 5 below never runs — an earlier step already denied/asked).
   *   If step 5 DOES run, it overwrites both fields with a read taken in the
   *   exact same synchronous tick as `rwxCheck` itself — more precise than
   *   the default, because steps 3/3b (`deferRateCheck`/`spawnRateCheck`)
   *   can await real I/O before step 5 is ever reached, during which a
   *   concurrent `add()` could otherwise land unnoticed. A plain per-call
   *   object, not shared instance state — `check()` calls can run
   *   concurrently for different actions.
   */
  async _stepEval(action, raceSnapshot) {
    const t = this.cfg.tools;
    const c = this.cfg.content;

    // 1. tools.denylist → deny
    const d1 = toolsDenylistCheck(action, t);
    if (d1) return d1;

    // 2. content.denyPatterns → deny
    const d2 = contentDenyCheck(action, c);
    if (d2) return d2;

    // 2b. flags deny → deny (structured field-value gate). Co-located with
    // step 2 so a flagged action (e.g. injectionRisk:"high") is denied BEFORE
    // the allowlist — blocked even if its `type` is allowlisted. Floor supremacy.
    const d2f = flagsDenyCheck(action, this.cfg.flags);
    if (d2f) return d2f;

    // 3. per-action-type deny primitives → deny. An UNSET-area ask (ruling #86:
    // bash.allow / net.allowDomains) is held, not returned: a later deny wins.
    const rwxMode = this.cfg.rwx != null;
    let d3 = null;
    /** @type {any[]} */ const pending = [];
    for (const run of [
      () => bashCheck(action, this.cfg.bash, { rwx: rwxMode }),
      () => fsCheck(action, this.cfg.fs),
      () => netCheck(action, this.cfg.net),
      () => this.limits.spawnCheck(action),
      () => toolsDenyArgsCheck(action, t),
    ]) {
      const r = run();
      if (!r) continue;
      if (isUnsetAsk(r)) { pending.push(r); continue; }
      d3 = r;
      break;
    }
    if (!d3 && action.type === "defer") {
      d3 = await deferRateCheck(action, this.cfg.defer, this._rateCtx());
    }
    if (!d3 && action.type === "spawn") {
      d3 = await spawnRateCheck(action, this.cfg.spawn, this._rateCtx());
    }
    if (d3) return d3;

    // An unset area (or an unset tools.allowlist) raises its ask BEFORE the
    // step-4 asks, and that ONE ask names every unset area plus every other ask
    // that applies to this action (classify tier, content/flags ask, an rwx ask),
    // so a single human "allow" can never skip a question it was not shown.
    // Step 5 and the step-4 asks are evaluated first: any deny wins.
    if (pending.length || (!rwxMode && (t?.allowlist === undefined || t?.allowlist === null))) {
      const d5 = this._step5(action, raceSnapshot);
      if (d5 && d5.outcome === "deny") return d5;
      const unset = [...pending];
      /** @type {any[]} */ const also = [];
      if (d5 && isUnsetAsk(d5)) unset.push(d5);
      else if (d5 && d5.outcome === "askHuman") also.push(d5);
      for (const d of [
        bashClassifyCheck(action, this.cfg.bash),
        contentAskCheck(action, c),
        flagsAskCheck(action, this.cfg.flags),
      ]) {
        if (!d) continue;
        if (d.outcome === "deny") return d;
        also.push(d);
      }
      if (unset.length === 1 && !also.length) return unset[0];
      const parts = unset.map((u) => `${u.rule}: ${u.reason}`);
      for (const o of also) parts.push(`also asks ${o.rule}: ${o.reason}`);
      /** @type {any} */
      const merged = {
        outcome: "askHuman", severity: "action", rule: unset[0].rule,
        reason: parts.join("; "),
        unset: unset.map((u) => u.rule),
      };
      // carry the danger tier / rwx letters of a coinciding ask the same way those asks carry them
      for (const o of also) {
        if (o.classification) { merged.classification = o.classification; merged.tier = o.tier; }
        if (o.rwxLetters) { merged.rwxLetters = o.rwxLetters; if (o.rwxLetter) merged.rwxLetter = o.rwxLetter; if (o.rwxMarker) merged.rwxMarker = o.rwxMarker; }
      }
      if (also.length) merged.also = also.map((o) => o.rule);
      return merged;
    }

    // 4. bash.classify → tiered askHuman. Runs BEFORE content.askPatterns so a
    // bash command carries its severity tier (classification + tier) on the
    // event; a generic content ask would lose that detail. (harness §7.1.)
    const d4b = bashClassifyCheck(action, this.cfg.bash);
    if (d4b) return d4b;

    // 4. content.askPatterns → askHuman
    const d4 = contentAskCheck(action, c);
    if (d4) return d4;

    // 4b. flags ask → askHuman (structured field-value gate). Co-located with
    // step 4 so a flagged action (e.g. provenance:"web") escalates to the human
    // BEFORE the allowlist — fires even if its `type` is allowlisted.
    const d4f = flagsAskCheck(action, this.cfg.flags);
    if (d4f) return d4f;

    // 5. rwx mode (§23.5) OR tools.allowlist enforcement — mutually exclusive
    // (construct-time throw enforces exactly one), same eval-order slot.
    const d5 = this._step5(action, raceSnapshot);
    if (d5) return d5;

    // 6. default → allow
    return { outcome: "allow", severity: "action", rule: "default", reason: null };
  }

  // Step 5 body: rwx mode OR tools.allowlist. Returns a decision or null.
  _step5(action, raceSnapshot) {
    if (this.cfg.rwx != null) {
      // §23.21 decision 5: overwrite the race snapshot HERE, synchronously,
      // in the exact same tick `rwxCheck` reads the map — no await between
      // this line and the read. This is what the ask decision below is
      // actually computed from; a snapshot taken any earlier or later could
      // disagree with what `rwxCheck` itself just saw.
      if (raceSnapshot) {
        raceSnapshot.gen = this._addGeneration;
        raceSnapshot.entry = rwxToolsEntrySnapshot(this.cfg.rwx, action);
      }
      return rwxCheck(action, this.cfg.rwx);
    }
    return toolsAllowlistCheck(action, this.cfg.tools, { rwx: false });
  }

  _rateCtx() {
    return {
      auditPath: this.audit.filePath,
      entries: this.audit.fileless ? this.audit.entries : null,
      now: this._clock(),
    };
  }

  /**
   * Redact configured secrets from an action using this gate's secrets config.
   * @template T
   * @param {T} action value to redact
   * @returns {T} redacted copy (or the original if nothing changed)
   */
  redact(action) {
    return redact(action, this.cfg.secrets);
  }

  // Pure query: would this action be allowed? Used for catalog pre-filter.
  // No audit, no budget delta, no humanChannel call. (PRD v0.5 §11.)
  // Accepts either a full action object or a tool-name string (shorthand for { type: name }).
  /**
   * Pure query: would this action be allowed? No audit, budget delta, or humanChannel call.
   * @param {import("./types.js").Action|string} actionOrName a full action
   *   object, or a tool-name string (shorthand for `{ type: name }`)
   * @returns {Promise<boolean>} true unless a deny decision (or halt) applies. An ask is treated as allowed (released behaviour) EXCEPT the three unset-area asks (`tools.allowlist.unset`, `bash.allow.unset`, `net.allowDomains.unset`), for which it is `false`: nobody said that area is open, so `filterTools` hides the tool and a directory-grep `canRead` prunes the file
   */
  async allows(actionOrName) {
    // One code path with explain() (a private helper, so neither depends on the other's public property): the two cannot drift. An ask counts as
    // allowed (released behaviour) EXCEPT the three unset-area asks (ruling #86).
    return (await this._explainDecision(actionOrName)).allowed;
  }

  /**
   * Pure query that says WHY: the same decision `allows()` reads, with the deciding rule. No audit line, budget delta, `humanChannel` call or ordering lock. `allowed` is always what `allows()` returns for the same action and state (`allows()` and this method share one private decision path, so they cannot drift; replacing `gate.explain` does not change `allows()`).
   * @param {import("./types.js").Action|string} actionOrName a full action
   *   object, or a tool-name string (shorthand for `{ type: name }`), as for `allows()`
   * @returns {Promise<{allowed:boolean, outcome:"allow"|"deny"|"askHuman", rule:(string|null), severity?:string, unset?:string[], also?:string[]}>}
   *   a fresh plain (unfrozen) object. `rule` is null on a plain allow. `unset` is present only for an unset-area ask (`tools.allowlist.unset`, `bash.allow.unset`, `net.allowDomains.unset`) and is then always a non-empty array; `also` only together with it. There is no `reason`, on purpose: it can echo action content. A halt or terminate is `outcome: "askHuman"`, `severity: "halt"`, `allowed: false`.
   * @name Gate#explain
   * @when Reach for this when `gate.allows()` came back `false` and you want to tell the user WHY (for example to name the unset `tools.allowlist` key behind an empty tool menu or an empty directory grep). Pure like `allows()`: safe per file in a grep walk. It is not an authorization gate; call `gate.check()` before executing.
   * @category gate
   * @signature gate.explain(actionOrName) => Promise<{allowed, outcome, rule, severity?, unset?, also?}>
   * @fails Throws exactly when `allows()` would (same path). Initializes the gate on first use, like `allows()`.
   * @example
   * import { Gate } from "bareguard";
   * const gate = new Gate({ audit: { path: null } });
   * const why = await gate.explain("search");
   * why.allowed;   // false: tools.allowlist is unset
   * why.unset;     // ["tools.allowlist.unset"]
   */
  async explain(actionOrName) {
    return this._explainDecision(actionOrName);
  }

  // Shared by allows() and explain(): the one decision path (ruling #88).
  async _explainDecision(actionOrName) {
    if (!this._initialized) await this.init();
    const action = safeAction(typeof actionOrName === "string" ? { type: actionOrName } : actionOrName);
    const halt = this._haltCheck();
    const decision = halt ?? await this._stepEval(action);
    const unsetAsk = isUnsetAsk(decision);
    /** @type {any} */
    const out = {
      allowed: !halt && decision.outcome !== "deny" && !unsetAsk,
      outcome: decision.outcome,
      rule: decision.outcome === "allow" ? null : (decision.rule ?? null),
    };
    if (decision.severity !== undefined) out.severity = decision.severity;
    if (unsetAsk) {
      out.unset = Array.isArray(decision.unset) ? [...decision.unset] : [decision.rule];
      if (Array.isArray(decision.also)) out.also = [...decision.also];
    }
    return out;
  }

  // Main eval entry. Returns terminal { outcome, severity, rule, reason } —
  // never askHuman; bareguard resolves that internally via humanChannel.
  /**
   * Main eval entry: evaluate the action, audit, and resolve any ask/halt via humanChannel.
   * @param {import("./types.js").Action} action action to evaluate
   * @returns {Promise<import("./types.js").Decision>} terminal decision (never askHuman)
   */
  /**
   * §23.21 "check and audit in the same logical order" — the ONE place
   * every final decision from `check()` is committed. Runs entirely inside
   * the gate's ordering lock (`_withLock`, shared with `add()`), so no
   * `add()` can land between the freshness compare below and the single
   * audit line this writes — the audit log's line order IS the true order:
   * a final ALLOW line is always valid against the tools map as of its
   * position in the log.
   *
   * If `decision.outcome` is `"allow"`, rwx is active, and `raceSnapshot`
   * is given, first compares the matched tools-map entry against it (taken
   * at the step-5 read, or the conservative top-of-iteration default when
   * step 5 never ran this iteration — see `_stepEval`/`check()`).
   * Unchanged (fast path: `raceSnapshot.gen === this._addGeneration`, one
   * integer compare) → the allow stands as given. Changed → a fresh
   * `rwxCheck`; a non-allow result DOWNGRADES `decision` to a NEW
   * `rwx.tightened` deny object — `decision` itself is never mutated.
   * Exactly ONE audit line is written for this `aid`, reflecting whichever
   * decision is final — never the original AND then a correction; the
   * compare happens BEFORE any line is written, not after. A terminal
   * DENY, or an allow with no `raceSnapshot` (rwx not active, or the
   * matched entry is exempt — e.g. a bash-map match, since `add()` never
   * touches `rwx.bash`), skips the compare and commits as given.
   * @param {import("./types.js").Decision} decision the candidate final
   *   decision (already carries `aid`)
   * @param {object} [opts]
   * @param {object} [opts.action] the gated action (`null` for a line that
   *   names no specific action, matching each call site's own convention)
   * @param {{gen:number, entry:*}|null} [opts.raceSnapshot] required to
   *   consider a downgrade; omitted → never downgrades
   * @param {object} [opts.lineFields] extra fields for the audit line
   *   (e.g. `rwxLetters`/`rwxLetter`/`rwxMarker`), applied only when the
   *   decision commits AS GIVEN — a downgrade's line carries its own
   *   reason, not the original's extra fields
   * @param {string} [opts.phase] audit phase name (default `"gate"`; some
   *   call sites use `"approval"`, matching their pre-existing convention)
   * @returns {Promise<import("./types.js").Decision>}
   */
  async _commitDecision(decision, opts = {}) {
    const { action = null, raceSnapshot = null, lineFields = {}, phase = "gate" } = opts;
    return this._withLock(async () => {
      let final = decision;
      if (
        final.outcome === "allow" &&
        raceSnapshot != null &&
        this.cfg.rwx != null &&
        raceSnapshot.entry !== undefined &&
        raceSnapshot.gen !== this._addGeneration
      ) {
        const entryNow = rwxToolsEntrySnapshot(this.cfg.rwx, action);
        if (entryNow !== raceSnapshot.entry) {
          const fresh = rwxCheck(action, this.cfg.rwx);
          if (fresh.outcome !== "allow") {
            const reason = `rwx entry for "${clipKey(action?.type)}" was tightened by a concurrent gate.add() since it was read — re-evaluated as ${fresh.outcome} (${fresh.rule}${fresh.reason ? ": " + fresh.reason : ""})`;
            final = { outcome: "deny", severity: "action", rule: "rwx.tightened", reason, aid: decision.aid };
          }
        }
      }
      // rubric (Law 9, deny-only): the FINAL authority on an advance, evaluated inside
      // the same lock the mint (`checkStep`) takes, so the audit order is the decision
      // order. It can only turn an allow into a deny, never the reverse.
      if (final.outcome === "allow" && this._rb && action != null) {
        const r = this._rubricEval(action);
        if (r) final = { outcome: "deny", severity: "action", rule: r.rule, reason: r.reason, aid: decision.aid };
      }
      const isDowngraded = final !== decision;
      await this.audit.emit({
        aid: decision.aid, phase, action,
        decision: final.outcome, severity: final.severity,
        rule: final.rule, reason: final.reason,
        ...(isDowngraded ? {} : lineFields),
      });
      return final;
    });
  }

  async check(action) {
    if (!this._initialized) await this.init();
    action = safeAction(action); // own-props only — no inherited field can flip a decision

    // OQ4: one correlation id per eval. Stamped on every audit line this call
    // emits and returned on the decision, so a later record() (or the compose
    // seam) can join request → outcome even when two actions are identical.
    const aid = randomUUID().slice(0, 8);
    const emit = (fields) => this.audit.emit({ aid, ...fields });

    // §23.21 "check and audit in the same logical order" — the settled
    // design, after two earlier attempts each closed one race and opened
    // another (both superseded; PRD §23.21 keeps that history, not repeated
    // here). rwx step 5 reads the matched tools-map entry and the decision
    // is COMPUTED from that read; `check()` may then run for an unbounded
    // time (rate-check I/O, its own audit writes, a human wait) before it's
    // ready to COMMIT. A concurrent `add()` landing at ANY point in that
    // window must not let a stale allow ride through, and must not produce
    // more than one final audit line for this `aid`.
    //
    // `_commitDecision` (own doc below) is the ONE place that
    // compares-and-possibly-downgrades an allow AND writes the single final
    // audit line, atomically, inside the gate's ordering lock shared with
    // `add()` — so the compare can never be interleaved with a concurrent
    // `add()`'s own mutation. This makes the audit log's line order the
    // TRUE order: a final allow line is always valid against the tools map
    // as of its position in the log.
    //
    // `raceSnapshot` (fresh per loop iteration — never shared instance
    // state, since `check()` calls run concurrently) is seeded below with
    // the state at the very top of the iteration, before `_stepEval` runs.
    // `_stepEval`'s step 5 (if it runs this iteration) OVERWRITES both
    // fields with a same-tick read — more precise than the default,
    // because an earlier step (`deferRateCheck`/`spawnRateCheck`) can await
    // real I/O first. When step 5 does NOT run (an earlier step already
    // decided, e.g. `flags`/`content`), the top-of-iteration default is
    // what `_commitDecision` compares against.
    let iterations = 0;
    let forced = null; // a rubric ask raised AFTER a floor ask was approved (see the allow branch)
    while (true) {
      const raceSnapshot = {
        gen: this._addGeneration,
        entry: this.cfg.rwx != null ? rwxToolsEntrySnapshot(this.cfg.rwx, action) : undefined,
      };
      // PRE-EVAL: halt, else the 6-step eval. `_stepEval` always returns a
      // terminal decision, so `??` makes `decision` provably non-null.
      let decision;
      if (forced) {
        decision = forced;
        forced = null;
      } else {
        decision = this._haltCheck() ?? await this._stepEval(action, raceSnapshot);
        // rubric (Law 9: the floor is the ceiling). Axis A has already run and its
        // answer stands: a floor DENY is never revisited, a floor ASK is not replaced.
        // The rubric may only ADD a deny, or (floor allowed) raise its own ask.
        if (this._rb && decision.outcome !== "deny") {
          const r = this._rubricEval(action);
          if (r && (r.outcome === "deny" || decision.outcome === "allow")) decision = r;
        }
      }
      // bash.classify (harness §7.1) may attach a severity tier; read it via a
      // widened view since not every decision shape carries these optionals.
      const cls = /** @type {{classification?: ("destructive"|"super_destructive"), tier?: (2|3)}} */ (decision);
      // rwx (§23.5) may attach the agent's letters/matched letter/matched
      // marker (D103); same widened-view pattern as `cls` above, since not
      // every decision shape carries them.
      const rwxInfo = /** @type {{rwxLetters?: string, rwxLetter?: string, rwxMarker?: ("tight"|"loose"|"settled")}} */ (decision);
      const rwxAuditFields = rwxInfo.rwxLetters
        ? {
            rwxLetters: rwxInfo.rwxLetters,
            ...(rwxInfo.rwxLetter ? { rwxLetter: rwxInfo.rwxLetter } : {}),
            ...(rwxInfo.rwxMarker ? { rwxMarker: rwxInfo.rwxMarker } : {}),
          }
        : {};

      // Terminal allow/deny → commit (single lock-protected compare + one
      // audit line) and return. rwx (§23.5): "the audit line carries the
      // letter." rwxLetters/rwxLetter/rwxMarker are a closed, tiny alphabet
      // ("r"/"w"/"x"/"-", "tight"/"loose"/"settled") derived from OPERATOR
      // config, never caller/reply data — same non-redacted, non-LINE_FIELDS
      // treatment as `rule`/`severity`/classify's `classification`/`tier`.
      // Absent for every decision that isn't an rwx one, so a non-rwx
      // gate's audit line is byte-identical. Applied only when the decision
      // commits AS GIVEN — a downgrade to `rwx.tightened` carries its own
      // reason, not these fields (see `_commitDecision`).
      if (decision.outcome === "allow" || decision.outcome === "deny") {
        // Control flow above guarantees outcome is "allow" | "deny"; the cast
        // pins the internal eval result to the public Decision shape.
        const asDecision = /** @type {import("./types.js").Decision} */ ({ ...decision, aid });
        return this._commitDecision(asDecision, { action, raceSnapshot, lineFields: rwxAuditFields });
      }

      // askHuman path: emit gate audit (OUTSIDE the ordering lock — this is
      // not a final line, and `add()` must never block on a human),
      // dispatch to humanChannel, apply. rwx.askOn:"loose" (D103) and
      // rwx.askUnheld (ruling #70) resolve an rwx match to askHuman too, so this line carries the same rwx
      // fields as the terminal branch above.
      await emit({
        phase: "gate", action,
        decision: "askHuman", severity: decision.severity,
        rule: decision.rule, reason: decision.reason,
        ...(cls.classification
          ? { classification: cls.classification, tier: cls.tier }
          : {}),
        ...rwxAuditFields,
        ...(decision.unset ? { unset: decision.unset, ...(decision.also ? { also: decision.also } : {}) } : {}),
      });

      // Halt: also emit dedicated halt line for operator grep.
      if (decision.severity === "halt") {
        await emit({
          phase: "halt", action: null,
          dimension: this._haltDimension(decision.rule),
          spent: this._haltSpent(decision.rule),
          cap:   this._haltCap(decision.rule),
          rule:  decision.rule, reason: decision.reason,
          awaiting: this.humanChannel ? "human" : "no-channel",
        });
      }

      if (!this.humanChannel) {
        if (!this._warnedNoChannel) {
          this._warnedNoChannel = true;
          process.stderr.write(
            `[bareguard] WARN: humanChannel is not registered; an ` +
            `ask/halt event for rule "${decision.rule}" will deny by default. ` +
            `Wire { humanChannel: async (event) => ({ decision: ... }) } in your Gate config. ` +
            `See https://github.com/hamr0/bareguard#wiring-with-humanchannel\n`
          );
        }
        return this._commitDecision(
          {
            outcome: "deny", severity: "halt", rule: decision.rule,
            reason: `${decision.reason} (no humanChannel registered)`, aid,
          },
          { action },
        );
      }

      // event.action is ALWAYS the action being checked (v0.4). For halt
      // events the cap was already exhausted on entry — this action didn't
      // by itself trip it — but it is the right hook for caller-attached
      // routing context (e.g. action._ctx in multi-tenant adopters).
      /** @type {import("./types.js").HumanEvent} */
      const event = {
        kind: decision.severity === "halt" ? "halt" : "ask",
        action,
        severity: decision.severity,
        rule: decision.rule,
        reason: decision.reason,
        context: await this.haltContext(),
      };

      // bash.classify (harness §7.1): surface the severity tier so the
      // humanChannel maps severity → ceremony. Additive — absent for every
      // event that didn't come from the classifier, so non-bash/non-classify
      // callers see a byte-identical event.
      if (cls.classification) {
        event.classification = cls.classification;
        event.tier = cls.tier;
      }

      // Ruling #86: one ask naming several unset areas (and any coinciding ask).
      if (decision.unset) { event.unset = [...decision.unset]; if (decision.also) event.also = [...decision.also]; }

      // rwx.askOn:"loose" (D103) / rwx.askUnheld (#70): surface the matched letter/marker so
      // humanChannel can show what triggered the ask. Additive — absent for
      // every event that didn't come from rwx.ask, byte-identical otherwise.
      if (rwxInfo.rwxLetters) {
        event.rwxLetters = rwxInfo.rwxLetters;
        if (rwxInfo.rwxLetter) event.rwxLetter = rwxInfo.rwxLetter;
        if (rwxInfo.rwxMarker) event.rwxMarker = rwxInfo.rwxMarker;
      }

      // Axis B (§6.6): a buffered judge fact rides THIS ask if it should surface
      // and the knob doesn't downgrade it to log-only. Reversibility is read from
      // the GATED ACTION's type via the operator's config — never the fact, the
      // agent, or the model (a hallucinated "reversible" must not auto-pass). B
      // only attaches a note to an ask A already raised; it never changed the
      // decision, so this can never block or flip an outcome. Empty buffer ⇒ no
      // `annotations` key ⇒ byte-identical event (additive, opt-in).
      if (this._annotations.length) {
        const axisB = this.cfg.axisB ?? {};
        const knob = axisB.reversibleEscalation === "relaxed" ? "relaxed" : "strict";
        const reversible = Array.isArray(axisB.reversible) && axisB.reversible.includes(action?.type);
        // check() only needs log-vs-not: a surfacing fact attaches unless the knob
        // routed it to log-only. routeAnnotation's richer return (pass / annotate-
        // floor-ask / HITL) is for callers wiring their own Axis-B sink via the
        // exported fn; here every not-`log` surfacing fact rides this ask.
        const surfacing = this._annotations.filter(
          (a) => a.surface && routeAnnotation(a.surface, reversible, knob) !== "log",
        );
        if (surfacing.length) event.annotations = surfacing.map((a) => ({ ...a }));
      }

      // rubric (S3): the requiresHuman ask carries the signed position and the bound sha.
      if (decision.rubric) event.rubric = { ...decision.rubric };

      // Ask the human and audit what they SAID. Returns { human } or { fail: reason } (timeout / throw).
      const obtain = async () => {
        let response;
        try {
          const channelPromise = /** @type {Function} */ (this.humanChannel)(event);
          if (this.humanChannelTimeoutMs != null && this.humanChannelTimeoutMs > 0) {
            const timeoutMs = this.humanChannelTimeoutMs;
            const TIMEOUT = Symbol("humanChannelTimeout");
            // Deliberately NOT unref'd: the timer firing is the only way this
            // promise (and therefore check()) can ever resolve when humanChannel
            // never settles, so it must keep the event loop alive while the
            // human decision is pending. It is always cleared below once the
            // race settles (answer, timeout, or throw), so a finished check()
            // never holds the process open for the remainder of timeoutMs.
            let timer;
            const timeoutPromise = new Promise((resolve) => {
              timer = setTimeout(() => resolve(TIMEOUT), timeoutMs);
            });
            let raced;
            try {
              raced = await Promise.race([channelPromise, timeoutPromise]);
            } finally {
              clearTimeout(timer);
            }
            if (raced === TIMEOUT) return { fail: `humanChannel timeout after ${this.humanChannelTimeoutMs}ms`, timeout: true };
            response = raced;
          } else {
            response = await channelPromise;
          }
        }
        catch (err) {
          return { fail: `humanChannel threw: ${err.message}` };
        }
        const human = response ?? { decision: "deny", reason: "humanChannel returned nothing" };
        // The raw human response is its OWN audit fact, written unconditionally
        // and OUTSIDE the lock — it records what the human SAID, not what the
        // gate finally decided; the branch below still commits the actual
        // outcome (and, for "allow", still re-validates freshness).
        await emit({
          phase: "approval", action,
          decision: human.decision, reason: human.reason ?? null,
          newCap: human.newCap ?? null,
        });
        return { human };
      };

      let obtained;
      if (decision.rule === "rubric.needs-accept" && decision.rubric && this._rb) {
        // One in-flight ask per (checkpoint, outputSha): concurrent checks await the first's
        // answer instead of asking the human again. The ACCEPT is written (through the stale
        // guard) inside the shared promise, so a joiner never writes a second line. The lock is
        // NOT held across the ask. The entry clears in `finally` (also on a reject/deny/throw),
        // so a later retry asks again.
        const rb = /** @type {any} */ (this._rb);
        const key = acceptKey(decision.rubric.checkpoint, decision.rubric.outputSha);
        // A late joiner that arrives after the accept landed sees it and re-evaluates instead of asking.
        if (rb.accepts.has(key)) continue;
        let shared = rb.inflight.get(key);
        if (!shared) {
          shared = (async () => {
            try {
              const o = await obtain();
              if (o.human?.decision === "allow") {
                await this._withLock(() => this._writeLiveAccept(decision.rubric.checkpoint, decision.rubric.outputSha, aid));
              }
              return o;
            } finally {
              rb.inflight.delete(key);
            }
          })();
          rb.inflight.set(key, shared);
        }
        obtained = await shared;
      } else {
        obtained = await obtain();
      }
      if (obtained.fail !== undefined) {
        return this._commitDecision(
          { outcome: "deny", severity: "halt", rule: decision.rule, reason: obtained.fail, aid },
          { action, phase: "approval" },
        );
      }
      const human = obtained.human;

      // rubric: the ONLY thing that accepts is {decision:"allow"}; topup/terminate/anything else denies.
      if (decision.rule === "rubric.needs-accept" && human.decision !== "allow") {
        return this._commitDecision(
          { outcome: "deny", severity: "action", rule: "rubric.needs-accept", reason: human.reason ?? "the human did not accept this output", aid },
          { action },
        );
      }
      if (human.decision === "allow" && this._rb && decision.rule !== "rubric.needs-accept") {
        // A floor ask was approved; the rubric still gets its say (deny, or its own ask).
        const post = this._rubricEval(action);
        if (post?.outcome === "askHuman") { forced = post; continue; }
      }
      if (human.decision === "allow") {
        return this._commitDecision(
          { outcome: "allow", severity: "action", rule: "humanChannel.allow", reason: human.reason ?? null, aid },
          { action, raceSnapshot },
        );
      }
      if (human.decision === "deny") {
        return this._commitDecision(
          {
            outcome: "deny",
            severity: decision.severity, // preserve halt vs action source
            rule: decision.rule,
            reason: human.reason ?? "human denied",
            aid,
          },
          { action },
        );
      }
      if (human.decision === "topup") {
        if (decision.severity !== "halt") {
          // topup only meaningful for halt; for ask events, treat as allow.
          return this._commitDecision(
            { outcome: "allow", severity: "action", rule: "humanChannel.allow", reason: "topup-on-ask treated as allow", aid },
            { action, raceSnapshot },
          );
        }
        if (typeof human.newCap !== "number" || !isFinite(human.newCap) || human.newCap < 0) {
          return this._commitDecision(
            { outcome: "deny", severity: "halt", rule: decision.rule, reason: "topup with invalid newCap", aid },
            { action },
          );
        }
        const dimension = this._haltDimension(decision.rule);
        if (!dimension) {
          return this._commitDecision(
            { outcome: "deny", severity: "halt", rule: decision.rule, reason: "topup not applicable to this rule", aid },
            { action },
          );
        }
        const oldCap = this._haltCap(decision.rule);
        await this.budget.raiseCap(dimension, human.newCap);
        await emit({
          phase: "topup", action: null,
          dimension, oldCap, newCap: human.newCap,
        });
        if (++iterations >= MAX_TOPUP_ITERATIONS) {
          return this._commitDecision(
            {
              outcome: "deny", severity: "halt", rule: decision.rule,
              reason: `topup loop exceeded ${MAX_TOPUP_ITERATIONS} iterations`, aid,
            },
            { action },
          );
        }
        // re-evaluate gate.check in the next loop iteration
        continue;
      }
      if (human.decision === "terminate") {
        await this.terminate(human.reason ?? "human chose terminate");
        return this._commitDecision(
          {
            outcome: "deny", severity: "halt", rule: "gate.terminated",
            reason: human.reason ?? "human chose terminate", aid,
          },
          { action },
        );
      }

      // Unknown decision: defensive deny.
      return this._commitDecision(
        {
          outcome: "deny", severity: "halt", rule: decision.rule,
          reason: `humanChannel returned unknown decision: ${human.decision}`, aid,
        },
        { action },
      );
    }
  }

  /**
   * Record an executed action: tick limits, apply spend to budget, and emit a record audit line.
   * @param {import("./types.js").Action} action the executed action
   * @param {import("./types.js").Result} [result] execution result; `costUsd` / `tokens` / `counts` drive the budget
   * @param {object} [opts]
   * @param {string} [opts.aid] correlation id from the matching `check()` decision (OQ4); joins this record to its request. Defaults to a fresh id.
   * @returns {Promise<void>}
   */
  async record(action, result, opts = {}) {
    if (!this._initialized) await this.init();
    action = safeAction(action); // own-props only (reads action.type for limits/spawn)
    const aid = opts.aid ?? randomUUID().slice(0, 8);
    this.limits.tick(action);
    if (action?.type === "spawn") this.limits.noteSpawn();
    // rwx count caps (§23.10): "the gate accrues the letter count itself in
    // rwx mode instead of relying on the caller's result.counts." Merge a
    // `{ [letter]: 1 }` delta on top of whatever counts the caller already
    // supplied — additive, non-destructive (a fresh object; `result` itself
    // is never mutated). Only a resource actually capped via
    // `budget.resources` accrues (Budget.record ignores unconfigured names),
    // so this is a no-op unless the operator opted in with `{ w: 20 }` etc.
    let recordedResult = result;
    if (this.cfg.rwx != null) {
      const letter = matchRwxLetter(action, this.cfg.rwx);
      if (letter) {
        recordedResult = {
          ...result,
          counts: { ...(result?.counts ?? {}), [letter]: (result?.counts?.[letter] ?? 0) + 1 },
        };
      }
    }
    const { warnings, unpriced } = await this.budget.record(recordedResult);
    await this.audit.emit({
      phase: "record", action, aid,
      decision: null, severity: null, rule: null, reason: null, result,
    });
    // Cost contract (PRD §3.7/§3.8): an unpriced round means the cost axis could not
    // be priced this round. Surface it LOUDLY as its own phase — never a silent zero
    // — so the budget being unenforceable for this round is observable. (The halt,
    // if failClosedOnUnpriced is set, comes from budget.check() on the next preEval.)
    if (unpriced) {
      await this.audit.emit({
        phase: "unpriced", action, aid,
        reason: this.budget.failClosedOnUnpriced && isFinite(this.budget.capUsd)
          ? "cost unpriced under an active cap — budget axis will fail closed (failClosedOnUnpriced)"
          : "cost unpriced this round — budget axis unenforceable for this action",
      });
    }
    // OQ3 soft tier: surface each crossed warning as a non-blocking observability
    // line (the decision/halt path is untouched — a warn never stops the run).
    for (const w of warnings) {
      await this.audit.emit({
        phase: "budget_warn", action: null, aid,
        dimension: w.dimension, spent: w.spent, cap: w.cap, ratio: w.ratio,
        reason: `soft budget: ${w.dimension} at ${(w.ratio * 100).toFixed(0)}% (${w.spent}/${w.cap})`,
      });
    }
  }

  /**
   * Axis B (§6.6/§8.2) — buffer a return-time-judge FACT about whether a returned
   * value honored the user's request. bareguard never runs an LLM; the fact is
   * caller-computed, and annotate never decides an outcome: it buffers, audits the fact (sink 1), lets it
   * ride the next human ask `check()` raises (sink 3, §6.6 routing), and exposes
   * it for agent feedback via {@link Gate#drainAnnotations} (sink 2). Additive and
   * opt-in: with no `annotate()` call the decision path is byte-identical.
   * @param {import("./types.js").Annotation} fact  caller-computed fact; `surface`
   *   MUST be an explicit boolean (e.g. `verdict !== "honored"`). Anything else —
   *   a non-object, an array, a fact missing `surface`, or a fact that THROWS when
   *   read (a getter / Proxy trap) — is MALFORMED: nothing is buffered and a
   *   distinct `annotate_malformed` audit row records the reason. Never changes a
   *   decision. Never throws because of the FACT — any shape, any hostile getter.
   *   An audit WRITE failure (disk full, unwritable path) still propagates, by
   *   design: a silently-dropped audit line is a worse failure than a loud one,
   *   and that is true of every other phase this gate emits.
   * @returns {Promise<void>}
   */
  async annotate(fact) {
    if (!this._initialized) await this.init();
    // Malformed is LOUD but inert: a record, not a verdict (same class as
    // `unpriced` / `budget_warn`). Its own phase, not a flag on `annotate`, so a
    // parser counting `phase === "annotate"` cannot miscount a rejection as a fact.
    //
    // EVERY read of `fact` is caller-controlled and can throw (a getter, a Proxy
    // trap), so all of them are inside readAnnotation's guard — that is what makes
    // "never throws because of the fact you passed" true. The audit WRITE below is
    // deliberately NOT guarded: a silently-dropped audit line is the worse failure.
    const read = readAnnotation(fact);
    if (read.defect !== null) {
      await this.audit.emit({ phase: "annotate_malformed", action: null, reason: read.defect });
      return;
    }
    const norm = read.norm;
    this._annotations.push(norm);
    // Bounded buffer (ruling #71): a push past the cap evicts the OLDEST surface:false
    // fact (a plain "honored" record), or the oldest overall when every buffered fact
    // surfaces - so a flood of honored facts can never displace a `broke` one. If the
    // incoming fact is the only surface:false one it is the one evicted. Pure splice:
    // cannot throw, cannot change a decision.
    let evicted = false;
    let droppedN = 0;
    if (this._annotations.length > ANNOTATION_BUFFER_CAP) {
      const at = this._annotations.findIndex((a) => a.surface === false);
      this._annotations.splice(at < 0 ? 0 : at, 1);
      // Captured synchronously: the awaits below must not see a concurrent annotate's bump.
      droppedN = ++this._annotationsDropped;
      evicted = true;
    }
    // Sink 1: the fact is recorded even if no ask ever rides it.
    await this.audit.emit({
      phase: "annotate", action: null,
      surface: norm.surface, verdict: norm.verdict, where: norm.where, meta: norm.meta,
    });
    // Loud but not per-eviction: the first eviction, then once per further 256. `dropped`
    // is cumulative for the gate's life (drainAnnotations does not reset it).
    if (evicted && (droppedN - 1) % ANNOTATION_BUFFER_CAP === 0) {
      await this.audit.emit({ phase: "annotate_dropped", action: null, dropped: droppedN });
    }
  }

  /**
   * Axis B sink 2 — drain buffered annotations for agent feedback. Returns the
   * buffered facts (a copy) and clears the buffer; clearing also stops stale facts
   * from riding a later, unrelated ask. Call once per turn.
   * @returns {import("./types.js").Annotation[]}
   */
  drainAnnotations() {
    const out = this._annotations.map((a) => ({ ...a }));
    this._annotations = [];
    return out;
  }

  /**
   * rubric Law 9 + the advance rules. Returns null (nothing to add), a deny, or - only
   * for a `requiresHuman` checkpoint with `accept: "live"` and no ACCEPT yet - an
   * `askHuman` carrying the `rubric` payload. Runs AFTER the Axis A floor and can only
   * ADD a deny. Any action is denied `rubric.invalid` if the rubric config was swapped
   * to an invalid shape (or a different signature) after construct.
   * @param {object} action safeAction copy
   * @returns {any}
   */
  _rubricEval(action) {
    const rb = this._rb;
    if (!rb) return null;
    const deny = (/** @type {string} */ rule, /** @type {string} */ reason) => ({ outcome: "deny", severity: "action", rule, reason });
    let cfg, sha;
    try { cfg = readRubricConfig(this.cfg.rubric); sha = this.cfg.rubric?.sha256; } catch { cfg = { ok: false, why: "rubric config is unreadable" }; }
    if (!cfg.ok) return deny("rubric.invalid", cfg.why);
    if (sha !== rb.sha) return deny("rubric.invalid", "rubric.sha256 differs from the signed rubric this gate verified at construct");
    // An advance is `type` OR a valid `tool` in advanceOn (`tool` is an identity field; ruled
    // 2026-10-08). A non-string / empty `tool` never counts as a match (it cannot be a name),
    // and never throws; `tools.invalidTool` is the floor's call, not the rubric's.
    const t = action?.tool;
    if (!(cfg.advanceOn?.has(action?.type) || (typeof t === "string" && t !== "" && cfg.advanceOn?.has(t)))) return null;
    const cp = action.checkpoint;
    if (typeof cp !== "string" || !Object.hasOwn(rb.rubric.checkpoints, cp)) {
      return deny("rubric.unminted", `no rubric verdict exists for checkpoint ${typeof cp === "string" ? JSON.stringify(clipKey(cp)) : "(none given)"}`);
    }
    const def = rb.rubric.checkpoints[cp];
    if (!def.gating) return null; // non-gating checkpoints record and return gaps but never deny
    const v = rb.verdicts.get(cp);
    if (!v) return deny("rubric.unminted", `no rubric verdict is minted for checkpoint "${cp}"`);
    const max = rb.rubric.maxReds;
    if (max !== undefined && (rb.reds.get(cp) ?? 0) >= max) {
      return deny("rubric.exhausted", `checkpoint "${cp}" has had ${rb.reds.get(cp)} red verdicts (maxReds ${max}); onExhausted is "fail"`);
    }
    if (v.verdict === "stopped") return deny("rubric.stopped", `the rubric instrument stopped at checkpoint "${cp}" (a fault went to the runner, not the work)`);
    if (v.verdict === "red") return deny("rubric.red", `the rubric verdict at checkpoint "${cp}" is red`);
    if (v.outputSha === null || typeof action.outputSha !== "string" || action.outputSha !== v.outputSha) {
      return deny("rubric.output-mismatch", v.outputSha === null
        ? `the verdict at checkpoint "${cp}" is not bound to any output bytes (no outputSha), so this advance cannot be matched to it`
        : `the advance's outputSha is not the one the verdict at checkpoint "${cp}" was minted for`);
    }
    if (def.requiresHuman === true) {
      if (rb.accepts.has(acceptKey(cp, v.outputSha))) return null;
      if (def.accept === "later") return deny("rubric.needs-accept", `checkpoint "${cp}" needs a human ACCEPT for this output (accept: "later"; none recorded yet)`);
      return {
        outcome: "askHuman", severity: "action", rule: "rubric.needs-accept",
        reason: `checkpoint "${cp}" needs a human ACCEPT for this output`,
        rubric: { rubricSha: rb.sha, checkpoint: cp, outputSha: v.outputSha, verdict: v.verdict, gaps: [] },
      };
    }
    return null;
  }

  /**
   * Write a LIVE-ask ACCEPT only if it is still about the current state: the checkpoint's latest
   * verdict is the green for exactly this outputSha and the checkpoint is not exhausted. A stale
   * answer (the verdict moved on while the human was deciding) is discarded: no accept line, no
   * red-count reset. MUST run inside `_withLock`.
   * @param {string} checkpoint
   * @param {string} outputSha
   * @param {string} askId
   */
  async _writeLiveAccept(checkpoint, outputSha, askId) {
    const rb = /** @type {any} */ (this._rb);
    const v = rb.verdicts.get(checkpoint);
    const max = rb.rubric.maxReds;
    const exhausted = max !== undefined && (rb.reds.get(checkpoint) ?? 0) >= max;
    if (!v || v.verdict !== "green" || v.outputSha !== outputSha || exhausted) return;
    if (rb.accepts.has(acceptKey(checkpoint, outputSha))) return;
    await this._writeAccept(checkpoint, outputSha, { by: "humanChannel", askId, source: "live" });
  }

  /**
   * Record an ACCEPT line and update state. MUST run inside `_withLock`.
   * @param {string} checkpoint
   * @param {string} outputSha
   * @param {{by:string, askId?:string, at?:string, source:"live"|"later"}} f
   */
  async _writeAccept(checkpoint, outputSha, f) {
    const rb = /** @type {any} */ (this._rb);
    await this.audit.emit({
      phase: "rubric_accept", action: null,
      rubricSha: rb.sha, checkpoint, outputSha,
      by: f.by, at: f.at ?? new Date(this._clock()).toISOString(),
      ...(f.askId ? { askId: f.askId } : {}), source: f.source,
    });
    rb.accepts.add(acceptKey(checkpoint, outputSha));
    rb.reds.set(checkpoint, 0); // an ACCEPT at the checkpoint resets its red count
  }

  /**
   * Grade an output against this gate's SIGNED rubric and mint the verdict. The GATE runs the
   * checks with its own verified rubric, feeds back the seed baselines it recorded for this
   * `(rubricSha, runId)`, writes the audit `rubric` line, updates the red count and buffers the
   * worker's gaps for {@link Gate#drainGaps}. Nothing a caller says about a verdict is trusted:
   * there is no way to hand the gate a verdict. The advance action later carries
   * `{ checkpoint, outputSha }` and is matched against what was minted here.
   * Runner-side (harness) call; the agent never needs it. State survives a restart ONLY if the
   * gate is constructed with the same stable `runId` (and audit path): a resume without one
   * starts with fresh counts.
   * @name Gate#checkStep
   * @param {string} checkpoint a checkpoint id in the signed rubric
   * @param {string|object} output the output to grade (a string is the field `text`)
   * @param {{measurements?:object, items?:object, inputs?:object, tables?:object, outputBytes?:(string|Uint8Array)}} [opts] same as the exported `checkStep`; `priorBaselines` is the gate's and is refused here
   * @returns {Promise<import("./primitives/rubric.js").StepResult>} the verdict, the worker `gaps`, the `fault` (stopped), `full` (including `full.evidence`: for cited checks with `decides`, where in each claim's quote the check read the anchor/value/unit/currency/until/phrase; ruling #66; and `full.matched`: one entry per green `carriesAny` check, always present, `[]` when none; ruling #69), `rubricSha`, `outputSha`
   * @when Reach for this instead of the exported `checkStep` whenever a Gate holds the rubric: it is the only call that makes a verdict real to `gate.check`. Call it each time the agent hands over output at a checkpoint, then let the advance action through `gate.check` carrying `{ type, checkpoint, outputSha }`.
   * @category rubric
   * @signature gate.checkStep(checkpoint: string, output: string|object, opts?: { measurements?: object, items?: object, inputs?: object, tables?: object, outputBytes?: string|Uint8Array }) => Promise<StepResult>
   * @fails Rejects with a TypeError when the gate has no `rubric` config, the checkpoint is unknown, `opts` is not an object, or `opts.priorBaselines` is passed; rejects when the rubric config was swapped after construct (`rubric.invalid`). Never rejects because of the output. An audit write failure propagates.
   * @example
   * const gate = new Gate({ rubric: { spec, sha256: rubricSha(spec), advanceOn: ["done"] } });
   * const r = await gate.checkStep("resume", text);            // r.verdict, r.gaps, r.outputSha
   * await gate.check({ type: "done", checkpoint: "resume", outputSha: r.outputSha });
   */
  async checkStep(checkpoint, output, opts) {
    if (!this._initialized) await this.init();
    const rb = /** @type {any} */ (this._rb);
    if (!rb) throw new TypeError("gate.checkStep: this gate has no rubric configured");
    if (opts !== undefined && (opts === null || typeof opts !== "object" || Array.isArray(opts))) {
      throw new TypeError("gate.checkStep: opts must be an object");
    }
    if (opts !== undefined && Object.hasOwn(opts, "priorBaselines")) {
      throw new TypeError("gate.checkStep: priorBaselines is the gate's to supply (it records seed baselines itself)");
    }
    return this._withLock(async () => {
      const cfg = readRubricConfig(this.cfg.rubric);
      if (!cfg.ok || this.cfg.rubric?.sha256 !== rb.sha) {
        throw new Error("gate.checkStep: rubric.invalid - the rubric config was changed after construct");
      }
      const prior = Object.create(null);
      for (const [k, v] of rb.baselines) {
        const [cp, id] = k.split("\0");
        if (cp === checkpoint) prior[id] = v.baseline;
      }
      const res = await rubricCheckStep(rb.rubric, checkpoint, output, { ...(opts ?? {}), priorBaselines: prior });
      // Record newly measured seed baselines (first write wins; a conflict never gets here - the pure
      // check already turned it into a stopped verdict against the baselines passed above).
      for (const [id, b] of Object.entries(res.baselines ?? {})) {
        const key = baselineKey(checkpoint, id);
        if (rb.baselines.has(key)) continue;
        await this.audit.emit({
          phase: "rubric_baseline", action: null,
          rubricSha: rb.sha, checkpoint, checkId: id, baseline: b.baseline,
          baselineSource: auditView(b.baselineSource),
        });
        rb.baselines.set(key, { baseline: b.baseline, baselineSource: b.baselineSource });
      }
      const reds = (rb.reds.get(checkpoint) ?? 0) + (res.verdict === "red" ? 1 : 0);
      await this.audit.emit({
        phase: "rubric", action: null,
        rubricSha: rb.sha, checkpoint, verdict: res.verdict, outputSha: res.outputSha, reds,
        ...(res.verdict === "red" ? auditGaps(res.gaps) : {}),
        ...(res.verdict === "stopped" && res.fault ? { fault: auditView(res.fault) } : {}),
        ...(Object.keys(res.callerItems ?? {}).length ? { callerItems: auditView(res.callerItems) } : {}),
      });
      rb.verdicts.set(checkpoint, { verdict: res.verdict, outputSha: res.outputSha });
      rb.reds.set(checkpoint, reds);
      if (res.verdict === "red" && res.gaps.length) rb.gaps.set(checkpoint, JSON.parse(JSON.stringify(res.gaps)));
      else rb.gaps.delete(checkpoint);
      return res;
    });
  }

  /**
   * Read-and-clear the WORKER view of the gaps from red verdicts minted by {@link Gate#checkStep}
   * since the last drain: what is wrong, as structured data (`key`, `check`, `measured`, `limit`,
   * `direction`...), with no rule text and never a stopped fault. A newer mint for a checkpoint
   * replaces that checkpoint's earlier gaps, so a retry is never fed a stale try.
   * Modelled on {@link Gate#drainAnnotations}: one reader, clears on read.
   * @name Gate#drainGaps
   * @returns {import("./primitives/rubric.js").Gap[]} a copy of the buffered gaps (empty when none or no rubric)
   * @when Reach for this to build the retry prompt after a red verdict: feed the worker ONLY this, never the rubric.
   * @category rubric
   * @signature gate.drainGaps() => Gap[]
   * @fails Never throws.
   * @example
   * const r = await gate.checkStep("resume", text);
   * if (r.verdict === "red") retryPrompt = renderGaps(gate.drainGaps());
   */
  drainGaps() {
    if (!this._rb) return [];
    const out = [];
    for (const gs of this._rb.gaps.values()) for (const g of gs) out.push(JSON.parse(JSON.stringify(g)));
    this._rb.gaps.clear();
    return out;
  }

  /**
   * HARNESS-ONLY (like {@link Gate#add}: the agent must never hold the gate handle that can call this).
   * Record a human ACCEPT that was answered LATER, in another process, for a `requiresHuman` checkpoint
   * signed `accept: "later"`. Refused - it throws, and a `rubric_accept_refused` audit line records the
   * refusal - unless that checkpoint is `requiresHuman` AND `accept: "later"` AND the latest minted
   * verdict for it is GREEN for exactly this `outputSha` (in this rubricSha and runId). Audited, survives
   * a cold start, and resets the checkpoint's red count. A `"live"` checkpoint is asked through
   * humanChannel by `check()` and cannot be accepted this way.
   * @name Gate#recordAccept
   * @param {{checkpoint:string, outputSha:string, by:string, at?:string, askId?:string}} accept who accepted, when, and which ask it answers
   * @returns {Promise<void>}
   * @when Reach for this from the harness when a parked run resumes with the human's answer: the advance of an `accept: "later"` checkpoint is denied `rubric.needs-accept` until this records the ACCEPT for the verdict's exact `outputSha`.
   * @category rubric
   * @signature gate.recordAccept(accept: { checkpoint: string, outputSha: string, by: string, at?: string, askId?: string }) => Promise<void>
   * @fails Rejects (after auditing the refusal) when the checkpoint is not requiresHuman, is not `accept: "later"`, has no green verdict, the sha differs from the verdict's, or `by` is blank; rejects with a TypeError when the gate has no rubric or the argument is not an object.
   * @example
   * await gate.recordAccept({ checkpoint: "resume", outputSha: r.outputSha, by: "hamr", askId: "ask-17" });
   */
  async recordAccept(accept) {
    if (!this._initialized) await this.init();
    const rb = /** @type {any} */ (this._rb);
    if (!rb) throw new TypeError("gate.recordAccept: this gate has no rubric configured");
    if (!isPlainObject(accept)) throw new TypeError("gate.recordAccept: argument must be { checkpoint, outputSha, by, at?, askId? }");
    const { checkpoint, outputSha, by, at, askId } = accept;
    return this._withLock(async () => {
      const refuse = async (why) => {
        await this.audit.emit({
          phase: "rubric_accept_refused", action: null, rubricSha: rb.sha,
          ...(typeof checkpoint === "string" ? { checkpoint } : {}),
          ...(typeof outputSha === "string" ? { outputSha } : {}),
          reason: why,
        });
        throw new Error(`gate.recordAccept refused: ${why}`);
      };
      const cfg = readRubricConfig(this.cfg.rubric);
      if (!cfg.ok || this.cfg.rubric?.sha256 !== rb.sha) return refuse("rubric.invalid - the rubric config was changed after construct");
      if (typeof checkpoint !== "string" || !Object.hasOwn(rb.rubric.checkpoints, checkpoint)) return refuse("unknown checkpoint");
      const def = rb.rubric.checkpoints[checkpoint];
      if (def.requiresHuman !== true) return refuse(`checkpoint "${checkpoint}" is not requiresHuman`);
      if (def.accept !== "later") return refuse(`checkpoint "${checkpoint}" is accept: "live" (asked through humanChannel), not "later"`);
      if (typeof by !== "string" || by.trim() === "") return refuse("by must name who accepted");
      if (at !== undefined && typeof at !== "string") return refuse("at must be a string");
      if (askId !== undefined && typeof askId !== "string") return refuse("askId must be a string");
      const v = rb.verdicts.get(checkpoint);
      if (!v || v.verdict !== "green") return refuse(`no green verdict is minted for checkpoint "${checkpoint}"`);
      if (typeof outputSha !== "string" || v.outputSha === null || outputSha !== v.outputSha) return refuse("outputSha is not the one the green verdict was minted for");
      await this._writeAccept(checkpoint, outputSha, { by, at, askId, source: "later" });
    });
  }

  // Convenience: gate.check + execute + gate.record. Caller supplies executor.
  /**
   * Convenience: check the action, run the executor if allowed, then record the result.
   * @param {import("./types.js").Action} action action to gate and execute
   * @param {(action: import("./types.js").Action) => (import("./types.js").Result | Promise<import("./types.js").Result>)} executor
   *   invoked with the action when allowed; its return value is recorded and returned
   * @returns {Promise<import("./types.js").Result | { error: { type: string, rule: string, severity: string, reason: (string|null), action_summary: string } }>}
   *   the executor's result, or a structured `policy_denied` error object if denied
   */
  async run(action, executor) {
    // Normalize once so the DECISION and what the executor RUNS are the same
    // action — otherwise an inherited field could be evaluated-away yet still
    // execute (TOCTOU). check()/record() re-normalize (idempotent).
    action = safeAction(action);
    const decision = await this.check(action);
    if (decision.outcome !== "allow") {
      return structuredError(decision, action);
    }
    const result = await executor(action);
    await this.record(action, result, { aid: decision.aid }); // OQ4: join record → its decision
    return result;
  }

  /**
   * Raise (or set) a budget cap and emit a topup audit line.
   * @param {import("./types.js").BudgetDimension} dimension which cap to change
   * @param {number} newCap new cap value (finite, >= 0)
   * @returns {Promise<void>}
   */
  async raiseCap(dimension, newCap) {
    if (!this._initialized) await this.init();
    const oldCap = dimension === "costUsd" ? this.budget.capUsd
                 : dimension === "tokens" ? this.budget.capTokens
                 : this.budget.resourceCaps[dimension]; // generic resource (OQ3)
    await this.budget.raiseCap(dimension, newCap);
    await this.audit.emit({
      phase: "topup", action: null,
      dimension, oldCap, newCap,
    });
  }

  /**
   * rwx delegation clamp (§23.9) — attenuate ONLY: a spawned child's letters
   * are `min(what the parent requested for it, what this gate itself holds)`
   * per letter, so a child can never outgrow its parent (an `r-x` manager can
   * only produce `r--`/`r-x` helpers, never a `w`-holding one). Runs in the
   * PARENT's gate at spawn time — a child never verifies its own letters.
   * Pass the returned string as the child's `rwx.letters` (the same channel
   * `spawnDepth` travels on: a config field, with a `BAREGUARD_RWX_LETTERS`
   * env-var fallback mirroring `BAREGUARD_SPAWN_DEPTH`). A gate not in rwx
   * mode (`cfg.rwx` unset) has nothing to delegate and returns `"---"`.
   * @param {string} [requestedLetters] letters requested for the child; default `"rwx"` (ask for everything — the clamp does the rest)
   * @returns {string} the clamped 3-char letters string, never wider than this gate's own grant
   */
  clampRwxLetters(requestedLetters = "rwx") {
    if (this.cfg.rwx == null) return "---";
    const { letters } = resolveAgentLetters(this.cfg.rwx);
    return clampLetters(letters, requestedLetters);
  }

  /**
   * §23.21 read accessor — a DECOUPLED deep-copy snapshot of this gate's
   * current `rwx.tools` map. Closes the gap the rwx-e2e bench flagged
   * (harness-code-mode/rwx-e2e.md, "things that felt wrong" #1): `add()` is
   * the only *write* path onto the tools map; before this there was no
   * corresponding *read* path other than reaching into `gate.cfg.rwx.tools`
   * directly — undocumented internal state, not public surface.
   *
   * The copy is a JSON round-trip (the same treatment {@link deepCopyRwx}
   * gives the whole `rwx` config at construct time, scoped here to just
   * `tools`), so mutating the returned object — at any depth — can never
   * affect this gate's live state or any future `check()`/`add()` decision.
   * Exposes ONLY the tools map: `bash`, `agents`, the agent's own grant, and
   * every other `cfg` field stay unreachable through this method.
   * @returns {Object<string, (string|{letter:string, marker:(string|null)})>|null}
   *   a decoupled deep copy of `rwx.tools`, or `null` when this gate has no
   *   `rwx` config at all (not in rwx mode) — the documented sentinel for
   *   "there is no tools map to read."
   * @name Gate#rwxTools
   * @when Reach for this to read back this gate's own rwx tools map — e.g. before calling `add()`, to check what's already granted, or to log or inspect current state. Mutating what comes back never affects the live gate; call `add()` to actually change anything.
   * @category rwx
   * @signature gate.rwxTools() => Object<string, string|{letter:string, marker:(string|null)}>|null
   * @fails Never throws. `rwx.tools` is already construct-time-validated as JSON-shaped by {@link assertRwxConfig} (via {@link deepCopyRwx}), so the round-trip below cannot fail in practice; the catch is defensive only.
   * @example
   * import { Gate } from "bareguard";
   * const gate = new Gate({
   *   audit: { path: null },
   *   rwx: { agent: "fixer", agents: { fixer: "rwx" }, tools: { read: "r", write: "w" } },
   *   humanChannel: async () => ({ decision: "deny" }),
   * });
   * await gate.init();
   * gate.rwxTools(); // { read: "r", write: "w" } — a decoupled copy
   */
  rwxTools() {
    if (this.cfg.rwx == null) return null;
    const toolsMap = isPlainObject(this.cfg.rwx.tools) ? this.cfg.rwx.tools : {};
    try {
      return JSON.parse(JSON.stringify(toolsMap), (k, v) => (k === "__proto__" ? undefined : v));
    } catch {
      return {};
    }
  }

  /**
   * §23.21.x READ-ONLY audit replay accessor — the documented way to read
   * this gate's own audit log back programmatically (e.g. the §23.21 replay
   * contract: "every allow line traces to the tools map at that log
   * position"). Returns the SAME data `gate.audit.readAll()` returns today
   * (every line, in log order, in both file and fileless mode) but as a
   * DECOUPLED copy: mutating the returned array or any line in it, at any
   * depth, can never affect this gate's live audit state. This matters most
   * in fileless mode, where `gate.audit.readAll()` returns the live
   * in-memory entries THEMSELVES (by reference) — a caller mutating a
   * returned line there would corrupt the running log; `readAudit()` never
   * shares a reference.
   *
   * This is deliberately narrower than `gate.audit` itself: `Audit` (the
   * live instance at `gate.audit`) also carries a public `emit()`, so code
   * holding a `Gate` reference can already write an arbitrary line onto the
   * log that never went through `check()`/`add()`'s own validation —
   * `gate.audit.readAll()` hands that back indistinguishably from a real
   * line. `readAudit()` doesn't change that (it is READ-only, not a
   * capability check) and doesn't remove or lock down `gate.audit` — code
   * that already holds a `Gate` reference is trusted the same way `add()`
   * itself trusts its caller. What `readAudit()` adds is simply a read path
   * that hands out no write path of its own: the audit log records what the
   * GATE did, and anything with gate access could always also write to it
   * directly.
   * @returns {Promise<object[]>} a decoupled copy of every audit line
   * @name Gate#readAudit
   * @when Reach for this to read this gate's own audit log back programmatically — e.g. to verify what a run actually did, replay it, or feed it to a dashboard — without risking a live in-memory line (fileless mode) being mutated out from under a still-running gate.
   * @category audit
   * @signature gate.readAudit() => Promise<object[]>
   * @fails Never throws. A line containing something that cannot round-trip through JSON (this can only happen in fileless mode — `Audit.emit()` in file mode already degrades an unserializable payload before persisting, so a file-mode read is always JSON-shaped) falls back to {@link safeDeepClone}, a per-line deep, decoupled clone that tolerates a BigInt, a function/symbol/`undefined` value, a true cycle, or a throwing getter/`toJSON` — NEVER a shared reference into the live line and never a live function reference either — so one bad line can never sink an otherwise-good read, and mutating what comes back can never reach the gate's live audit state either way. `safeDeepClone` itself is called inside its own try/catch here too: a pathologically deep chain is bounded by {@link MAX_CLONE_DEPTH} internally, but the wrapping catch is defensive — a `RangeError` at this top-level call site would otherwise escape `lines.map` and this async function.
   * @example
   * import { Gate } from "bareguard";
   * const gate = new Gate({
   *   audit: { path: null },
   *   tools: { allowlist: ["read"] },
   *   humanChannel: async () => ({ decision: "deny" }),
   * });
   * await gate.init();
   * await gate.check({ type: "read", args: {} });
   * const lines = await gate.readAudit();
   * lines.length > 0; // true
   */
  async readAudit() {
    if (!this._initialized) await this.init();
    const lines = await this.audit.readAll();
    try {
      return JSON.parse(JSON.stringify(lines), (k, v) => (k === "__proto__" ? undefined : v));
    } catch {
      return lines.map((line) => {
        try {
          return JSON.parse(JSON.stringify(line), (k, v) => (k === "__proto__" ? undefined : v));
        } catch {
          try {
            return safeDeepClone(line);
          } catch {
            return UNREADABLE;
          }
        }
      });
    }
  }

  /**
   * §23.21 — runtime, tighten-only growth of the rwx tools map, for
   * spec-less sites a harness meets mid-run that no operator committed or
   * reviewed. Callable from harness code only — the agent only ever sends
   * actions and never holds a `Gate` reference, so this stays structurally
   * out of its reach. The committed `bareguard.rwx.json` (or a
   * construct-time `rwx.tools` map) is never written to at runtime; `add()`
   * mutates only this gate's own private, construct-time-copied map (see
   * the constructor's `deepCopyRwx`).
   *
   * Validated exactly as at construct time (the real {@link assertRwxConfig}),
   * but over the BATCH's own entries only — delta validation, not a
   * whole-map re-check. `assertRwxConfig` has no cross-key rule (every
   * tools/bash/agents check is a standalone per-entry loop), so this gives
   * the identical per-key accept/reject answer whole-map validation would,
   * at a cost independent of the existing map's size.
   *
   * Tighten-only on both axes against any key already present (a
   * hand-written one included): the letter can only rise (`r` < `w` < `x`),
   * and an entry currently marked `"loose"` can only move to another
   * `"loose"` entry — never to `"tight"`/`"settled"`, and never to a bare
   * letter string either, because a bare letter normalizes to
   * `marker: null` ({@link normalizeEntry}), a state distinct from
   * `"loose"`. `"tight"` <-> `"settled"` moves are unrestricted (neither
   * ever asks). Only the tools map is reachable — `bash`, `agents`, and the
   * agent's own grant are never touched by this method.
   *
   * All-or-nothing: nothing lands unless the WHOLE batch passes shape,
   * tighten-only, and the {@link RWX_TOOLS_CAP} 10,000-key cap (landing
   * exactly at the cap is fine; only crossing it refuses). Hardened like
   * every other agent-reachable entry point: `entries` is read via the same
   * own-props-only, hostile-getter-safe copy `safeAction()` uses gate-wide,
   * so every value is read exactly once (no TOCTOU between validating a
   * value and storing it), and a `__proto__`/`constructor`/`prototype` key
   * is rejected outright rather than silently no-op'd or partially applied.
   *
   * Audited on success — one `rwx.added` line per landed key (key, letter,
   * marker) — and audited loudly on ANY rejection — one `rwx.add_rejected`
   * line (reason, the batch's attempted keys) BEFORE throwing. This is the
   * only behavior; there is no silent-reject mode. A gate with no `rwx`
   * config at all rejects every `add()` (conservative: nothing to tighten
   * against, so nothing is accepted).
   *
   * **Serialized**, on the SAME gate-wide ordering lock `check()`'s final
   * commit uses (`_withLock`) — not a separate queue. `add()` reads the live
   * tools map, then AWAITS (the audit-first writes), then mutates — a
   * genuine async window between "validate against current state" and "use
   * that validation." Two concurrent `add()` calls that both entered before
   * either had mutated would both validate against the SAME stale state:
   * found by review, this let an `x`-tagged key concurrently "tighten" to
   * `w` (loosening it, past the tighten-only guard, because the `w` call's
   * tighten-check read the map before the `x` call had landed) and would
   * equally have let two batches that each individually fit the 10,000-key
   * cap jointly cross it. Sharing the lock with `check()`'s final commit
   * (rather than a separate `add()`-only queue) is what makes the audit
   * log's line order the TRUE order across BOTH operations (§23.21).
   * @param {Object<string, (string|{letter:string, marker?:string})>} entries
   *   1..n tools-map entries, the same shape `rwx.tools` accepts at
   *   construct time (a bare `"r"`/`"w"`/`"x"`, or `{letter, marker?}`).
   * @returns {Promise<void>}
   * @name Gate#add
   * @when Reach for this at RUNTIME when your harness meets a spec-less site mid-run and needs to grow THIS gate's own rwx tools map on the fly (tighten-only) — never for anything an operator should review and commit up front; that belongs in the construct-time `rwx.tools` config or `bareguard.rwx.json` instead. For a whole fleet of gates at once, use `addToGates()`.
   * @category rwx
   * @signature gate.add(entries) => Promise<void>
   * @fails Throws (after emitting `rwx.add_rejected`) when: this gate has been {@link Gate#terminate}d; it has no `rwx` config; `entries` is not a non-empty plain object, or is unreadable; a key is `__proto__`/`constructor`/`prototype`; an entry's shape is malformed (same rule as construct time); an entry would loosen an existing key's letter or move it off marker `"loose"`; or the batch would push `rwx.tools` past {@link RWX_TOOLS_CAP} keys. Nothing lands on any throw. A budget-halt state does NOT block `add()` — it spends no budget itself and nothing in §23.21 makes growing the tools map conditional on the cost/token axis.
   * @example
   * import { Gate } from "bareguard";
   * const gate = new Gate({
   *   audit: { path: null },
   *   rwx: { agent: "fixer", agents: { fixer: "rwx" }, tools: { read: "r" } },
   *   humanChannel: async () => ({ decision: "deny" }),
   * });
   * await gate.init();
   * await gate.add({ deploy: "x" }); // new key, mid-run — tighten-only from here
   * const decision = await gate.check({ type: "deploy", args: {} });
   * decision.outcome; // "allow"
   */
  async add(entries) {
    if (!this._initialized) await this.init();
    return this._withLock(() => this._addOnce(entries));
  }

  /**
   * The actual `gate.add()` logic, run strictly one call at a time by the
   * `add()` wrapper's queue above — this method itself does no
   * serialization and must never be called directly (module-internal only;
   * kept as a regular method, not a private `#` field, purely to stay
   * consistent with this file's existing style).
   * @param {Object<string, (string|{letter:string, marker?:string})>} entries
   * @returns {Promise<void>}
   */
  async _addOnce(entries) {
    const reject = async (message, keys) => {
      await this.audit.emit({ phase: "rwx.add_rejected", reason: message, keys });
      throw new Error(message);
    };
    // Checked first, same convention as `_haltCheck()` — a terminated gate
    // accepts nothing more. Checked at EXECUTION time (inside `_addOnce`,
    // after the serialization queue, not in the `add()` wrapper before it),
    // so an `add()` that was already WAITING in the queue when `terminate()`
    // ran is rejected too, not just one called after — "terminated" means
    // nothing more lands, full stop, regardless of when it was queued.
    // Deliberately narrow: a budget-halt state (`this.budget.check()`) is
    // NOT checked here — nothing in §23.21 or the halt design says growing
    // the tools map should be blocked by an exhausted cost/token cap, and
    // `add()` spends no budget itself, so it stays allowed unless a clearer
    // reason to deny it shows up.
    if (this.terminated) {
      return reject("gate.add: gate has been terminated — nothing is accepted", attemptedRwxKeys(entries));
    }
    if (this.cfg.rwx == null) {
      return reject("gate.add: this gate has no rwx config — nothing to tighten against, so nothing is accepted", []);
    }

    let entriesUsable;
    try { entriesUsable = isPlainObject(entries) && Object.keys(entries).length > 0; }
    catch { entriesUsable = false; }
    if (!entriesUsable) {
      return reject(
        "gate.add: entries must be a non-empty plain object { key: letter | {letter,marker} }",
        attemptedRwxKeys(entries),
      );
    }

    // Own-props-only snapshot (safeAction's own treatment, gate-wide): reads
    // every value exactly once (no TOCTOU between validating and storing a
    // hostile getter's value) and lands on a null-prototype object, so a
    // JSON-parsed `{"__proto__": "r"}` batch cannot smuggle a prototype
    // write later when a landed key is copied into `rwx.tools`.
    let snapshot;
    try { snapshot = copyOwnSafely(entries); }
    catch { return reject("gate.add: entries could not be read", []); }
    for (const dangerous of ["__proto__", "constructor", "prototype"]) {
      if (Object.prototype.hasOwnProperty.call(snapshot, dangerous)) {
        return reject(`gate.add: "${dangerous}" is not a usable tools-map key`, Object.keys(snapshot));
      }
    }
    const batchEntries = Object.entries(snapshot);

    try {
      // 1) Shape — delta validation only: the real construct-time validator,
      // handed ONLY the batch's own entries (never merged with the
      // possibly-huge current map).
      assertRwxConfig({ rwx: { ...this.cfg.rwx, tools: snapshot } });

      const rwx = this.cfg.rwx;
      const currentTools = isPlainObject(rwx.tools) ? rwx.tools : {};

      // 2) Normalize every batch entry ONCE, before any mutation. Non-null
      // is guaranteed here: `assertRwxConfig` above already rejects any
      // entry `normalizeEntry` can't parse, so every `newNorm` below is
      // real; a defensive guard still throws rather than assume, matching
      // this file's "fail loud, not silent" posture, and does so BEFORE
      // step 4's mutation, so a guard that somehow did fire could never
      // break all-or-nothing.
      const newNorms = new Map();
      for (const [key, rawNew] of batchEntries) {
        const newNorm = normalizeEntry(rawNew);
        if (!newNorm) throw new Error(`gate.add: rwx.tools.${clipKey(key)} could not be normalized`);
        newNorms.set(key, newNorm);
      }

      // 3) Tighten-only, letter AND marker, against any key already present
      // (a genuinely new key has nothing to tighten against).
      for (const [key] of batchEntries) {
        if (!Object.prototype.hasOwnProperty.call(currentTools, key)) continue;
        const oldNorm = normalizeEntry(currentTools[key]);
        if (!oldNorm) throw new Error(`gate.add: rwx.tools.${clipKey(key)} (existing entry) could not be normalized`);
        const newNorm = newNorms.get(key);
        if (RWX_LETTER_RANK[newNorm.letter] < RWX_LETTER_RANK[oldNorm.letter]) {
          throw new Error(
            `gate.add: rwx.tools.${clipKey(key)} would LOOSEN "${oldNorm.letter}" -> "${newNorm.letter}" — add() is tighten-only (r<w<x)`,
          );
        }
        if (oldNorm.marker === "loose" && newNorm.marker !== "loose") {
          throw new Error(
            `gate.add: rwx.tools.${clipKey(key)} would move OFF marker "loose" (to ${newNorm.marker === null ? "a bare letter, which has no marker" : `"${newNorm.marker}"`}) — add() may not un-loosen a loose-marked entry`,
          );
        }
      }

      // 4) Size cap — computed from current-count + genuinely-new-key-count,
      // without ever building the merged map.
      let newKeyCount = 0;
      for (const [key] of batchEntries) {
        if (!Object.prototype.hasOwnProperty.call(currentTools, key)) newKeyCount++;
      }
      const projectedSize = Object.keys(currentTools).length + newKeyCount;
      if (projectedSize > RWX_TOOLS_CAP) {
        throw new Error(
          `gate.add: rwx.tools would grow to ${projectedSize} keys, past the cap of ${RWX_TOOLS_CAP} — nothing added`,
        );
      }

      // 5) Every check above passed for the WHOLE batch. AUDIT FIRST, MUTATE
      // AFTER — an audit write failure must PROPAGATE (repo rule), and the
      // only way to guarantee "every ALLOWED key traces back to a logged
      // add" is to never let a key become live before its own line is
      // durably written. Writing every rwx.added line BEFORE touching
      // `currentTools` means a mid-batch audit-write throw (e.g. the 2nd of
      // 3 lines) leaves NOTHING landed — the mutation loop below never
      // runs — at the cost of a residual in the opposite, SAFE direction:
      // an EARLIER key in the same batch may already have a real
      // `rwx.added` line on disk describing a key that ultimately never
      // landed ("logged but not landed"). This is deliberately preferred
      // over the alternative (mutate first, roll back on audit failure):
      // rolling back after a partial audit write would leave an
      // `rwx.added` line for a key that was subsequently reverted — the
      // exact same residual, PLUS a live rollback path that itself must
      // never partially fail. Logged-but-not-landed is safe because
      // `check()`/`rwxCheck` only ever consult the live tools map, never
      // the audit log — a stray log line can never grant anything; the
      // rejected alternative, landed-but-not-logged, would be a real,
      // usable capability with no audit trail explaining it, which is the
      // one thing "every allowed key traces back to a logged add" forbids.
      for (const [key] of batchEntries) {
        const norm = newNorms.get(key);
        await this.audit.emit({ phase: "rwx.added", key, letter: norm.letter, marker: norm.marker });
      }
      // 6) Every rwx.added line landed durably — NOW mutate. No throw point
      // exists after this line, so all-or-nothing is structural: a batch
      // that fails any check above, OR whose audit write fails, never
      // touches `currentTools`. `_addGeneration` bumps in the same
      // breath as the mutation, so it is always consistent with what
      // actually landed (never bumped when nothing did).
      for (const [key, raw] of batchEntries) currentTools[key] = raw;
      rwx.tools = currentTools;
      this._addGeneration++; // §23.21 decision 5: check()/add() race fix
    } catch (err) {
      await this.audit.emit({
        phase: "rwx.add_rejected", reason: err.message,
        keys: batchEntries.map(([k]) => k),
      });
      throw err;
    }
  }

  /**
   * Terminate the gate: all subsequent checks halt-deny. Idempotent.
   * @param {string} [reason] reason recorded in the terminate audit line
   * @returns {Promise<{ok:true, alreadyTerminated?:boolean}>}
   */
  async terminate(reason) {
    if (!this._initialized) await this.init();
    if (this.terminated) return { ok: true, alreadyTerminated: true };
    this.terminated = true;
    await this.audit.emit({
      phase: "terminate", action: null, reason,
    });
    return { ok: true };
  }

  /**
   * Build the spend/turns/spend-rate context summary attached to ask/halt events. Cost: an incremental tally reads only audit bytes appended since the last call (ruling #72).
   * @returns {Promise<import("./types.js").HaltContext>}
   */
  async haltContext() {
    if (!this._initialized) await this.init();
    // Incremental (ruling #72): one tally per gate, advanced by reading only the
    // bytes appended since the last call (any writer's — the total is family-wide).
    // Calls are serialized so parallel asks never double-count; a throw leaves
    // the committed tally untouched.
    const run = (this._haltTallyChain ??= Promise.resolve()).then(() => this._advanceHaltTally());
    this._haltTallyChain = run.catch(() => {});
    const t = await run;
    const earliestTs = t.firstTs ? Date.parse(t.firstTs) : null;
    const latestTs = t.lastTs ? Date.parse(t.lastTs) : null;
    const last5 = t.last5.slice();
    const avg = arr => arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0;
    return {
      spent:    { costUsd: t.totUsd, tokens: t.totTok },
      cap:      { costUsd: this.budget.capUsd, tokens: this.budget.capTokens },
      turns:    this.limits.turns,
      maxTurns: this.limits.maxTurns,
      timeElapsedMs: (earliestTs && latestTs) ? (latestTs - earliestTs) : 0,
      spendRate: {
        avgPerTurn: t.records ? t.totUsd / t.records : 0,
        last5Avg:   avg(last5),
        last5,
      },
    };
  }

  /** @private Consume newly appended audit lines into the committed tally. */
  async _advanceHaltTally() {
    const fresh = () => ({ offset: 0, totUsd: 0, totTok: 0, records: 0, last5: [], lines: 0, firstTs: undefined, lastTs: undefined, anchor: undefined });
    const base = this._haltTally ?? fresh();
    const attempt = async (from) => {
      const t = { ...from, last5: from.last5.slice() };
      const res = await this.audit.scanFrom(t.offset, t.anchor, (l) => {
        if (l.phase === "record") {
          t.totUsd = t.totUsd + (l.result?.costUsd ?? 0);
          t.totTok = t.totTok + (l.result?.tokens ?? 0);
          t.records++;
          t.last5.push(l.result?.costUsd ?? 0);
          if (t.last5.length > 5) t.last5.shift();
        }
        if (t.lines === 0) t.firstTs = l?.ts;
        t.lastTs = l?.ts;
        t.lines++;
      });
      if ("truncated" in res) return null;
      t.offset = res.end;
      t.anchor = res.anchor;
      return t;
    };
    let t = await attempt(base);
    if (t === null) t = await attempt(fresh()); // file shrank / rotated: rescan from 0
    if (t === null) t = fresh();                 // gone again mid-rescan: empty
    this._haltTally = t;
    return t;
  }

  // Generic resource halts carry rule `budget.resource.<name>` (OQ3); map them
  // back to the raiseable dimension <name> for the halt/topup lines.
  _resourceFromRule(rule) {
    return rule?.startsWith("budget.resource.") ? rule.slice("budget.resource.".length) : null;
  }
  _haltDimension(rule) {
    if (rule === "budget.maxCostUsd") return "costUsd";
    if (rule === "budget.maxTokens")  return "tokens";
    return this._resourceFromRule(rule); // generic resource, or null for limits.*
  }
  _haltSpent(rule) {
    if (rule === "budget.maxCostUsd")     return this.budget.spentUsd;
    if (rule === "budget.maxTokens")      return this.budget.spentTokens;
    if (rule === "limits.maxTurns")       return this.limits.turns;
    if (rule === "limits.maxToolRounds")  return this.limits.toolRounds;
    const r = this._resourceFromRule(rule);
    if (r) return this.budget.resourceSpent[r] ?? null;
    return null;
  }
  _haltCap(rule) {
    if (rule === "budget.maxCostUsd")     return this.budget.capUsd;
    if (rule === "budget.maxTokens")      return this.budget.capTokens;
    if (rule === "limits.maxTurns")       return this.limits.maxTurns;
    if (rule === "limits.maxToolRounds")  return this.limits.maxToolRounds;
    const r = this._resourceFromRule(rule);
    if (r) return this.budget.resourceCaps[r] ?? null;
    return null;
  }
}

/**
 * A short, non-secret identity string for a `Gate` instance, used only to
 * name which gate failed in {@link addToGates}'s aggregate error/summary —
 * never used for anything decision-relevant. Prefers the rwx agent name
 * (the human-meaningful identity in fleet scenarios); falls back to the
 * gate's `runId` when rwx isn't configured or the agent name is unreadable.
 * Never throws.
 * @param {Gate} gate
 * @returns {string}
 */
function gateIdentity(gate) {
  try {
    const agent = gate?.cfg?.rwx?.agent;
    if (typeof agent === "string" && agent) return agent;
    return typeof gate?.runId === "string" ? gate.runId : "(unidentified gate)";
  } catch {
    return "(unidentified gate)";
  }
}

/**
 * §23.21 fleet-brand check — accepts a real `Gate` instance from THIS copy
 * of the package (`instanceof Gate` would already pass) AND a `Gate`
 * instance from a DIFFERENT copy of `bareguard` in the same process (e.g. a
 * fleet-managing app whose dependency tree installs two versions/copies),
 * which `instanceof Gate` cannot see across module boundaries even though
 * it is a genuine, fully-functional gate. Brand-checks
 * `Symbol.for("bareguard.Gate")` (see `GATE_BRAND` above) — a global-symbol
 * lookup, so both copies' constructors stamp the SAME symbol — and requires
 * a callable `add` (the one method `addToGates` actually calls), so a
 * hostile or accidental object that merely happens to carry the symbol but
 * has no real gate behind it is still rejected. Never throws; a `null`/
 * primitive/throwing-getter input reads as "not gate-like."
 *
 * Reads `g.add` EXACTLY ONCE and hands the captured function back as the
 * proof of gate-likeness (`undefined` for "not gate-like", rather than a
 * bare boolean) so `addToGates` never has to read `g.add` a second time to
 * invoke it. A getter-backed `add` that answered `typeof g.add === "function"`
 * on one read and something else — or a DIFFERENT function — on the next
 * would otherwise let a gate pass validation on one function and run
 * another; capturing here closes that gap at the source.
 * @param {*} g
 * @returns {Function|undefined} the gate's own `add` function, captured
 *   once, when `g` is gate-like; `undefined` otherwise
 */
function captureGateAdd(g) {
  try {
    if (g == null || g[GATE_BRAND] !== true) return undefined;
    const addFn = g.add;
    return typeof addFn === "function" ? addFn : undefined;
  } catch {
    return undefined;
  }
}

/**
 * §23.21 fleet helper — apply ONE learned rwx entry batch to N gates in a
 * single call, instead of a harness fanning `gate.add(entries)` out by hand
 * (the rwx-e2e bench's own "things that felt wrong" finding #3: one `Gate`
 * per agent identity means a harness that learns something about a shared
 * site has to remember to add it to every gate in the fleet itself, with no
 * built-in way to do that in one call).
 *
 * Pure orchestration over the existing `gate.add()` primitive — it makes no
 * new admission decision of its own (each gate's own `add()` is what
 * decides; this only fans the SAME already-validated snapshot out to every
 * gate and collects results). It IS tagged as its own primitive in
 * `primitives.json` regardless: the menu is read by the AI that BUILDS a
 * harness, not by the running agent (which never holds a `Gate` reference
 * at all), so a harness-only fleet call like this one is exactly the kind of
 * verb that builder is reaching for.
 *
 * **NOT all-or-nothing.** Each gate is fully independent: it gets its own
 * `add(entries)` call, so it keeps its own lock, tighten-only semantics, cap
 * enforcement, and audit lines. A gate that rejects (e.g. the batch would
 * loosen an already-stricter tighten-only entry) simply stays at its
 * stricter existing state — fail-closed and correct, not a bug to work
 * around. Every gate is attempted even if an earlier one throws — this never
 * short-circuits on the first failure.
 *
 * `entries` is read EXACTLY ONCE, up front, via the same own-props-only,
 * hostile-getter-safe copy `gate.add()` itself uses (no TOCTOU where a
 * mutating getter could hand different gates different values) — the
 * identical resulting snapshot object is then passed to every gate's own
 * `add()` call, so no gate ever re-reads the caller's raw `entries`.
 * Each element of `gates` is accepted when it carries the
 * `Symbol.for("bareguard.Gate")` brand and a callable `add`, captured
 * exactly once (see {@link captureGateAdd}) — not by `instanceof Gate`,
 * which fails for a genuine `Gate` instance constructed from a SECOND copy
 * of this package in the same process (a real gate, wrongly rejected).
 * Every element still fails synchronously, before any gate is touched, when it is not
 * gate-like — a malformed fleet list is a caller bug, and rejecting it
 * closed attempts nothing, which is safe. Duplicate-instance rejection
 * (`===` on the array elements) is unaffected — two DIFFERENT gates that
 * merely share the same rwx `agent` identity are not duplicates and are
 * both attempted.
 * @when Reach for this when a harness manages a FLEET of gates (one per agent identity) and needs to apply one learned rwx entry batch to all of them at once, instead of calling each gate's own `add()` by hand and remembering to keep them in sync. For a single gate, call `gate.add()` directly instead.
 * @category rwx
 * @fails Throws an `AggregateError` synchronously, before any gate is touched, when `gates` is not a non-empty array of distinct gate-like objects or `entries` is unreadable/malformed; throws an `AggregateError` after every gate has been attempted when one or more rejected (its `.results` carries every gate's outcome, success and failure alike, and `.failures` names just the failing ones). NOT all-or-nothing: every gate keeps its own tighten-only state, so one gate's rejection never affects the others.
 * @param {Gate[]} gates the fleet — 1..n distinct gate-like objects (see above)
 * @param {Object<string, (string|{letter:string, marker?:string})>} entries
 *   the same shape `gate.add()` accepts — read once, snapshotted, and
 *   applied identically to every gate
 * @returns {Promise<Array<{index:number, gate:string, ok:true}>>} one entry
 *   per gate, in `gates` order (with its own array index, since `gate`
 *   alone does not disambiguate two gates sharing the same identity), when
 *   EVERY gate's `add()` succeeded
 * @throws {AggregateError} when `gates` is not a non-empty array of distinct
 *   gate-like objects, or `entries` is unreadable/malformed (thrown
 *   synchronously, before any gate is attempted) — or, after every gate has
 *   been attempted, when one or more rejected. The thrown `AggregateError`'s
 *   `.errors` holds each failing gate's own thrown `Error` (message intact,
 *   e.g. a tighten-only violation or "gate has been terminated"); its
 *   top-level `.message` and its own `.failures` array
 *   (`{index, gate, message}[]`) both name which gate(s) failed and why —
 *   `index` disambiguates two failing gates that share the same identity
 *   string. Its `.results` array carries the FULL per-index outcome for
 *   every gate in the fleet, success and failure alike, same shape as the
 *   resolved value on full success (`{index, gate, ok, error?}` —
 *   `error` is the failing gate's own `Error.message`, present only when
 *   `ok` is `false`), so a caller can still see which OTHER gates landed
 *   even when the call as a whole throws. A failed gate's own rwx state is
 *   left exactly as `add()` itself leaves it on rejection: unchanged.
 * @example
 * import { Gate, addToGates } from "bareguard";
 * const gates = ["searcher", "booker"].map((agent) => new Gate({
 *   audit: { path: null },
 *   rwx: { agent, agents: { searcher: "r--", booker: "rw-" }, tools: {} },
 *   humanChannel: async () => ({ decision: "deny" }),
 * }));
 * await Promise.all(gates.map((g) => g.init()));
 * const results = await addToGates(gates, { search: "r" });
 * results.every((r) => r.ok); // true — both gates now admit "search"
 */
export async function addToGates(gates, entries) {
  if (!Array.isArray(gates) || gates.length === 0) {
    throw new AggregateError([], "addToGates: gates must be a non-empty array of Gate instances");
  }
  const seen = new Set();
  // `add` is captured here, ONCE per gate, alongside the brand check —
  // never re-read later to invoke it (see captureGateAdd's TOCTOU note).
  const addFns = new Array(gates.length);
  for (let i = 0; i < gates.length; i++) {
    const g = gates[i];
    const addFn = captureGateAdd(g);
    if (addFn === undefined) {
      throw new AggregateError([], "addToGates: every element of gates must be a Gate instance");
    }
    // Conservative: reject duplicate gate instances outright rather than
    // silently double-adding to the same gate — a caller passing the same
    // gate twice is almost certainly a bug (an accidental fleet-building
    // mistake), and double-adding silently is a far more surprising failure
    // mode than a loud, synchronous rejection before anything is attempted.
    if (seen.has(g)) {
      throw new AggregateError([], "addToGates: gates must not contain the same Gate instance twice");
    }
    seen.add(g);
    addFns[i] = addFn;
  }

  // Read `entries` EXACTLY ONCE, same idiom as safeAction()/gate.add()'s own
  // `_addOnce` — a plain-object check, then an own-props-only copy that reads
  // every value exactly once (no TOCTOU between what one gate sees and what
  // the next gate sees from a hostile/mutating getter).
  let entriesUsable;
  try { entriesUsable = isPlainObject(entries) && Object.keys(entries).length > 0; }
  catch { entriesUsable = false; }
  if (!entriesUsable) {
    throw new AggregateError(
      [],
      "addToGates: entries must be a non-empty plain object { key: letter | {letter,marker} }",
    );
  }
  let snapshot;
  try { snapshot = copyOwnSafely(entries); }
  catch {
    throw new AggregateError([], "addToGates: entries could not be read");
  }

  // Attempt EVERY gate, even if an earlier one throws — no short-circuiting.
  // The SAME snapshot object (not the caller's raw `entries`) is handed to
  // every gate's own add(), which does its own full validation/audit/mutate
  // independently. Invoked via the FUNCTION captured once above (not a fresh
  // `gate.add` read) so a getter-backed `add` can't swap functions between
  // validation and invocation; `Reflect.apply` binds it to `gate` as `this`,
  // identical to a normal `gate.add(snapshot)` call.
  const results = new Array(gates.length);
  const failures = [];
  await Promise.all(gates.map(async (gate, i) => {
    const identity = gateIdentity(gate);
    try {
      await Reflect.apply(addFns[i], gate, [snapshot]);
      results[i] = { index: i, gate: identity, ok: true };
    } catch (err) {
      results[i] = { index: i, gate: identity, ok: false, error: err.message };
      failures.push({ index: i, gate: identity, message: err.message, error: err });
    }
  }));

  if (failures.length) {
    const message =
      `addToGates: ${failures.length}/${gates.length} gate(s) rejected: ` +
      failures.map((f) => `[${f.index}] ${f.gate}: ${f.message}`).join("; ");
    const agg = /** @type {AggregateError & {failures: Array<{index:number,gate:string,message:string}>, results: Array<{index:number,gate:string,ok:boolean,error?:string}>}} */ (
      new AggregateError(failures.map((f) => f.error), message)
    );
    agg.failures = failures.map((f) => ({ index: f.index, gate: f.gate, message: f.message }));
    // Full per-index outcome for every gate in the fleet, success and
    // failure alike — same shape the resolved value has on full success.
    // Two gates sharing the same rwx `agent` identity are indistinguishable
    // by `.failures`'/`.errors`' `gate` string alone; `.results[i].index`
    // (and each `.failures[i].index`) disambiguates them, and `.results`
    // additionally lets a caller see which OTHER gates in the same batch
    // landed even though the call as a whole threw.
    agg.results = results;
    throw agg;
  }
  return results;
}
