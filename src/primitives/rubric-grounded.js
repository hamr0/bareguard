// `groundedValues` / `groundedLiterals` (RULED #82, docs/product/cells-prd.md §11.6): is every number, date and time an AI wrote
// somewhere in the person's own words? ONE caller-given string, read by ONE hand-coded, linear, left-to-right scan that consumes each
// match whole as one token (time, date, amount, bare number), so `$150` does not say 15, `05:00` does not say 5 and `2026-11-18` says
// no bare 2026. Strict on purpose ("nothing inferred"): a token that is not exactly one of the forms below is MALFORMED, consumed whole,
// and grounds nothing. No LLM, no clock, no regex built from input, no work cap (linear: normalize once, every char read a constant
// number of times). Values compare as exact decimals (parseGrammar), never floats.

import { normalizeForQuote, clip } from "./rubric.js";
import { parseGrammar, decToString, plainDecimal } from "./rubric-decimal.js";
import { isIsoDay, MONTH_LANGS } from "./rubric-months.js";
import { datesWritten } from "./rubric-locate.js";
import { walkFormula } from "./rubric-formula.js";
import { collapseWs, carriesOnEdges, foldCarry } from "./rubric-carry.js";

const CLIP = 120;
const U_MINUS = 0x2212;
const isDigit = (c) => c >= 48 && c <= 57;
const isSym = (c) => c === 36 || c === 0x20ac || c === 0xa3; // $ € £
const GLUE = /^[\p{L}\p{M}\p{Nd}]$/u; // one code point at a time: a fixed class, never built from input
const glue = (cp) => cp !== undefined && cp === cp && GLUE.test(String.fromCodePoint(cp));
/** The code point that ENDS just before index i. */
function cpBefore(t, i) {
  const c = t.charCodeAt(i - 1);
  if (c >= 0xdc00 && c <= 0xdfff && i >= 2) {
    const h = t.charCodeAt(i - 2);
    if (h >= 0xd800 && h <= 0xdbff) return t.codePointAt(i - 2);
  }
  return c;
}

// --- the scan -------------------------------------------------------------------

/** The maximal run of 0-9 , . from s; `t` is its end without trailing "." and ",". */
function numRun(t, s) {
  let e = s;
  for (let c = t.charCodeAt(e); isDigit(c) || c === 44 || c === 46; c = t.charCodeAt(e)) e++;
  let k = e;
  while (k > s && (t.charCodeAt(k - 1) === 44 || t.charCodeAt(k - 1) === 46)) k--;
  return { e, t: k };
}

/** Skip the word characters (letters, marks, digits of any script) glued from i on: a malformed token swallows what is glued to it. */
function skipGlue(t, i) {
  while (i < t.length && glue(t.codePointAt(i))) i += t.codePointAt(i) > 0xffff ? 2 : 1;
  return i;
}

/**
 * An am/pm suffix at d (optionally after ONE space): { ok, pm, end }, { dotted, end } for a.m. / p.m., or null.
 * Deliberately NOT the `cited` rule: any-case am/pm is read here, while readTime in rubric-locate.js calls a lowercase suffix malformed (#34).
 * Both are pinned side by side in test/rubric-grounded.test.js ("time readers"); change one and that test goes red.
 */
function suffixAt(t, d) {
  let p = d;
  if (t.charCodeAt(p) === 32) p++;
  const a = t.charCodeAt(p) | 32;
  if (a !== 97 && a !== 112) return null;
  const pm = a === 112;
  const c1 = t.charCodeAt(p + 1);
  if (c1 === 46 && (t.charCodeAt(p + 2) | 32) === 109 && !glue(t.codePointAt(p + 3))) return { dotted: true, end: p + 3 + (t.charCodeAt(p + 3) === 46 ? 1 : 0) };
  if ((c1 | 32) !== 109 || glue(t.codePointAt(p + 2))) return null; // "american" is a word, "9amx" is glued letters
  return { ok: true, pm, end: p + 2 };
}

/**
 * Scan text (already normalized) once. Returns what it says: `nums` (canonical decimal strings, bare and amount tokens), the same
 * split into `percents` (written with "%", glued or after one space) and `plain` (without), for formula trees (RULED #93),
 * `dates` (real ISO dates), `times` (minutes of the day).
 */
function scan(text) {
  const n = text.length;
  const nums = new Set();
  const percents = new Set();
  const plainNums = new Set();
  const dates = new Set();
  const times = new Set();
  const addNum = (dec, neg, at) => {
    if (neg && !(dec.int === "0" && dec.frac === "")) dec.neg = true;
    const v = decToString(dec);
    nums.add(v);
    const c = text.charCodeAt(at);
    (c === 37 || (c === 32 && text.charCodeAt(at + 1) === 37) ? percents : plainNums).add(v); // at = just past the token
  };

  // a token that starts with a digit at s (signed: the sign sits at s - 1). Returns where the scan resumes (always > s).
  function digitToken(s, signed) {
    let d = s;
    while (isDigit(text.charCodeAt(d))) d++;
    const before = signed || s === 0 ? undefined : cpBefore(text, s); // what stands directly before the digits
    const glued = glue(before);
    const c1 = text.charCodeAt(d);

    // 1. a time: H:MM / HH:MM (optionally with am/pm), or H / HH alone directly before am/pm
    if (c1 === 58 && isDigit(text.charCodeAt(d + 1))) {
      let e = s;
      for (let c = text.charCodeAt(e); isDigit(c) || c === 58; c = text.charCodeAt(e)) e++;
      while (e > s && text.charCodeAt(e - 1) === 58) e--;
      const run = text.slice(s, e);
      const sx = suffixAt(text, e);
      const shape = /^(\d{1,2}):(\d{2})$/.exec(run); // run is only digits and colons, <= the run length: linear
      let end = e;
      let ok = shape !== null && !signed && !glued;
      if (sx !== null) {
        end = sx.end;
        if (sx.dotted) ok = false;
      } else if (glue(text.codePointAt(e))) ok = false; // 5:00x
      if (ok && shape) {
        const h = +shape[1];
        const m = +shape[2];
        if (m > 59) ok = false;
        else if (sx !== null && sx.ok) {
          if (h < 1 || h > 12) ok = false;
          else times.add((h % 12 + (sx.pm ? 12 : 0)) * 60 + m);
        } else if (h > 23) ok = false;
        else times.add(h * 60 + m);
      }
      return end;
    }
    if (d - s <= 2) {
      const sx = suffixAt(text, d);
      if (sx !== null) {
        const h = +text.slice(s, d);
        if (sx.ok && !signed && !glued && h >= 1 && h <= 12) times.add((h % 12 + (sx.pm ? 12 : 0)) * 60);
        return sx.end;
      }
    }

    // 2. a date: three or more digit groups joined by single - / . separators. Only a real ISO date grounds; any other such run is opaque.
    if ((c1 === 45 || c1 === 47 || c1 === 46) && isDigit(text.charCodeAt(d + 1))) {
      const lens = [d - s];
      const seps = [];
      let p = d;
      for (let sp = text.charCodeAt(p); (sp === 45 || sp === 47 || sp === 46) && isDigit(text.charCodeAt(p + 1)); sp = text.charCodeAt(p)) {
        seps.push(sp);
        let q = p + 1;
        while (isDigit(text.charCodeAt(q))) q++;
        lens.push(q - (p + 1));
        p = q;
      }
      if (lens.length >= 3) {
        if (lens.length === 3 && lens[0] === 4 && lens[1] === 2 && lens[2] === 2 && seps[0] === 45 && seps[1] === 45 && !signed && !glued && !glue(text.codePointAt(p))) {
          dates.add(text.slice(s, p)); // a shape-valid ISO string; only a REAL date can equal a literal (canonOf checks the calendar), so "2026-02-30" grounds nothing
        }
        return p;
      }
    }

    // 3. a number: bare, or an amount with a symbol glued AFTER it
    const { e, t } = numRun(text, s);
    let bad = glued || glue(text.codePointAt(e));
    if (!signed && s > 0) {
      const p = before;
      if (p === U_MINUS || p === 40 || p === 46 || p === 44) bad = true; // "−5", "(500)", ".5", ",5"
    }
    if (bad) return e;
    const dec = parseGrammar(text, s, t);
    if (dec === null) return e;
    if (t === e && isSym(text.charCodeAt(e))) { // 150€
      if (signed || glue(text.codePointAt(e + 1))) return skipGlue(text, e + 1);
      addNum(dec, false, e + 1);
      return e + 1;
    }
    addNum(dec, signed && text.charCodeAt(s - 1) === 45, e);
    return e;
  }

  // a symbol at i directly followed by a digit: $150. A sign before it (signed) makes it malformed.
  function amountToken(i, signed) {
    const s = i + 1;
    const { e, t } = numRun(text, s);
    let bad = signed;
    if (!signed && i > 0) {
      const p = cpBefore(text, i);
      if (glue(p) || p === U_MINUS || p === 40) bad = true;
    }
    if (bad || glue(text.codePointAt(e))) return e;
    const dec = parseGrammar(text, s, t);
    if (dec === null) return e;
    if (t === e && isSym(text.charCodeAt(e))) return skipGlue(text, e + 1); // $43$ : a symbol on both sides
    addNum(dec, false, e);
    return e;
  }

  let i = 0;
  while (i < n) {
    const c = text.charCodeAt(i);
    if (isDigit(c)) {
      i = digitToken(i, false);
    } else if (isSym(c)) {
      const d = text.charCodeAt(i + 1);
      if (isDigit(d)) i = amountToken(i, false);
      else if ((d === 45 || d === 43) && isDigit(text.charCodeAt(i + 2))) i = numRun(text, i + 2).e; // $-5: malformed
      else i++;
    } else if ((c === 45 || c === 43) && (i === 0 || text.charCodeAt(i - 1) === 32 || text.charCodeAt(i - 1) === 40)) {
      const d = text.charCodeAt(i + 1);
      if (isDigit(d)) i = digitToken(i + 1, true);
      else if (isSym(d) && isDigit(text.charCodeAt(i + 2))) i = amountToken(i + 1, true);
      else i++;
    } else i++;
  }
  return { nums, percents, plain: plainNums, dates, times };
}

// --- the exports ---------------------------------------------------------------

const KINDS = ["number", "date", "time"];
const UNREADABLE = Symbol("unreadable");
const RE_HM = /^(\d{2}):(\d{2})$/;

/** What a missing entry shows of a value: a number as given, a string clipped, a boolean, else a type name. */
function carry(v) {
  if (typeof v === "number" || typeof v === "boolean") return v;
  if (typeof v === "string") return clip(v, CLIP);
  if (v === UNREADABLE) return "unreadable";
  if (v === null) return "null";
  if (isArr(v) === true) return "array";
  return isArr(v) === null ? "unreadable" : typeof v;
}
/** The canonical form of a literal for its kind, or null when the value is wrong for it. */
function canonOf(kind, v) {
  if (kind === "number") {
    if (typeof v !== "number" || !Number.isFinite(v)) return null;
    const s = plainDecimal(v);
    const neg = s.charCodeAt(0) === 45;
    const dec = parseGrammar(s, neg ? 1 : 0, s.length);
    if (dec === null) return null;
    if (neg && !(dec.int === "0" && dec.frac === "")) dec.neg = true;
    return decToString(dec);
  }
  if (kind === "date") return isIsoDay(v) ? v : null;
  const m = typeof v === "string" ? RE_HM.exec(v) : null; // time
  return m !== null && +m[1] <= 23 && +m[2] <= 59 ? +m[1] * 60 + +m[2] : null;
}
const read = (o, k) => {
  try {
    return Object.hasOwn(o, k) ? o[k] : undefined;
  } catch {
    return UNREADABLE;
  }
};
/** Array.isArray that cannot throw: true, false, or null when the value is unreadable (a REVOKED Proxy throws on it). */
function isArr(v) {
  try {
    return Array.isArray(v);
  } catch {
    return null;
  }
}
const isObj = (v) => v !== null && typeof v === "object" && isArr(v) === false;
/** The length of an array-like read once, or null when it throws or is not a non-negative safe integer (a Proxy may answer anything). */
function lengthOf(a) {
  try {
    const n = a.length;
    return Number.isSafeInteger(n) && n >= 0 ? n : null;
  } catch {
    return null;
  }
}

/**
 * Is each number, date and time in `values` something the person said in `text`? One scan of `text`, each match one whole token
 * (a time, a real ISO date, an amount like `$150` or `150€`, or a bare number): `$150` says 150 and not 15, `05:00` says no bare 5,
 * `2026-11-18` says no bare 2026. Strict, nothing inferred. A number is grounded by a bare or an amount token of that exact decimal value
 * (`1,000` says 1000, `-5` says -5 and not 5, `+5` says 5; `5k`, `400USD`, `.5`, `(500)` say nothing). A date is grounded by that exact real ISO
 * date. A time is `"HH:MM"` (24-hour) and is grounded by `H:MM`, `HH:MM` or `H am|pm` in the text, compared as minutes of the day (a bare `5:00`
 * says only 05:00). A three-group digit shape that is not a real ISO date (`3/4/2026`, `18.11.2026`) is opaque and says nothing.
 * @param {{kind: "number"|"date"|"time", value: number|string}[]} values
 * @param {string} text the person's words, ONE string the caller assembles
 * @returns {{ ok: boolean, missing: {index: number, kind: string, value: any}[], why?: "not-an-array"|"not-a-string" }}
 * @when Reach for this when an AI wrote literals (a threshold, a date, a time) that must have come from the person's own words and you have only the values, not a signed check: it tells you which ones the person never said, so you refuse the invented ones before anything runs. For the literals inside a drafted `cells`/`table` check use `groundedLiterals`, which is built on this.
 * @category rubric
 * @signature groundedValues(values: {kind: "number"|"date"|"time", value: number|string}[], text: string) => { ok: boolean, missing: {index: number, kind: string, value: any}[], why?: string }
 * @fails Never throws. `missing` lists, in order, every entry that is not grounded, with its `index`: an entry that is not a plain object, a `kind` outside number/date/time (reported as kind "invalid"), a value of the wrong type (a numeric string, NaN, Infinity, a non-real date, a time that is not exactly "HH:MM") is itself missing. A `values` that is not an array is `{ ok: false, missing: [], why: "not-an-array" }`; a `text` that is not a string grounds nothing, so every entry is missing and `why` is "not-a-string". One linear pass, no work cap.
 * @example
 * import { groundedValues } from "bareguard";
 * groundedValues([{ kind: "number", value: 150 }, { kind: "number", value: 15 }], "budget $150 by 2026-11-18");
 * // { ok: false, missing: [{ index: 1, kind: "number", value: 15 }] }
 */
export function groundedValues(values, text) {
  if (isArr(values) !== true) return { ok: false, missing: [], why: "not-an-array" }; // not an array, or a revoked Proxy
  const len = lengthOf(values);
  if (len === null) return { ok: false, missing: [], why: "not-an-array" };
  const textOk = typeof text === "string";
  let said = null;
  if (textOk) {
    try {
      said = scan(normalizeForQuote(text));
    } catch {
      said = null; // a failure grounds nothing
    }
  }
  const missing = [];
  for (let index = 0; index < len; index++) {
    let kind;
    let value;
    try {
      const e = values[index];
      if (!isObj(e)) throw new Error("not an entry");
      kind = read(e, "kind");
      value = read(e, "value");
    } catch {
      missing.push({ index, kind: "invalid", value: "unreadable" });
      continue;
    }
    if (!KINDS.includes(kind)) {
      missing.push({ index, kind: "invalid", value: carry(value) });
      continue;
    }
    const canon = canonOf(kind, value);
    const set = said === null ? null : kind === "number" ? said.nums : kind === "date" ? said.dates : said.times;
    if (canon === null || set === null || !set.has(canon)) missing.push({ index, kind, value: carry(value) });
  }
  return { ok: textOk && missing.length === 0, missing, ...(textOk ? {} : { why: "not-a-string" }) };
}

const NUM_VALUE = ["gt", "gte", "lt", "lte", "eq"];
const DATE_VALUE = ["before", "after", "dateOn"];
const NO_LITERAL = ["equals", "empty", "notEmpty"];

/** The literals of a formula tree, in reading order: `{ path, kind, value, times }` (`times` = a direct argument of `times`). */
function formulaLiterals(where) {
  const out = [];
  walkFormula(where, (node, path, parent) => {
    if (node === null) { out.push({ path, kind: "invalid", value: UNREADABLE }); return; }
    const times = parent !== null && read(parent, "op") === "times";
    for (const [field, kind] of [["num", "number"], ["percent", "percent"], ["date", "date"], ["text", "text"], ["phrase", "text"]]) {
      const v = read(node, field);
      if (v !== undefined) out.push({ path: `${path}.${field}`, kind, value: v, times, phrase: field === "phrase" });
    }
  });
  return out;
}

/** The caller's number words that stand in `said` at word edges: the percent and num values they ground. Bad entries ground nothing. */
function wordValues(words, lower) {
  const percents = new Set();
  const nums = new Set();
  const len = isArr(words) === true ? lengthOf(words) : null;
  for (let i = 0; len !== null && i < len; i++) {
    try {
      const e = words[i];
      const word = isObj(e) ? read(e, "word") : undefined;
      if (typeof word !== "string" || !phraseSaid(lower, word, lowerCarry)) continue;
      const percent = read(e, "percent");
      const num = read(e, "num");
      if (percent !== undefined && canonOf("number", percent) !== null) percents.add(canonOf("number", percent));
      if (num !== undefined && canonOf("number", num) !== null) nums.add(canonOf("number", num));
    } catch {
      // an unreadable entry grounds nothing
    }
  }
  return { percents, nums };
}

/** Lowered, whitespace collapsed, NOT in NFC: `equals` text matches exactly, so grounding it and the number words ignores case only. */
const lowerCarry = (s) => collapseWs(s.toLowerCase());

/** Is `phrase` in `hay` at word edges? `form` made `hay` from the text and is applied to the phrase too; `foldCarry` for a `phrase` literal, as `containsPhrase` matches it. */
function phraseSaid(hay, phrase, form) {
  const p = form(normalizeForQuote(phrase)).trim();
  return p !== "" && carriesOnEdges(hay, p);
}

/** `groundedLiterals` for a `formula` / `formulaAll` check (RULED #93). */
function groundedFormula(check, text, words) {
  const where = read(check, "where");
  const lits = where === undefined ? [] : formulaLiterals(where);
  const textOk = typeof text === "string";
  let said = null;
  try {
    if (textOk) {
      let norm = normalizeForQuote(text);
      const lower = lowerCarry(norm);
      const folded = foldCarry(norm);
      const lang = read(check, "lang");
      const written = MONTH_LANGS.includes(lang) ? datesWritten(norm, lang) : [];
      // a date as written is one token: its digits are not bare numbers
      for (const d of written) norm = norm.slice(0, d.start) + " ".repeat(d.end - d.start) + norm.slice(d.end);
      const s = scan(norm);
      for (const d of written) s.dates.add(d.iso);
      said = { ...s, lower, folded, words: wordValues(words, lower) };
    }
  } catch {
    said = null; // a failure grounds nothing
  }
  const grounded = (l) => {
    if (said === null) return false;
    if (l.kind === "text") return typeof l.value === "string" && (l.phrase ? phraseSaid(said.folded, l.value, foldCarry) : phraseSaid(said.lower, l.value, lowerCarry));
    if (l.kind === "date") return canonOf("date", l.value) !== null && said.dates.has(l.value);
    const canon = canonOf("number", l.value);
    if (canon === null) return false;
    if (l.kind === "percent") return said.percents.has(canon) || said.words.percents.has(canon);
    return said.plain.has(canon) || (l.times && said.words.nums.has(canon));
  };
  const missing = [];
  for (const l of lits) {
    let ok = false;
    try {
      ok = l.kind !== "invalid" && grounded(l);
    } catch {
      ok = false;
    }
    if (!ok) missing.push({ path: l.path, kind: l.kind, value: carry(l.value) });
  }
  return { ok: textOk && missing.length === 0, missing, ...(textOk ? {} : { why: "not-a-string" }) };
}

/**
 * Is every number and date literal a drafted `cells` / `table` check carries something the person said in `text`? The literals read:
 * `where[i].value` for gt gte lt lte eq and `where[i].lo` / `.hi` for between (numbers); `where[i].value` for before after dateOn and
 * `where[i].lo` / `.hi` for dateBetween, and `asOf` (dates); the row-math `b.const` (a number). Not read: `equals` text, `needle`,
 * `keyValue`, band bounds, `n`, `tolerance`, `range`, `exceptKeys`. Built on `groundedValues`, so the reader rules are the same.
 * A `formula` / `formulaAll` check (RULED #93) is walked as a tree: every `num`, `percent`, `date`, `text` and `phrase` (a `phrase` is
 * looked for in Unicode NFC, as `containsPhrase` matches it; `equals` text and number words compare characters as stored). There a
 * number written with "%" grounds only a `{ percent }` (and only that form grounds one), `words` may name number words, and a signed
 * `lang` reads dates as written.
 * @param {object} check a drafted check (a plain object; not mutated)
 * @param {string} text the person's words, ONE string the caller assembles (the job line plus its rules)
 * @param {{word: string, percent?: number, num?: number}[]} [words] formula only: the caller's number words; a `percent` entry grounds only a `{ percent }`, a `num` entry only a direct argument of `times`
 * @returns {{ ok: boolean, missing: {path: string, kind: string, value: any}[], why?: string }}
 * @when Reach for this right after an AI drafted a `cells` or `table` check from the person's request: every threshold, bound and date it wrote must be in what the person said, so the check cannot silently use an invented number. Pass the person's whole instruction as one string. It judges only the literals, not whether the check is valid (that is `createRubric` and `checkTables`).
 * @category rubric
 * @signature groundedLiterals(check: object, text: string, words?: {word: string, percent?: number, num?: number}[]) => { ok: boolean, missing: {path: string, kind: string, value: any}[], why?: string }
 * @fails Never throws. `missing` lists, in check order (`where` entries in order, then `asOf`, then `b.const`), each literal the text does not say, with its field `path` (like `where[1].value`, `asOf`, `b.const`) and its kind (number or date). A literal of the wrong type (a numeric string, a non-finite number, a non-ISO or unreal date, an absent `lo`) is itself missing. A `check` that is not a plain object is `missing: [{ path: "", kind: "check", value: <type name> }]`; a throwing getter or Proxy yields missing entries, never a throw: a `where` entry that is not a plain object, throws, or has an unreadable or unknown `cmp` is a missing entry with `path` `where[i]` and kind "invalid" (only `equals`, `empty`, `notEmpty` are known to carry no literal). On any other op, a `where` that is an object and not a list (a formula tree) is a missing entry with `path` `where`. A `text` that is not a string grounds nothing (every literal missing, `why: "not-a-string"`). On a formula check the missing kinds are number, percent, date, text and "invalid" (a node that is not an object, throws, or is past 64 nodes or depth 8), `path` is like `where.right.num`, and a `words` entry that is malformed grounds nothing.
 * @example
 * import { groundedLiterals } from "bareguard";
 * const check = { id: "big", rule: "cells", table: "t", claim: "a", op: "countIf", where: [{ column: "Amount", cmp: "gt", value: 500 }, { column: "Due", cmp: "after", value: "2026-11-01" }] };
 * groundedLiterals(check, "count invoices over $500 due after 2026-11-30");
 * // { ok: false, missing: [{ path: "where[1].value", kind: "date", value: "2026-11-01" }] }
 */
export function groundedLiterals(check, text, words) {
  if (!isObj(check)) {
    const r = groundedValues([], text);
    return { ok: false, missing: [{ path: "", kind: "check", value: carry(check) }], ...(r.why ? { why: r.why } : {}) };
  }
  const op = read(check, "op");
  if (op === "formula" || op === "formulaAll") return groundedFormula(check, text, words);
  /** @type {{path: string, kind: string, value: any}[]} */
  const lits = [];
  const where = read(check, "where");
  if (where === UNREADABLE) lits.push({ path: "where", kind: "invalid", value: UNREADABLE });
  else if (isArr(where) === null || isObj(where)) lits.push({ path: "where", kind: "invalid", value: UNREADABLE }); // unreadable, or a formula tree on a non-formula op: its literals are not read, so it is not grounded
  else if (isArr(where) === true) {
    let len = lengthOf(where);
    if (len === null) {
      len = 0;
      lits.push({ path: "where", kind: "invalid", value: UNREADABLE });
    }
    for (let i = 0; i < len; i++) {
      let w;
      let cmp;
      try {
        w = where[i];
        cmp = isObj(w) ? read(w, "cmp") : UNREADABLE;
      } catch {
        cmp = UNREADABLE;
      }
      const kind = NUM_VALUE.includes(cmp) || cmp === "between" ? "number" : DATE_VALUE.includes(cmp) || cmp === "dateBetween" ? "date" : NO_LITERAL.includes(cmp) ? null : "invalid";
      if (kind === null) continue; // equals, empty, notEmpty: no number or date literal to ground
      if (kind === "invalid") {
        lits.push({ path: `where[${i}]`, kind, value: UNREADABLE }); // a non-object or throwing entry, an unreadable or unknown cmp: we cannot tell it has no literal
        continue;
      }
      const fields = cmp === "between" || cmp === "dateBetween" ? ["lo", "hi"] : ["value"];
      for (const f of fields) lits.push({ path: `where[${i}].${f}`, kind, value: read(w, f) });
    }
  }
  const asOf = read(check, "asOf");
  if (asOf !== undefined) lits.push({ path: "asOf", kind: "date", value: asOf });
  const b = read(check, "b");
  if (isArr(b) === null) lits.push({ path: "b", kind: "invalid", value: UNREADABLE }); // a revoked Proxy hides b.const
  else if (isObj(b)) {
    const k = read(b, "const");
    if (k !== undefined) lits.push({ path: "b.const", kind: "number", value: k });
  }
  const r = groundedValues(/** @type {any} */ (lits.map((l) => ({ kind: l.kind, value: l.value }))), text);
  const missing = r.missing.map((m) => ({ path: lits[m.index].path, kind: lits[m.index].kind, value: m.value }));
  return { ok: r.ok, missing, ...(r.why ? { why: r.why } : {}) };
}
