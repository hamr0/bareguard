// rubric primitive (Module 1: the PURE core) — see docs/product/rubric-prd.md.
//
// A rubric is a signed list of deterministic checks bound to a goal. This module
// validates a spec, fingerprints it, runs the checks over an output, and mints a
// verdict (green | red | stopped) with structured gaps or a fault. It runs no
// model, no command, no git, and NO user regex (Law 5): every comparison is
// bareguard's own code over typed fields, or a number/exit the CALLER measured
// (Law 11). It holds no state and is not wired to the Gate yet.
//
// Day-1 scope only: the judge path (`judged`, `locate`/`verdict`, soft-green,
// `reads`/`agree`) is NOT here. A `judged` check is refused at createRubric as an
// unknown check type, and `checkStep` refuses a `judge` option rather than
// silently ignoring it.
//
// ONE rule table (RULES) drives validation, dispatch AND the exported
// `rubricVocabulary` — the vocabulary cannot drift from what is implemented.

import { createHash } from "node:crypto";
import path from "node:path";
import { resolveWithSymlinks, findSymlinkComponent, within, norm } from "./fs.js";
import { isNonArrayObject } from "./plain-object.js";
import { MAX_DEPTH as FORMULA_MAX_DEPTH } from "./rubric-formula.js";
import { collapseWs, carriesOnEdges, carriesOnEdgesAt, foldCarry, nfcBounded } from "./rubric-carry.js";
import { evaluate, makeEnv, formulaRowsOf, cellsAnswerOf, tableTextOf, tableShaOf, signedProblem, ruleFieldNames, CELLS_RULES, CELLS_GAP_KINDS, FIELD_DOCS, VOCAB_OPS, EXAMPLE_TABLES, DECIMALS_EXAMPLE, DATE_FORMATS, DECIMAL_STYLES, TABLE_MAX_CELLS, TABLE_MAX_CHARS, CLAIM_MAX } from "./rubric-cells.js";
import { evalItemShape, resolveItemPath, cleanPiece, COMPARE_KINDS, UNIQUE_KINDS } from "./rubric-item-shape.js";
import { MONTH_LANGS, MONTH_NAME_MAX } from "./rubric-months.js";
import { parseBound, compareBounds, decideQuote, parseClaimValue, displayCanon, parseClaimText, textPresent, textAfter, textSpanPresent, textSpanAfter } from "./rubric-locate.js";

/**
 * @typedef {Object} Gap
 * A red check, as data for the worker's retry. `key` is `${checkpoint}:${checkId}`
 * and is stable across retries; ordered rules carry `direction`. Lists are bounded. The `cells`/`table`/`diff` rules
 * (docs/product/cells-prd.md) mint gaps with their own `kind`s, `items` (row numbers, `row:Column` cells, column names, or a value the agent itself claimed; as strings;
 * never table cell text), and `measured`/`limit` for a count or a claimed value; the expected answer is never in a gap (it is in `full.expected`).
 * The `itemShape` rule mints `kind`s `missing`, `unreadable`, `not-a-list` (`measured` = the type), `too-many`, `too-many-entries` (`measured`, `limit`: list entries in total), `count-under`, `count-over` (`measured`, `limit`, `direction`), or ONE `item-shape` gap whose `items` are
 * `#<i>:<path>:<reason>` strings (0-based item index, dotted field path, the reason, e.g. `#0:title:too-short:chars:0<1`; `itemsTotal` when cut); names, counts and bounds only, never the worker's values.
 * @property {string} key
 * @property {string} checkpoint
 * @property {string} check the rule name
 * @property {string} id the check id
 * @property {string} [field]
 * @property {string} [kind] for a `cited` check this stays "unsupported"; the reasons ride in `items` (`#<claim>:d<j>:<reason>`, §4.6)
 * @property {string|number} [measured]
 * @property {string|number} [limit]
 * @property {string} [direction]
 * @property {string[]} [items]
 * @property {number} [itemsTotal] set only when `items` (or `keys`, or the per-section gaps of one `sectionWords` check) was truncated
 * @property {string} [section] `sectionWords` only: the signed section name (never clipped)
 * @property {number} [words] `sectionWords` only: the section's measured word count
 * @property {number} [asked] `sectionWords` only: the signed `wordsPerSection`
 * @property {number} [lo] `sectionWords` only: the inclusive lower bound, `ceil(asked * 0.8)`
 * @property {number} [hi] `sectionWords` only: the inclusive upper bound, `floor(asked * 1.2)`
 * @property {string[]} [keys] `allowedKeys` only: the output's own keys that are not allowed (insertion order, clipped, bounded)
 * @property {string[]} [allowed] `allowedKeys` only: the signed allowed keys (never clipped)
 * @property {string[]} [phrases] `carriesAny` only (kind `none-found`): the signed phrases (never clipped, at most 20; `itemsTotal` when cut).
 *
 * @typedef {Object} Decide
 * One signed decide of a `cited` check (§4.6): a VALUE decide `{ valueKind, op?, value | lo+hi, currency and/or unit (money), anchor? }`
 * (without `op` it is bind-only: no `value`/`lo`/`hi`, and without an `anchor` the claim value must equal one of the
 * quote's values), a TEXT decide `{ valueKind: "text", anchor?, until? }` (bind-only; `until` only with an `anchor`), or a PRESENCE decide `{ phrases }`.
 * @property {"number"|"money"|"date"|"time"|"text"} [valueKind]
 * @property {"lt"|"lte"|"gt"|"gte"|"between"} [op] optional on a `cited` value decide (omit it for a bind-only decide)
 * @property {number|string} [value] the bound: a number for `number`/`money`, a string for `date`/`time`
 * @property {number|string} [lo]
 * @property {number|string} [hi]
 * @property {"$"|"€"|"£"|Array<"$"|"€"|"£">} [currency]
 * @property {string|string[]} [unit]
 * @property {string} [anchor]
 * @property {string} [until] text decide only, needs an anchor: the claim value must equal the quote text between the anchor and the first `until` after it
 * @property {"en"|"de"|"fr"|"es"|"it"|"pt"|"nl"} [lang] `date` only (RULED #68): the one signed language whose month names are read; absent = ISO `YYYY-MM-DD` only
 * @property {string[]} [months] `date` only (RULED #68): exactly 12 signed month names, Jan..Dec, for a language not built in; refused with `lang`
 * @property {"."|","} [decimal] `number` and `money` only (RULED #68): the signed decimal mark, default "."
 * @property {string[]} [phrases]
 *
 * @typedef {Object} Claim
 * One claim of a `cited` check's output field: `{ claim, quote, values? }`. `values` (read only when the check signs
 * `decides`; red otherwise) maps `"d<j>"` (j = the decide's 0-based index) to the claim's own bare-string value.
 * @property {string} claim
 * @property {string} quote
 * @property {Object<string, string>} [values]
 *
 * @typedef {Object} Fault
 * An instrument failure (`stopped`): for the runner, never the worker.
 * @property {string} key
 * @property {string} checkpoint
 * @property {string} id
 * @property {"exception"|"liveness"|"missing-measurement"|"unknown-pattern"|"baseline-conflict"|"table-invalid"|"check-invalid"} kind `table-invalid`/`check-invalid`: a `cells`/`table`/`diff` check could not measure (missing or malformed table; unknown column or row, a signed field that cannot apply)
 * @property {string} detail bounded
 * @property {string[]} [inputs] RULED #82, only on a table sha mismatch (`missing-measurement`): the signed names (`spec.inputs`, in spec order) of EVERY table given in `opts.tables` that does not hash to its signed sha256, at most 20; a given table that cannot be read is a `table-invalid` fault, not listed
 * @property {number} [inputsTotal] present only when `inputs` was cut at 20: how many tables mismatch in all
 *
 * @typedef {Object} Check
 * One signed check: `{ id, rule, ...fields }` — the fields are listed per rule in `rubricVocabulary`.
 * @property {string} id
 * @property {string} rule
 * @property {Decide[]} [decides] `cited` only: the signed decides every claim's quote must satisfy (§4.6)
 *
 * @typedef {Object} Rubric
 * A frozen, validated spec (the `createRubric` return value). Same shape as the spec.
 * @property {number} schema
 * @property {string} goal
 * @property {Object<string, {gating: boolean, requiresHuman?: true, accept?: ("live"|"later"), checks: Check[]}>} checkpoints
 *
 * @typedef {Object} EvidenceSpan
 * @property {number} decide index into the check's WHOLE decides list
 * @property {"anchor"|"value"|"currency"|"unit"|"until"|"phrase"} role
 * @property {number} start UTF-16 offset into the entry's `text`, inclusive
 * @property {number} end exclusive: `text.slice(start, end)` is the highlighted string
 * @property {string} [canon] bind-only value spans: the canonical value read there
 * @property {true} [matched] bind-only value spans: this token equals THIS claim's typed value
 *
 * @typedef {Object} EvidenceEntry
 * @property {string} check the check's id, as signed
 * @property {number} claim index into the caller's claims array
 * @property {string} [text] the normalized quote the decides ran on (omitted when the claim is malformed, its quote is then not read, or the normalized quote is over 4000 characters)
 * @property {EvidenceSpan[]} spans sorted by (decide, start); at most 50
 * @property {number} [spansTotal] present only when spans were cut
 *
 * @typedef {Object} TableCell a cell of bareoffice's table() shape (RULED #97)
 * @property {string} text "" for `empty`, `none` and `merged`; a finite number's text for `number`
 * @property {"text"|"number"|"date"|"bool"|"error"|"empty"|"none"|"merged"} kind
 * @property {string} [formula] not read
 *
 * @typedef {Object} Table what `opts.tables[name]` and the table helpers take: a string cell, or a `TableCell`
 * @property {number|null} [headerRow] given by the office form: the header's row. It puts the blank rows back and allows empty or repeated header names
 * @property {(string|TableCell)[]} header
 * @property {{rowNumber: number, cells: (string|TableCell)[]}[]} rows
 *
 * @typedef {Object} CellPlace
 * @property {number} row
 * @property {string} column the header's text
 * @property {number} index the column, from 0
 *
 * @typedef {Object} TableText
 * @property {boolean} ok
 * @property {string[]} [header] when `ok`
 * @property {{rowNumber: number, cells: string[]}[]} [rows] when `ok`
 * @property {CellPlace[]} [noResult] when `ok`: the `none` cells
 * @property {CellPlace[]} [merged] when `ok`: the `merged` cells
 * @property {string} [kind] when not `ok`: "check-invalid", "table-invalid" or "table-too-large"
 * @property {number} [measured]
 * @property {number} [limit]
 *
 * @typedef {Object} CellsAnswer
 * @property {boolean} ok
 * @property {{value?: any, rows?: number[], keys?: any[], values?: any[], totals?: {group: string, total: number}[], bands?: Object<string, string>, days?: Object<string, number>}} [answer] when `ok`: the claim shape, every form filled
 * @property {number[]} [blank] when `ok`
 * @property {{rows: number[], take: number}} [tied] topN, a tie that does not fit
 * @property {number[]} [unknown] formula
 * @property {{row: number, column: string, kind: "unreadable"}[]} [skipped] formula with `unreadable: "skip"`
 * @property {string} [kind] when not `ok`
 * @property {{row: number, column: string}[]} [bad] kind "unreadable-cell"
 * @property {number[]} [rows] the rows of a kind that names rows
 * @property {number} [measured]
 * @property {number} [limit]
 */

/**
 * @typedef {Object} StepResult
 * @property {"green"|"red"|"stopped"} verdict
 * @property {string} checkpoint
 * @property {string} rubricSha
 * @property {string|null} outputSha sha256 (hex) of `opts.outputBytes`, else of a string output's UTF-8 bytes; null for an object output with no `outputBytes`
 * @property {Gap[]} gaps what the worker may see; [] unless red
 * @property {Fault|null} fault the first fault, when stopped
 * @property {{gaps: Gap[], faults: Fault[], evidence: EvidenceEntry[], evidenceTotal?: number, matched: {check: string, phrases: string[], phrasesTotal?: number}[], expected?: Object<string, any>[], matches?: {check: string, rows: number[], unknown: number[], skipped?: {row: number, column: string, kind: "unreadable"}[], rowsTotal?: number, unknownTotal?: number, skippedTotal?: number}[]}} full everything, for the human. `expected` (present only when a `cells`/`table`/`diff` check computed one): one entry `{ check, ...}` per such check with the answer bareguard computed (`value`, `rows`, `totals`, ...). topN: `rows` holds every row that certainly belongs (all n when the tie at the cut fits; every tied row with `ties: "all"`), and `tied: { rows, take }` is set only when the tie does not fit, else null. Lists are cut at 200 entries, and a cut list says so: `rowsTotal`, `valuesTotal`, `totalsTotal`, `bandsTotal`, `daysTotal`, and `tied.rowsTotal` inside `tied` (`cellsAnswer` gives the uncut lists). Never in `gaps`. `evidence` (RULED #66): where each `cited` check that signs `decides` read, one entry per claim (first 100 claims per check; `evidenceTotal` = all such claims in the call, present only when some were cut). Never in `gaps`, never in the audit line. `matched` (RULED #69): one entry `{ check, phrases, phrasesTotal? }` per GREEN `carriesAny` check (the signed phrases found, in signed order, at most 20; `phrasesTotal` only when cut); always present, `[]` when none; never in `gaps`, the audit line or the humanChannel ask. `matches` (RULED #93; present only when a `formula` / `formulaAll` check evaluated): the row numbers where its tree is true (`rows`) and unknown (`unknown`), at most 100,000 row numbers in the two together over the call (`rowsTotal` / `unknownTotal` when cut), on green and red; a `formula` check that signs `unreadable: "skip"` (RULED #95) also has `skipped`, the `{ row, column, kind: "unreadable" }` cells of the rows it left out (never cell text), at most 100,000 of them over the call, counted apart from `rows` / `unknown` (`skippedTotal` when cut); never in `gaps`, the audit line or the humanChannel ask.
 * @property {Object<string, {baseline:number, baselineSource:{anchor:string, route:string}}>} baselines seed baselines this call measured, for the caller/gate to record
 * @property {Object<string, {count:number, sha256:string}>} callerItems caller item lists this call used (count + sha256 of the JSON list), for the audit
 */

// --- constants ---------------------------------------------------------------

const MAX_NAME_LEN = 128; // ids, checkpoint ids, field names (they land in keys and audit lines)
const SOURCE_CAP_BYTES = 5 * 1024 * 1024; // PRD §4.2 / ruling 2026-10-06 #7
const QUOTE_WORK_CAP = 128 * 1024 * 1024; // `cited`: distinct quotes x normalized source length (UTF-16 units) searched per check; over it = red too-many. Deterministic, never a clock (Law 8)
export const MAX_ITEMS = 20; // offender-list bound in a gap
const EVIDENCE_CLAIMS = 100; // RULED #66: claims per `cited` check that get an evidence entry
const EVIDENCE_SPANS = 50; // RULED #66: spans per evidence entry
const MATCH_ENTRIES = 100_000; // RULED #93: what `full.matches` holds over one call, once for the `rows` and `unknown` row numbers together and once more for `skipped` cells (RULED #95), so long row lists never empty `skipped`
const QUOTE_MAX_CHARS = 4000; // `cited` with `decides`: a normalized quote over this is `quote-too-long` (bounds the extraction work; §4.6)
const CLIP = 120; // a caller-MEASURED / output-derived string inside a gap (never a signed one)
const MAX_SIGNED_LEN = 1000; // a signed name/phrase/value is refused past this at createRubric, so it rides a gap UNCLIPPED
const FAULT_DETAIL_CLIP = 200;
export const MAX_LIST = 100_000; // caller/output list we will walk (each filesChanged path costs an lstat)
const MAX_SNAPSHOT_DEPTH = 16;
// RULED #93: a formula `where` costs TWO levels per tree node (`args` array + object), so its subtree gets its own budget, enough for
// checkFormula to refuse a too-deep tree itself (at MAX_DEPTH + 1). Every other value keeps the limit above.
const FORMULA_WHERE_LEVELS = 2 * FORMULA_MAX_DEPTH + 4;
const RESERVED_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const FOUNDATIONAL_IDS = new Set(["happened", "clean", "agree", "signed"]);
const SHA_HEX = /^[0-9a-f]{64}$/;

// --- small helpers -----------------------------------------------------------

function fail(where, msg) {
  const e = new Error(`invalid rubric: ${where} ${msg}`);
  /** @type {any} */ (e).path = where;
  return e;
}

export function clip(s, n = CLIP) {
  let str = typeof s === "string" ? s : String(s);
  if (str.length <= n) return str;
  let end = n;
  const c = str.charCodeAt(end - 1);
  if (c >= 0xd800 && c <= 0xdbff) end--; // never cut a surrogate pair in half
  return str.slice(0, end);
}

function sha256Hex(data) {
  return createHash("sha256").update(data).digest("hex");
}

function blank(s) {
  return typeof s !== "string" || s.trim() === "";
}

function deepFreeze(o) {
  if (o !== null && typeof o === "object" && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const k of Object.keys(o)) deepFreeze(o[k]);
  }
  return o;
}

// --- snapshot + canonical form + sha ----------------------------------------

/**
 * Deep copy a JSON-shaped value onto NULL-PROTOTYPE objects. Refuses (throws)
 * anything not plain JSON data: undefined, NaN/±Infinity, bigint, functions,
 * symbols, class instances, `__proto__`/`constructor`/`prototype` keys, a hostile
 * getter/Proxy that throws, or nesting past MAX_SNAPSHOT_DEPTH (which also bounds
 * a cycle). Every value is read exactly once, so later validation sees what the
 * hash saw.
 */
function snapshot(v, where, depth, max = MAX_SNAPSHOT_DEPTH) {
  if (depth > max) throw fail(where, "is nested too deeply (or cyclic)");
  if (v === null) return null;
  const t = typeof v;
  if (t === "string" || t === "boolean") return v;
  if (t === "number") {
    if (!Number.isFinite(v)) throw fail(where, "must be a finite number, not NaN/Infinity");
    return v;
  }
  if (t !== "object") throw fail(where, `has an unsupported type (${t})`);
  try {
    if (Array.isArray(v)) {
      const out = [];
      const len = v.length;
      if (!Number.isInteger(len) || len > MAX_LIST) throw fail(where, "is an array that is too long");
      for (let i = 0; i < len; i++) out.push(snapshot(v[i], `${where}[${i}]`, depth + 1, max));
      return out;
    }
    const proto = Object.getPrototypeOf(v);
    if (proto !== Object.prototype && proto !== null) throw fail(where, "must be a plain object");
    const out = Object.create(null);
    const op = Object.getOwnPropertyDescriptor(v, "op")?.value;
    const formula = op === "formula" || op === "formulaAll";
    for (const k of Object.keys(v)) {
      if (RESERVED_KEYS.has(k)) throw fail(`${where}.${k}`, "is a reserved key name");
      // extended at most ONCE on a path (max is still the default), so a cycle through `where` stays bounded
      const childMax = formula && k === "where" && max === MAX_SNAPSHOT_DEPTH ? depth + 1 + FORMULA_WHERE_LEVELS : max;
      out[k] = snapshot(v[k], `${where}.${k}`, depth + 1, childMax);
    }
    return out;
  } catch (e) {
    if (e instanceof Error && /** @type {any} */ (e).path !== undefined) throw e;
    throw fail(where, `is unreadable (${clip(e instanceof Error ? e.message : "threw")})`);
  }
}

function canon(v) {
  if (v === null) return "null";
  if (Array.isArray(v)) return "[" + v.map(canon).join(",") + "]";
  if (typeof v === "object") {
    return "{" + Object.keys(v).sort().map((k) => JSON.stringify(k) + ":" + canon(v[k])).join(",") + "}";
  }
  return JSON.stringify(v);
}

const BRANDED = new WeakSet(); // objects returned by createRubric()
const SHA_CACHE = new WeakMap();

/**
 * The fingerprint a human signs: sha256 (hex) over a CANONICAL serialization of
 * the whole spec — JSON with object keys sorted by UTF-16 code unit at every
 * depth, arrays in order, no whitespace. So key order never matters and any
 * changed value does. Accepts a raw spec or a `createRubric` result (same hash).
 * @param {object} spec
 * @returns {string}
 * @when Reach for this to get the fingerprint of a rubric spec — the value the human signs and the gate verifies — or to check that a harness's projection of a larger signed spec hashes the same fields. It covers EVERYTHING in the spec (goal, inputs, judge identity, every check), so any edit forces a re-sign.
 * @category rubric
 * @signature rubricSha(spec: object) => string
 * @fails Throws on a spec that is not plain JSON data: undefined, NaN/Infinity, a function/bigint/symbol, a class instance, a `__proto__`/`constructor`/`prototype` key, a throwing getter or Proxy, or nesting past 16 levels. Canonical form: sorted keys, JSON scalars; `-0` hashes as `0`. It does NOT validate the spec's meaning — that is `createRubric`.
 * @example
 * import { rubricSha } from "bareguard";
 * rubricSha({ schema: 1, goal: "g", checkpoints: {} }) === rubricSha({ checkpoints: {}, goal: "g", schema: 1 }); // true
 */
export function rubricSha(spec) {
  if (spec !== null && typeof spec === "object" && SHA_CACHE.has(spec)) return SHA_CACHE.get(spec);
  const copy = BRANDED.has(/** @type {object} */ (spec)) ? spec : snapshot(spec, "spec", 0);
  const sha = sha256Hex(canon(copy));
  if (BRANDED.has(/** @type {object} */ (spec))) SHA_CACHE.set(/** @type {object} */ (spec), sha);
  return sha;
}

// --- the rule table ----------------------------------------------------------

const STRICT = { type: "boolean", required: false, default: false };
const FIELD = { type: "name", required: true, nonBlank: true, maxLength: MAX_NAME_LEN };
const COUNT = { type: "integer", required: true, min: 1, max: null };
// RULED #81: `maxListItems` alone signs 0 ("no bullets"); every other count field keeps COUNT (min 1)
const COUNT_FROM_ZERO = { type: "integer", required: true, min: 0, max: null };
const LIST = { type: "string-list", required: true, minItems: 1, itemType: "string", nonBlank: true, itemMaxLength: MAX_SIGNED_LEN };
// RULED #74: `in`/`notIn` opt-in case fold (toLowerCase on both sides, whole-value equality; absent or false = exact, byte-for-byte as before)
const IGNORE_CASE = { type: "boolean", required: false, default: false };
// a worked example, run through checkStep by the tests: `output` is green against `check`
const IN_EXAMPLE = (rule, value) => ({ check: { id: "first-line", rule, field: "firstLine", values: ["approved."], ignoreCase: true }, output: { firstLine: value } });
const OPT_LIST = { ...LIST, required: false };
// RULED #69: `carriesAny` phrases are matched on word edges, so the signer's list is tighter than LIST (see checkCarryPhrases).
const CARRY_PHRASES = { type: "string-list", required: true, minItems: 1, maxItems: 50, itemType: "string", nonBlank: true, itemMaxLength: 200, carryPhrases: true };
const NONE_EXIT = { type: "integer", required: false };
// `text` on EVERY check is the signer's explanation only (Law 6): optional, a string, never decides.
const EXPLAIN = { type: "explanation", required: false };
const DIRECTION = { type: "enum", required: true, enum: ["lower-is-better", "higher-is-better"] };

// `decides` on `cited` (§4.6, RULED #46): a list of objects, each ONE of two shapes. The descriptor lists both shapes'
// fields (same field descriptors as everywhere) plus the conditions between them; `describeRule` and the validator
// are both driven by it, so neither can drift from the other.
const MAX_DECIDES = 10;
const DECIDE_BOUND = { type: "bound", required: false };
const DECIDES = {
  type: "decide-list",
  required: false,
  minItems: 1,
  maxItems: MAX_DECIDES,
  shapes: {
    value: {
      fields: {
        valueKind: { type: "enum", required: true, enum: ["number", "money", "date", "time", "text"] },
        op: { type: "enum", required: false, enum: ["lt", "lte", "gt", "gte", "between"] },
        value: DECIDE_BOUND,
        lo: DECIDE_BOUND,
        hi: DECIDE_BOUND,
        currency: { type: "enum", required: false, enum: ["$", "€", "£"], list: { max: 3 } },
        unit: { type: "string", required: false, maxLength: 100, list: { max: 10 } },
        anchor: { type: "string", required: false, maxLength: MAX_SIGNED_LEN },
        until: { type: "string", required: false, maxLength: MAX_SIGNED_LEN },
        lang: { type: "enum", required: false, enum: [...MONTH_LANGS] },
        months: { type: "string-list", required: false, exactItems: 12, itemMaxLength: MONTH_NAME_MAX, monthNames: true },
        decimal: { type: "enum", required: false, enum: [".", ","], default: "." },
      },
      // valueKind "text" holds only these fields (bind only); the validator refuses every other field of this shape on it
      textFields: ["valueKind", "anchor", "until"],
      conditions: [
        "op may be omitted (a bind-only decide: then value, lo and hi are refused, and without an anchor the claim value must equal one of the quote's values)",
        "an op decide: between needs lo and hi (lo <= hi) and forbids value; the other ops need value and forbid lo and hi",
        "valueKind text is bind-only: it refuses op, value, lo, hi, currency and unit, and the claim value is a non-empty string of at most 200 characters",
        "until is allowed only on a text decide that also signs an anchor: the claim value must then equal, case-insensitively, the quote text between the anchor and the first until after it",
        "money needs at least one of currency or unit (both are allowed; each takes one value or a list); currency and unit are refused on any other valueKind",
        "lang (no default: absent = ISO YYYY-MM-DD only) and months (a signed list of exactly 12 month names, Jan..Dec) are date only and mutually exclusive; decimal (\".\" default, or \",\") is number and money only",
      ],
    },
    presence: {
      fields: { phrases: LIST, any: { type: "boolean", required: false, default: false }, edges: { type: "boolean", required: false, default: false } },
      conditions: [
        "a presence decide holds phrases and the optional booleans any and edges, nothing else",
        "any: true is green when AT LEAST ONE phrase is in the quote (red kind none-found, item #<i>:d<j>:none-found, no phrase in it); absent or false = every phrase must be there (red phrase-missing)",
        "edges: true matches each phrase on word edges like carriesAny (case-insensitive, a phrase space matches any whitespace run; so Changed is not found in unchanged); absent or false = substring, case-insensitive; either way a cited decide compares characters as stored, without the NFC carriesAny applies; with edges every phrase follows carriesAny's phrase rules (starts and ends with a letter or digit, only single ASCII spaces inside, unique ignoring case)",
      ],
      // RULED #79: a worked example, run GREEN through checkStep by the tests (the `input` text is the signed `offers` input, its sha256 goes in spec.inputs)
      example: {
        input: { name: "offers", text: "### Fixed\n- **Plain panel words**: the terminal outcome is unchanged." },
        check: { id: "release-heading", rule: "cited", claims: "claims", source: "offers", decides: [{ phrases: ["Added", "Changed", "Fixed"], any: true, edges: true }] },
        output: { claims: [{ claim: "Fixed", quote: "### Fixed" }] },
      },
    },
  },
  conditions: ["each decide is exactly one shape (value or presence); a claim must carry a string in values.d<j> for every value decide, any valueKind, with or without op, text included; j indexes the whole decides list"],
};

// `itemShape` (RULED #83): the field specs of one item. ONE descriptor drives validation, the vocabulary and the description.
/**
 * Every reason word a red item can end in. A signed field name equal to one would make two different reds print the same item string
 * (a field named `missing` vs an unknown key), so createRubric refuses such a name at every nesting level. The ONE list.
 */
const RESERVED_REASON_WORDS = Object.freeze([
  "missing", "unknown-field", "wrong-type", "too-short", "too-long", "under", "over", "not-one-of", "bad-number", "bad-money", "bad-date",
  "bad-time", "bad-url", "item-not-object", "unreadable", "not-a-list", "count-under", "count-over", "too-many", "duplicate", "wrong-value",
  "compare-failed", "compare-unlike", "missing-when", "duplicate-of", // RULED #85
]);
const NAME_FORBIDDEN_CHARS = Object.freeze([".", ":", "[", "]"]); // a signed field name holds none of these (they separate the path in a red item)
const MAX_ITEM_FIELDS = 50; // field names in ONE `fields` object
const MAX_ITEM_FIELDS_TOTAL = 200; // field specs across the whole check, every nesting level
export const MAX_LIST_ENTRIES = 10_000; // entries in ONE list (above it: red too-many, none read)
export const MAX_TOTAL_ENTRIES = 1_000_000; // list entries in ONE itemShape check, every list of every item counted by multiplicity (above it: whole-field too-many-entries, none read; RULED #91)
const MAX_ITEM_OBJECT_DEPTH = 2; // object levels below the item: item -> object -> object is the most
const ITEM_MIN = { type: "integer", required: false, min: 0 };
const ITEM_MAX = { type: "integer", required: false, min: 1 };
const DV = DECIDES.shapes.value.fields;
// `number` `quantity` (RULED #87): one number read out of a sentence-like string. Validated by checkQuantity.
const ITEM_QUANTITY = {
  type: "item-quantity",
  required: false,
  keys: { unit: DV.unit, decimal: DV.decimal },
  example: {
    check: { id: "heights", rule: "itemShape", field: "items", fields: { name: { kind: "text", required: true, minChars: 1 }, ft: { kind: "number", required: true, quantity: { unit: "ft" }, gt: 1000 } } },
    output: { items: [{ name: "Burj Khalifa", ft: "828 m (2,717 ft)" }] },
  },
};
const ITEM_KIND_FIELDS = {
  text: { minChars: ITEM_MIN, maxChars: ITEM_MAX, minWords: ITEM_MIN, maxWords: ITEM_MAX },
  number: { min: { type: "number", required: false }, max: { type: "number", required: false }, gt: { type: "number", required: false }, lt: { type: "number", required: false }, fromText: { type: "boolean", required: false, default: false }, quantity: ITEM_QUANTITY },
  oneOf: { values: { type: "string-list", required: true, minItems: 1, maxItems: 50, itemType: "string", nonBlank: true, itemMaxLength: MAX_SIGNED_LEN, unique: true }, ignoreCase: IGNORE_CASE },
  money: { currency: DV.currency, unit: DV.unit, decimal: DV.decimal, min: DECIDE_BOUND, max: DECIDE_BOUND, gt: DECIDE_BOUND, lt: DECIDE_BOUND },
  date: { lang: DV.lang, months: DV.months, min: DECIDE_BOUND, max: DECIDE_BOUND, gt: DECIDE_BOUND, lt: DECIDE_BOUND },
  time: { min: DECIDE_BOUND, max: DECIDE_BOUND, gt: DECIDE_BOUND, lt: DECIDE_BOUND },
  url: {},
  boolean: { equals: { type: "boolean", required: false } },
  object: { fields: { type: "item-fields", required: true, nested: true } },
  list: { of: { type: "item-of", required: true }, minEntries: { type: "integer", required: false, min: 0, max: MAX_LIST_ENTRIES }, maxEntries: { type: "integer", required: false, min: 1, max: MAX_LIST_ENTRIES }, unique: { type: "boolean", required: false, default: false } },
};
const ITEM_OF_KINDS = ["text", "number", "oneOf", "money", "date", "time", "url", "boolean"]; // the kinds a list's `of` may take (never object or list)
const MAX_ITEM_COMPARES = 20; // `compare` entries in one itemShape check (RULED #85)
const MAX_ITEM_UNIQUE = 20; // `uniqueBy` entries
const MAX_UNIQUE_FIELDS = 5; // paths in one `uniqueBy` key
const COMPARE_OPS = Object.freeze(["=", "!=", "<", "<=", ">", ">="]);
// `requiredWhen` (RULED #85): a field is required only when a sibling text / oneOf field holds one of the signed values. Validated against its siblings in checkItemFields.
const ITEM_WHEN = {
  type: "item-when",
  required: false,
  keys: { field: { type: "name", required: true }, in: { type: "string-list", required: true, minItems: 1, maxItems: 50, itemType: "string", nonBlank: true, itemMaxLength: MAX_SIGNED_LEN, unique: true }, ignoreCase: IGNORE_CASE },
  triggerKinds: ["text", "oneOf"],
  example: {
    check: { id: "refund-approver", rule: "itemShape", field: "items", fields: { status: { kind: "oneOf", required: true, values: ["approved", "refund", "rejected"] }, approver: { kind: "text", requiredWhen: { field: "status", in: ["refund"] }, minChars: 1 } } },
    output: { items: [{ status: "approved" }, { status: "refund", approver: "Dana" }] },
  },
};
const ITEM_FIELDS = {
  type: "item-fields",
  required: true,
  maxFields: MAX_ITEM_FIELDS,
  maxTotalFields: MAX_ITEM_FIELDS_TOTAL,
  maxObjectDepth: MAX_ITEM_OBJECT_DEPTH,
  common: { kind: { type: "enum", required: true, enum: Object.keys(ITEM_KIND_FIELDS) }, required: { type: "boolean", required: false, default: false }, requiredWhen: ITEM_WHEN },
  kinds: ITEM_KIND_FIELDS,
  reservedNames: RESERVED_REASON_WORDS,
  nameForbiddenChars: NAME_FORBIDDEN_CHARS,
  nameMaxLength: MAX_NAME_LEN,
  conditions: [
    `fields maps a field name to its spec: 1 to 50 names, each a non-blank string of at most 128 characters that holds no ".", ":", "[" or "]" (they separate the path in a red item) and is not a reserved reason word (${RESERVED_REASON_WORDS.join(", ")}); at most 200 field specs across the whole check, nested ones included`,
    "a spec is { kind, required?, ...the kind's options }; required defaults to false (an absent optional field is fine; a present one is still checked); an option the kind does not list is refused",
    "text: a string; minChars/maxChars count Unicode code points, minWords/maxWords count whitespace-separated runs; each min must be <= its max",
    "number: a finite JS number; with fromText: true a string is ALSO read (\"166\", \"1,234.50\"; the cells number reader; a string it rejects is bad-number), without it a string is wrong-type; null is wrong-type",
    "number quantity (RULED #87, opt-in, refused together with fromText: true): { unit?, decimal? } reads ONE number out of a sentence-like string and never changes it. A JS number is accepted as is, EXCEPT with a signed unit (RULED #90): then a JS number is bad-number, because it carries no unit (without unit it is still accepted). With unit (a non-blank string of at most 100 characters, or 1 to 10 unique ones; a space inside is an exact multi-piece phrase like \"kWh/100 km\"): the string is split on spaces, a piece is cleaned for matching (a trailing citation [digits] stripped, then leading ( [ and trailing ) ] , ; . stripped, repeated), and every occurrence of a signed unit (whole pieces, case-sensitive: \"m\" never matches \"mm\", \"m2\" or \"3.5mm\") needs a clean number as the cleaned piece just before it; no occurrence, a missing or unclean number before one (\"74-76\"), or two different values is bad-number, the same value repeated is one value, all other text is ignored. An earlier number (ANY cleaned piece that holds a digit and no letter (\"5%\", \"$5\", \"5-6\" count) before the number, other than the number of another matched occurrence) is bad-number unless both a separator (the number's piece starts with ( or [, or a piece from the earlier number on ends with , ; ) or ]) and a letter piece between clear it: \"1 234 kg\", \"2 up to 3 cm\" are red, \"94 ft (29 m)\" reads 29. Without unit: trailing . , ; are stripped from each piece and nothing else (brackets stay, so \"(5)\" is bad-number), then pieces with a letter are text, pieces without a digit are skipped, a piece with a digit and no letter must be a clean number, and exactly one such piece must exist, else bad-number. decimal \".\" (default) reads like fromText (\"1,234.5\", an optional sign and one currency symbol); decimal \",\" makes \",\" the decimal mark and \".\" the thousands group (\"15,1\"; \"93.500\" is 93500). A string over 200 characters is bad-number. min/max/gt/lt, compare and uniqueBy run on the number read",
    "oneOf: a string equal to one of values (1 to 50 distinct non-blank strings); ignoreCase folds both sides with toLowerCase and refuses values equal after folding",
    "money: a string that reads, whole, as ONE money value like a cited money decide (currency and/or unit, at least one; decimal \",\" optional); min/max bound the amount",
    "date: a string that reads, whole, as ONE date: ISO YYYY-MM-DD unless lang or months (exclusive) is signed, like a cited date decide; min/max are ISO date strings",
    "time: a string that reads, whole, as ONE time like a cited time decide: 24-hour H:MM or HH:MM (\"14:30\"), or 12-hour h:mm with hour 1-12 and the meridiem in UPPER case, AM or PM (\"2:30 PM\"); strict, so \"2:30 pm\", \"2:30PM\" and \"14:30:00\" are bad-time; min/max are time strings in those same forms",
    "url: a string that is an absolute http: or https: URL with a non-empty host and no whitespace inside",
    "boolean: JSON true/false only; the words true/false/yes/no and 0/1 are wrong-type (nothing is inferred); equals: true|false means a boolean value that is not that is wrong-value",
    `list: an array of scalar entries, each read as the kind of of (of: { kind: ${ITEM_OF_KINDS.map((k) => JSON.stringify(k)).join(" | ")}, ...that kind's own options }, never object or list, no required); minEntries (>= 0) and maxEntries (>= 1, not below minEntries) bound the entry count (a red is count-under or count-over and the entries are not read then); more than ${MAX_LIST_ENTRIES} entries is too-many, none read; unique: true makes an entry equal to an EARLIER one (by its read value: text exact, number by value, money by currency (or unit) and amount, date/time canonical, oneOf folded when ignoreCase, boolean by its value) a duplicate; a red entry is #<i>:<field>[<j>]:<reason>, spelled as its kind's own reason; the list counts as one field spec and its of as one more`,
    "object: a plain object whose own fields follow the nested fields (same grammar); an object may hold an object, but nesting more than 2 object levels below the item is refused at the offending kind",
    "number, money, date and time may sign bounds: min and max are INCLUSIVE, gt (strictly greater) and lt (strictly less) are exclusive; the red is under or over for either; min with gt, or max with lt, is refused, and so is an empty range (a lower bound at or above the upper one when either is exclusive, above it when both are inclusive)",
    "an absent field (or one whose value is undefined) is missing when required and fine when optional; null is wrong-type, never absent; required means present only: a required or optional text field accepts \"\" and whitespace-only unless minChars is signed (sign required: true with minChars: 1 for a non-empty title)",
    "for money, date and time the WHOLE trimmed string must be exactly one value: surrounding words, a second value or a string over 200 characters is red",
    'requiredWhen: { field, in: [...], ignoreCase? } on a field (never together with required: true, never on the of of a list): the field is required only when the SIBLING field named field (same fields object, a text or oneOf kind, not the field itself) holds a value equal to one of in (1 to 50 distinct non-blank strings; whole-value and case-sensitive unless ignoreCase: true, which folds both sides with toLowerCase and refuses values equal after folding; against a oneOf trigger every in value must be one of its values); a trigger that is absent, null, the wrong type or unreadable does not match; a matching trigger with the field absent is #<i>:<field>:missing-when:<trigger> (the trigger NAME, never a value); a present field is checked as ever',
  ],
};
const ITEM_COMPARE = {
  type: "item-compare",
  required: false,
  maxEntries: MAX_ITEM_COMPARES,
  ops: COMPARE_OPS,
  kinds: COMPARE_KINDS,
  conditions: [
    `a non-empty list of at most ${MAX_ITEM_COMPARES} entries, each exactly { field, op, to } (no other key, no repeated entry): "field op to" is read left to right, so { field: "Due date", op: ">=", to: "Invoice date" } is Due date >= Invoice date; op is one of ${COMPARE_OPS.join(" ")}`,
    'field and to are paths to signed scalar fields of ONE item: a signed name, or names joined by "." into object fields (values.price; 1 to 3 segments; a name may hold spaces); a path through a list, or ending in an object or list, is refused; field and to must differ',
    `each side is one of ${COMPARE_KINDS.join(", ")} and both sides are the SAME kind; two money sides must sign identical currency and unit sets (date sides may differ in lang or months, number sides in fromText: parsed values are compared)`,
    "the PARSED values are compared (a number, a money amount, a date, a time), never the raw text; -0 equals 0",
    "an entry is skipped when either side did not parse in that item: missing, wrong-type (null too), bad-number, bad-money, bad-date, bad-time or unreadable (the field's own red already says so); a side red only on a bound (under, over) is still compared, so both reds appear",
    "two money sides read with different currency symbols or unit texts (possible only when a side signs several) are #<i>:<field>:compare-unlike:<op>:<to> whatever the op; a failed comparison is #<i>:<field>:compare-failed:<op>:<to>; neither carries a value; they follow all of an item's field reds, in the signed order of the list",
  ],
  example: {
    check: { id: "invoice-dates", rule: "itemShape", field: "items", fields: { "Invoice number": { kind: "text", required: true, minChars: 1 }, "Invoice date": { kind: "date", required: true }, "Due date": { kind: "date", required: true } }, compare: [{ field: "Due date", op: ">=", to: "Invoice date" }] },
    output: { items: [{ "Invoice number": "A-1", "Invoice date": "2026-03-01", "Due date": "2026-03-10" }] },
  },
};
const ITEM_UNIQUE = {
  type: "item-unique",
  required: false,
  maxEntries: MAX_ITEM_UNIQUE,
  maxFields: MAX_UNIQUE_FIELDS,
  kinds: UNIQUE_KINDS,
  keys: { fields: { type: "string-list", required: true, minItems: 1, maxItems: MAX_UNIQUE_FIELDS }, ignoreCase: IGNORE_CASE },
  conditions: [
    `a non-empty list of at most ${MAX_ITEM_UNIQUE} entries, each { fields, ignoreCase? }: no two ITEMS of the list may hold the same key; each entry is its own rule (two entries are not one combined key); a repeated entry (same fields in order, same ignoreCase) is refused`,
    `fields is a COMPOUND key of 1 to ${MAX_UNIQUE_FIELDS} paths (the same path grammar as compare, no path twice), each a signed scalar of kind ${UNIQUE_KINDS.join(", ")}; a list or object is refused`,
    "keys are compared like a list's unique: text exact, number by value (-0 is 0), money by currency or unit AND amount, date and time by their canonical value, oneOf folded when the field signs ignoreCase, url trimmed, boolean by value; the entry's ignoreCase: true additionally folds text and oneOf parts with toLowerCase (refused when the entry holds none); the default is exact",
    "an item is left out of an entry when any of its key fields did not parse (missing, wrong-type, bad-number, bad-money, bad-date, bad-time, unreadable); a value that was read but is red on a bound or limit still takes part",
    "a later item with a key an EARLIER item already held is #<j>:duplicate-of:<i>:<k>, an item-level red (no field path): i is the FIRST item that held the key (the first holder is never red) and k the entry's index in the list; no value is carried",
  ],
  example: {
    check: { id: "flights", rule: "itemShape", field: "items", minItems: 3, maxItems: 3, fields: { airline: { kind: "text", required: true, minChars: 1 }, flight: { kind: "text", required: true, minChars: 1 }, price: { kind: "money", required: true, currency: ["$"] } }, uniqueBy: [{ fields: ["airline", "flight"] }] },
    output: { items: [{ airline: "KL", flight: "641", price: "$310" }, { airline: "AF", flight: "641", price: "$300" }, { airline: "KL", flight: "642", price: "$290" }] },
  },
};

const OK = Object.freeze({});

function red(kind, more = {}) {
  return { gap: { kind, ...more } };
}
function stop(kind, detail) {
  return { fault: { kind, detail: clip(detail, FAULT_DETAIL_CLIP) } };
}

// ---- reading the output (a failure here is RED, Law 1) ----

function readField(ctx, name) {
  try {
    if (!Object.hasOwn(ctx.fields, name)) return { missing: true };
    return { value: ctx.fields[name] };
  } catch {
    return { unreadable: true };
  }
}

/** The field as a string, or a red result. `base` carries limit/direction for ordered rules. */
function textField(ctx, name, base = {}) {
  const r = readField(ctx, name);
  if (r.unreadable) return red("unreadable", base);
  if (r.missing) return red("missing", base);
  if (typeof r.value !== "string") return red("wrong-type", { ...base, measured: typeName(r.value) });
  return { text: r.value };
}

export function typeName(v) {
  if (v === null) return "type:null";
  try {
    if (Array.isArray(v)) return "type:array";
  } catch {
    // a revoked Proxy: Array.isArray throws on it; it is an object for the message
  }
  return `type:${typeof v}`;
}

function describeNumber(v) {
  return typeof v === "number" ? String(v) : typeName(v); // "NaN", "Infinity", "-Infinity" or "type:string"
}

// ---- text rules ----

function splitLines(text) {
  return text.split(/\r?\n/);
}

function stripLeadingHashes(line) {
  let i = 0;
  while (i < line.length && line.charCodeAt(i) === 35) i++; // '#'
  return i === 0 ? line : line.slice(i).trimStart();
}

/**
 * `markers` true = count a leading '#' run as a word (only `maxWords` strict does);
 * false = strip it (forgiving, and `minWords` in BOTH modes). The raw count is never
 * below the stripped one, so strict can only make `maxWords` stricter, and `minWords`
 * strict is exactly forgiving: strict is never the looser result in either direction.
 */
function countWords(text, markers) {
  let n = 0;
  for (const line of splitLines(text)) {
    const s = (markers ? line : stripLeadingHashes(line)).trim();
    if (s !== "") n += s.split(/\s+/).length;
  }
  return n;
}

/** Words on ONE line, forgiving (a leading '#' run is not a word). */
function lineWords(line) {
  const s = stripLeadingHashes(line).trim();
  return s === "" ? 0 : s.split(/\s+/).length;
}

function countNonEmptyLines(text) {
  let n = 0;
  for (const line of splitLines(text)) if (line.trim() !== "") n++;
  return n;
}

/**
 * Strip ONE leading ordered-list marker from an already-trimmed string: ASCII digits, then '.' or ')',
 * then at least one space/tab, then a non-empty rest ("1. Work" -> "Work", "2) Skills" -> "Skills").
 * Anything else comes back unchanged: "2024 results", "1.5 Skills", "1.Work", "1." , "a) X", "**1.** X".
 * Linear charCodeAt scan (no regex).
 */
function stripListMarker(s) {
  let i = 0;
  while (i < s.length && s.charCodeAt(i) >= 48 && s.charCodeAt(i) <= 57) i++;
  if (i === 0 || i >= s.length) return s;
  const d = s.charCodeAt(i);
  if (d !== 46 && d !== 41) return s; // '.' or ')'
  i++;
  const ws = i;
  while (i < s.length && (s.charCodeAt(i) === 32 || s.charCodeAt(i) === 9)) i++;
  if (i === ws || i >= s.length) return s; // no whitespace after the marker, or nothing after it
  return s.slice(i);
}

/**
 * Is ONE line, trimmed at both ends, a list item (RULED #73)? A bullet ('-', '*', '+' or U+2022), then at least one
 * space/tab, then non-empty text; or an ordered marker `stripListMarker` accepts. The ordered shape is
 * `stripListMarker`'s own (no second reader). Constant work per line.
 */
function isListItem(s) {
  if (s.length < 3) return false;
  const c = s.charCodeAt(0);
  if (c === 45 || c === 42 || c === 43 || c === 0x2022) {
    const w = s.charCodeAt(1);
    return w === 32 || w === 9; // `s` is trimmed at both ends, so text follows the blank run
  }
  return stripListMarker(s) !== s;
}

/**
 * Outer list items (RULED #73): the item lines whose indent (`length - trimStart().length`, tabs not expanded)
 * equals the smallest indent among all item lines. Non-item lines never set that indent. One pass over the lines,
 * no regex on the text, no per-line rescan.
 */
function countOuterListItems(text) {
  let min = Infinity;
  let n = 0;
  for (const line of splitLines(text)) {
    const lead = line.trimStart();
    if (!isListItem(lead.trimEnd())) continue;
    const indent = line.length - lead.length;
    if (indent < min) {
      min = indent;
      n = 1;
    } else if (indent === min) n++;
  }
  return n;
}

/** Forgiving heading line (PRD §4.1): '#'-run, trailing ':' stripped, trimmed, lowercased. "" = not a heading. */
function forgivingHeading(line) {
  let s = stripLeadingHashes(line).trimEnd();
  if (s.endsWith(":")) s = s.slice(0, -1);
  return s.trim().toLowerCase();
}

/**
 * The forgiving comparable keys of ONE line (empty = not a heading). Always the plain key (`forgivingHeading`).
 * A line whose first char is '#' (the same '#'-run `stripLeadingHashes` recognizes) ALSO carries the key with
 * ONE leading ordered-list marker stripped, when that differs: "## 1. Work History" -> ["1. work history",
 * "work history"]. A bare line carries only the plain key. A name matches the line if EITHER key equals it.
 */
function forgivingKeys(line) {
  const h = forgivingHeading(line);
  if (h === "") return [];
  if (line.charCodeAt(0) === 35) {
    const m = stripListMarker(h);
    if (m !== h && m !== "") return [h, m];
  }
  return [h];
}

/**
 * Strict ATX heading: after `#{1,6}` and one or more spaces, the REST of the line is
 * the heading text, exactly (no closing-`#` stripping, no trimming). null when the line
 * is not one, or the rest is empty. Hand-coded and linear (no backtracking regex).
 */
function strictHeading(line) {
  let h = 0;
  while (h < line.length && line.charCodeAt(h) === 35) h++;
  if (h < 1 || h > 6 || line.charCodeAt(h) !== 32) return null;
  let s = h;
  while (line.charCodeAt(s) === 32) s++;
  return s >= line.length ? null : line.slice(s);
}

/**
 * The comparable keys of the heading lines, in order. Forgiving: the forgiving heading
 * text. Strict: a (forgiving, strict) pair, so a strict name matches only when BOTH the
 * exact strict text AND the forgiving text match: strict can never be looser than
 * forgiving (a name ending in ':' therefore matches in neither mode).
 */
function headingsOf(text, strict) {
  const out = []; // one entry per heading line: its list of keys
  for (const line of splitLines(text)) {
    if (strict) {
      const sh = strictHeading(line);
      if (sh !== null) out.push([JSON.stringify([forgivingHeading(line), sh])]);
    } else {
      const ks = forgivingKeys(line);
      if (ks.length > 0) out.push(ks);
    }
  }
  return out;
}

function nameKey(name, strict) {
  const f = name.trim().toLowerCase();
  return strict ? JSON.stringify([f, name]) : f;
}

// `signed`: the items are values the signer wrote (names, phrases, ids); they ride a gap UNCLIPPED (bounded at
// createRubric), because the worker must be able to reproduce them. Measured / output-derived items are clipped.
function boundItems(items, signed = false) {
  const list = items.slice(0, MAX_ITEMS).map((s) => (signed ? String(s) : clip(s)));
  return items.length > MAX_ITEMS ? { items: list, itemsTotal: items.length } : { items: list };
}

function runSections(ctx, c) {
  const t = textField(ctx, c.field);
  if (t.gap) return t;
  const strict = c.strict === true;
  const heads = headingsOf(t.text, strict);
  if (strict && heads.length === 0) return red("no-headings");
  const set = new Set(heads.flat());
  const missing = c.names.filter((n) => !set.has(nameKey(n, strict)));
  if (missing.length === 0) return OK;
  return red("missing", { measured: missing.length, limit: c.names.length, ...boundItems(missing, true) });
}

function runSectionOrder(ctx, c) {
  const t = textField(ctx, c.field);
  if (t.gap) return t;
  const strict = c.strict === true;
  const heads = headingsOf(t.text, strict);
  if (strict && heads.length === 0) return red("no-headings");
  /** @type {Map<string, number[]>} */
  const positions = new Map();
  heads.forEach((keys, i) => {
    for (const h of keys) {
      const l = positions.get(h);
      if (l) l.push(i); // keys of one line are distinct, so a line is in a given list at most once
      else positions.set(h, [i]);
    }
  });
  const offenders = [];
  const kinds = new Set();
  let from = 0;
  for (const name of c.names) {
    const list = positions.get(nameKey(name, strict));
    if (!list) {
      offenders.push(`missing:${name}`);
      kinds.add("missing"); // the search position does NOT move past a missing name
      continue;
    }
    let lo = 0;
    let hi = list.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (list[mid] < from) lo = mid + 1;
      else hi = mid;
    }
    if (lo === list.length) {
      offenders.push(`out-of-order:${name}`);
      kinds.add("out-of-order");
    } else {
      from = list[lo] + 1;
    }
  }
  if (offenders.length === 0) return OK;
  const kind = ["missing", "out-of-order"].filter((k) => kinds.has(k)).join(",");
  return red(kind, { measured: offenders.length, limit: c.names.length, ...boundItems(offenders, true) });
}

/**
 * `sectionWords` (ported from fwdloop's closers.js `wordsPerSection`, M4e amendment 15): each listed section's
 * own words must be within +-20% of `wordsPerSection`, inclusive: lo = ceil(N * 0.8), hi = floor(N * 1.2).
 * A section's words = the words on the lines after its heading up to the next FOUND listed heading, or the end
 * (an unlisted heading stays inside it); text before the first found heading belongs to no section. Headings
 * are the forgiving ones and are found by the same forward search as `sectionOrder`; a listed section that is
 * missing or out of order is simply not measured here (fwdloop reds it in its separate sections check: pair
 * this rule with `sectionOrder`). One gap per section outside the band.
 */
function runSectionWords(ctx, c) {
  const t = textField(ctx, c.field);
  if (t.gap) return t;
  const lines = splitLines(t.text);
  /** @type {Map<string, number[]>} heading text -> line indexes */
  const positions = new Map();
  lines.forEach((line, k) => {
    for (const h of forgivingKeys(line)) {
      const l = positions.get(h);
      if (l) l.push(k); // keys of one line are distinct: one entry per line per list
      else positions.set(h, [k]);
    }
  });
  const starts = [];
  let from = 0; // a line index; the search moves past a FOUND heading only
  for (const name of c.names) {
    const list = positions.get(nameKey(name, false));
    if (!list) continue;
    let lo = 0;
    let hi = list.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (list[mid] < from) lo = mid + 1;
      else hi = mid;
    }
    if (lo === list.length) continue;
    from = list[lo] + 1;
    starts.push({ name, line: list[lo] });
  }
  const lo = Math.ceil((c.wordsPerSection * 8) / 10);
  const hi = Math.floor((c.wordsPerSection * 12) / 10);
  const gaps = [];
  for (let i = 0; i < starts.length; i++) {
    const end = i + 1 < starts.length ? starts[i + 1].line : lines.length;
    let n = 0;
    for (let k = starts[i].line + 1; k < end; k++) n += lineWords(lines[k]);
    if (n < lo || n > hi) gaps.push({ kind: "section-words", section: starts[i].name, words: n, asked: c.wordsPerSection, lo, hi });
  }
  if (gaps.length === 0) return OK;
  if (gaps.length > MAX_ITEMS) {
    const total = gaps.length;
    return { gaps: gaps.slice(0, MAX_ITEMS).map((g) => ({ ...g, itemsTotal: total })) };
  }
  return { gaps };
}

/**
 * `allowedKeys` (ported from fwdloop's closeSoftgreen extra-key check): red when the output has an own
 * enumerable key that is not in the signed list. A plain-string output is the single field `text`. Keys are
 * reported in the output's own insertion order (Object.keys, as fwdloop), clipped and bounded; the signed
 * allowed list rides the gap unclipped. An unreadable key list (hostile Proxy) is red, never a throw.
 */
function runAllowedKeys(ctx, c) {
  let extra;
  try {
    const allowed = new Set(c.keys);
    extra = Object.keys(ctx.fields).filter((k) => !allowed.has(k));
  } catch {
    return red("unreadable");
  }
  if (extra.length === 0) return OK;
  return red("extra-keys", {
    keys: extra.slice(0, MAX_ITEMS).map((k) => clip(k)),
    allowed: [...c.keys],
    ...(extra.length > MAX_ITEMS ? { itemsTotal: extra.length } : {}),
  });
}

/** Forgiving: case-insensitive substring. Strict: ALSO an exact substring (so never looser). */
export function carries(hay, hayLower, phrase, strict) {
  const f = hayLower.includes(phrase.toLowerCase());
  return strict ? f && hay.includes(phrase) : f;
}

function runMustCarry(ctx, c) {
  const t = textField(ctx, c.field);
  if (t.gap) return t;
  const strict = c.strict === true;
  const lower = t.text.toLowerCase();
  const missing = c.phrases.filter((p) => !carries(t.text, lower, p, strict));
  return missing.length === 0 ? OK : red("missing", boundItems(missing, true));
}

// --- carriesAny (RULED #69) ---------------------------------------------------

export { carriesOnEdgesAt }; // rubric-carry.js; rubric-locate.js imports it from here

/**
 * `carriesAny`: which signed phrases are in the field on word edges, in signed order. Forgiving: text and phrase lowered and in NFC
 * (`foldCarry`). Strict: ALSO in the signed case (NFC too), only for a phrase the forgiving pass found (so never looser).
 * COST (amendment 3; no cap, no counter): 2 normalizations of the field (lower + NFC + collapse, and NFC + collapse of the raw text, the latter
 * only in strict mode and only when the forgiving pass found something) plus, per phrase, one KMP scan of the collapsed text per
 * pass: about (2 + 2 x phrases) x field length in the worst case, whatever the input (whitespace floods, near-miss phrases,
 * repeated letters, and `İ` all included). Strict re-scans the raw text for phrases the forgiving pass found, so it can take up to about twice as long when phrases are found. Each candidate match whose edge characters are non-ASCII (e.g. `İ`, accented letters) costs more to check than an ASCII edge. Bounding the field (output) size is the harness's job, because `gate.checkStep` holds the gate's ordering lock while it runs.
 */
function carriedPhrases(text, c) {
  const strict = c.strict === true;
  const lower = foldCarry(text);
  let raw = null; // collapsed raw text, built once and only when a strict pass needs it
  const found = [];
  for (const p of c.phrases) {
    if (!carriesOnEdges(lower, foldCarry(p))) continue;
    if (strict) {
      raw ??= collapseWs(nfcBounded(text));
      if (!carriesOnEdges(raw, nfcBounded(p))) continue;
    }
    found.push(p);
  }
  return found;
}

function runCarriesAny(ctx, c) {
  const t = textField(ctx, c.field);
  if (t.gap) return t;
  const found = carriedPhrases(t.text, c);
  if (found.length === 0) {
    const { items, itemsTotal } = boundItems(c.phrases, true);
    return red("none-found", { phrases: items, ...(itemsTotal !== undefined ? { itemsTotal } : {}) });
  }
  return { matched: { check: c.id, phrases: found.slice(0, MAX_ITEMS), ...(found.length > MAX_ITEMS ? { phrasesTotal: found.length } : {}) } };
}

/** `carriesNone` (RULED #76): the inverse of `carriesAny`, the same matcher. Green when no signed phrase is on word edges; red `present` lists the found signed phrases. */
function runCarriesNone(ctx, c) {
  const t = textField(ctx, c.field);
  if (t.gap) return t;
  const found = carriedPhrases(t.text, c);
  return found.length === 0 ? OK : red("present", { measured: found.length, limit: 0, ...boundItems(found, true) });
}

function runBlockLines(ctx, c) {
  const t = textField(ctx, c.field);
  if (t.gap) return t;
  const strict = c.strict === true;
  const lines = splitLines(t.text).filter((l) => l.trim() !== "");
  if (lines.length === 0) return red("zero-lines", { measured: 0, limit: c.size });
  const kinds = [];
  if (lines.length % c.size !== 0) kinds.push("not-multiple");
  const missing = [];
  for (let i = 0, b = 1; i < lines.length; i += c.size, b++) {
    const block = lines.slice(i, i + c.size).join(" ");
    const lower = block.toLowerCase();
    for (const p of c.phrases) if (!carries(block, lower, p, strict)) missing.push(`block ${b}:${p}`);
  }
  if (missing.length > 0) kinds.push("block-missing");
  if (kinds.length === 0) return OK;
  return red(kinds.join(","), { measured: lines.length, limit: c.size, ...(missing.length ? boundItems(missing, true) : {}) });
}

function runCountRule(measure, dir, over) {
  // dir: "at-most" | "at-least"; over(n, value) true when red
  return (ctx, c) => {
    const t = textField(ctx, c.field, { limit: c.value, direction: dir });
    if (t.gap) return t;
    const n = measure(t.text, c.strict === true);
    return over(n, c.value) ? red(dir === "at-most" ? "over" : "under", { measured: n, limit: c.value, direction: dir }) : OK;
  };
}

/** `listItems` (RULED #73): EXACTLY `value` outer list items. The missing-field gap carries `limit` only (neither direction is honest for an exact count). */
function runListItems(ctx, c) {
  const t = textField(ctx, c.field, { limit: c.value });
  if (t.gap) return t;
  const n = countOuterListItems(t.text);
  if (n === c.value) return OK;
  return n < c.value ? red("under", { measured: n, limit: c.value, direction: "at-least" }) : red("over", { measured: n, limit: c.value, direction: "at-most" });
}

/** `maxParagraphs` (RULED #77): a paragraph is a maximal run of non-blank lines (blank = `trim() === ""`). One pass. */
function runMaxParagraphs(ctx, c) {
  const t = textField(ctx, c.field, { limit: c.value, direction: "at-most" });
  if (t.gap) return t;
  let n = 0;
  let inPara = false;
  for (const line of splitLines(t.text)) {
    if (line.trim() === "") inPara = false;
    else if (!inPara) {
      inPara = true;
      n++;
    }
  }
  return n > c.value ? red("over", { measured: n, limit: c.value, direction: "at-most" }) : OK;
}

/** Words on ONE line without a single leading list marker (bullet or ordered, the `listItems` predicate), then as `lineWords` on the rest read as a line start (so a `#` run after the marker is not a word either). */
function lineWordsNoMarker(line) {
  const s = line.trim();
  if (isListItem(s)) return lineWords((s.charCodeAt(0) >= 48 && s.charCodeAt(0) <= 57 ? stripListMarker(s) : s.slice(1)).trimStart());
  return lineWords(s);
}

/** `maxLineWords` (RULED #78): the worst non-blank line's words (forgiving count, one leading list marker not a word). One pass. */
function runMaxLineWords(ctx, c) {
  const t = textField(ctx, c.field, { limit: c.value, direction: "at-most" });
  if (t.gap) return t;
  let worst = 0;
  for (const line of splitLines(t.text)) {
    const w = lineWordsNoMarker(line);
    if (w > worst) worst = w;
  }
  return worst > c.value ? red("over", { measured: worst, limit: c.value, direction: "at-most" }) : OK;
}

/** `jsonValid` (RULED #75): green when `JSON.parse` accepts the string field. Red `not-json` when it throws; the gap carries no field text. No depth cap of its own: deeply nested valid JSON is green. */
function runJsonValid(ctx, c) {
  const t = textField(ctx, c.field);
  if (t.gap) return t;
  try {
    JSON.parse(t.text);
  } catch {
    return red("not-json");
  }
  return OK;
}

function runNonEmpty(ctx, c) {
  const r = readField(ctx, c.field);
  if (r.unreadable) return red("unreadable");
  if (r.missing) return red("missing");
  const v = r.value;
  try {
    if (typeof v === "string") return v.trim() !== "" ? OK : red("empty");
    if (Array.isArray(v)) return v.length > 0 ? OK : red("empty");
    if (v !== null && typeof v === "object") return Object.keys(v).length > 0 ? OK : red("empty");
  } catch {
    return red("unreadable");
  }
  return red("wrong-type", { measured: typeName(v) });
}

// ---- value rules ----

function runIn(want) {
  return (ctx, c) => {
    const r = readField(ctx, c.field);
    if (r.unreadable) return red("unreadable");
    if (r.missing) return red("missing");
    if (typeof r.value !== "string") return red("wrong-type", { measured: typeName(r.value) });
    // RULED #74: ignoreCase true folds both sides with toLowerCase (whole-value equality; no trim, no NFC)
    const fold = c.ignoreCase === true;
    const folded = fold ? r.value.toLowerCase() : r.value;
    const inList = fold ? c.values.some((v) => v.toLowerCase() === folded) : c.values.includes(r.value);
    if (inList === want) return OK;
    return red(want ? "not-in" : "forbidden", { measured: clip(r.value), ...boundItems(c.values, true) });
  };
}

function runAtMost(ctx, c) {
  const base = { limit: c.value, direction: "at-most" };
  const r = readField(ctx, c.field);
  if (r.unreadable) return red("unreadable", base);
  if (r.missing) return red("missing", base);
  if (typeof r.value !== "string") return red("wrong-type", { ...base, measured: typeName(r.value) });
  const rank = c.order.indexOf(r.value);
  if (rank === -1) return red("unknown", { ...base, measured: clip(r.value) });
  return rank > c.order.indexOf(c.value) ? red("over", { ...base, measured: r.value }) : OK;
}

function runMaxMin(dir) {
  return (ctx, c) => {
    const base = { limit: c.value, direction: dir };
    const r = readField(ctx, c.field);
    if (r.unreadable) return red("unreadable", base);
    if (r.missing) return red("missing", base);
    const v = r.value;
    if (typeof v !== "number" || !Number.isFinite(v)) return red("not-finite-number", { ...base, measured: describeNumber(v) });
    const bad = dir === "at-most" ? v > c.value : v < c.value;
    return bad ? red(dir === "at-most" ? "over" : "under", { ...base, measured: v }) : OK;
  };
}

// ---- claims: cited / complete ----

function claimsOf(ctx, name) {
  const r = readField(ctx, name);
  if (r.unreadable) return { gap: { kind: "unreadable" } };
  if (r.missing) return { gap: { kind: "missing" } };
  let arr = null;
  try {
    if (Array.isArray(r.value)) {
      const len = r.value.length;
      if (len > MAX_LIST) return { gap: { kind: "too-many", measured: len, limit: MAX_LIST } };
      arr = [];
      for (let i = 0; i < len; i++) arr.push(r.value[i]);
    }
  } catch {
    return { gap: { kind: "unreadable" } };
  }
  if (arr === null) return { gap: { kind: "wrong-type", measured: typeName(r.value) } };
  return { claims: arr };
}

function ownString(o, key) {
  try {
    if (o === null || typeof o !== "object" || !Object.hasOwn(o, key)) return undefined;
    const v = o[key];
    return typeof v === "string" ? v : undefined;
  } catch {
    return undefined;
  }
}

function runCited(ctx, c) {
  const input = (ctx.rubric.inputs ?? []).find((i) => i.name === c.source);
  const text = lookup(getOpt(ctx, "inputs"), c.source);
  if (typeof text !== "string") return stop("missing-measurement", `opts.inputs[${c.source}] is missing or not a string`);
  if (sha256Hex(text) !== input.sha256) return stop("missing-measurement", `input ${c.source} does not match its signed sha256`);
  const cl = claimsOf(ctx, c.claims);
  if (cl.gap) return { gap: cl.gap };
  // A non-empty output that cites nothing is RED, never a vacuous green (independent of `complete`).
  if (cl.claims.length === 0) return red("no-claims", { measured: 0 });
  const tooBig = Buffer.byteLength(text, "utf8") > SOURCE_CAP_BYTES;
  const src = tooBig ? "" : normalizeForQuote(text);
  // Work cap, checked BEFORE any search: each distinct normalized quote costs one linear
  // `includes` over the source, whatever the quote's length (measured flat in quote length).
  // Over the cap = the existing `too-many` gap (measured = distinct quotes, limit = how many
  // this source size allows). Pure function of the inputs, so the verdict is deterministic.
  const normMemo = new Map(); // RAW quote -> normalized (each distinct raw quote is normalized once, not per claim)
  const normOf = (quote) => {
    let n = normMemo.get(quote);
    if (n === undefined) normMemo.set(quote, (n = normalizeForQuote(quote)));
    return n;
  };
  const normQuotes = cl.claims.map((cc) => {
    const claim = ownString(cc, "claim");
    const quote = ownString(cc, "quote");
    if (claim === undefined || quote === undefined) return undefined;
    return normOf(quote);
  });
  if (!tooBig) {
    const distinct = new Set();
    for (const q of normQuotes) if (q !== undefined && q !== "") distinct.add(q);
    const limit = Math.floor(QUOTE_WORK_CAP / Math.max(src.length, 1));
    if (distinct.size > limit) return { gap: { kind: "too-many", measured: distinct.size, limit } };
  }
  const decides = c.decides;
  const hasDecides = Array.isArray(decides);
  /** @type {EvidenceEntry[]|null} */
  const evidence = hasDecides ? [] : null; // RULED #66 (entries for the first EVIDENCE_CLAIMS claims)
  const evText = (n) => (typeof n === "string" && n.length <= QUOTE_MAX_CHARS ? { text: n } : {});
  const evPush = (i, n, spans, spansTotal) => {
    if (evidence !== null && i < EVIDENCE_CLAIMS) evidence.push({ check: c.id, claim: i, ...evText(n), spans, ...(spansTotal !== undefined ? { spansTotal } : {}) });
  };
  const found = new Map(); // normalized quote -> found in src (identical quotes searched once; same verdict)
  const numSets = new Map(); // RAW quote -> its number-token Set (scanned once per distinct raw quote, not per claim)
  const decided = new Map(); // normalized quote -> decideQuote result (the decides run once per distinct quote; claim values are compared per claim)
  const valueIdx = hasDecides ? decides.map((d, j) => (Array.isArray(d.phrases) ? -1 : j)).filter((j) => j >= 0) : [];
  const valueKeys = new Set(valueIdx.map((j) => `d${j}`));
  // Only the first MAX_ITEMS items are kept (the gap is bounded); `total` counts them all.
  const items = [];
  let total = 0;
  let failed = 0;
  const note = (it) => {
    total++;
    if (items.length < MAX_ITEMS) items.push(it);
  };
  cl.claims.forEach((cc, i) => {
    const before = total;
    const q = normQuotes[i];
    if (q === undefined) {
      note(`#${i}:malformed`);
      evPush(i, undefined, []); // RULED #66 am.3: a malformed claim's entry has spans [] and NO text; its raw quote is never read for evidence
    } else if (tooBig) {
      note(`#${i}:source-too-large`);
      evPush(i, q, []);
    } else if (q === "") {
      note(`#${i}:empty-quote`);
      evPush(i, q, []);
    } else {
      let hit = found.get(q);
      if (hit === undefined) found.set(q, (hit = src.includes(q)));
      if (!hit) {
        note(`#${i}:quote-not-found`);
        evPush(i, q, []);
      } else if (hasDecides && q.length > QUOTE_MAX_CHARS) {
        note(`#${i}:quote-too-long`);
        evPush(i, q, []); // text omitted: over the bound
      } else citedProven(cc, i, q);
    }
    if (total > before) failed++;
  });

  /** A claim whose quote is proven verbatim: the decides, the typed binding, then the claim text's numbers (all reported). */
  function citedProven(cc, i, q) {
    const rawQuote = /** @type {string} */ (ownString(cc, "quote"));
    if (hasDecides) {
      let dq = decided.get(q);
      if (dq === undefined) decided.set(q, (dq = decideQuote(rawQuote, decides, true)));
      for (const r of dq.results) {
        if (r.ok) continue;
        note(`#${i}:d${r.index}:${r.kind}${r.kind === "phrase-missing" ? `:${r.measured}` : ""}`); // a signed phrase is never clipped
      }
      const cv = []; // the claim's own typed values per decide, for the evidence flags (RULED #66)
      binding(cc, i, dq, q, cv);
      if (i < EVIDENCE_CLAIMS) {
        const sp = evidenceSpans(dq, q, cv);
        evPush(i, q, sp.length > EVIDENCE_SPANS ? sp.slice(0, EVIDENCE_SPANS) : sp, sp.length > EVIDENCE_SPANS ? sp.length : undefined);
      }
    } else {
      binding(cc, i, null, q);
    }
    let have = numSets.get(rawQuote);
    if (have === undefined) numSets.set(rawQuote, (have = new Set(numberTokens(rawQuote))));
    const missing = missingNumbers(/** @type {string} */ (ownString(cc, "claim")), have);
    if (missing.length > 0) note(hasDecides ? `#${i}:numbers:${clip(missing.join(","))}` : clip(`#${i}:numbers:${missing.join(",")}`));
  }

  /** The typed claim binding (§4.6, RULED #49, #56, #58). `dq` is null when the check signs no decides (any `values` is then unknown); `q` is the normalized quote. */
  function binding(cc, i, dq, q, cv) {
    let values;
    let malformed = false;
    try {
      values = Object.hasOwn(cc, "values") ? cc.values : undefined;
      malformed = values !== undefined && !isNonArrayObject(values); // Array.isArray throws on a revoked Proxy
    } catch {
      malformed = true;
    }
    if (malformed) return note(`#${i}:values:claim-value-malformed`);
    if (values === undefined && valueIdx.length === 0) return;
    for (const j of valueIdx) {
      const key = `d${j}`;
      let raw;
      try {
        if (values === undefined || !Object.hasOwn(values, key)) {
          note(`#${i}:${key}:claim-value-missing`);
          continue;
        }
        raw = values[key];
      } catch {
        note(`#${i}:${key}:claim-value-malformed`);
        continue;
      }
      const kind = decides[j].valueKind;
      const res = dq.results[j];
      if (kind === "text") {
        const t = parseClaimText(raw);
        if (!t.ok) {
          note(`#${i}:${key}:claim-value-malformed`);
          continue;
        }
        if (cv) cv[j] = t.text;
        if (!res.ok) continue; // the decide's own red (anchor-missing / anchor-ambiguous / until-missing / value-none) already says so
        const folded = t.text.toLowerCase();
        if (res.textField !== undefined) {
          // RULED #61: with `until` the claim value must EQUAL the field (case-insensitive), no prefix, no overlong
          if (folded !== res.textField.toLowerCase()) note(`#${i}:${key}:claim-value-mismatch:${clip(t.text)}!=${clip(res.textField)}`);
          continue;
        }
        let found;
        if (decides[j].anchor === undefined) {
          dq.folded ??= q.toLowerCase(); // folded once per distinct quote
          found = textPresent(dq.folded, folded);
        } else {
          found = textAfter(q, res.textFrom, folded);
        }
        if (!found) note(`#${i}:${key}:claim-value-absent:${clip(t.text)}`);
        continue;
      }
      const parsed = parseClaimValue(kind, raw, decides[j]);
      if (!parsed.ok) {
        note(`#${i}:${key}:claim-value-malformed`);
        continue;
      }
      if (cv) cv[j] = String(parsed.canon);
      if (res.members !== undefined) {
        // bind-only without an anchor: membership. The claim must equal ONE of the quote's values (all of them are checked;
        // only the displayed list is bounded to MAX_ITEMS).
        if (!res.members.has(String(parsed.canon))) {
          const more = res.total > res.shown.length ? `,...(${res.total} in all)` : "";
          note(`#${i}:${key}:claim-value-mismatch:${clip(displayCanon(kind, parsed.canon))}!=${res.shown.join(",")}${more}`);
        }
        continue;
      }
      const ext = res.extracted; // present whenever the quote yielded a value, even if the decide is red on its op (Q6)
      if (ext !== undefined && String(ext) !== String(parsed.canon)) {
        note(`#${i}:${key}:claim-value-mismatch:${clip(displayCanon(kind, parsed.canon))}!=${clip(displayCanon(kind, ext))}`);
      }
    }
    if (values === undefined) return;
    try {
      for (const k of Object.keys(values)) if (!valueKeys.has(k)) note(`#${i}:${clip(k)}:claim-value-unknown`);
    } catch {
      note(`#${i}:values:claim-value-malformed`);
    }
  }

  /** RULED #66: the spans for one proven claim; sorted by (decide, start). `cv[j]` is the claim's own value for decide j when it parsed. */
  function evidenceSpans(dq, q, cv) {
    const out = [];
    for (let j = 0; j < decides.length; j++) {
      const res = dq.results[j];
      const d = decides[j];
      for (const s of res.sp) {
        const o = { decide: j, role: s.role, start: s.start, end: s.end };
        if (s.ck !== undefined) {
          o.canon = s.canon;
          if (cv[j] === s.ck) o.matched = true;
        }
        out.push(o);
      }
      if (d.valueKind === "text" && res.ok && cv[j] !== undefined) {
        const folded = cv[j].toLowerCase();
        let at = null;
        if (res.textField !== undefined) {
          if (folded === res.textField.toLowerCase()) at = { start: res.fieldAt, end: res.fieldAt + res.textField.length };
        } else if (d.anchor === undefined) {
          dq.folded ??= q.toLowerCase();
          at = textSpanPresent(q, dq.folded, folded);
        } else {
          at = textSpanAfter(q, res.textFrom, folded);
        }
        if (at !== null) out.push({ decide: j, role: "value", start: at.start, end: at.end });
      }
    }
    return out.sort((a, b) => a.decide - b.decide || a.start - b.start);
  }

  const ev = evidence === null ? {} : { evidence: { entries: evidence, total: cl.claims.length } };
  return total === 0 ? { ...OK, ...ev } : { ...red("unsupported", { measured: failed, limit: cl.claims.length, items, ...(total > MAX_ITEMS ? { itemsTotal: total } : {}) }), ...ev };
}

function runComplete(ctx, c) {
  let items;
  if (c.items !== undefined) {
    items = c.items;
  } else {
    const list = lookup(getOpt(ctx, "items"), c.id);
    if (!Array.isArray(list) || list.length === 0) return stop("missing-measurement", `opts.items[${c.id}] is missing or empty`);
    if (list.length > MAX_LIST) return stop("exception", "caller item list too large");
    items = [];
    for (let i = 0; i < list.length; i++) {
      const it = list[i];
      if (typeof it !== "string" || it.trim() === "") return stop("missing-measurement", `opts.items[${c.id}][${i}] is not a non-empty string`);
      items.push(it);
    }
    ctx.callerItems[c.id] = { count: items.length, sha256: sha256Hex(JSON.stringify(items)) };
  }
  const cl = claimsOf(ctx, c.claims);
  if (cl.gap) return { gap: cl.gap };
  const covered = new Set();
  for (const cc of cl.claims) {
    const it = ownString(cc, "item");
    if (it !== undefined) covered.add(it);
  }
  const missing = items.filter((it) => !covered.has(it));
  return missing.length === 0 ? OK : red("uncovered", { measured: missing.length, limit: items.length, ...boundItems(missing, c.items !== undefined) });
}

// ---- caller-measured rules ----

function lookup(map, key) {
  if (map === null || typeof map !== "object") return undefined;
  return Object.hasOwn(map, key) ? map[key] : undefined;
}

function own(o, key) {
  return Object.hasOwn(o, key) ? o[key] : undefined;
}

function getOpt(ctx, key) {
  const r = ctx.opts[key];
  if (r && r.e !== undefined) throw r.e;
  return r ? r.v : undefined;
}

function measurementOf(ctx, c) {
  const m = lookup(getOpt(ctx, "measurements"), c.id);
  if (m === null || typeof m !== "object") return { stop: stop("missing-measurement", `opts.measurements[${c.id}] is missing`) };
  return { m };
}

/** Liveness proof (PRD §4.3). `scope` false = commandExit (only the exit is required). */
function proofStop(m, c, scope) {
  const exit = own(m, "exit");
  if (!Number.isInteger(exit)) return stop("missing-measurement", "exit is missing or not an integer");
  if (!scope) return null;
  const pre = own(m, "matchedPreScope");
  if (!Number.isInteger(pre) || pre < 0) return stop("missing-measurement", "matchedPreScope is missing or not a non-negative integer");
  const noneExit = c.noneExit;
  if (exit !== 0 && pre === 0 && !(noneExit !== undefined && exit === noneExit)) {
    return stop("liveness", `crashed tool: exit ${exit} with 0 matches before any scope filter — unknown, not zero`);
  }
  return null;
}

function runCommandExit(ctx, c) {
  const g = measurementOf(ctx, c);
  if (g.stop) return g.stop;
  const bad = proofStop(g.m, c, false);
  if (bad) return bad;
  const exit = own(g.m, "exit");
  const expect = c.expectExit === undefined ? 0 : c.expectExit;
  if (exit === expect) return OK;
  const lines = own(g.m, "outputLines");
  const out = Array.isArray(lines) ? lines.filter((l) => typeof l === "string").slice(0, MAX_ITEMS) : [];
  return red("exit", { measured: exit, limit: expect, ...(out.length ? { items: out.map((l) => clip(l)) } : {}) });
}

function runNotWorse(ctx, c) {
  const g = measurementOf(ctx, c);
  if (g.stop) return g.stop;
  const m = g.m;
  const bad = proofStop(m, c, true);
  if (bad) return bad;
  const value = own(m, "value");
  if (typeof value !== "number" || !Number.isFinite(value)) return stop("missing-measurement", "value is missing or not a finite number");
  let baseline;
  const passed = own(m, "baseline");
  if (c.baseline === "seed") {
    const src = own(m, "baselineSource");
    const anchor = src !== null && typeof src === "object" ? own(src, "anchor") : undefined;
    const route = src !== null && typeof src === "object" ? own(src, "route") : undefined;
    if (typeof passed !== "number" || !Number.isFinite(passed)) return stop("missing-measurement", "seed baseline is missing or not a finite number");
    if (blank(anchor) || blank(route)) return stop("missing-measurement", "baselineSource {anchor, route} is missing");
    const prior = lookup(getOpt(ctx, "priorBaselines"), c.id);
    if (prior !== undefined && prior !== passed) {
      return stop("baseline-conflict", `seed baseline ${passed} differs from the recorded ${String(prior)}`);
    }
    baseline = passed;
    ctx.baselines[c.id] = { baseline, baselineSource: { anchor: clip(anchor), route: clip(route) } };
  } else {
    if (passed !== undefined) return stop("baseline-conflict", "a per-call baseline is refused: the signed baseline is a literal");
    baseline = c.baseline;
  }
  const worse = c.direction === "lower-is-better" ? value > baseline : value < baseline;
  if (!worse) return OK;
  const terms = own(m, "terms");
  const items = [];
  if (c.terms !== undefined && Array.isArray(terms)) {
    for (const t of terms) {
      const id = t !== null && typeof t === "object" ? own(t, "id") : undefined;
      const contributes = t !== null && typeof t === "object" ? own(t, "contributes") : undefined;
      if (typeof id === "string" && c.terms.includes(id) && typeof contributes === "number" && Number.isFinite(contributes)) {
        items.push(`${id}=${contributes}`);
      }
    }
  }
  return red("worse", { measured: value, limit: baseline, direction: c.direction, ...(items.length ? boundItems(items, true) : {}) });
}

function runPatternAbsent(ctx, c) {
  const g = measurementOf(ctx, c);
  if (g.stop) return g.stop;
  const bad = proofStop(g.m, c, true);
  if (bad) return bad;
  const hits = own(g.m, "hits");
  if (!Array.isArray(hits)) return stop("missing-measurement", "hits is missing or not an array");
  if (hits.length > MAX_LIST) return stop("exception", "hit list too large");
  const items = [];
  for (let i = 0; i < hits.length; i++) {
    const h = hits[i];
    const id = h !== null && typeof h === "object" ? own(h, "id") : undefined;
    if (typeof id !== "string" || !c.patterns.includes(id)) return stop("unknown-pattern", `hit ${i} carries an id that is not in the signed pattern list`);
    items.push(`${id}@${clip(String(own(h, "path")), 80)}:${String(own(h, "line"))}`);
  }
  return items.length === 0 ? OK : red("present", { measured: items.length, limit: 0, ...boundItems(items) });
}

function runFilesChanged(ctx, c) {
  const g = measurementOf(ctx, c);
  if (g.stop) return g.stop;
  const bad = proofStop(g.m, c, true);
  if (bad) return bad;
  const paths = own(g.m, "paths");
  if (!Array.isArray(paths)) return stop("missing-measurement", "paths is missing or not an array");
  if (paths.length > MAX_LIST) return stop("exception", "path list too large");
  if (paths.length === 0) return c.requireNonEmpty ? red("empty") : OK;
  // Prefixes resolve physically, fresh, with bareguard's fs resolver (fs.js). A prefix
  // that is, or sits under, a symlink would silently MOVE the scope: an instrument fault.
  const prefixes = [];
  for (let i = 0; i < c.allowPrefixes.length; i++) {
    const p = norm(c.allowPrefixes[i]);
    const link = findSymlinkComponent(p);
    if (link) return stop("exception", `allowPrefixes[${i}] is or contains a symlink (${link.at} ${link.why})`);
    const rr = resolveWithSymlinks(p);
    if ("error" in rr) return stop("exception", `allowPrefixes[${i}] cannot be resolved (${rr.error})`);
    prefixes.push({ lexical: p, resolved: rr.resolved });
  }
  const offenders = [];
  for (const raw of paths) {
    if (typeof raw !== "string" || raw === "" || !path.isAbsolute(raw)) {
      offenders.push(typeof raw === "string" ? raw : typeName(raw));
      continue;
    }
    const p = norm(raw);
    const rr = resolveWithSymlinks(p);
    const ok = !("error" in rr) && prefixes.some((x) => within(p, x.lexical) && within(rr.resolved, x.resolved));
    if (!ok) offenders.push(raw);
  }
  return offenders.length === 0 ? OK : red("outside-prefixes", { measured: offenders.length, limit: paths.length, ...boundItems(offenders) });
}

// --- the table ---------------------------------------------------------------

/**
 * rule -> { fields: descriptor map, run(ctx, check) -> {} | {gap} | {fault}, exactlyOne? }.
 * Every field a rule accepts is listed here and nowhere else.
 */
const RULES = {
  nonEmpty: { fields: { field: FIELD }, run: runNonEmpty },
  maxWords: { fields: { field: FIELD, value: COUNT, strict: STRICT }, run: runCountRule((t, strict) => countWords(t, strict), "at-most", (n, v) => n > v) },
  minWords: { fields: { field: FIELD, value: COUNT, strict: STRICT }, run: runCountRule((t) => countWords(t, false), "at-least", (n, v) => n < v) },
  maxLines: { fields: { field: FIELD, value: COUNT }, run: runCountRule(countNonEmptyLines, "at-most", (n, v) => n > v) },
  listItems: { fields: { field: FIELD, value: COUNT }, run: runListItems },
  maxListItems: { fields: { field: FIELD, value: COUNT_FROM_ZERO }, run: runCountRule(countOuterListItems, "at-most", (n, v) => n > v), example: { check: { id: "bullets", rule: "maxListItems", field: "text", value: 2 }, output: { text: "Jobs:\n- Prune the tree\n  - before the frost\n- Fix the tap" } }, note: "counts outer list items only; a text with no list counts 0 and is green, so pair it with minListItems 1 when a list is required" },
  minListItems: { fields: { field: FIELD, value: COUNT }, run: runCountRule(countOuterListItems, "at-least", (n, v) => n < v), example: { check: { id: "bullets", rule: "minListItems", field: "text", value: 2 }, output: { text: "Jobs:\n- Prune the tree\n- Fix the tap\n- Turn the compost" } } },
  maxParagraphs: { fields: { field: FIELD, value: COUNT }, run: runMaxParagraphs },
  maxLineWords: { fields: { field: FIELD, value: COUNT }, run: runMaxLineWords },
  jsonValid: { fields: { field: FIELD }, run: runJsonValid },
  sections: { fields: { field: FIELD, names: LIST, strict: STRICT }, run: runSections },
  sectionOrder: { fields: { field: FIELD, names: LIST, strict: STRICT }, run: runSectionOrder },
  sectionWords: { fields: { field: FIELD, names: LIST, wordsPerSection: COUNT }, run: runSectionWords },
  allowedKeys: { fields: { keys: LIST }, run: runAllowedKeys },
  mustCarry: { fields: { field: FIELD, phrases: LIST, strict: STRICT }, run: runMustCarry },
  carriesAny: { fields: { field: FIELD, phrases: CARRY_PHRASES, strict: STRICT }, run: runCarriesAny },
  carriesNone: { fields: { field: FIELD, phrases: CARRY_PHRASES, strict: STRICT }, run: runCarriesNone },
  blockLines: { fields: { field: FIELD, size: COUNT, phrases: LIST, strict: STRICT }, run: runBlockLines },
  in: { fields: { field: FIELD, values: LIST, ignoreCase: IGNORE_CASE }, run: runIn(true), example: IN_EXAMPLE("in", "APPROVED.") },
  notIn: { fields: { field: FIELD, values: LIST, ignoreCase: IGNORE_CASE }, run: runIn(false), example: IN_EXAMPLE("notIn", "REJECTED.") },
  atMost: {
    fields: { field: FIELD, value: { type: "string", required: true, nonBlank: true, maxLength: MAX_SIGNED_LEN }, order: { ...LIST, unique: true } },
    run: runAtMost,
  },
  max: { fields: { field: FIELD, value: { type: "number", required: true } }, run: runMaxMin("at-most") },
  min: { fields: { field: FIELD, value: { type: "number", required: true } }, run: runMaxMin("at-least") },
  cited: {
    fields: { claims: FIELD, source: { type: "name", required: true, nonBlank: true, maxLength: MAX_NAME_LEN, ref: "input" }, decides: DECIDES },
    run: runCited,
  },
  complete: {
    fields: { claims: FIELD, items: OPT_LIST, itemsFrom: { type: "enum", required: false, enum: ["caller"] } },
    exactlyOne: ["items", "itemsFrom"],
    run: runComplete,
  },
  // commandExit takes NO noneExit: it has no liveness scope, so the param would do nothing (refused at createRubric).
  commandExit: { fields: { expectExit: { type: "integer", required: false, default: 0 } }, run: runCommandExit },
  notWorse: {
    fields: {
      direction: DIRECTION,
      baseline: { type: "number-or-enum", required: true, enum: ["seed"] },
      noneExit: NONE_EXIT,
      terms: OPT_LIST,
    },
    run: runNotWorse,
  },
  patternAbsent: { fields: { patterns: LIST, noneExit: NONE_EXIT }, run: runPatternAbsent },
  filesChanged: {
    fields: { allowPrefixes: LIST, requireNonEmpty: { type: "boolean", required: true }, noneExit: NONE_EXIT },
    run: runFilesChanged,
  },
};

// cells / table / diff (docs/product/cells-prd.md): the signed fields and op table live in rubric-cells.js; `signed` = that module validates the check.
function cellsFields(rule) {
  const fields = {};
  for (const name of ruleFieldNames(rule)) {
    fields[name] = { ...FIELD_DOCS[name] };
    if (name === "op") fields[name].enum = Object.keys(VOCAB_OPS[rule]);
    if (rule === "diff" && name === "keyColumn") fields[name].required = true;
    if (name !== "table" && name !== "claim" && name !== "before" && name !== "after" && name !== "op" && !(rule === "diff" && name === "keyColumn")) fields[name].required = false;
  }
  return fields;
}
// RULED #82 (`fault.inputs`): every table GIVEN in opts.tables that names a spec.inputs entry and does not hash to its signed sha256, in
// spec.inputs order. Computed lazily (only when a sha-mismatch fault is being made, so a green run pays no extra hash) and ONCE per call
// (memoized on ctx); a given table that cannot be read (tableShaOf null) is a table-invalid problem, not a mismatch, and is not listed.
const FAULT_INPUTS_MAX = 20;
function mismatchedInputs(ctx) {
  if (ctx.shaMismatch === undefined) {
    const names = [];
    try {
      const tables = getOpt(ctx, "tables");
      if (isNonArrayObject(tables)) {
        for (const i of ctx.rubric.inputs ?? []) {
          let raw;
          try {
            raw = Object.hasOwn(tables, i.name) ? tables[i.name] : undefined;
          } catch {
            continue;
          }
          if (raw === undefined) continue;
          const h = tableShaOf(raw);
          if (h !== null && h !== i.sha256) names.push(i.name);
        }
      }
    } catch {
      // an unreadable opts.tables lists nothing
    }
    ctx.shaMismatch = names;
  }
  const all = ctx.shaMismatch;
  return { inputs: all.slice(0, FAULT_INPUTS_MAX), ...(all.length > FAULT_INPUTS_MAX ? { inputsTotal: all.length } : {}) };
}
function runCellsFamily(ctx, c) {
  const cache = (ctx.tableCache ??= new Map());
  const signedSha = (name) => (ctx.rubric.inputs ?? []).find((i) => i.name === name)?.sha256;
  const env = makeEnv(cache, () => getOpt(ctx, "tables"), () => readField(ctx, c.claim), signedSha);
  const r = evaluate(/** @type {"cells"|"table"|"diff"} */ (c.rule), c, env);
  if (r.stopped) {
    const f = stop(r.stopped.kind, r.stopped.detail);
    if (r.stopped.sha) Object.assign(f.fault, mismatchedInputs(ctx));
    return f;
  }
  const out = r.gaps.length === 0 ? { gaps: [] } : { gaps: r.gaps };
  if (r.expected) out.expected = r.expected;
  if (r.matches) out.matches = r.matches;
  return out;
}
for (const rule of CELLS_RULES) RULES[rule] = { fields: cellsFields(rule), ops: VOCAB_OPS[rule], signed: true, run: runCellsFamily };

/** `itemShape` (RULED #83): the field is a list of items; every item has the signed shape. */
function runItemShape(ctx, c) {
  const r = readField(ctx, c.field);
  if (r.unreadable) return red("unreadable");
  if (r.missing) return red("missing");
  return evalItemShape(c, r.value);
}
RULES.itemShape = {
  fields: { field: FIELD, minItems: { type: "integer", required: false, min: 0, max: MAX_LIST }, maxItems: { type: "integer", required: false, min: 1, max: MAX_LIST }, fields: ITEM_FIELDS, compare: ITEM_COMPARE, uniqueBy: ITEM_UNIQUE },
  run: runItemShape,
  example: {
    check: {
      id: "jobs-shape",
      rule: "itemShape",
      field: "items",
      fields: {
        title: { kind: "text", required: true, minChars: 1, maxChars: 120 },
        status: { kind: "oneOf", required: true, values: ["in progress", "closed", "finished"] },
        summary: { kind: "text", required: true, maxChars: 200 },
        link: { kind: "url", required: true },
        nonstop: { kind: "boolean", required: true, equals: true },
        tags: { kind: "list", of: { kind: "text", minChars: 1, maxChars: 40 }, minEntries: 1, maxEntries: 5, unique: true },
      },
    },
    output: { items: [{ title: "Fix the tap", status: "closed", summary: "Washer replaced.", link: "https://example.com/jobs/12", nonstop: true, tags: ["plumbing", "kitchen"] }] },
  },
};

for (const r of Object.values(RULES)) r.fields.text = EXPLAIN;

// --- rubricVocabulary --------------------------------------------------------

function describeShape(shape) {
  return `{ ${Object.keys(shape.fields).map((n) => describeField(n, shape.fields[n])).join(", ")} }`;
}

function describeField(name, d) {
  if (d.type === "decide-list") {
    const shapes = Object.values(d.shapes).map(describeShape).join(" or ");
    const conds = [...Object.values(d.shapes).flatMap((sh) => sh.conditions), ...d.conditions].join("; ");
    return `${name}${d.required ? "" : "?"}: non-empty list (max ${d.maxItems}) of ${shapes} [${conds}]`;
  }
  if (d.type === "item-fields") {
    if (d.nested) return `${name}${d.required ? "" : "?"}: field specs, the same grammar as the top-level fields`;
    const kinds = Object.entries(d.kinds).map(([k, fs]) => `${k}${Object.keys(fs).length ? ` { ${Object.keys(fs).map((n) => describeField(n, fs[n])).join(", ")} }` : ""}`).join("; ");
    return `${name}${d.required ? "" : "?"}: object of 1-${d.maxFields} field name -> spec { kind: ${d.common.kind.enum.map((e) => JSON.stringify(e)).join(" | ")}, required?: boolean = false, requiredWhen?: { field, in, ignoreCase? }, ...the kind's options } [kinds: ${kinds}] [${d.conditions.join("; ")}]`;
  }
  if (d.type === "item-compare") return `${name}?: non-empty list (max ${d.maxEntries}) of { field, op: ${d.ops.map((o) => JSON.stringify(o)).join(" | ")}, to } [${d.conditions.join("; ")}]`;
  if (d.type === "item-unique") return `${name}?: non-empty list (max ${d.maxEntries}) of { fields: 1-${d.maxFields} paths, ignoreCase?: boolean = false } [${d.conditions.join("; ")}]`;
  if (d.type === "item-of") return `${name}${d.required ? "" : "?"}: the spec of each entry { kind: ${ITEM_OF_KINDS.map((e) => JSON.stringify(e)).join(" | ")}, ...that kind's own options (no required) }`;
  if (d.type === "bound") return `${name}${d.required ? "" : "?"}: bound (number for number/money, string for date/time)`;
  if (d.type === "explanation") return `${name}?: string (the signer's explanation; never decides)`;
  let t = d.carryPhrases ? `non-empty list (max ${d.maxItems}) of non-blank phrases, each max ${d.itemMaxLength} chars, starting and ending with a letter or digit, only single ASCII spaces as whitespace, unique ignoring case, matched in Unicode NFC` : d.exactItems !== undefined ? `list of exactly ${d.exactItems} month names (January to December), each max ${d.itemMaxLength} chars, letters and an optional trailing ".", unique ignoring case` : d.type === "string-list" ? `non-empty list of non-blank strings, each max ${d.itemMaxLength} chars` : d.type === "name" ? `non-blank string, max ${d.maxLength} chars` : d.type === "string" ? `non-blank string, max ${d.maxLength} chars` : d.type;
  if (d.type === "integer" && d.min !== undefined) t = `integer >= ${d.min}${d.max != null ? ` and <= ${d.max}` : ""}`;
  if (d.type === "number") t = "finite number";
  if (d.type === "enum") t = d.enum.map((e) => JSON.stringify(e)).join(" | ");
  if (d.list) t += ` or a list of 1-${d.list.max} unique ones`;
  if (d.type === "number-or-enum") t = `finite number | ${d.enum.map((e) => JSON.stringify(e)).join(" | ")}`;
  if (d.unique) t += ", no duplicates";
  const def = d.default !== undefined ? ` = ${JSON.stringify(d.default)}` : "";
  return `${name}${d.required ? "" : "?"}: ${t}${def}`;
}

/**
 * The one-line description of a rule, GENERATED from its vocabulary entry (never hand-written).
 * @param {string} rule
 * @returns {string}
 */
export function describeRule(rule) {
  if (!Object.hasOwn(RULES, rule)) throw new Error(`unknown rubric rule ${clip(rule)}`);
  const r = RULES[rule];
  const fields = Object.keys(r.fields).map((n) => describeField(n, r.fields[n]));
  const one = r.exactlyOne ? `; exactly one of ${r.exactlyOne.join(", ")}` : "";
  const ops = r.ops
    ? `; op is one of: ${Object.entries(r.ops).map(([op, d]) => `${op} (needs ${d.requires.join(", ") || "nothing more"}${d.allows.length ? `; may add ${d.allows.join(", ")}` : ""}${d.claim ? `; claim ${d.claim}` : ""}: ${d.summary})`).join("; ")}`
    : "";
  return `${rule}({ id, ${fields.join(", ")} })${one}${ops}${r.note ? `; ${r.note}` : ""}`;
}

/**
 * Every Day-1 check type, machine-readable and frozen: field names, types,
 * required/optional, bounds (count fields are integers >= 1 with no maximum, except `maxListItems` `value` >= 0;
 * string lists are non-empty arrays of non-blank strings) and defaults (incl.
 * `strict`, default false). `description` is generated from the entry.
 * A text rule reads a string field; a plain-string output is the single field `text`.
 * @when Read this to draft a rubric: it lists the ONLY check types you may use and each one's exact fields. A drafted line that maps to none of them must be refused, never bent onto the nearest rule. Every description shown to a person should be generated from this, not hand-written.
 * @category rubric
 * @fails Plain frozen data; reading never throws, and mutating it throws in strict mode (it is deep-frozen). Day 1 lists the deterministic rules only — `judged`, `locate`/`verdict` judges and soft-green are not in it.
 * @example
 * import { rubricVocabulary } from "bareguard";
 * rubricVocabulary.rules.maxWords.fields.value; // { type: "integer", required: true, min: 1, max: null }
 */
export const rubricVocabulary = deepFreeze({
  schema: 1,
  common: {
    id: { type: "name", required: true, nonBlank: true, maxLength: MAX_NAME_LEN, unique: "within the checkpoint", forbidden: [":", ...FOUNDATIONAL_IDS] },
    rule: { type: "enum", required: true, enum: Object.keys(RULES) },
  },
  bounds: {
    count: { type: "integer", min: 1, max: null },
    stringList: { type: "string-list", minItems: 1, itemType: "string", nonBlank: true, itemMaxLength: MAX_SIGNED_LEN },
    signedString: { maxLength: MAX_SIGNED_LEN },
    name: { maxLength: MAX_NAME_LEN },
    quoteSourceMaxBytes: SOURCE_CAP_BYTES,
    quoteWorkMax: QUOTE_WORK_CAP,
    quoteMaxChars: QUOTE_MAX_CHARS, // applies to a `cited` claim's normalized quote only when the check signs `decides`; over it = red `quote-too-long`
  },
  // `cells` / `table` / `diff` (docs/product/cells-prd.md): tables ride in `opts.tables[name]`, typed rows
  cells: {
    exampleTables: JSON.parse(JSON.stringify(EXAMPLE_TABLES)), // the tiny tables every `rules.<rule>.ops.<op>.example` runs green against: `t` is signed in spec.inputs (tableSha), `a` is a diff's unsigned after table
    tableShape: "{ header: string[], rows: [{ rowNumber: integer >= 2, strictly increasing, cells: string[] (one string per header) }] } passed as opts.tables[name]; or bareoffice's table() shape { headerRow, header, rows } with { text, kind } cells (see tableText); a missing or malformed table makes the check stopped",
    tableMaxCells: TABLE_MAX_CELLS, // rows x columns of one table; over it = red `table-too-large`
    tableMaxChars: TABLE_MAX_CHARS, // UTF-16 units over the cells and header of one table; over it = red `table-too-large`
    claimMaxEntries: CLAIM_MAX, // entries of one claim list or map; over it = red `claim-too-large`
    dateFormats: [...DATE_FORMATS], // the closed list a `dateFormats` entry may name
    decimals: [...DECIMAL_STYLES], // the closed list a `decimals` entry's `decimal` may name (RULED #89)
    decimalsExample: JSON.parse(JSON.stringify(DECIMALS_EXAMPLE)), // a worked `decimals` check + its step output, against exampleTables.e (signed in spec.inputs); runs green
  },
  checkpoint: {
    gating: { type: "boolean", required: true },
    requiresHuman: { type: "boolean", required: false, enum: [true], requires: "gating" },
    accept: { type: "enum", required: false, enum: ["live", "later"], default: "live", requires: "requiresHuman", description: "live: the gate asks through humanChannel at this position; later: a harness records the ACCEPT with gate.recordAccept (the harness parks and resumes in another process)" },
  },
  foundational: [
    { name: "happened", description: "the output exists and is readable: a non-empty string, or an object with at least one own key" },
  ],
  rules: Object.fromEntries(
    Object.keys(RULES).map((rule) => [
      rule,
      {
        description: describeRule(rule),
        fields: JSON.parse(JSON.stringify(RULES[rule].fields)),
        ...(RULES[rule].exactlyOne ? { exactlyOne: [...RULES[rule].exactlyOne] } : {}),
        ...(RULES[rule].example ? { example: JSON.parse(JSON.stringify(RULES[rule].example)) } : {}),
        ...(RULES[rule].ops ? { ops: JSON.parse(JSON.stringify(RULES[rule].ops)) } : {}),
      },
    ]),
  ),
});

// --- createRubric ------------------------------------------------------------

function checkName(v, where, what = "must be a non-blank string") {
  if (blank(v)) throw fail(where, what);
  if (v.length > MAX_NAME_LEN) throw fail(where, `must be at most ${MAX_NAME_LEN} characters`);
}

function checkKeys(o, allowed, where) {
  for (const k of Object.keys(o)) if (!allowed.includes(k)) throw fail(`${where}.${k}`, "is not a recognised field");
}


/** The `decides` list of a `cited` check (§4.6, §5.2). Every refusal names its path. Driven by the DECIDES descriptor. */
function checkDecides(d, v, where) {
  if (!Array.isArray(v) || v.length < d.minItems) throw fail(where, "must be a non-empty array of decide objects");
  if (v.length > d.maxItems) throw fail(where, `must hold at most ${d.maxItems} decides`);
  v.forEach((x, j) => {
    const w = `${where}[${j}]`;
    if (!isNonArrayObject(x)) throw fail(w, "must be an object");
    const isPresence = Object.hasOwn(x, "phrases");
    const shape = isPresence ? d.shapes.presence : d.shapes.value;
    for (const k of Object.keys(x)) {
      if (!Object.hasOwn(shape.fields, k)) {
        throw fail(`${w}.${k}`, isPresence ? "is not allowed on a presence decide (it holds phrases, any and edges)" : k === "any" || k === "edges" ? "is not allowed on a value decide (any and edges belong to a presence decide)" : "is not a recognised decide field");
      }
    }
    if (isPresence) {
      for (const k of ["any", "edges"]) if (x[k] !== undefined) checkValue(shape.fields[k], x[k], `${w}.${k}`);
      // RULED #79: with edges the phrases follow carriesAny's phrase rules (same code), keeping the presence list's own bounds
      if (x.edges === true) return checkCarryPhrases(shape.fields.phrases, x.phrases, `${w}.phrases`);
      return checkValue(shape.fields.phrases, x.phrases, `${w}.phrases`);
    }
    const f = shape.fields;
    for (const k of ["valueKind", "op"]) {
      if (x[k] === undefined) {
        if (!f[k].required) continue;
        throw fail(`${w}.${k}`, "is required (a decide is a value decide with valueKind, or a presence decide with phrases)");
      }
      checkValue(f[k], x[k], `${w}.${k}`);
    }
    const kind = x.valueKind;
    if (kind === "text") {
      for (const k of Object.keys(f)) {
        if (!shape.textFields.includes(k) && x[k] !== undefined) throw fail(`${w}.${k}`, "is refused on a text decide (text is bind-only: only valueKind, anchor and until)");
      }
      if (x.anchor !== undefined) checkValue(f.anchor, x.anchor, `${w}.anchor`);
      if (x.until !== undefined) {
        if (x.anchor === undefined) throw fail(`${w}.until`, "is refused without an anchor (until closes an anchored text decide)");
        checkValue(f.until, x.until, `${w}.until`);
      }
      return;
    }
    if (x.until !== undefined) throw fail(`${w}.until`, "is refused on a non-text decide (until closes an anchored text decide)");
    for (const k of ["lang", "months"]) if (x[k] !== undefined && kind !== "date") throw fail(`${w}.${k}`, "is refused unless valueKind is date");
    if (x.decimal !== undefined && kind !== "number" && kind !== "money") throw fail(`${w}.decimal`, "is refused unless valueKind is number or money");
    for (const k of ["lang", "months", "decimal"]) if (x[k] !== undefined) checkValue(f[k], x[k], `${w}.${k}`);
    if (x.lang !== undefined && x.months !== undefined) throw fail(`${w}.months`, "is refused together with lang (sign a built-in language or your own month names, not both)");
    const between = x.op === "between";
    for (const k of ["value", "lo", "hi"]) {
      if (x.op === undefined) {
        if (x[k] !== undefined) throw fail(`${w}.${k}`, "is refused on a bind-only decide (sign an op, or drop the bound)");
        continue;
      }
      const needed = k === "value" ? !between : between;
      if (x[k] === undefined) {
        if (needed) throw fail(`${w}.${k}`, between ? "is required with op between" : `is required with op ${x.op}`);
        continue;
      }
      if (!needed) throw fail(`${w}.${k}`, between ? "is refused with op between (use lo and hi)" : `is refused with op ${x.op} (use value)`);
      if (!parseBound(kind, x[k]).ok) throw fail(`${w}.${k}`, `is not a valid ${kind} bound (${kind === "number" || kind === "money" ? "a finite number with a plain decimal rendering" : kind === "date" ? "one real ISO date string YYYY-MM-DD" : 'one time string, 24-hour or "h:mm AM|PM"'})`);
    }
    if (between && compareBounds(kind, parseBound(kind, x.lo).value, parseBound(kind, x.hi).value) > 0) throw fail(`${w}.lo`, "must be <= hi (a wrap-around window is refused)");
    if (kind === "money") {
      if (x.currency === undefined && x.unit === undefined) throw fail(`${w}.currency`, "money needs at least one of currency or unit");
    } else {
      for (const k of ["currency", "unit"]) if (x[k] !== undefined) throw fail(`${w}.${k}`, "is refused unless valueKind is money");
    }
    for (const k of ["currency", "unit", "anchor"]) if (x[k] !== undefined) checkValue(f[k], x[k], `${w}.${k}`);
  });
}

/** RULED #65: a money `currency` / `unit` may be a list of 1..`d.list.max` unique items, each valid as the scalar form. */
function checkFormList(d, v, where) {
  if (v.length < 1 || v.length > d.list.max) throw fail(where, `must hold 1 to ${d.list.max} items when a list`);
  v.forEach((e, i) => checkValue({ ...d, list: undefined }, e, `${where}[${i}]`));
  if (new Set(v).size !== v.length) throw fail(where, "must not contain duplicates");
  // a string list (unit) is matched against quote text normalized by normalizeForQuote: entries equal after it are one entry (the second is dead)
  if (d.type === "string" && new Set(v.map((e) => normalizeForQuote(e))).size !== v.length) throw fail(where, "must not contain duplicates (entries equal after whitespace normalization)");
}

/** RULED #68: a signed `months` list: exactly `d.exactItems` names, each letters/marks with an optional trailing ".", unique ignoring case. */
function checkMonthNames(d, v, where) {
  if (!Array.isArray(v) || v.length !== d.exactItems) throw fail(where, `must be a list of exactly ${d.exactItems} month names, January to December`);
  v.forEach((n, i) => {
    if (typeof n !== "string" || n.length > d.itemMaxLength || !/^[\p{L}\p{M}]+\.?$/u.test(n)) {
      throw fail(`${where}[${i}]`, `must be a month name: letters (with marks) and an optional trailing ".", no space or digit, at most ${d.itemMaxLength} characters`);
    }
  });
  noFoldDuplicates(v, where);
}

/** Refuse a signed list whose entries are equal after `toLowerCase` (carriesAny, month names, `in`/`notIn` with ignoreCase). */
function noFoldDuplicates(v, where) {
  if (new Set(v.map((n) => n.toLowerCase())).size !== v.length) throw fail(where, "must not contain duplicates (compared ignoring letter case)");
}

const ALNUM_CP = /^[\p{L}\p{Nd}]$/u;
/** RULED #69: `carriesAny` phrases. A list-level problem is reported at the list, a per-phrase one at `[i]`. */
function checkCarryPhrases(d, v, where) {
  if (!Array.isArray(v) || v.length < 1) throw fail(where, "must be a non-empty array of non-blank strings");
  if (v.length > d.maxItems) throw fail(where, `must hold at most ${d.maxItems} phrases`);
  v.forEach((s, i) => {
    const w = `${where}[${i}]`;
    if (blank(s)) throw fail(w, "must be a non-blank string");
    if (s.length > d.itemMaxLength) throw fail(w, `must be at most ${d.itemMaxLength} characters`);
    const cps = Array.from(s);
    if (!ALNUM_CP.test(cps[0]) || !ALNUM_CP.test(cps[cps.length - 1])) {
      throw fail(w, "must start and end with a letter or digit");
    }
    if (/[^\S ]/.test(s) || s.includes("  ")) throw fail(w, "may hold only single ASCII spaces as whitespace (no tab, newline or double space)");
  });
  noFoldDuplicates(v, where);
}

/** Charge `n` field specs against the check's total cap. */
function chargeSpecs(d, budget, n, where) {
  budget.n += n;
  if (budget.n > d.maxTotalFields) throw fail(where, `must hold at most ${d.maxTotalFields} field specs across the whole check (nested ones count)`);
}

/**
 * One field spec of `itemShape` (RULED #83). `w` is its path; `ofMode` = it is the `of` of a `list` (a scalar kind, no `required`).
 * The SAME validation serves a field and a list element, so an element's options are validated exactly as a field's.
 */
function checkItemSpec(d, spec, w, depth, budget, ofMode) {
  if (!isNonArrayObject(spec)) throw fail(w, ofMode ? "must be an object (the kind and options of each entry)" : "must be an object (a field spec)");
  if (spec.kind === undefined) throw fail(`${w}.kind`, "is required");
  checkValue(d.common.kind, spec.kind, `${w}.kind`);
  const kind = spec.kind;
  if (ofMode && !ITEM_OF_KINDS.includes(kind)) throw fail(`${w}.kind`, `must be a scalar kind (${ITEM_OF_KINDS.join(", ")}); a list holds no ${kind}`);
  const kf = d.kinds[kind];
  for (const k of Object.keys(spec)) {
    if (k !== "kind" && (ofMode || (k !== "required" && k !== "requiredWhen")) && !Object.hasOwn(kf, k)) throw fail(`${w}.${k}`, `is not a recognised option for kind ${kind}${ofMode ? " as the entries of a list" : ""}`);
  }
  if (spec.required !== undefined) checkValue(d.common.required, spec.required, `${w}.required`);
  for (const [k, fd] of Object.entries(kf)) {
    const x = spec[k];
    if (x === undefined) {
      if (fd.required) throw fail(`${w}.${k}`, `is required for kind ${kind}`);
      continue;
    }
    if (fd.type === "item-fields") {
      if (depth >= d.maxObjectDepth) throw fail(`${w}.kind`, `object nests more than ${d.maxObjectDepth} levels below the item`);
      checkItemFields(d, x, `${w}.${k}`, depth + 1, budget);
    } else if (fd.type === "item-quantity") {
      checkQuantity(fd, x, `${w}.${k}`);
      if (spec.fromText === true) throw fail(`${w}.fromText`, "is refused together with quantity (quantity reads a string its own way; sign one of them)");
    } else if (fd.type === "item-of") {
      chargeSpecs(d, budget, 1, `${w}.${k}`); // the list is one spec, its `of` one more
      checkItemSpec(d, x, `${w}.${k}`, depth, budget, true);
    } else if (fd.type === "bound") {
      if (!parseBound(kind, x).ok) throw fail(`${w}.${k}`, `is not a valid ${kind} bound (${kind === "money" ? "a finite number with a plain decimal rendering" : kind === "date" ? "one real ISO date string YYYY-MM-DD" : 'one time string: 24-hour H:MM or HH:MM, or 12-hour h:mm with hour 1-12 and AM or PM in UPPER case (strict: "2:30 pm", "2:30PM" and "14:30:00" are not times)'})`);
    } else checkValue(fd, x, `${w}.${k}`);
  }
  for (const [lo, hi] of [["minChars", "maxChars"], ["minWords", "maxWords"], ["minEntries", "maxEntries"]]) {
    if (spec[lo] !== undefined && spec[hi] !== undefined && spec[lo] > spec[hi]) throw fail(`${w}.${hi}`, `must be >= ${lo}`);
  }
  if (kind === "number" || kind === "money" || kind === "date" || kind === "time") {
    if (spec.min !== undefined && spec.gt !== undefined) throw fail(`${w}.gt`, "is refused together with min (sign one lower bound: min is inclusive, gt is exclusive)");
    if (spec.max !== undefined && spec.lt !== undefined) throw fail(`${w}.lt`, "is refused together with max (sign one upper bound: max is inclusive, lt is exclusive)");
    const lowKey = spec.min !== undefined ? "min" : spec.gt !== undefined ? "gt" : null;
    const highKey = spec.max !== undefined ? "max" : spec.lt !== undefined ? "lt" : null;
    if (lowKey !== null && highKey !== null) {
      const val = (k) => (kind === "number" ? spec[k] : parseBound(kind, spec[k]).value);
      const c = kind === "number" ? Math.sign(val(lowKey) - val(highKey)) : compareBounds(kind, val(lowKey), val(highKey));
      const exclusive = lowKey === "gt" || highKey === "lt";
      if (exclusive ? c >= 0 : c > 0) throw fail(`${w}.${highKey}`, exclusive ? `leaves an empty range (the lower bound ${lowKey} must be below ${highKey})` : "must be >= min");
    }
  }
  if (kind === "oneOf" && spec.ignoreCase === true) noFoldDuplicates(spec.values, `${w}.values`);
  if (kind === "money" && spec.currency === undefined && spec.unit === undefined) throw fail(`${w}.currency`, "money needs at least one of currency or unit");
  if (kind === "date" && spec.lang !== undefined && spec.months !== undefined) throw fail(`${w}.months`, "is refused together with lang (sign a built-in language or your own month names, not both)");
}

/** `number` `quantity` (RULED #87): `{ unit?, decimal? }`, both validated like a money decide's; a unit must be what the matcher can match. */
function checkQuantity(fd, x, where) {
  if (!isNonArrayObject(x)) throw fail(where, "must be an object { unit?, decimal? }");
  for (const k of Object.keys(x)) if (!Object.hasOwn(fd.keys, k)) throw fail(`${where}.${k}`, "is not a recognised quantity option (unit, decimal)");
  for (const [k, f] of Object.entries(fd.keys)) if (x[k] !== undefined) checkValue(f, x[k], `${where}.${k}`);
  if (x.unit === undefined) return;
  (Array.isArray(x.unit) ? x.unit : [x.unit]).forEach((u, i) => {
    const at = Array.isArray(x.unit) ? `${where}.unit[${i}]` : `${where}.unit`;
    if (u.split(" ").some((piece) => piece === "" || cleanPiece(piece) !== piece || /\s/.test(piece))) {
      throw fail(at, "must be pieces joined by ONE plain space, each unchanged by cleaning (no leading or trailing space, no other whitespace, no leading ( [ , no trailing ) ] , ; . or [digits]), or it could never match");
    }
  });
}

/** `itemShape` `fields` (RULED #83). Every refusal names its path. `depth` = object levels already entered; `budget.n` counts specs across the whole check. */
function checkItemFields(d, v, where, depth, budget) {
  if (!isNonArrayObject(v)) throw fail(where, "must be an object of field name -> field spec");
  const names = Object.keys(v);
  if (names.length < 1) throw fail(where, "must hold at least one field");
  if (names.length > d.maxFields) throw fail(where, `must hold at most ${d.maxFields} fields`);
  chargeSpecs(d, budget, names.length, where);
  for (const name of names) {
    const w = `${where}.${name}`;
    if (blank(name)) throw fail(where, "holds a field name that is blank");
    if (name.length > MAX_NAME_LEN) throw fail(w.slice(0, where.length + 1 + 40) + "...", `is a field name over ${MAX_NAME_LEN} characters`);
    if (NAME_FORBIDDEN_CHARS.some((ch) => name.includes(ch))) throw fail(w, 'is a field name holding ".", ":", "[" or "]" (they separate the path in a red item)');
    if (RESERVED_REASON_WORDS.includes(name)) throw fail(w, `is a field name that is a reserved reason word (${name}); a red item would print the same for two different reds`);
    checkItemSpec(d, v[name], w, depth, budget, false);
  }
  for (const name of names) if (v[name].requiredWhen !== undefined) checkRequiredWhen(d, v, name, `${where}.${name}`);
}

/** `requiredWhen` (RULED #85) of the field `name` among its siblings `v`. Every refusal names its path. */
function checkRequiredWhen(d, v, name, w) {
  const spec = v[name];
  const rw = spec.requiredWhen;
  const at = `${w}.requiredWhen`;
  if (!isNonArrayObject(rw)) throw fail(at, "must be an object { field, in, ignoreCase? }");
  if (spec.required === true) throw fail(at, "is refused together with required: true (a field that is always required has nothing conditional; sign one)");
  for (const k of Object.keys(rw)) if (!Object.hasOwn(d.common.requiredWhen.keys, k)) throw fail(`${at}.${k}`, "is not a recognised option of requiredWhen (field, in, ignoreCase)");
  for (const k of ["field", "in"]) if (rw[k] === undefined) throw fail(`${at}.${k}`, `is required for requiredWhen`);
  if (typeof rw.field !== "string" || blank(rw.field)) throw fail(`${at}.field`, "must be the non-blank name of a sibling field");
  if (rw.field === name) throw fail(`${at}.field`, "names the field itself (a field cannot be its own trigger)");
  if (!Object.hasOwn(v, rw.field)) throw fail(`${at}.field`, `names ${JSON.stringify(clip(rw.field))}, which is not a field beside this one (a trigger is a sibling in the same fields object, by plain name)`);
  const trig = v[rw.field];
  if (!d.common.requiredWhen.triggerKinds.includes(trig.kind)) throw fail(`${at}.field`, `names a ${trig.kind} field; a trigger must be one of ${d.common.requiredWhen.triggerKinds.join(", ")}`);
  checkValue(d.common.requiredWhen.keys.in, rw.in, `${at}.in`);
  if (rw.ignoreCase !== undefined) checkValue(d.common.requiredWhen.keys.ignoreCase, rw.ignoreCase, `${at}.ignoreCase`);
  if (rw.ignoreCase === true) noFoldDuplicates(rw.in, `${at}.in`);
  if (trig.kind === "oneOf") {
    const fold = trig.ignoreCase === true;
    const can = new Set(fold ? trig.values.map((x) => x.toLowerCase()) : trig.values);
    rw.in.forEach((x, j) => {
      if (!can.has(fold ? x.toLowerCase() : x)) throw fail(`${at}.in[${j}]`, `is not one of the values of the oneOf field ${JSON.stringify(clip(rw.field))}, so it could never match`);
    });
  }
}

/** `compare` and `uniqueBy` (RULED #85) of an itemShape check `c`, against its own `fields`. Every refusal names its path. */
function checkItemRefs(c, where) {
  /** The signed scalar a path names, or a refusal at `w`. */
  const scalar = (path, w, kinds, what) => {
    if (typeof path !== "string" || blank(path)) throw fail(w, "must be a non-blank path (a signed field name, or names joined by \".\" into object fields)");
    const r = resolveItemPath(c.fields, path);
    if (r.why === "unknown") throw fail(w, `${JSON.stringify(clip(path))} is not a signed field (a name, or names joined by "." into object fields)`);
    if (r.why === "through-list") throw fail(w, `${JSON.stringify(clip(path))} goes through a list field (a list entry is never ${what})`);
    if (r.why === "not-object") throw fail(w, `${JSON.stringify(clip(path))} goes through a field that is not an object`);
    if (!kinds.includes(r.spec.kind)) throw fail(w, `${JSON.stringify(clip(path))} is a ${r.spec.kind} field; ${what} takes one of ${kinds.join(", ")}`);
    return r.spec;
  };
  const sameSet = (a, b) => {
    const x = new Set([].concat(a ?? []));
    const y = new Set([].concat(b ?? []));
    return x.size === y.size && [...x].every((z) => y.has(z));
  };
  if (c.compare !== undefined) {
    const w0 = `${where}.compare`;
    const dc = RULES.itemShape.fields.compare;
    if (!Array.isArray(c.compare) || c.compare.length < 1) throw fail(w0, "must be a non-empty array of { field, op, to }");
    if (c.compare.length > dc.maxEntries) throw fail(w0, `must hold at most ${dc.maxEntries} entries`);
    const seen = new Set();
    c.compare.forEach((e, k) => {
      const w = `${w0}[${k}]`;
      if (!isNonArrayObject(e)) throw fail(w, "must be an object { field, op, to }");
      for (const key of Object.keys(e)) if (!["field", "op", "to"].includes(key)) throw fail(`${w}.${key}`, "is not a recognised key of a compare entry (field, op, to)");
      for (const key of ["field", "op", "to"]) if (e[key] === undefined) throw fail(`${w}.${key}`, "is required");
      if (typeof e.op !== "string" || !dc.ops.includes(e.op)) throw fail(`${w}.op`, `must be one of ${dc.ops.map((o) => JSON.stringify(o)).join(", ")}`);
      const fs = scalar(e.field, `${w}.field`, dc.kinds, "compare");
      const ts = scalar(e.to, `${w}.to`, dc.kinds, "compare");
      if (e.field === e.to) throw fail(`${w}.to`, "is the same field as field (a field compared with itself)");
      if (fs.kind !== ts.kind) throw fail(`${w}.to`, `is a ${ts.kind} field and field is a ${fs.kind} field; only like kinds are compared`);
      if (fs.kind === "money" && !(sameSet(fs.currency, ts.currency) && sameSet(fs.unit, ts.unit))) throw fail(`${w}.to`, "signs a different currency or unit set than field (the same amount in two currencies is never comparable)");
      const sig = JSON.stringify([e.field, e.op, e.to]);
      if (seen.has(sig)) throw fail(w, "repeats an earlier compare entry");
      seen.add(sig);
    });
  }
  if (c.uniqueBy !== undefined) {
    const w0 = `${where}.uniqueBy`;
    const du = RULES.itemShape.fields.uniqueBy;
    if (!Array.isArray(c.uniqueBy) || c.uniqueBy.length < 1) throw fail(w0, "must be a non-empty array of { fields, ignoreCase? }");
    if (c.uniqueBy.length > du.maxEntries) throw fail(w0, `must hold at most ${du.maxEntries} entries`);
    const seen = new Set();
    c.uniqueBy.forEach((e, k) => {
      const w = `${w0}[${k}]`;
      if (!isNonArrayObject(e)) throw fail(w, "must be an object { fields, ignoreCase? }");
      for (const key of Object.keys(e)) if (!Object.hasOwn(du.keys, key)) throw fail(`${w}.${key}`, "is not a recognised key of a uniqueBy entry (fields, ignoreCase)");
      if (e.fields === undefined) throw fail(`${w}.fields`, "is required");
      if (e.ignoreCase !== undefined) checkValue(du.keys.ignoreCase, e.ignoreCase, `${w}.ignoreCase`);
      if (!Array.isArray(e.fields) || e.fields.length < 1) throw fail(`${w}.fields`, "must be a non-empty array of paths");
      if (e.fields.length > du.maxFields) throw fail(`${w}.fields`, `must hold at most ${du.maxFields} paths`);
      let foldable = false;
      e.fields.forEach((f, j) => {
        const spec = scalar(f, `${w}.fields[${j}]`, du.kinds, "uniqueBy");
        if (e.fields.indexOf(f) !== j) throw fail(`${w}.fields[${j}]`, "repeats a path already in this key");
        if (spec.kind === "text" || spec.kind === "oneOf") foldable = true;
      });
      if (e.ignoreCase === true && !foldable) throw fail(`${w}.ignoreCase`, "is true but the key holds no text or oneOf field, so it would do nothing");
      const sig = JSON.stringify([e.fields, e.ignoreCase === true]);
      if (seen.has(sig)) throw fail(w, "repeats an earlier uniqueBy entry");
      seen.add(sig);
    });
  }
}

function checkValue(d, v, where) {
  switch (d.type) {
    case "decide-list":
      return checkDecides(d, v, where);
    case "item-fields":
      return checkItemFields(d, v, where, 0, { n: 0 });
    case "item-compare":
    case "item-unique":
      return; // checked against the check's own fields by checkItemRefs (it needs them)
    case "name":
      return checkName(v, where);
    case "string":
      if (d.list && Array.isArray(v)) return checkFormList(d, v, where);
      if (blank(v)) throw fail(where, "must be a non-blank string");
      if (v.length > (d.maxLength ?? MAX_SIGNED_LEN)) throw fail(where, `must be at most ${d.maxLength ?? MAX_SIGNED_LEN} characters`);
      return;
    case "integer":
      if (!Number.isInteger(v) || (d.min !== undefined && v < d.min) || (d.max != null && v > d.max)) {
        throw fail(where, d.min !== undefined ? `must be an integer >= ${d.min}${d.max != null ? ` and <= ${d.max}` : ""}` : "must be an integer");
      }
      return;
    case "number":
      if (typeof v !== "number" || !Number.isFinite(v)) throw fail(where, "must be a finite number");
      return;
    case "boolean":
      if (typeof v !== "boolean") throw fail(where, "must be a boolean");
      return;
    case "explanation":
      if (typeof v !== "string") throw fail(where, "must be a string (the signer's explanation)");
      return;
    case "string-list": {
      if (d.carryPhrases) return checkCarryPhrases(d, v, where);
      if (d.exactItems !== undefined) return checkMonthNames(d, v, where);
      if (!Array.isArray(v) || v.length < 1) throw fail(where, "must be a non-empty array of non-blank strings");
      v.forEach((s, i) => {
        if (blank(s)) throw fail(`${where}[${i}]`, "must be a non-blank string");
        if (s.length > MAX_SIGNED_LEN) throw fail(`${where}[${i}]`, `must be at most ${MAX_SIGNED_LEN} characters`);
      });
      if (d.maxItems !== undefined && v.length > d.maxItems) throw fail(where, `must hold at most ${d.maxItems} strings`);
      if (d.unique && new Set(v).size !== v.length) throw fail(where, "must not contain duplicates");
      return;
    }
    case "enum":
      if (d.list && Array.isArray(v)) return checkFormList(d, v, where);
      if (typeof v !== "string" || !d.enum.includes(v)) throw fail(where, `must be one of ${d.enum.map((e) => JSON.stringify(e)).join(", ")}`);
      return;
    case "number-or-enum":
      if (typeof v === "number" && Number.isFinite(v)) return;
      if (typeof v === "string" && d.enum.includes(v)) return;
      throw fail(where, `must be a finite number or ${d.enum.map((e) => JSON.stringify(e)).join(", ")}`);
    default:
      throw fail(where, "has an unknown field type");
  }
}

function validateCheck(c, where, inputNames) {
  if (c === null || typeof c !== "object" || Array.isArray(c)) throw fail(where, "must be an object");
  const rule = c.rule;
  if (typeof rule !== "string" || !Object.hasOwn(RULES, rule)) {
    throw fail(`${where}.rule`, `is not a known check type: ${typeof rule === "string" ? JSON.stringify(clip(rule)) : typeName(rule)} (see rubricVocabulary)`);
  }
  const def = RULES[rule];
  checkKeys(c, ["id", "rule", ...Object.keys(def.fields)], where);
  checkName(c.id, `${where}.id`);
  if (c.id.includes(":") || FOUNDATIONAL_IDS.has(c.id)) throw fail(`${where}.id`, 'must not contain ":" or be a reserved foundational name');
  if (c.id.includes("\0")) throw fail(`${where}.id`, "must not contain a NUL character (it joins the gate's baseline keys)");
  if (def.signed) {
    const p = signedProblem(/** @type {"cells"|"table"|"diff"} */ (rule), c);
    if (p) throw fail(p.path ? `${where}.${p.path}` : where, p.message);
    // a table a check reads is a signed input (sha256 over tableSha); a diff's AFTER table is the artifact being checked, so it is not
    for (const k of rule === "diff" ? ["before"] : ["table"]) {
      if (!inputNames.has(c[k])) throw fail(`${where}.${k}`, `names table ${JSON.stringify(clip(c[k]))}, which is not in spec.inputs (sign its tableSha)`);
    }
    return;
  }
  for (const [name, d] of Object.entries(def.fields)) {
    const v = c[name];
    if (v === undefined) {
      if (d.required) throw fail(`${where}.${name}`, `is required for ${rule}`);
      continue;
    }
    checkValue(d, v, `${where}.${name}`);
    if ((rule === "sections" || rule === "sectionOrder" || rule === "sectionWords") && name === "names") {
      // A heading line's trailing ":" is stripped from the LINE, never from the name, so such a name could never match.
      v.forEach((n, i) => {
        if (n.trim().endsWith(":")) throw fail(`${where}.names[${i}]`, `${JSON.stringify(n)} ends in ":", which can never match (the ":" is stripped from the heading line, not the name); drop the ":"`);
      });
    }
    if (d.ref === "input" && !inputNames.has(v)) throw fail(`${where}.${name}`, `names input ${JSON.stringify(clip(v))}, which is not in spec.inputs`);
  }
  if ((rule === "in" || rule === "notIn") && c.ignoreCase === true) noFoldDuplicates(c.values, `${where}.values`);
  if (def.exactlyOne) {
    const have = def.exactlyOne.filter((k) => c[k] !== undefined);
    if (have.length !== 1) throw fail(where, `needs exactly one of ${def.exactlyOne.join(", ")}`);
  }
  if (rule === "itemShape" && c.minItems !== undefined && c.maxItems !== undefined && c.minItems > c.maxItems) throw fail(`${where}.maxItems`, "must be >= minItems");
  if (rule === "itemShape") checkItemRefs(c, where);
  if (rule === "atMost" && !c.order.includes(c.value)) throw fail(`${where}.value`, "must be one of order");
}

/**
 * Validate a rubric spec and return it frozen. Refuses (throws) rather than bends:
 * an unknown check type, an unknown field, a missing required field, a count that
 * is not an integer >= 1 (`maxListItems` value: >= 0), a list that is empty or holds an empty/whitespace-only
 * string, `blockLines` without both `size` and `phrases`, `commandExit` with `noneExit`, `notWorse` without a
 * `direction`, `__proto__`/`constructor`/`prototype` keys anywhere, and a
 * non-JSON value. The result is a null-prototype deep copy; the caller's object is
 * never held. Pass `{ sha256 }` to also verify the signed fingerprint.
 * @param {object} spec
 * @param {{sha256: string}} [opts]
 * @returns {Rubric}
 * @when Reach for this the moment a rubric spec exists (a drafter produced it, or a signed one is being loaded): it is the draft-time gate that refuses a line mapping to no owned check, and the load-time gate that refuses an unsigned or tampered spec. Its result is what `checkStep` takes.
 * @category rubric
 * @signature createRubric(spec: object, opts?: { sha256: string }) => Rubric
 * @fails Throws `Error("invalid rubric: <path> <reason>")` (with `.path`) on any invalid spec — never returns a partial rubric. With `opts`, also throws when `opts.sha256` is missing or not equal to `rubricSha(spec)`. Day 1 refuses `judged` checks and `onExhausted: "ask"` (later work), and a `requiresHuman` checkpoint that is not `gating`.
 * @example
 * import { createRubric, rubricSha } from "bareguard";
 * const spec = { schema: 1, goal: "Write the resume", checkpoints: { resume: { gating: true,
 *   checks: [{ id: "words-cap", rule: "maxWords", field: "text", value: 600 }] } } };
 * const rubric = createRubric(spec, { sha256: rubricSha(spec) }); // throws on a bad spec or a wrong sha
 */
export function createRubric(spec, opts) {
  const s = snapshot(spec, "spec", 0);
  if (s === null || typeof s !== "object" || Array.isArray(s)) throw fail("spec", "must be an object");
  checkKeys(s, ["schema", "goal", "inputs", "judge", "reads", "checkpoints", "onExhausted", "maxReds"], "spec");
  if (s.schema !== 1) throw fail("spec.schema", "must be 1");
  if (blank(s.goal)) throw fail("spec.goal", "must be a non-blank string");

  const inputNames = new Set();
  if (s.inputs !== undefined) {
    if (!Array.isArray(s.inputs)) throw fail("spec.inputs", "must be an array");
    s.inputs.forEach((i, n) => {
      const w = `spec.inputs[${n}]`;
      if (i === null || typeof i !== "object" || Array.isArray(i)) throw fail(w, "must be an object");
      checkKeys(i, ["name", "sha256"], w);
      checkName(i.name, `${w}.name`);
      if (typeof i.sha256 !== "string" || !SHA_HEX.test(i.sha256)) throw fail(`${w}.sha256`, "must be a 64-character lowercase hex sha256");
      if (inputNames.has(i.name)) throw fail(`${w}.name`, "is a duplicate input name");
      inputNames.add(i.name);
    });
  }
  if (s.judge !== undefined && s.judge !== null) {
    const j = s.judge;
    if (typeof j !== "object" || Array.isArray(j)) throw fail("spec.judge", "must be an object or null");
    checkKeys(j, ["provider", "model", "cutoff", "band"], "spec.judge");
    if (blank(j.provider)) throw fail("spec.judge.provider", "must be a non-blank string");
    if (blank(j.model)) throw fail("spec.judge.model", "must be a non-blank string");
    for (const k of ["cutoff", "band"]) {
      if (j[k] !== undefined && (typeof j[k] !== "number" || !Number.isFinite(j[k]))) throw fail(`spec.judge.${k}`, "must be a finite number");
    }
  }
  if (s.reads !== undefined) checkValue({ type: "integer", min: 1 }, s.reads, "spec.reads");
  if (s.maxReds !== undefined) checkValue({ type: "integer", min: 1 }, s.maxReds, "spec.maxReds");
  if (s.onExhausted !== undefined && s.onExhausted !== "fail") {
    throw fail("spec.onExhausted", s.onExhausted === "ask" ? 'is "ask", which is not available yet; use "fail"' : 'must be "fail"');
  }

  const cps = s.checkpoints;
  if (cps === null || typeof cps !== "object" || Array.isArray(cps)) throw fail("spec.checkpoints", "must be an object");
  const ids = Object.keys(cps);
  if (ids.length === 0) throw fail("spec.checkpoints", "must name at least one checkpoint");
  for (const id of ids) {
    const w = `spec.checkpoints.${id}`;
    checkName(id, w, "has a blank checkpoint id");
    if (id.includes(":")) throw fail(w, 'checkpoint ids must not contain ":"');
    if (id.includes("\0")) throw fail(w, "checkpoint ids must not contain a NUL character (it joins the gate's accept and baseline keys)");
    const cp = cps[id];
    if (cp === null || typeof cp !== "object" || Array.isArray(cp)) throw fail(w, "must be an object");
    checkKeys(cp, ["gating", "requiresHuman", "accept", "checks"], w);
    if (typeof cp.gating !== "boolean") throw fail(`${w}.gating`, "must be a boolean");
    if (cp.requiresHuman !== undefined) {
      if (cp.requiresHuman !== true) throw fail(`${w}.requiresHuman`, "must be true when present");
      if (!cp.gating) throw fail(`${w}.requiresHuman`, "needs a gating checkpoint (it would never be enforced)");
    }
    if (cp.accept !== undefined) {
      if (cp.accept !== "live" && cp.accept !== "later") throw fail(`${w}.accept`, 'must be "live" or "later"');
      if (cp.requiresHuman !== true) throw fail(`${w}.accept`, "needs requiresHuman: true (nothing is asked otherwise)");
    }
    if (!Array.isArray(cp.checks)) throw fail(`${w}.checks`, "must be an array");
    const seen = new Set();
    cp.checks.forEach((c, n) => {
      validateCheck(c, `${w}.checks[${n}]`, inputNames);
      if (seen.has(c.id)) throw fail(`${w}.checks[${n}].id`, `duplicates id ${JSON.stringify(c.id)} in this checkpoint`);
      seen.add(c.id);
    });
  }

  if (opts !== undefined) {
    if (opts === null || typeof opts !== "object" || typeof opts.sha256 !== "string") throw fail("opts.sha256", "is required to verify a signed rubric");
    if (opts.sha256 !== canonSha(s)) throw fail("opts.sha256", "does not match the rubric: unsigned or tampered");
  }
  deepFreeze(s);
  BRANDED.add(s);
  return s;
}

function canonSha(copy) {
  return sha256Hex(canon(copy));
}

/**
 * The rows a signed `formula` / `formulaAll` check matches on these tables, without a claim (RULED #93). The check's own evaluator.
 * @param {object} check a signed or drafted `cells` `formula` or `table` `formulaAll` check (not mutated)
 * @param {Object<string, Table>} tables
 * @param {{name: string, sha256: string}[]} [inputs] the spec's `inputs` (`rubric.inputs`): with it the table must hash to its signed sha256
 * @returns {{ ok: boolean, rows?: number[], unknown?: number[], bad?: {row: number, column?: string, kind?: "unreadable"|"divide-by-zero"}[], skipped?: {row: number, column: string, kind: "unreadable"}[], value?: number, kind?: string }}
 * @when Reach for this when you need the answer of a signed formula itself, before or without a worker's claim: to show the person which rows their rule picks while they sign it, or to hand a report writer the true rows. It is the evaluator `checkStep` uses, so the two cannot disagree; to judge a claim use `checkStep`.
 * @category rubric
 * @signature formulaRows(check: object, tables: object, inputs?: {name: string, sha256: string}[]) => { ok: boolean, rows?: number[], unknown?: number[], bad?: {row: number, column?: string, kind?: "unreadable"|"divide-by-zero"}[], skipped?: {row: number, column: string, kind: "unreadable"}[], value?: number, kind?: string }
 * @fails Never throws. `{ ok: false, kind }`: "check-invalid" (not a valid formula or formulaAll check as createRubric would accept it, apart from `id`, which is not validated: a check with no `id` is accepted; also hostile or unclonable input, or a column the table does not have), "formula-too-large" (the check over this table is estimated above the work limit of 5,000,000 units; decided before any math, nothing partial is returned), "table-invalid" (the table is missing, malformed or over the size caps), "sha-mismatch" (only when `inputs` names the table with another sha256; without `inputs` the hash is not checked), "no-result" / "merged-cell" `{ bad: [{ row, column }] }` (unreleased, typed cells: a column the formula reads holds a `none` / `merged` cell; nothing is computed), "written-differently" `{ bad: [{ row, column }] }` (unreleased, ruling #98, typed cells: an `equals` text or `containsPhrase` phrase could be a stored number or date of that column written another way, e.g. "1,250" for 1250; nothing is computed; "no-result" and "merged-cell" win). `rows` = rows where the tree is true (every row in range without `where`); `unknown` = rows where it is neither true nor false (a blank or unreadable cell, or a divide by zero, decides it). `bad` = what would make the check red: `{ row, column, kind: "unreadable" }` for each unreadable cell behind an unknown row or in the aggregated column (the check's `unreadable-cell` items), then `{ row, kind: "divide-by-zero" }` for each row whose unknown comes from a zero divisor (its `div-zero` items). Blank cells are never listed, nor a bad value in a branch the other side decides (`or(true, bad)`). `ok` stays true with `bad` items. `skipped` only when the check signs `unreadable: "skip"` (`[]` when nothing was): `{ row, column, kind: "unreadable" }` for each unreadable cell of a row left out, in the order of `bad` and never also in it; such a row stays in `unknown`. A row unknown only because of blanks is not listed. `value` only with `aggregate`, and absent when `bad` is not empty, when the check would be red `no-values`, or the value is too large to be a number.
 * @example
 * import { formulaRows } from "bareguard";
 * const sheet = { header: ["Spend", "Budget"], rows: [{ rowNumber: 2, cells: ["105", "100"] }, { rowNumber: 3, cells: ["104.99", "100"] }, { rowNumber: 4, cells: ["", "100"] }] };
 * const over = { op: "gte", left: { col: "Spend" }, right: { op: "plus", args: [{ col: "Budget" }, { op: "percentOf", pct: { percent: 5 }, of: { col: "Budget" } }] } };
 * formulaRows({ id: "over", rule: "cells", table: "t", claim: "a", op: "formula", where: over }, { t: sheet });
 * // { ok: true, rows: [2], unknown: [4], bad: [] }
 */
export function formulaRows(check, tables, inputs) {
  let c;
  try {
    c = snapshot(check, "check", 0); // createRubric's own copy and limits (read once)
  } catch {
    return { ok: false, kind: "check-invalid" };
  }
  return formulaRowsOf(c, tables, inputs);
}

/**
 * The whole computed answer of a signed `cells` check on these tables, without a claim (RULED #96). The grader's own evaluator.
 * @param {object} check a signed or drafted `cells` check, any op (not mutated)
 * @param {Object<string, Table>} tables
 * @param {{name: string, sha256: string}[]} [inputs] the spec's `inputs` (`rubric.inputs`): with it the table must hash to its signed sha256
 * @returns {CellsAnswer}
 * @when Reach for this when you need the answer of a `cells` check itself, before or without a worker's claim: to fill a report with figures bareguard computed, or to show the person the answer their check gives while they sign it. It is the evaluator `checkStep` uses, and every form of `answer` is green as a claim, one form at a time (unreleased). To judge a claim use `checkStep`; for the rows of a `formulaAll` check use `formulaRows`.
 * @category rubric
 * @signature cellsAnswer(check: object, tables: object, inputs?: {name: string, sha256: string}[]) => { ok: boolean, answer?: object, blank?: number[], tied?: {rows: number[], take: number}, unknown?: number[], skipped?: {row: number, column: string, kind: "unreadable"}[], kind?: string, bad?: {row: number, column: string}[], rows?: number[], measured?: number, limit?: number }
 * @fails Never throws. No answer is `{ ok: false, kind }` and no figure or partial list. "check-invalid": not a `cells` check as createRubric would accept it (`id` is not validated), hostile or unclonable input, a column or row the table does not have, or an unreadable `inputs`. "table-invalid": the table is missing or malformed. "sha-mismatch": only when `inputs` names the table with another sha256; without `inputs` the hash is not checked. "no-result" / "merged-cell" `{ bad: [{ row, column }] }` (unreleased, typed cells): a column the check reads holds a `none` / `merged` cell; nothing is computed; with both, "no-result" with only its own cells. "written-differently" `{ bad: [{ row, column }] }` (unreleased, ruling #98, typed cells), by row then column, uncapped, nothing computed, after the two kinds above: a column the check reads AS TEXT holds a value written another way than a stored number or date, so the compare would silently miss. For a signed text (`where` / formula `equals`, a text `found` needle that no cell in range is exactly, `lookup` keyValue) or a `containsPhrase` phrase, `bad` is the stored number or date cells; for a column compared with itself (`duplicates`, `uniqueCount` text, `groupTotals` groupColumn, `rows` keyColumn as text) it is the text cells. A signed `decimals` or `dateFormats` entry for the column settles how a text is read (a text that reads under that decimal mark is read under it only; one that is a real day in that format means that day only; any other text keeps every reading). Nothing is ever matched by value. This kind may get narrower. "table-too-large" `{ measured, limit }`: over 500,000 cells or 16 MiB of text. "formula-too-large" `{ measured, limit }`: as `formulaRows`. "unreadable-cell" `{ bad: [{ row, column }] }`: every unreadable cell the check reads, by row then column; it wins over the kinds below. "div-zero" `{ rows }`: formula rows dividing by zero. "no-values": average, averageIf, median, min, max, earliest, latest or a formula average/min/max over no values, or percentOfTotal with a total of 0. "value-overflow": the computed value is too large to be a number; for groupTotals `{ rows }`, the first row of each such group. "fewer-than-n" `{ measured, limit }`: topN with `measured` numbers and `n` = `limit`. "lookup-not-unique" `{ measured }`: the key matches `measured` rows. "lookup-unreadable" `{ rows }`: the found cell is not a number or date. "empty-operand" `{ rows }`: band or daysSince rows with a blank cell and no `allowEmpty`. "no-band" `{ rows }`: rows in no band (reported when no cell is blank or unreadable). Success is `{ ok: true, answer, blank }`: `answer` is the claim shape with every form filled and nothing cut (`{ value }`, `{ totals }` in the order of each group's first counted row, `{ bands }`, `{ days }`, `{ values, rows }` for duplicates with values first seen first and rows ascending (not paired), `{ rows }` plus `keys` when `keyColumn` is signed (`keys[i]` belongs to `rows[i]`), `{ rows, values }` for topN). topN rows are best first and match `values`; when the tie at the cut does not fit, `rows` holds only the rows that certainly belong and `tied: { rows, take }` names the tied rows in sheet order, any `take` of which complete the answer. With `ties: "all"` every tied row is in `rows`, so `rows` can be longer than `values`. earliest, latest and a text or date lookup give the cell's own text. `blank` is the rows whose cell in the op's own column was blank and so not counted, among the rows the op looks at (formula: the aggregated column; [] for countIf, countEmpty, rowCount, rows, found, lookup, daysBetween, a single-cell daysSince). A formula answer also has `unknown` and, when signed, `skipped`, as `formulaRows`. A claim may hold at most 100,000 entries; an answer can be longer. Hand in ONE form as the claim: for topN (`{ rows, values }`) and `rows` with `keyColumn` (`{ rows, keys }`) the whole `answer` object is red `claim-malformed` (`duplicates` takes both forms together).
 * @example
 * import { cellsAnswer } from "bareguard";
 * const sheet = { header: ["Item", "Spend"], rows: [{ rowNumber: 2, cells: ["a", "0.10"] }, { rowNumber: 3, cells: ["b", ""] }, { rowNumber: 4, cells: ["c", "0.20"] }] };
 * cellsAnswer({ id: "total", rule: "cells", table: "t", claim: "a", op: "sum", column: "Spend" }, { t: sheet });
 * // { ok: true, answer: { value: 0.3 }, blank: [3] }
 */
export function cellsAnswer(check, tables, inputs) {
  let c;
  try {
    c = snapshot(check, "check", 0);
  } catch {
    return { ok: false, kind: "check-invalid" };
  }
  return cellsAnswerOf(c, tables, inputs);
}

/**
 * A table as the checks read it: every cell a string, in the formats given (RULED #97). The checks' own conversion step.
 * @param {Table} table typed rows, or bareoffice's table() shape (not mutated)
 * @param {{dateFormats?: {column: string, format: string}[], decimals?: {column: string, decimal: string}[]}} [options] as a check signs them
 * @returns {TableText}
 * @when Reach for this when you need to READ or PRINT a table that holds typed cells (bareoffice's table() shape): to show the person the rows, or to give a worker the same strings a check will compare its claim with (pass the check's own `dateFormats` and `decimals`). For reading only: give the checks the ORIGINAL table, because in this text a `none` or `merged` cell looks blank. To judge or compute, use `checkStep` or `cellsAnswer`.
 * @category rubric
 * @signature tableText(table: object, options?: {dateFormats?: {column: string, format: string}[], decimals?: {column: string, decimal: string}[]}) => { ok: boolean, header?: string[], rows?: {rowNumber: number, cells: string[]}[], noResult?: {row: number, column: string, index: number}[], merged?: {row: number, column: string, index: number}[], kind?: string, measured?: number, limit?: number }
 * @fails Never throws. `{ ok: false, kind }`: "check-invalid" (`options` is not a plain object, holds another key than `dateFormats` and `decimals`, holds a list `createRubric` would refuse, or names a column the table does not have or has more than once), "table-invalid" (the table is missing or malformed), "table-too-large" `{ measured, limit }` (over 500,000 cells, blank rows put back included, or 16 MiB of text, numbers written out included). Success is `{ ok: true, header, rows, noResult, merged }`: `rows` includes the blank rows put back when `headerRow` is given; a `number` cell is written out in full with "." or, in a column given `decimal: ","`, with ","; a `date` cell that is a plain YYYY-MM-DD day is written in the column's format, and stays as it is without one; a date with a time, and a time alone, are never rewritten; `text`, `bool` and `error` cells are their text; `empty`, `none` and `merged` cells are "". `noResult` and `merged` list the `none` and `merged` cells of EVERY column, by row then column, as `{ row, column, index }` (`column` is the header's text, which may be empty or repeated; `index` counts from 0). A header cell is never rewritten. A table of plain strings comes back with equal content and both lists empty.
 * @example
 * import { tableText } from "bareguard";
 * const sheet = { headerRow: 1, header: [{ text: "Due", kind: "text" }, { text: "Amount", kind: "text" }], rows: [{ rowNumber: 2, cells: [{ text: "2026-03-15", kind: "date" }, { text: "1.125", kind: "number" }] }] };
 * tableText(sheet, { dateFormats: [{ column: "Due", format: "DD/MM/YYYY" }], decimals: [{ column: "Amount", decimal: "," }] });
 * // { ok: true, header: ["Due", "Amount"], rows: [{ rowNumber: 2, cells: ["15/03/2026", "1,125"] }], noResult: [], merged: [] }
 */
export function tableText(table, options) {
  const o = /** @type {any} */ (Object.create(null));
  try {
    if (options !== undefined) {
      if (!isNonArrayObject(options)) return { ok: false, kind: "check-invalid" };
      for (const k of Object.keys(options)) {
        if (k !== "dateFormats" && k !== "decimals") return { ok: false, kind: "check-invalid" };
        const v = /** @type {any} */ (options)[k];
        if (v !== undefined) o[k] = snapshot(v, k, 1); // createRubric's own copy and limits
      }
    }
  } catch {
    return { ok: false, kind: "check-invalid" };
  }
  return tableTextOf(table, o);
}

/**
 * The sha256 (hex) of a typed table, over a canonical form of its header and each row's rowNumber and cells. Sign it in `spec.inputs`
 * (`{ name, sha256: tableSha(table) }`): a `cells` / `table` / `diff` check reads only a table that hashes to its signed sha256.
 * @param {Table} table
 * @returns {string|null}
 * @when Reach for this when a rubric check (`cells`, `table`, or the BEFORE table of a `diff`) reads a table: compute the sha of the typed rows you will pass in `opts.tables[name]`, put it in `spec.inputs`, and the human signs it with the rubric. Do not reimplement the canonical form. The AFTER table of a `diff` is the artifact being checked and is not signed.
 * @category rubric
 * @signature tableSha(table: {headerRow?: number, header: (string|{text: string, kind: string})[], rows: {rowNumber: number, cells: (string|{text: string, kind: string})[]}[]}) => string | null
 * @fails Never throws. Returns null when the value is not a valid typed table: a non-object, a missing or non-array header or rows, a non-string header or cell, a ragged row, a duplicate header, a rowNumber that is not an integer >= 2 and strictly increasing, a table over the size caps (500,000 cells / 16 MiB), a throwing getter or a Proxy. null is not a sha: createRubric refuses it as an input sha256, so a table that cannot be signed cannot be read. The sha covers the typed rows, not the raw file: the same file parsed differently is a different table. Typed cells (bareoffice's table() shape, unreleased): `text`, `bool`, `error` and `empty` cells hash as the same strings; `number`, `date`, `none` and `merged` cells hash apart from any string; blank rows put back by `headerRow` are hashed; repeated headers are then allowed.
 * @example
 * import { tableSha } from "bareguard";
 * tableSha({ header: ["Id"], rows: [{ rowNumber: 2, cells: ["a"] }] }); // 64 hex chars, stable
 */
export function tableSha(table) {
  return tableShaOf(table);
}

// --- quoteIn / numbersInQuote -----------------------------------------------

// Strip the markers FIRST, then collapse+trim, so a quote that is only markers/whitespace
// is empty (a vacuous quote must not match) and "a ** b" still equals "a b".
export function normalizeForQuote(s) {
  return s.split("**").join("").split("__").join("").replace(/\s+/g, " ").trim();
}

// wholeLines mode (opt-in). Per line: trim, strip ONE leading comment decoration, then
// normalizeForQuote. Decoration is stripped from the RAW line, before "**" removal, because
// "/**" would otherwise normalize to "/". A line that is ONLY decoration ("/**", "*/", "//",
// "*", "#") would strip to "" and could never be quoted, so it keys as itself (whitespace
// collapsed, nothing else removed). Applied identically to quote and source lines.
function wholeLineKey(line) {
  const t = line.trim();
  if (t === "") return { key: "", deco: false };
  let rest = t;
  if (t.startsWith("/**")) rest = t.slice(3);
  else if (t.startsWith("*/")) rest = t.slice(2);
  else if (t.startsWith("//")) rest = t.slice(2);
  else if (t === "*" || t.startsWith("* ") || t.startsWith("*\t")) rest = t.slice(1);
  else if (t === "#" || t.startsWith("# ") || t.startsWith("#\t")) rest = t.slice(1); // "#include", "#!" stay whole
  const n = normalizeForQuote(rest);
  if (n !== "") return { key: n, deco: false };
  // only-decoration line is itself (and skippable for adjacency); only-markers is empty
  return rest === t ? { key: "", deco: false } : { key: t.replace(/\s+/g, " "), deco: true };
}

// all: every non-empty key. subst: the same minus decoration-only lines (the skippable ones).
function wholeLineKeys(text) {
  const all = [];
  const subst = [];
  for (const line of text.split(/\r\n|\r|\n/)) {
    const { key, deco } = wholeLineKey(line);
    if (key === "") continue;
    all.push(key);
    if (!deco) subst.push(key);
  }
  return { all, subst };
}

// KMP: does `pat` occur as a contiguous run in `text`? Linear in both; arrays of strings.
function hasRun(pat, text) {
  const fail = new Array(pat.length).fill(0);
  for (let i = 1, k = 0; i < pat.length; i++) {
    while (k > 0 && pat[i] !== pat[k]) k = fail[k - 1];
    if (pat[i] === pat[k]) k++;
    fail[i] = k;
  }
  for (let i = 0, k = 0; i < text.length; i++) {
    while (k > 0 && text[i] !== pat[k]) k = fail[k - 1];
    if (text[i] === pat[k]) k++;
    if (k === pat.length) return true;
  }
  return false;
}

/**
 * Is `quote` in `source`? Minimal normalization on both sides: whitespace runs
 * collapse to one space (then trim), and `**` and `__` are removed. Then plain
 * substring containment (not line-wise). Case-sensitive. An empty quote (after
 * normalizing) is not ok; a source over 5 MiB (5 * 1024 * 1024 UTF-8 bytes) is not ok.
 *
 * Opt-in `opts.wholeLines === true` switches to whole-line matching: the quote and the
 * source are split into lines (CRLF ok), each line is normalized on its own and one
 * leading comment decoration is stripped (`/**`, `*` + space or a lone `*`, `*` + `/`, `//`,
 * and `#` only as a lone `#` line or before a space or tab, so `#include` stays whole; a `//` mid-line is never
 * touched). A line that is only decoration (`/**`, `*` + `/`) is compared as itself. Lines are
 * compared by equality (not substring), so a fragment of a line is not-found. The quote's lines
 * must match a CONTIGUOUS run of source lines, in order; empty and decoration-only lines
 * (`/**`, `*` + `/`, `*`, `//`, `#`) are skipped on BOTH sides when checking adjacency, so a doc
 * block's blank ` *` line may be left out or included. A quote that is ENTIRELY decoration-only
 * (e.g. `/**` alone) falls back to: every non-empty quote line equals some source line. Such a
 * quote matches any source holding that line and proves nothing about WHERE it sits; a caller
 * that needs location must check it itself. Any `opts` other than an object with
 * `wholeLines === true` (absent, non-object, non-boolean `wholeLines`, or a throwing getter or
 * Proxy) means the default mode; it never throws. In a MIXED quote, decoration-only lines are
 * skipped too, so a quote's `/**` or `*` + `/` lines need not appear in the source (`/**`, `foo`,
 * `*` + `/` matches a source `foo`); only the substantive lines are proven.
 * @param {string} quote
 * @param {string} source
 * @param {{wholeLines?: boolean}} [opts]
 * @returns {{ok: boolean, why?: string}}
 * @when Reach for this to check that a quote a model returned really appears in the frozen text it claims to cite, forgiving only markdown bold and reflowed whitespace — so a paraphrase or a changed word fails, but a quote copied across a line wrap or out of a bold run passes. Pass `{ wholeLines: true }` when a bare word like "return" must not pass by hiding inside a longer line.
 * @category rubric
 * @signature quoteIn(quote: string, source: string, opts?: { wholeLines?: boolean }) => { ok: boolean, why?: "not-a-string"|"source-too-large"|"empty-quote"|"not-found" }
 * @fails Never throws. A non-string argument, an empty quote and an oversize source each return `{ ok: false, why }`. A bad `opts` is ignored (default mode). Plain substring, Set lookup and a linear KMP run search; no regex built from input.
 * @example
 * import { quoteIn } from "bareguard";
 * quoteIn("ships in 2 weeks", "It **ships in\n2 weeks**.").ok; // true
 * quoteIn("ships in 3 weeks", "It ships in 2 weeks.").ok;      // false
 * quoteIn("ships", " * It ships in 2 weeks.", { wholeLines: true }).ok; // false (not a whole line)
 */
export function quoteIn(quote, source, opts) {
  if (typeof quote !== "string" || typeof source !== "string") return { ok: false, why: "not-a-string" };
  if (Buffer.byteLength(source, "utf8") > SOURCE_CAP_BYTES) return { ok: false, why: "source-too-large" };
  let whole = false;
  try {
    whole = opts !== null && typeof opts === "object" && opts.wholeLines === true; // hostile getter/Proxy: default mode
  } catch {
    whole = false;
  }
  if (whole) {
    const q = wholeLineKeys(quote);
    if (q.all.length === 0) return { ok: false, why: "empty-quote" };
    const src = wholeLineKeys(source);
    if (q.subst.length === 0) {
      const have = new Set(src.all); // all decoration-only: per-line equality, proves nothing about location
      return q.all.every((k) => have.has(k)) ? { ok: true } : { ok: false, why: "not-found" };
    }
    return hasRun(q.subst, src.subst) ? { ok: true } : { ok: false, why: "not-found" };
  }
  const q = normalizeForQuote(quote);
  if (q === "") return { ok: false, why: "empty-quote" };
  return normalizeForQuote(source).includes(q) ? { ok: true } : { ok: false, why: "not-found" };
}

// Number-token logic, shared by numbersInQuote and runCited (which scans each distinct raw quote once).
function numberTokens(s) {
  return s.match(/\d+(?:\.\d+)?/g) ?? [];
}

function missingNumbers(claim, have) {
  const missing = [];
  for (const t of numberTokens(claim)) {
    if (!have.has(t) && !missing.includes(t)) missing.push(t);
    if (missing.length >= MAX_ITEMS) break;
  }
  return missing;
}

/**
 * Does every number in `claim` appear as a number in `quote`? A number token is
 * ASCII digits with an optional fractional part (`\d+(?:\.\d+)?`) and is compared
 * as the exact token, so `8` does not match `2018`, and `8x`, `1.2k`, `50%` and
 * `2 weeks` yield 8, 1.2, 50 and 2. Known gaps, by design: number words are not
 * checked, and thousands separators are not stripped (`1,200` vs `1200` is a false red).
 * @param {string} claim
 * @param {string} quote
 * @returns {{ok: boolean, missing: string[], why?: string}}
 * @when Reach for this right after `quoteIn` passes, to catch a claim whose figures drifted from the quote that supposedly backs it (a quote saying "2 weeks" cannot back a claim of "4 hours").
 * @category rubric
 * @signature numbersInQuote(claim: string, quote: string) => { ok: boolean, missing: string[], why?: "not-a-string" }
 * @fails Never throws. A non-string argument returns `{ ok: false, missing: [] , why: "not-a-string" }`. `missing` lists the claim's unmatched tokens, de-duplicated and capped at 20.
 * @example
 * import { numbersInQuote } from "bareguard";
 * numbersInQuote("delivers 8x faster", "delivers 8x faster").ok;   // true
 * numbersInQuote("delivers in 4 hours", "delivers in 2 weeks");    // { ok: false, missing: ["4"] }
 */
export function numbersInQuote(claim, quote) {
  if (typeof claim !== "string" || typeof quote !== "string") return { ok: false, missing: [], why: "not-a-string" };
  const missing = missingNumbers(claim, new Set(numberTokens(quote)));
  return { ok: missing.length === 0, missing };
}

// --- renderGaps --------------------------------------------------------------

/**
 * One list of strings for a rendered sentence, each JSON-escaped (a quote, backslash, newline or other control character never
 * lands raw). `bare` leaves a plain token (row numbers, `row:Column`, `Column`) unquoted so `rows-missing: 2, 7` stays readable.
 */
function quoteList(a, bare = false) {
  return a.map((k) => {
    const s = String(k);
    return bare && /^[\w:.,-]+$/.test(s) ? s : JSON.stringify(s);
  }).join(", ");
}

/**
 * The gaps that render as a plain sentence instead of a JSON row (fwdloop's strike detection keys on these
 * exact strings). null = not one of them, or a field is missing / the wrong type / unreadable: use the JSON row.
 */
function renderSentence(g, more = 0) {
  try {
    const tail = more > 0 ? ` and ${more} more` : "";
    const kind = g.kind;
    if (kind === "section-words") {
      const { section, words, asked, lo, hi } = g;
      if (typeof section !== "string" || [words, asked, lo, hi].some((n) => typeof n !== "number")) return null;
      return `${section}: ${words} words, about ${asked} asked (${lo}-${hi})${tail}`;
    }
    if (typeof kind === "string" && Object.hasOwn(CELLS_GAP_KINDS, kind)) {
      // cells/table/diff gaps: `<check id>: <what>[ (<measured> vs <limit>)][: item, item][ and N more]`
      if (typeof g.id !== "string") return null;
      const items = Array.isArray(g.items) ? g.items.map((x) => String(x)) : [];
      const n = typeof g.itemsTotal === "number" ? g.itemsTotal - items.length : 0;
      const m = g.measured;
      const l = g.limit;
      const num = (v) => typeof v === "number" || typeof v === "string";
      // a string `measured` is the worker's claim: rendered like an item, so a newline in it never lands raw
      const show = (v) => (typeof v === "string" ? quoteList([v], true) : v);
      const meas = num(m) && num(l) ? ` (${show(m)} vs ${show(l)})` : num(m) ? ` (${show(m)})` : "";
      return `${g.id}: ${CELLS_GAP_KINDS[kind]}${meas}${items.length ? `: ${quoteList(items, true)}` : ""}${n > 0 ? ` and ${n} more` : ""}`;
    }
    if (kind === "none-found") {
      const { phrases, field } = g;
      if (!Array.isArray(phrases) || phrases.length === 0 || typeof field !== "string") return null;
      const n = typeof g.itemsTotal === "number" ? g.itemsTotal - phrases.length : 0;
      return `none of these words appear in ${JSON.stringify(field)}: ${quoteList(phrases)}${n > 0 ? ` and ${n} more` : ""}`;
    }
    if (kind === "extra-keys") {
      const { keys, allowed } = g;
      if (!Array.isArray(keys) || !Array.isArray(allowed) || allowed.length === 0) return null;
      const q = quoteList;
      const al = q(allowed);
      const n = typeof g.itemsTotal === "number" ? g.itemsTotal - keys.length : 0;
      return `artifact has key(s) ${q(keys)}${n > 0 ? ` and ${n} more` : ""} besides ${al}; the check reads ${al} only, so put the whole answer in ${al}`;
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * A deterministic one-string render of a gap list: each gap becomes a JSON array
 * of its fields in a FIXED order [key, check, kind, field, measured, limit,
 * direction, items, itemsTotal] (absent = null), and the entries are joined by
 * "; " in the order given (the minted order is signed check order). The gaps
 * `sectionWords` (kind `section-words`) and `allowedKeys` (kind `extra-keys`) render as a plain
 * sentence instead, exactly: `<section>: <words> words, about <asked> asked (<lo>-<hi>)` and
 * `artifact has key(s) "k1", "k2" besides "text"; the check reads "text" only, so put the whole answer in "text"`
 * (each key is JSON-escaped; when `itemsTotal` exceeds the items shown, ` and N more` follows the key list, and on the last
 * `section-words` sentence). A `carriesAny` `none-found` gap (RULED #69) also renders as a sentence: `none of these words appear in "body": "crash", "hang"`
 * (the field and each phrase JSON-escaped; ` and N more` when `itemsTotal` exceeds the phrases shown).
 * JSON makes the other rows' render injective, so the same failing state always gives the same string and
 * different states give different strings.
 * @param {Gap[]} gaps
 * @returns {string}
 * @when Reach for this to detect a stuck retry loop: render the gaps of each try and compare the strings — an identical render means the worker changed nothing that the checks can see.
 * @category rubric
 * @signature renderGaps(gaps: Gap[]) => string
 * @fails Never throws. A non-array returns ""; an element that is not an object is skipped; a hostile getter is read as absent.
 * @example
 * import { renderGaps } from "bareguard";
 * renderGaps([{ key: "resume:words-cap", check: "maxWords", measured: 633, limit: 600, direction: "at-most" }]);
 * // '["resume:words-cap","maxWords",null,null,633,600,"at-most",null,null]'
 */
export function renderGaps(gaps) {
  if (!Array.isArray(gaps)) return "";
  const parts = [];
  // section-words: one gap (sentence) per section, each carrying the check's itemsTotal; the " and N more" tail goes on
  // the LAST sentence of each signed check (grouped by the gap's `key`, "<checkpoint>:<check id>").
  const swLast = new Map(); // key -> index of its last section-words gap
  const swCount = new Map(); // key -> gaps of that key
  try {
    gaps.forEach((g, i) => {
      if (g !== null && typeof g === "object" && g.kind === "section-words") {
        const k = g.key;
        swLast.set(k, i);
        swCount.set(k, (swCount.get(k) ?? 0) + 1);
      }
    });
  } catch {
    swLast.clear();
  }
  for (const [i, g] of gaps.entries()) {
    if (g === null || typeof g !== "object") continue;
    let more = 0;
    try {
      if (g.kind === "section-words" && swLast.get(g.key) === i && typeof g.itemsTotal === "number") more = g.itemsTotal - swCount.get(g.key);
    } catch {
      more = 0;
    }
    const sentence = renderSentence(g, more);
    if (sentence !== null) {
      parts.push(sentence);
      continue;
    }
    const row = ["key", "check", "kind", "field", "measured", "limit", "direction", "items", "itemsTotal"].map((k) => {
      try {
        const v = g[k];
        if (v === undefined) return null;
        if (k === "items") return Array.isArray(v) ? v.map((x) => String(x)) : null;
        return typeof v === "number" || typeof v === "string" ? v : String(v);
      } catch {
        return null;
      }
    });
    parts.push(JSON.stringify(row));
  }
  return parts.join("; ");
}

// --- checkStep ---------------------------------------------------------------

function errorDetail(e) {
  try {
    return clip(e instanceof Error ? e.message : String(e), FAULT_DETAIL_CLIP);
  } catch {
    return "unreadable error";
  }
}

function mintFault(checkpoint, c, f) {
  return { key: `${checkpoint}:${c.id}`, checkpoint, id: c.id, kind: f.kind, detail: f.detail, ...(f.inputs !== undefined ? { inputs: f.inputs, ...(f.inputsTotal !== undefined ? { inputsTotal: f.inputsTotal } : {}) } : {}) };
}

function mintGap(checkpoint, c, partial) {
  const g = { key: `${checkpoint}:${c.id}`, checkpoint, check: c.rule, id: c.id };
  const field = c.field ?? c.claims ?? c.claim;
  if (field !== undefined) g.field = field;
  for (const k of ["kind", "measured", "limit", "direction", "items", "itemsTotal", "section", "words", "asked", "lo", "hi", "keys", "allowed", "phrases"]) {
    let v = partial[k];
    if (v === undefined) continue;
    g[k] = v;
  }
  return g;
}

/**
 * Run a checkpoint's deterministic checks over an output and mint the verdict.
 * Foundational `happened` first (a missing/empty/unreadable output is red and the
 * rest is moot), then every listed check in signed order. `green`: all checks
 * green. `red`: a check is red; `gaps` carries one bounded gap per red check.
 * `stopped`: the INSTRUMENT failed (a measurement threw, a liveness proof failed,
 * a caller measurement or item list is missing, an unsigned pattern id, a
 * conflicting seed baseline); `fault` is for the runner, `gaps` is empty, and a
 * measurement failure is never read as an empty set or a zero. A plain-string
 * output is the single field `text`; an object output is read by own keys.
 * Caller measurements: `opts.measurements[checkId]`, `opts.items[checkId]`,
 * `opts.inputs[name]` (text of a signed input), `opts.priorBaselines[checkId]`
 * (a seed baseline already recorded for this run; a different passed baseline is `baseline-conflict`).
 * `opts.inputs[name]` must hash to the signed `sha256` or the check is `stopped`.
 * `opts.tables[name]` (typed rows for `cells`/`table`/`diff`) is locked the same way by `tableSha`; a diff's AFTER table is not signed.
 * `outputSha` = sha256 of exactly `opts.outputBytes` (a string, or a Buffer/Uint8Array)
 * when given, for any output type; else of the UTF-8 bytes of a string output; else
 * null for an object (bareguard never serializes one: such an advance cannot be bound
 * to its bytes). Precedence: stopped > red > green (a stopped verdict keeps its reds
 * in `full` only). `full.evidence` (cited checks with `decides` only; ruling #66) says where in each
 * claim's quote the check read the anchor/value/unit/currency/until/phrase. Async so judge support can be added without an API break.
 * @param {Rubric} rubric
 * @param {string} checkpoint
 * @param {any} output
 * @param {object} [opts]
 * @returns {Promise<StepResult>}
 * @when Reach for this each time an agent hands over output at a checkpoint: it grades the output against the signed rubric and returns the verdict, the structured gap to feed the retry, or the fault for the runner. Take any command/count measurements yourself first and pass them in — bareguard compares, it never runs a tool. For `cells`/`table`/`diff` checks also pass the typed rows in `opts.tables[name]`; a table named in `spec.inputs` must hash to its signed sha256 (`tableSha`) or the check is `stopped`. For cited checks with `decides`, `full.evidence` says where in each claim's quote the check read the anchor/value/unit (ruling #66).
 * @category rubric
 * @signature checkStep(rubric: Rubric, checkpoint: string, output: string|object, opts?: { measurements?: object, items?: object, inputs?: object, tables?: object, priorBaselines?: object, outputBytes?: string|Uint8Array }) => Promise<StepResult>
 * @fails Rejects with a TypeError only for CALLER misuse: a rubric not made by `createRubric`, an unknown checkpoint, a non-object `opts`, or a `judge` option (the judge path is not available yet — refused, not ignored). Never rejects because of the output: any shape, a throwing getter or a Proxy yields red (`happened`/field checks) and a throwing measurement yields stopped. An output that is not a string or a non-array object is red.
 * @example
 * import { createRubric, checkStep } from "bareguard";
 * const rubric = createRubric({ schema: 1, goal: "g", checkpoints: { resume: { gating: true,
 *   checks: [{ id: "words-cap", rule: "maxWords", field: "text", value: 600 }] } } });
 * const r = await checkStep(rubric, "resume", "word ".repeat(633));
 * // r.verdict === "red"; r.gaps[0] -> { key: "resume:words-cap", measured: 633, limit: 600, direction: "at-most", ... }
 */
export async function checkStep(rubric, checkpoint, output, opts) {
  if (rubric === null || typeof rubric !== "object" || !BRANDED.has(rubric)) {
    throw new TypeError("checkStep: rubric must come from createRubric()");
  }
  const spec = /** @type {any} */ (rubric);
  if (typeof checkpoint !== "string" || !Object.hasOwn(spec.checkpoints, checkpoint)) {
    throw new TypeError(`checkStep: unknown checkpoint ${typeof checkpoint === "string" ? JSON.stringify(clip(checkpoint)) : typeName(checkpoint)}`);
  }
  if (opts !== undefined && (opts === null || typeof opts !== "object" || Array.isArray(opts))) {
    throw new TypeError("checkStep: opts must be an object");
  }
  const o = opts ?? {};
  let judge;
  try {
    judge = o.judge;
  } catch {
    judge = true;
  }
  if (judge !== undefined && judge !== null) throw new TypeError("checkStep: a judge is not available in this version; pass deterministic rubrics only");
  const sha = rubricSha(rubric);
  const cp = spec.checkpoints[checkpoint];

  // Snapshot the caller's option maps once (a throwing getter is deferred to the check that reads it).
  const optsRead = Object.create(null);
  for (const k of ["measurements", "items", "inputs", "priorBaselines", "tables"]) {
    try {
      optsRead[k] = { v: o[k] };
    } catch (e) {
      optsRead[k] = { e };
    }
  }

  // outputSha: sha256 of EXACTLY the caller's `outputBytes` (a string as UTF-8) for any output type; else
  // of a string output's UTF-8 bytes; else null (an object is never serialized here, so it cannot be bound).
  let outputBytes;
  try {
    outputBytes = o.outputBytes;
  } catch {
    throw new TypeError("checkStep: opts.outputBytes is unreadable");
  }
  if (outputBytes !== undefined && typeof outputBytes !== "string" && !(outputBytes instanceof Uint8Array)) {
    throw new TypeError("checkStep: opts.outputBytes must be a string or a Buffer/Uint8Array");
  }
  let outputSha = null;
  if (outputBytes !== undefined) outputSha = sha256Hex(outputBytes);
  else if (typeof output === "string") outputSha = sha256Hex(output);
  let fields = null;
  let shapeGap = null;
  if (typeof output === "string") {
    fields = Object.create(null);
    fields.text = output;
  } else if (output !== null && typeof output === "object" && !Array.isArray(output)) {
    fields = output;
  } else {
    shapeGap = { kind: "wrong-type", measured: typeName(output) };
  }
  if (shapeGap === null) {
    try {
      const empty = typeof output === "string" ? output.trim() === "" : Object.keys(output).length === 0;
      if (empty) shapeGap = { kind: "empty" };
    } catch {
      shapeGap = { kind: "unreadable" };
    }
  }

  const ctx = { rubric: spec, fields, opts: optsRead, baselines: Object.create(null), callerItems: Object.create(null) };
  const reds = [];
  const faults = [];
  /** @type {EvidenceEntry[]} */
  const evidence = []; // RULED #66
  let evidenceTotal = 0;
  const expected = []; // cells/table/diff: the answer bareguard computed (full.expected)
  const matched = []; // carriesAny: one entry per GREEN check (RULED #69; full.matched)
  const matches = []; // formula / formulaAll: the true and unknown rows (RULED #93; full.matches)
  let matchRoom = MATCH_ENTRIES; // `rows` and `unknown`
  let skipRoom = MATCH_ENTRIES; // `skipped`

  if (shapeGap !== null) {
    reds.push(mintGap(checkpoint, { id: "happened", rule: "happened" }, shapeGap));
  } else {
    for (const c of cp.checks) {
      let res;
      try {
        res = RULES[c.rule].run(ctx, c);
      } catch (e) {
        res = stop("exception", errorDetail(e));
      }
      if (res.evidence) {
        evidence.push(...res.evidence.entries);
        evidenceTotal += res.evidence.total;
      }
      if (res.expected) expected.push({ check: c.id, ...res.expected });
      if (res.matched) matched.push(res.matched);
      if (res.matches) {
        const entry = { check: c.id };
        for (const k of ["rows", "unknown", "skipped"]) {
          const all = res.matches[k];
          if (all === undefined) continue; // `skipped` only when the check signs `unreadable` (RULED #95)
          entry[k] = all.slice(0, k === "skipped" ? skipRoom : matchRoom);
          if (k === "skipped") skipRoom -= entry[k].length;
          else matchRoom -= entry[k].length;
          if (all.length > entry[k].length) entry[`${k}Total`] = all.length;
        }
        matches.push(entry);
      }
      if (res.gap) reds.push(mintGap(checkpoint, c, res.gap));
      else if (res.gaps) for (const g of res.gaps) reds.push(mintGap(checkpoint, c, g)); // sectionWords: one gap per section
      else if (res.fault) faults.push(mintFault(checkpoint, c, res.fault));
    }
  }

  const verdict = faults.length > 0 ? "stopped" : reds.length > 0 ? "red" : "green";
  return deepFreeze({
    verdict,
    checkpoint,
    rubricSha: sha,
    outputSha,
    gaps: verdict === "red" ? reds : [],
    fault: faults[0] ?? null,
    full: { gaps: reds, faults, evidence, matched, ...(evidenceTotal > evidence.length ? { evidenceTotal } : {}), ...(expected.length ? { expected } : {}), ...(matches.length ? { matches } : {}) },
    baselines: { ...ctx.baselines }, // plain object out; own "__proto__" etc. survive the spread
    callerItems: { ...ctx.callerItems },
  });
}

/**
 * Run ONLY the `table`-rule checks of one checkpoint over typed tables, with no step output (RULED #82, docs/product/cells-prd.md §11.3).
 * The same evaluation path as `checkStep` (the same signed-table sha lock, ONE snapshot per table name per call), so a verdict here equals
 * the verdict `checkStep` gives the same check on the same tables. No `happened`, no foundational check, no audit line, no gate state.
 * @param {Rubric} rubric
 * @param {string} checkpoint
 * @param {Object<string, Table>} tables
 * @returns {{ id: string, verdict: "green"|"red"|"stopped", gaps: Gap[], fault?: Fault }[]}
 * @when Reach for this when the person's data can already be checked before any step output exists: it runs just the `table` checks of a checkpoint (every cell numeric, no duplicate ids, row math) over the typed rows and tells you which would be green, red or stopped, so a bad table is caught before the worker is asked anything. A checkpoint with no `table` check returns []. A `cells` or `diff` check needs a claim or an after-table and is not run here.
 * @category rubric
 * @signature runTableChecks(rubric: Rubric, checkpoint: string, tables: object) => { id: string, verdict: "green"|"red"|"stopped", gaps: Gap[], fault?: Fault }[]
 * @fails Throws a TypeError only for CALLER misuse: a rubric not made by `createRubric`, an unknown checkpoint, or a `tables` that is not an object. Everything about the DATA never throws: a missing, ragged, hostile or oversize table is a per-check `stopped` (`table-invalid`, `missing-measurement`) or red (`table-too-large`) result. The array is frozen and fresh per call.
 * @example
 * import { createRubric, runTableChecks, tableSha } from "bareguard";
 * const sheet = { header: ["Id"], rows: [{ rowNumber: 2, cells: ["a"] }, { rowNumber: 3, cells: ["a"] }] };
 * const rubric = createRubric({ schema: 1, goal: "g", inputs: [{ name: "t", sha256: tableSha(sheet) }],
 *   checkpoints: { s: { gating: true, checks: [{ id: "ids", rule: "table", table: "t", op: "noDuplicates", column: "Id" }] } } });
 * runTableChecks(rubric, "s", { t: sheet })[0].verdict; // "red": rows 2 and 3 share a value
 */
export function runTableChecks(rubric, checkpoint, tables) {
  if (rubric === null || typeof rubric !== "object" || !BRANDED.has(rubric)) {
    throw new TypeError("runTableChecks: rubric must come from createRubric()");
  }
  const spec = /** @type {any} */ (rubric);
  if (typeof checkpoint !== "string" || !Object.hasOwn(spec.checkpoints, checkpoint)) {
    throw new TypeError(`runTableChecks: unknown checkpoint ${typeof checkpoint === "string" ? JSON.stringify(clip(checkpoint)) : typeName(checkpoint)}`);
  }
  let tablesOk = tables !== null && typeof tables === "object";
  try {
    if (tablesOk && Array.isArray(tables)) tablesOk = false;
  } catch {
    tablesOk = false; // a revoked Proxy throws on Array.isArray
  }
  if (!tablesOk) throw new TypeError("runTableChecks: tables must be an object");
  const ctx = { rubric: spec, fields: Object.create(null), opts: { tables: { v: tables } }, baselines: Object.create(null), callerItems: Object.create(null) };
  const out = [];
  for (const c of spec.checkpoints[checkpoint].checks) {
    if (c.rule !== "table") continue;
    let res;
    try {
      res = RULES.table.run(ctx, c);
    } catch (e) {
      res = stop("exception", errorDetail(e));
    }
    if (res.fault) out.push({ id: c.id, verdict: "stopped", gaps: [], fault: mintFault(checkpoint, c, res.fault) });
    else {
      const gaps = (res.gaps ?? []).map((g) => mintGap(checkpoint, c, g));
      out.push({ id: c.id, verdict: gaps.length ? "red" : "green", gaps });
    }
  }
  return deepFreeze(out);
}

// Internal helpers for rubric-helpers.js (checkTables): the draft-time view of createRubric. Not public (index.js does not re-export them).
/** A raw spec copied onto null-prototype data exactly as createRubric does; throws the same `fail` error (with `.path`). */
export function snapshotSpec(spec) {
  return snapshot(spec, "spec", 0);
}
/** The refusal createRubric would throw for ONE check (`{ path, message }`, path as createRubric forms it), or null. `c` is a snapshot. */
export function checkRefusal(c, where, inputNames) {
  try {
    validateCheck(c, where, inputNames);
    return null;
  } catch (e) {
    return { path: /** @type {any} */ (e).path ?? where, message: e instanceof Error ? e.message : "could not be read" };
  }
}
