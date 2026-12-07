// `itemShape` (RULED #83, docs/product/rubric-prd.md): a deterministic SHAPE check over a list of items in the step output.
// It never judges wording or truth (that stays with `cited`); it says whether every item has the signed fields, of the signed kinds,
// inside the signed bounds. Pass/fail only. A red names fields and counts, NEVER the worker's values or text.
//
// `compare`, `requiredWhen` and `uniqueBy` (RULED #85) add reds to the same gap: a field read against another field of the same item,
// a field required only when a sibling has a signed value, and keys no two items may share. Each field is read ONCE; the values a
// compare or key needs are captured as the item is walked, so no getter is read twice.
//
// Cost shape: linear in the output (every item, key, string and nested object is read a constant number of times); no regex is built
// from input. Work is capped: `MAX_LIST` items, `MAX_LIST_ENTRIES` entries per `list`, and `MAX_TOTAL_ENTRIES` list entries in total per check
// (RULED #91: counted before the walk, by multiplicity, so a shared array counts once per place). Never throws on hostile output: a throwing getter or a revoked Proxy
// is a red `unreadable` item, a lying `length` is bounded by `MAX_LIST`.

import { clip, MAX_ITEMS, MAX_LIST, MAX_LIST_ENTRIES, MAX_TOTAL_ENTRIES, typeName } from "./rubric.js";
import { isArr } from "./rubric-helpers.js";
import { extractValue, parseBound, compareBounds } from "./rubric-locate.js";
import { readCellNumber, readCommaNumber } from "./rubric-cells.js";

/** A money / date / time string over this many UTF-16 units is not one value: it is red without being read (bounds the reader's input). */
export const READ_CAP = 200;

/** Code points in `s` (a surrogate pair counts once; a lone surrogate counts once). */
function codePoints(s) {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
      const d = s.charCodeAt(i + 1);
      if (d >= 0xdc00 && d <= 0xdfff) i++;
    }
    n++;
  }
  return n;
}

/** Whitespace-separated runs (JS `\s`). */
function wordCount(s) {
  let n = 0;
  const re = /\S+/g;
  while (re.exec(s) !== null) n++;
  return n;
}

/** The decide the reader of a money / date / time field runs as (the same reader `cited` uses). */
function decideOf(kind, spec) {
  const d = { valueKind: kind };
  for (const k of ["currency", "unit", "decimal", "lang", "months"]) if (spec[k] !== undefined) d[k] = spec[k];
  return d;
}

/**
 * Read `raw` as exactly ONE value of the decide's kind and nothing else: whitespace is collapsed and trimmed (nothing else is
 * stripped), the reader must find exactly one token, and the token (with its currency symbol / unit text) must cover the whole string.
 * Returns the reader's result `{ ok: true, value, canon, forms }` or null; `forms` is the currency symbol and unit text the reader
 * itself recorded for the token (in its own order, "" when none), which money `unique` keys on beside the amount.
 */
function readWhole(decide, raw) {
  if (raw.length > READ_CAP) return null;
  const t = raw.replace(/\s+/g, " ").trim();
  if (t === "") return null;
  const sp = [];
  const r = extractValue(decide, t, sp);
  if (!r.ok) return null;
  sp.sort((a, b) => a.start - b.start);
  let pos = 0;
  for (const s of sp) {
    if (t.slice(pos, s.start).trim() !== "") return null;
    if (s.end > pos) pos = s.end;
  }
  if (t.slice(pos).trim() !== "") return null;
  const forms = sp.filter((x) => x.role === "currency" || x.role === "unit").map((x) => `${x.role}:${t.slice(x.start, x.end)}`).join("|");
  return { ...r, forms };
}

// ---- number `quantity` (RULED #87): one number read out of a sentence-like string ---------------------------------------------------------

/**
 * Clean ONE space-separated piece for unit matching: strip a trailing citation ref `[digits]` (repeatable), then leading `(` `[` and
 * trailing `)` `]` `,` `;` `.`, repeating until nothing changes. Only a COPY is cleaned; the worker's string is never changed.
 */
export function cleanPiece(piece) {
  let p = piece;
  for (;;) {
    const before = p;
    // from the right, ONE step at a time so a citation ref is seen before its "]" is taken as a plain bracket: "ft)[157]," -> "ft"
    let b = p.length;
    while (b > 0) {
      if (p[b - 1] === "]") {
        const j = p.lastIndexOf("[", b - 1);
        if (j >= 0 && j < b - 2 && /^\d+$/.test(p.slice(j + 1, b - 1))) {
          b = j;
          continue;
        }
      }
      if (!")],;.".includes(p[b - 1])) break;
      b--;
    }
    let a = 0;
    while (a < b && (p[a] === "(" || p[a] === "[")) a++;
    p = p.slice(a, b);
    if (p === before) return p;
  }
}

/** One clean number piece (the cells grammar for "."; the cited reader's mirrored grammar for ","; optional sign and one currency symbol). */
function readQtyNumber(piece, comma) {
  return comma ? readCommaNumber(piece) : readCellNumber(piece);
}

const HAS_LETTER = /\p{L}/u;
const HAS_DIGIT = /\p{Nd}/u;

/** True when `raw` ends with `,` `;` `)` `]`, looking past any trailing citation refs `[digits]`. */
function endsWithSeparator(raw) {
  let b = raw.length;
  while (b > 0 && raw[b - 1] === "]") {
    const j = raw.lastIndexOf("[", b - 1);
    if (j >= 0 && j < b - 2 && /^\d+$/.test(raw.slice(j + 1, b - 1))) b = j;
    else break;
  }
  return b > 0 && ",;)]".includes(raw[b - 1]);
}

/**
 * Unit mode, once per string: for each piece index i, the LARGEST index <= i that is an earlier number candidate (`num`: cleaned piece with
 * a digit and no letter; wider than a clean number on purpose, "9:09" and "1/2" count), that ends with a separator (`sep`), and that holds a
 * letter (`let`); -1 when none. `own` = the number pieces of the unit occurrences, never candidates. One left-to-right pass, O(pieces).
 */
function prefixMarks(pieces, cl, own) {
  const num = [];
  const sep = [];
  const let_ = [];
  let n = -1;
  let s = -1;
  let l = -1;
  for (let i = 0; i < pieces.length; i++) {
    if (!own.has(i) && HAS_DIGIT.test(cl[i]) && !HAS_LETTER.test(cl[i])) n = i;
    if (endsWithSeparator(pieces[i])) s = i;
    if (HAS_LETTER.test(pieces[i])) l = i;
    num.push(n);
    sep.push(s);
    let_.push(l);
  }
  return { num, sep, let: let_ };
}

/**
 * Unit mode: is the number at piece `j` possibly the END of a range or list ("2 to 3 cm", "1 234 kg", "2700 bis maximal 6000 km")? EVERY
 * piece k < j that is an earlier number must be cleared by BOTH (a) a separator (raw piece j starts with "(" or "[", or a raw piece in
 * [k, j-1] ends with `,` `;` `)` `]`, past a trailing [digits] ref) and (b) a letter piece strictly between k and j; k = j-1 never is.
 * O(1) per occurrence from the prefix marks: with e = the LAST earlier number before j, an uncleared one exists exactly when (b) fails
 * for e (no letter after it: lastLetter <= e) or (a) fails for e (no separator at or after it and none opening j: lastSep < e), because
 * both failures only get easier the closer k is to j, whichever pieces were skipped as an occurrence's own number.
 */
function earlierNumber(pieces, m, j) {
  if (j === 0) return false;
  const e = m.num[j - 1];
  if (e < 0) return false;
  const opens = pieces[j][0] === "(" || pieces[j][0] === "[";
  return m.let[j - 1] <= e || (!opens && m.sep[j - 1] < e);
}

/**
 * Read ONE number out of `raw` by the signed `quantity` plan `{ units, comma }` (`units`: arrays of pieces; empty = the token rule), or
 * null (red `bad-number`). Unit signed: every occurrence of a signed unit (a run of cleaned pieces, whole pieces, case-sensitive) needs a
 * clean number as the cleaned piece just before it; no occurrence, a bad one, or two different values is null; the same value twice is one.
 * No unit: pieces with a letter are text, pieces without a digit are skipped, a piece with a digit and no letter must be a clean number,
 * and exactly one such piece must exist.
 */
function readQuantity(raw, q) {
  if (raw.length > READ_CAP) return null;
  const t = raw.replace(/\s+/g, " ").trim();
  if (t === "") return null;
  const pieces = t.split(" ");
  if (q.units.length === 0) {
    let found = null;
    for (const w of pieces) {
      if (HAS_LETTER.test(w) || !HAS_DIGIT.test(w)) continue;
      const n = readQtyNumber(w, q.comma);
      if (n === null || found !== null) return null;
      found = n;
    }
    return found;
  }
  const cl = pieces.map(cleanPiece);
  const hits = []; // the start piece of every unit occurrence
  for (const u of q.units) {
    for (let i = 0; i + u.length <= cl.length; i++) {
      let hit = true;
      for (let k = 0; k < u.length; k++) {
        if (cl[i + k] !== u[k]) {
          hit = false;
          break;
        }
      }
      if (hit) hits.push(i);
    }
  }
  if (hits.length === 0 || hits.includes(0)) return null; // no occurrence, or one with no piece before it
  const own = new Set(hits.map((i) => i - 1)); // the number pieces of the occurrences: the same-value rule judges them, so they are never "earlier numbers"
  const marks = prefixMarks(pieces, cl, own);
  let found = null;
  for (const i of hits) {
    const n = readQtyNumber(cl[i - 1], q.comma);
    if (n === null || earlierNumber(pieces, marks, i - 1) || (found !== null && found !== n)) return null;
    found = n;
  }
  return found;
}

function urlOk(raw) {
  const t = raw.trim();
  // the authority must be non-empty in the RAW input (WHATWG repairs "https:///path" to host "path" and "\\" to "/"), so: scheme, "//", then a char that is not "/" or "\"
  if (!/^https?:\/\/[^/\\]/i.test(t) || /\s/.test(t) || t.includes("\\")) return false;
  try {
    const u = new URL(t);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

/** The compared kinds, and the kinds a `uniqueBy` key may hold (RULED #85). */
export const COMPARE_KINDS = Object.freeze(["number", "money", "date", "time"]);
export const UNIQUE_KINDS = Object.freeze(["text", "oneOf", "number", "money", "date", "time", "url", "boolean"]);

/**
 * Resolve a `compare` / `uniqueBy` path against signed `fields`: names joined by "." into `object` fields (a name holds no "."). Returns
 * `{ spec }` (the last segment's field spec) or `{ why }`: `unknown` (a segment is not a signed name at its level), `not-object` (a segment
 * before the last is not an object), `through-list`.
 */
export function resolveItemPath(fields, path) {
  let cur = fields;
  const segs = path.split(".");
  for (let n = 0; n < segs.length; n++) {
    if (!Object.hasOwn(cur, segs[n])) return { why: "unknown" };
    const spec = cur[segs[n]];
    if (n === segs.length - 1) return { spec };
    if (spec.kind === "list") return { why: "through-list" };
    if (spec.kind !== "object") return { why: "not-object" };
    cur = spec.fields;
  }
  return { why: "unknown" };
}

// ---- the plan: the signed fields, sorted once, with bounds parsed once --------------------------------------------------------------

const plans = new WeakMap(); // a check (frozen) -> its plan

function planSpec(name, s) {
  const p = { name, required: s.required === true, kind: s.kind, spec: s };
  if (s.requiredWhen !== undefined) {
    const w = s.requiredWhen;
    p.when = { trigger: w.field, fold: w.ignoreCase === true, set: new Set(w.ignoreCase === true ? w.in.map((v) => v.toLowerCase()) : w.in) };
  }
  if (s.kind === "object") p.sub = { fields: s.fields, ...planFields(s.fields) };
  else if (s.kind === "list") p.elem = planSpec("", s.of);
  else if (s.kind === "oneOf") {
    p.fold = s.ignoreCase === true;
    p.set = new Set(p.fold ? s.values.map((v) => v.toLowerCase()) : s.values);
  } else if (s.kind === "number") {
    if (s.quantity !== undefined) {
      const u = s.quantity.unit;
      p.quantity = { units: u === undefined ? [] : (Array.isArray(u) ? u : [u]).map((x) => x.split(" ")), comma: s.quantity.decimal === "," };
    }
  } else if (s.kind === "money" || s.kind === "date" || s.kind === "time") {
    p.decide = decideOf(s.kind, s);
    for (const k of ["min", "max", "gt", "lt"]) if (s[k] !== undefined) p[k] = parseBound(s.kind, s[k]).value;
  }
  return p;
}

/** The sorted field plans of one `fields` object, the names some sibling's `requiredWhen` reads, and the plans that carry a `requiredWhen`. */
function planFields(fields) {
  const list = Object.keys(fields)
    .sort()
    .map((name) => planSpec(name, fields[name]));
  const deps = list.filter((p) => p.when !== undefined);
  return { list, deps, triggers: new Set(deps.map((p) => p.when.trigger)) };
}

/** True when the plan (or a nested object plan) holds a `list` field: only then does the entry pre-pass run. */
function hasListField(plan) {
  return plan.list.some((p) => p.kind === "list" || (p.kind === "object" && hasListField(p.sub)));
}

function planOf(c) {
  let p = plans.get(c);
  if (p === undefined) {
    p = { fields: c.fields, ...planFields(c.fields), compare: [], unique: [], want: new Set() };
    p.hasList = hasListField(p);
    for (const e of c.compare ?? []) {
      p.compare.push({ field: e.field, op: e.op, to: e.to, kind: resolveItemPath(c.fields, e.field).spec.kind });
      p.want.add(e.field).add(e.to);
    }
    for (const e of c.uniqueBy ?? []) {
      const ignoreCase = e.ignoreCase === true;
      p.unique.push({ fields: e.fields, parts: e.fields.map((f) => ignoreCase && ["text", "oneOf"].includes(resolveItemPath(c.fields, f).spec.kind)) });
      for (const f of e.fields) p.want.add(f);
    }
    plans.set(c, p);
  }
  return p;
}

// ---- evaluation ---------------------------------------------------------------------------------------------------------------------

/** `rec`: the offender strings so far (at most MAX_ITEMS kept) and the total. */
function add(rec, str) {
  rec.total++;
  if (rec.items.length < MAX_ITEMS) rec.items.push(str);
}

/** min / max are inclusive, gt / lt exclusive; the red is `under` / `over` either way (the signed spec says which bound it was). */
function boundsOf(rec, at, v, p, cmp) {
  if ((p.min !== undefined && cmp(v, p.min) < 0) || (p.gt !== undefined && cmp(v, p.gt) <= 0)) add(rec, `${at}:under`);
  if ((p.max !== undefined && cmp(v, p.max) > 0) || (p.lt !== undefined && cmp(v, p.lt) >= 0)) add(rec, `${at}:over`);
}

/** A `list`: `at` = `#<i>:<dotted path>`; entries are `at[<j>]`. */
function checkList(rec, at, p, v, i, depth) {
  const s = p.spec;
  let len;
  try {
    if (!Array.isArray(v)) return add(rec, `${at}:not-a-list`); // NOT isArr: it maps a throw (a revoked Proxy) to false, and a throw is unreadable, not a non-list
    len = v.length;
  } catch {
    return add(rec, `${at}:unreadable`); // Array.isArray or length threw
  }
  if (!Number.isInteger(len) || len < 0) return add(rec, `${at}:unreadable`);
  if (len > MAX_LIST_ENTRIES) return add(rec, `${at}:too-many:${len}>${MAX_LIST_ENTRIES}`);
  if (s.minEntries !== undefined && len < s.minEntries) return add(rec, `${at}:count-under:${len}<${s.minEntries}`);
  if (s.maxEntries !== undefined && len > s.maxEntries) return add(rec, `${at}:count-over:${len}>${s.maxEntries}`);
  const seen = s.unique === true ? new Set() : null;
  for (let j = 0; j < len; j++) {
    let e;
    try {
      e = v[j];
    } catch {
      add(rec, `${at}[${j}]:unreadable`); // a throwing index getter or a revoked Proxy element
      continue;
    }
    const key = checkValue(rec, `${at}[${j}]`, p.elem, e, i, "", depth, null); // a list entry is never a compare or key side
    if (seen !== null && key !== undefined) {
      if (seen.has(key)) add(rec, `${at}[${j}]:duplicate`);
      else seen.add(key);
    }
  }
}

/**
 * One present value against its field spec. `at` = `#<i>:<dotted path>`. Returns, for a scalar kind whose value was READ, a canonical
 * string key of that value (what `unique` compares); undefined when the value could not be read.
 */
function checkValue(rec, at, p, v, i, path, depth, cx) {
  const s = p.spec;
  if (p.kind === "list") return checkList(rec, at, p, v, i, depth);
  if (p.kind === "object") {
    if (v === null || typeof v !== "object" || isArr(v)) return add(rec, `${at}:wrong-type`);
    return checkObject(rec, p.sub, v, i, path, depth + 1, cx);
  }
  if (p.kind === "number") {
    let n;
    if (typeof v === "number") {
      if (p.quantity !== undefined && p.quantity.units.length > 0) return add(rec, `${at}:bad-number`); // #90: a signed unit needs the string that carries it
      n = v;
    } else if (p.quantity !== undefined && typeof v === "string") {
      n = readQuantity(v, p.quantity);
      if (n === null) return add(rec, `${at}:bad-number`);
    } else if (s.fromText === true && typeof v === "string") {
      n = readCellNumber(v);
      if (n === null) return add(rec, `${at}:bad-number`);
    } else return add(rec, `${at}:wrong-type`);
    if (!Number.isFinite(n)) return add(rec, `${at}:bad-number`);
    boundsOf(rec, at, n, s, (a, b) => (a < b ? -1 : a > b ? 1 : 0));
    if (cx !== null) cx.read = { v: n, forms: "" };
    return String(n === 0 ? 0 : n); // -0 and 0 are one value
  }
  if (p.kind === "boolean") {
    if (typeof v !== "boolean") return add(rec, `${at}:wrong-type`);
    if (s.equals !== undefined && v !== s.equals) add(rec, `${at}:wrong-value`);
    return String(v);
  }
  if (typeof v !== "string") return add(rec, `${at}:wrong-type`);
  switch (p.kind) {
    case "text": {
      if (s.minChars !== undefined || s.maxChars !== undefined) {
        const n = codePoints(v);
        if (s.minChars !== undefined && n < s.minChars) add(rec, `${at}:too-short:chars:${n}<${s.minChars}`);
        if (s.maxChars !== undefined && n > s.maxChars) add(rec, `${at}:too-long:chars:${n}>${s.maxChars}`);
      }
      if (s.minWords !== undefined || s.maxWords !== undefined) {
        const n = wordCount(v);
        if (s.minWords !== undefined && n < s.minWords) add(rec, `${at}:too-short:words:${n}<${s.minWords}`);
        if (s.maxWords !== undefined && n > s.maxWords) add(rec, `${at}:too-long:words:${n}>${s.maxWords}`);
      }
      return v;
    }
    case "oneOf":
      if (!p.set.has(p.fold ? v.toLowerCase() : v)) add(rec, `${at}:not-one-of`);
      return p.fold ? v.toLowerCase() : v;
    case "url":
      if (!urlOk(v)) add(rec, `${at}:bad-url`);
      return v.trim();
    default: {
      // money | date | time
      const r = readWhole(p.decide, v);
      if (r === null) return add(rec, `${at}:bad-${p.kind}`);
      boundsOf(rec, at, r.value, p, (a, b) => compareBounds(p.kind, a, b));
      if (cx !== null) cx.read = { v: r.value, forms: r.forms };
      // money is one value by currency (or unit) AND amount: "$5" and "€5" differ, "$5" and "$ 5" do not; the unit text is exact case, as cited matches it
      return p.kind === "money" ? `${r.forms}\u0000${r.canon}` : String(r.canon);
    }
  }
}

function checkObject(rec, sub, obj, i, path, depth, cx) {
  let keys;
  try {
    keys = Object.keys(obj);
  } catch {
    return add(rec, `#${i}:${path === "" ? "" : `${path}:`}unreadable`);
  }
  const trig = sub.triggers.size > 0 ? new Map() : null; // trigger name -> the worker's own value, read once with its field
  const absent = sub.deps.length > 0 ? new Set() : null; // dependents (a `requiredWhen`) whose property is absent
  for (const p of sub.list) {
    const name = p.name;
    const dotted = path === "" ? name : `${path}.${name}`;
    let v;
    try {
      v = Object.hasOwn(obj, name) ? obj[name] : undefined;
    } catch {
      add(rec, `#${i}:${dotted}:unreadable`); // a throwing getter
      continue;
    }
    if (trig !== null && sub.triggers.has(name)) trig.set(name, v);
    if (v === undefined) {
      if (p.required) add(rec, `#${i}:${dotted}:missing`);
      else if (absent !== null && p.when !== undefined) absent.add(name);
      continue;
    }
    const want = cx !== null && cx.want.has(dotted);
    if (want) cx.read = null;
    const key = checkValue(rec, `#${i}:${dotted}`, p, v, i, dotted, depth, cx);
    if (want && key !== undefined) cx.vals.set(dotted, { key, v: cx.read?.v, forms: cx.read?.forms }); // only a value the field's own reader READ is captured
  }
  if (absent !== null && trig !== null) {
    // after every field of this object is read, so a trigger that sorts after its dependent is known; a trigger that is absent, null, not a string or unreadable does not match
    for (const p of sub.deps) {
      if (!absent.has(p.name)) continue;
      const tv = trig.get(p.when.trigger);
      if (typeof tv === "string" && p.when.set.has(p.when.fold ? tv.toLowerCase() : tv)) add(rec, `#${i}:${path === "" ? "" : `${path}.`}${p.name}:missing-when:${p.when.trigger}`);
    }
  }
  for (const k of keys) {
    if (!Object.hasOwn(sub.fields, k)) add(rec, `#${i}:${path === "" ? "" : `${path}:`}unknown-field:${clip(k)}`);
  }
}

/** One `compare` entry on one item: both sides must have PARSED (be captured); a side red only on a bound is still compared. */
function compareRed(rec, i, e, vals) {
  const a = vals.get(e.field);
  const b = vals.get(e.to);
  if (a === undefined || b === undefined) return;
  if (a.forms !== b.forms) return add(rec, `#${i}:${e.field}:compare-unlike:${e.op}:${e.to}`); // money read as two currency symbols / unit texts
  const c = e.kind === "number" ? (a.v < b.v ? -1 : a.v > b.v ? 1 : 0) : compareBounds(e.kind, a.v, b.v);
  const ok = e.op === "=" ? c === 0 : e.op === "!=" ? c !== 0 : e.op === "<" ? c < 0 : e.op === "<=" ? c <= 0 : e.op === ">" ? c > 0 : c >= 0;
  if (!ok) add(rec, `#${i}:${e.field}:compare-failed:${e.op}:${e.to}`);
}

/** One `uniqueBy` entry on one item: the item is left out when any key part did not parse; a later holder of a key is red and names the first. */
function uniqueRed(rec, i, k, e, first, vals) {
  const parts = [];
  for (let n = 0; n < e.fields.length; n++) {
    const x = vals.get(e.fields[n]);
    if (x === undefined) return;
    parts.push(e.parts[n] ? x.key.toLowerCase() : x.key);
  }
  const key = JSON.stringify(parts); // a tuple: a part boundary can never be confused
  const at = first.get(key);
  if (at === undefined) first.set(key, i);
  else add(rec, `#${i}:duplicate-of:${at}:${k}`);
}

/**
 * Pre-pass (RULED #91): list entries held by one item's `list` fields (nested objects too), added to `acc.n`. Reads each list's length the
 * way `checkList` does; a throw or a non-array adds nothing (the walk reports it). One list counts at most MAX_LIST_ENTRIES + 1.
 */
function countEntries(sub, obj, acc) {
  for (const p of sub.list) {
    if (p.kind !== "list" && p.kind !== "object") continue;
    try {
      const v = Object.hasOwn(obj, p.name) ? obj[p.name] : undefined;
      if (p.kind === "object") {
        if (v !== null && typeof v === "object" && !Array.isArray(v)) countEntries(p.sub, v, acc);
      } else if (Array.isArray(v)) {
        const len = v.length;
        if (Number.isInteger(len) && len > 0) acc.n += Math.min(len, MAX_LIST_ENTRIES + 1);
      }
    } catch {
      /* unreadable: the walk reports it */
    }
    if (acc.n > MAX_TOTAL_ENTRIES) return;
  }
}

/**
 * Evaluate an `itemShape` check against the raw value of its `field`. Returns `{}` (green) or `{ gap }`.
 * Whole-field gaps, in this order: `not-a-list`, `too-many`, `count-under`, `count-over`, `too-many-entries` (list entries over MAX_TOTAL_ENTRIES in total, counted before any item is walked); otherwise one `item-shape` gap whose `items` are
 * `#<i>:<dotted path>:<reason>` (at most MAX_ITEMS, `itemsTotal` when cut).
 */
export function evalItemShape(c, value) {
  let len;
  try {
    if (!Array.isArray(value)) return { gap: { kind: "not-a-list", measured: typeName(value) } }; // NOT isArr: a throw (revoked Proxy) is unreadable
    len = value.length;
  } catch {
    return { gap: { kind: "unreadable" } };
  }
  if (!Number.isInteger(len) || len < 0) return { gap: { kind: "unreadable" } };
  if (len > MAX_LIST) return { gap: { kind: "too-many", measured: len, limit: MAX_LIST } };
  if (c.minItems !== undefined && len < c.minItems) return { gap: { kind: "count-under", measured: len, limit: c.minItems, direction: "at-least" } };
  if (c.maxItems !== undefined && len > c.maxItems) return { gap: { kind: "count-over", measured: len, limit: c.maxItems, direction: "at-most" } };
  const plan = planOf(c);
  if (plan.hasList) {
    const acc = { n: 0 };
    for (let i = 0; i < len && acc.n <= MAX_TOTAL_ENTRIES; i++) {
      try {
        const item = value[i];
        if (item !== null && typeof item === "object" && !Array.isArray(item)) countEntries(plan, item, acc);
      } catch {
        /* unreadable item: the walk reports it */
      }
    }
    if (acc.n > MAX_TOTAL_ENTRIES) return { gap: { kind: "too-many-entries", measured: acc.n, limit: MAX_TOTAL_ENTRIES } };
  }
  const rec = { items: [], total: 0 };
  const cx = plan.want.size > 0 ? { want: plan.want, vals: new Map(), read: null } : null; // per item: the values a compare or key reads
  const firsts = plan.unique.map(() => new Map()); // per uniqueBy entry: key -> the index of the FIRST item that held it
  for (let i = 0; i < len; i++) {
    try {
      const item = value[i];
      if (item === null || typeof item !== "object" || isArr(item)) {
        add(rec, `#${i}:item-not-object`);
        continue;
      }
      if (cx !== null) cx.vals.clear();
      checkObject(rec, plan, item, i, "", 0, cx);
      if (cx !== null) {
        for (const e of plan.compare) compareRed(rec, i, e, cx.vals);
        for (let k = 0; k < plan.unique.length; k++) uniqueRed(rec, i, k, plan.unique[k], firsts[k], cx.vals);
      }
    } catch {
      add(rec, `#${i}:unreadable`); // reading the item itself threw (a revoked Proxy element, a throwing index getter); nothing was added for it yet
    }
  }
  if (rec.total === 0) return {};
  return { gap: { kind: "item-shape", items: rec.items, ...(rec.total > rec.items.length ? { itemsTotal: rec.total } : {}) } };
}
