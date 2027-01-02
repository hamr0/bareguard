// rubric `cells` / `table` / `diff` rules (docs/product/cells-prd.md, ruling #67).
//
// The caller parses its file and hands TYPED ROWS: `{ header: string[], rows: [{ rowNumber, cells: string[] }] }`
// (every cell a string, rowNumber 2-based and strictly increasing), or bareoffice's table() shape, `{ headerRow, header, rows }` with
// `{ text, kind }` cells (RULED #97): `textTable` turns that one into strings, and the evaluators only ever see strings. The signer picks the op, the columns and the
// conditions; the step supplies VALUES only (the claim). bareguard recomputes and compares. No model, no clock, no user
// regex, no formula language (Laws 5, 11) except the signed closed tree of ops `formula` / `formulaAll` (RULED #93, rubric-formula.js). Law 1: a bad or hostile CLAIM is red. Law 10: a broken check or table, or an
// unexpected exception, is `stopped`, never green.
//
// One module owns: the readers (number and date forms are SemVer surface), the op table (drives validation at
// createRubric, the runtime, and `rubricVocabulary`), and the evaluators. Pure; never throws.

import { createHash } from "node:crypto";
import { EN_MONTHS_3, MONTH_LANGS, RE_ISO, isRealDay } from "./rubric-months.js";
import { isNonArrayObject } from "./plain-object.js";
import { parseGrammar, decToString, plainDecimal, addDecimal, joinDecimals, decimalNumber, ratioNumber } from "./rubric-decimal.js";
import { foldCarry } from "./rubric-carry.js";
import { writtenReadings, storedCell, couldBe, writtenIndex } from "./rubric-written.js";
import { checkFormula, walkFormula, evalFormula, ratOfDec, ratOfInt, addDecimalRat, averageRat, compareRat, ratToNumber, BLANK, BAD, PERCENT_AS } from "./rubric-formula.js";

// --- constants ---------------------------------------------------------------

/** Cells (rows x columns) one table may hold. Over it = red `table-too-large` (like cited's work cap: deterministic, never a clock). */
export const TABLE_MAX_CELLS = 500_000;
/** UTF-16 units over every cell and header of one table. */
export const TABLE_MAX_CHARS = 16 * 1024 * 1024;
/** Entries of a claim list or map we will walk. */
export const CLAIM_MAX = 100_000;
export const ITEMS = 20; // bound of an `items` list in a gap (= the rubric's MAX_ITEMS)
const EXPECTED_ROWS = 200; // rows of the expected answer kept in `full.expected`
const CLIP = 120;
const MAX_SIGNED = 1000;
const MAX_NAME = 128;
const MAX_CONDS = 20;
const MAX_BANDS = 20;
const MAX_KEYS = 1000; // exceptKeys / columns lists
const FORMULA_MAX_DIGITS = 400; // of one number cell read by a formula (finite doubles end near 309): bounds the exact math
// The formula work limit (RULED #93 amendment, `formulaWork`). One unit is about one simple tree node on one row.
const FORMULA_MAX_WORK = 5_000_000;
const FORMULA_DIGITS_PER_UNIT = 100; // exact math slows as numbers grow: every 100 digits a node can hold cost one more unit
const FORMULA_SHORT_DIGITS = 6; // the digits of a day number or a row count
const FORMULA_READ_UNITS = 3; // turning one cell into a number or a date, whatever its length
const FORMULA_CHARS_PER_READ = 12; // the part of a read that grows with the cell's length
const FORMULA_CHARS_PER_ADD = 3; // that part inside an aggregate, where long cells also make a long running sum
const FORMULA_CHARS_PER_PHRASE = 8; // one containsPhrase node folds and scans its column's text
const FORMULA_MARKS_PER_UNIT = 2; // NFC reorders combining marks: far dearer per character than other text
const MONEY_TOL = 0.005; // default absolute tolerance of a float op: a claim rounded to cents is green, a cent off is red
const FLOAT_SLACK = 1e-9; // relative slack for float noise only

export const DATE_FORMATS = Object.freeze(["YYYY-MM-DD", "DD/MM/YYYY", "MM/DD/YYYY", "D MMM YYYY"]);
export const DECIMAL_STYLES = Object.freeze([".", ","]); // the closed list a `decimals` entry may name (RULED #89)
const MONTHS = EN_MONTHS_3; // the shared module owns the table; this reader stays English 3-letter only

// RULED #97: the kinds of a cell object. A cell of a NO_ANSWER kind holds nothing to read: `gap` is what a check that reads it says,
// `list` is where `tableText` names it. Gaps come in this order.
const NO_ANSWER = Object.freeze({ none: { gap: "no-result", list: "noResult" }, merged: { gap: "merged-cell", list: "merged" } });
const CELL_KINDS = Object.freeze(["text", "number", "date", "bool", "error", "empty", ...Object.keys(NO_ANSWER)]);
/** What the evaluators see in a no-answer cell they do not read: only `noEmptyRows` can, and such a row is not empty. */
const NOT_BLANK = "#NO-ANSWER";
const WRITTEN = "written-differently"; // RULED #98: the gap and answer kind of `writtenCells`

// --- readers (SemVer surface: changing them changes verdicts) ------------------

// Optional sign, then an optional currency symbol glued to the digits ("-$5"; "$-5" is NOT read), "," only in proper
// thousands groups, optional decimals. Refused: 1e3, 12%, .5, 0x10, Infinity, "(500)", a code before the number.
const NUM_RE = /^[+-]?[$€£]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$/;

/** @param {any} s @returns {number|null} */
export function readCellNumber(s) {
  if (typeof s !== "string") return null;
  const t = s.trim();
  if (!NUM_RE.test(t)) return null;
  const n = Number(t.replace(/[$€£,]/g, ""));
  return Number.isFinite(n) ? n : null;
}

/**
 * RULED #89, decimal style ",": one clean number piece (no trimming): optional sign, optional glued `$ € £`, then the `cited` comma grammar
 * (ruling #68, `parseGrammar`: `D+` or `D{1,3}(SEP D{3})+`, SEP "." or one space, one kind per run, then optional `,D+`). Null = unreadable.
 * @param {string} piece @returns {number|null}
 */
export function readCommaNumber(piece) {
  let a = 0;
  let neg = false;
  if (piece[0] === "+" || piece[0] === "-") {
    neg = piece[0] === "-";
    a = 1;
  }
  if ("$€£".includes(piece[a] ?? "x")) a++;
  const d = parseGrammar(piece, a, piece.length, true);
  if (d === null) return null;
  const n = Number(decToString(d));
  return Number.isFinite(n) ? (neg ? -n : n) : null;
}
/** A cell as a number in the column's signed style: "," = the comma reader (trimmed like the dot reader), "." or no entry = `readCellNumber`. */
function readCellNumberAs(s, decimal) {
  if (decimal !== ",") return readCellNumber(s);
  return typeof s === "string" ? readCommaNumber(s.trim()) : null;
}

/**
 * The EXACT form of a cell `readCellNumberAs` accepts (same strings, both styles): a decimal {neg, int, frac}; null = unreadable.
 * Used by the formula ops, whose math is never floating point (RULED #93).
 */
function readCellDecimal(s, decimal) {
  return readCellNumberAs(s, decimal) === null ? null : exactDecimal(s, decimal);
}
/** `readCellDecimal` for a cell already known to read as a number; null = over FORMULA_MAX_DIGITS. */
function exactDecimal(s, decimal) {
  const t = s.trim();
  let a = t[0] === "+" || t[0] === "-" ? 1 : 0;
  if ("$€£".includes(t[a] ?? "x")) a++;
  const d = parseGrammar(t, a, t.length, decimal === ",");
  if (d === null || d.int.length + d.frac.length > FORMULA_MAX_DIGITS) return null;
  d.neg = t[0] === "-" && !(d.int === "0" && d.frac === "");
  return d;
}

const isBlank = (s) => s.trim() === "";
const isInt = (n) => Number.isInteger(n);

/** Days since 1970-01-01 (proleptic Gregorian). Integer arithmetic, no Date object, no time zone. */
function civilDay(y, m, d) {
  const yy = y - (m <= 2 ? 1 : 0);
  const era = Math.floor(yy / 400);
  const yoe = yy - era * 400;
  const doy = Math.floor((153 * (m + (m > 2 ? -3 : 9)) + 2) / 5) + d - 1;
  return era * 146097 + yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy - 719468;
}
function realDay(y, m, d) {
  if (!isRealDay(y, m, d)) return null;
  return civilDay(y, m, d);
}
const RE_SLASH = /^(\d{2})\/(\d{2})\/(\d{4})$/;
const RE_DMY = /^(\d{1,2}) ([A-Za-z]{3}) (\d{4})$/;

/**
 * Read ONE date in EXACTLY the signed format, validated against the real calendar; the day number, or null. Never guesses:
 * "03/04/2026" is read only by a signed slash format, "3/4/2026" and "2026-2-3" are never read. `D MMM YYYY` takes a
 * 1- or 2-digit day and the English 3-letter month in any letter case (`22 Oct 2026`, `22 OCT 2026`; "Sept" is not read).
 * @param {any} s @param {string} format
 */
export function readCellDate(s, format) {
  if (typeof s !== "string") return null;
  const t = s.trim();
  let m;
  switch (format) {
    case "YYYY-MM-DD":
      return (m = RE_ISO.exec(t)) ? realDay(+m[1], +m[2], +m[3]) : null;
    case "DD/MM/YYYY":
      return (m = RE_SLASH.exec(t)) ? realDay(+m[3], +m[2], +m[1]) : null;
    case "MM/DD/YYYY":
      return (m = RE_SLASH.exec(t)) ? realDay(+m[3], +m[1], +m[2]) : null;
    case "D MMM YYYY": {
      if (!(m = RE_DMY.exec(t))) return null;
      const mo = MONTHS.indexOf(m[2].toLowerCase());
      return mo < 0 ? null : realDay(+m[3], mo + 1, +m[1]);
    }
    default:
      return null;
  }
}
const readIso = (s) => readCellDate(s, "YYYY-MM-DD");
function dayToIso(n) {
  return new Date(n * 86400000).toISOString().slice(0, 10);
}

// --- errors ------------------------------------------------------------------

class Invalid extends Error { // the SIGNED check is malformed (createRubric refuses; at runtime = stopped check-invalid)
  constructor(path, msg) { super(msg); this.path = path; }
}
class Stop extends Error { // the instrument cannot measure: stopped
  constructor(kind, detail, sha = false) { super(kind); this.kind = kind; this.detail = detail; this.sha = sha; } // `sha`: a signed table did not hash to its sha256 (RULED #82: the caller lists every such table, `fault.inputs`)
}
class Bad extends Error { // the claim (or a cell the worker produced) is bad: red
  constructor(kind, detail) { super(kind); this.kind = kind; this.detail = detail; }
}
class Big extends Error { // over a size cap or the formula work limit: red
  constructor(measured, limit, what, kind = "table-too-large") { super(kind); this.kind = kind; this.measured = measured; this.limit = limit; this.what = what; }
}

// --- the op table --------------------------------------------------------------
// Per op: `req` / `opt` = signed fields beyond the rule's `table`/`op` (and `claim` for `cells`, `before`/`after`/`keyColumn` for diff),
// `claim` = the claim keys it reads and their shape, `float` = float tolerance applies, `needs` = how date formats are used.

const R = "range";
// `num` (RULED #89) = the one place that says which columns an op reads as NUMBERS: a function of the check returning those column names.
// An op with `num`, or with a `where` (which may hold a number condition), accepts `decimals`; numberColumns() reads the same `num`.
const numCol = (c) => [c.column];
const numColIfNumber = (c) => (c.valueKind === "number" ? [c.column] : []);
const numRowMath = (c) => (typeof c.b === "string" ? [c.a, c.b, c.result] : [c.a, c.result]);
const numFormula = (c) => [...formulaUse(c).number];
/** @type {Record<string, Record<string, {req: string[], opt: string[], claim?: string, float?: boolean, num?: (c: any) => string[], summary: string}>>} */
const OPS = {
  cells: {
    count: { req: ["column"], opt: [R], summary: "non-blank cells of column" },
    countEmpty: { req: ["column"], opt: [R], summary: "blank cells of column" },
    countIf: { req: ["where"], opt: [R], summary: "rows matching where" },
    sum: { req: ["column"], opt: [R, "tolerance"], float: true, num: numCol, summary: "sum of column (blanks skipped)" },
    sumIf: { req: ["column", "where"], opt: [R, "tolerance"], float: true, num: numCol, summary: "sum of column over rows matching where" },
    average: { req: ["column"], opt: [R, "tolerance"], float: true, num: numCol, summary: "mean of column (blanks skipped; none = red no-values)" },
    averageIf: { req: ["column", "where"], opt: [R, "tolerance"], float: true, num: numCol, summary: "mean of column over rows matching where" },
    median: { req: ["column"], opt: [R, "where", "tolerance"], float: true, num: numCol, summary: "median of column (even count: mean of the middle two)" },
    min: { req: ["column"], opt: [R, "where", "tolerance"], float: true, num: numCol, summary: "smallest number of column" },
    max: { req: ["column"], opt: [R, "where", "tolerance"], float: true, num: numCol, summary: "largest number of column" },
    found: { req: ["column", "needle"], opt: [R, "valueKind"], num: numColIfNumber, summary: "needle is (or is not) a cell of column; valueKind text (exact) or number" },
    lookup: { req: ["column", "keyColumn", "keyValue", "valueKind"], opt: [R, "dateFormats", "tolerance"], float: true, num: numColIfNumber, summary: "the cell of column on the one row whose keyColumn equals keyValue (0 or 2+ matches = red)" },
    rows: { req: ["where"], opt: [R, "keyColumn", "valueKind"], num: (c) => (c.valueKind === "number" && c.keyColumn !== undefined ? [c.keyColumn] : []), summary: "the claimed row numbers EQUAL the matching rows: none missing, none extra" },
    topN: { req: ["column", "n"], opt: [R, "where", "order", "ties", "tolerance"], float: true, num: numCol, summary: "the n largest (order desc) or smallest (asc); ties any (default) or all" },
    uniqueCount: { req: ["column"], opt: [R, "valueKind"], num: numColIfNumber, summary: "distinct non-blank values of column" },
    duplicates: { req: ["column"], opt: [R], summary: "values (and the rows) that occur more than once in column; a value claimed twice is red" },
    groupTotals: { req: ["column", "groupColumn"], opt: [R, "where", "tolerance"], float: true, num: numCol, summary: "sum of column per distinct groupColumn value" },
    percentOfTotal: { req: ["column", "where"], opt: [R, "tolerance"], float: true, num: numCol, summary: "sum over rows matching where as a percent of the column's total" },
    band: { req: ["column", "bands"], opt: [R, "where", "asOf", "dateFormats", "allowEmpty"], num: (c) => (c.asOf === undefined ? [c.column] : []), summary: "each row's number (or, with asOf, its days since the date column) falls in one signed band" },
    daysBetween: { req: ["from", "to", "dateFormats"], opt: [], summary: "whole days from the date cell `from` to the date cell `to` (signed)" },
    daysSince: { req: ["asOf", "dateFormats"], opt: ["cell", "column", R, "where", "allowEmpty"], summary: "whole days from a date to the signed asOf date (asOf minus the date)" },
    earliest: { req: ["column", "dateFormats"], opt: [R], summary: "the earliest date of column" },
    latest: { req: ["column", "dateFormats"], opt: [R], summary: "the latest date of column" },
    rowCount: { req: [], opt: [R], summary: "every row handed over (blank cells and empty rows included)" },
    formula: { req: [], opt: [R, "where", "aggregate", "dateFormats", "percentColumns", "tolerance", "lang", "unreadable"], float: true, num: numFormula, summary: "a signed formula tree: the matching rows (claim rows), or one value over them (aggregate; claim value)" },
  },
  table: {
    allNumbers: { req: ["column"], opt: [R, "allowEmpty"], num: numCol, summary: "every cell of column reads as a number (a blank is a violation unless allowEmpty)" },
    allDates: { req: ["column", "dateFormats"], opt: [R, "allowEmpty"], summary: "every cell of column reads as a date in the signed format" },
    noEmpty: { req: ["column"], opt: [R], summary: "no blank cell in column" },
    noDuplicates: { req: ["column"], opt: [R], summary: "no value occurs twice in column (blanks ignored)" },
    rowCount: { req: ["n"], opt: [R], summary: "exactly n rows" },
    rowMath: { req: ["fn", "a", "b", "result"], opt: [R, "where", "tolerance", "allowEmpty"], float: true, num: numRowMath, summary: "on every (matching) row, result = a fn b; b is a column name or { const: number }" },
    noEmptyRows: { req: [], opt: [R], summary: "no row with every cell blank" },
    formulaAll: { req: ["where"], opt: [R, "allowEmpty", "dateFormats", "percentColumns", "lang"], num: numFormula, summary: "the signed formula tree is true on every row" },
  },
  diff: {
    onlyColumnsChanged: { req: ["columns"], opt: [], summary: "between before and after (rows aligned by keyColumn) only the listed columns differ; a removed column is always red; compares aligned keys only and does NOT notice added or deleted rows (pair it with rowsAdded / rowsDeleted)" },
    untouchedIdentical: { req: [], opt: ["exceptKeys"], summary: "every aligned row is byte-identical in every column, except rows whose key is in exceptKeys; a column added or removed is red; compares aligned keys only and does NOT notice added or deleted rows (pair it with rowsAdded / rowsDeleted)" },
    rowsAdded: { req: ["n"], opt: [], summary: "exactly n keys are in after and not in before" },
    rowsDeleted: { req: ["n"], opt: [], summary: "exactly n keys are in before and not in after" },
    newColumnRule: { req: ["fn", "a", "b", "result"], opt: ["where", "tolerance", "allowEmpty"], float: true, num: numRowMath, summary: "the after table's result column is new or changed and obeys the row-math rule on every (matching) row" },
  },
};
// every op that takes a `where` may use a date condition, which needs the column's signed format
for (const ops of Object.values(OPS)) for (const d of Object.values(ops)) if ([...d.req, ...d.opt].includes("where") && ![...d.req, ...d.opt].includes("dateFormats")) d.opt.push("dateFormats");
// RULED #89: every op that can read a number column takes `decimals`: one with a `where` (may hold a number condition) or with `num`
for (const ops of Object.values(OPS)) for (const d of Object.values(ops)) if ([...d.req, ...d.opt].includes("where") || d.num !== undefined) d.opt.push("decimals");
const COMMON = { cells: ["table", "claim", "op"], table: ["table", "op"], diff: ["before", "after", "keyColumn", "op"] };
const CMP_NUM = ["gt", "gte", "lt", "lte", "eq", "between"];
const CMP_DATE = ["before", "after", "dateBetween", "dateOn"];
const CMP_ALL = [...CMP_NUM, ...CMP_DATE, "equals", "empty", "notEmpty"];
const FNS = ["add", "sub", "mul", "div", "pct"];
const MAX_DATE_FORMATS = 50; // entries of a `dateFormats` list
const MAX_DECIMALS = 50; // entries of a `decimals` list (same value, its own name: the two lists are separate caps)
/** The bounds the validator enforces, for the schema builder (never a second list: `checkSchema` reads these). */
export const SIGNED_LIMITS = Object.freeze({ conds: MAX_CONDS, bands: MAX_BANDS, dateFormats: MAX_DATE_FORMATS, decimals: MAX_DECIMALS, keys: MAX_KEYS, name: MAX_NAME, signed: MAX_SIGNED });
/** `where` comparisons by what they take: `value` (number, date or text), `lo` + `hi` (between, dateBetween), or nothing. From the constants the validator uses. */
export const CMP_KINDS = Object.freeze({ number: Object.freeze([...CMP_NUM]), date: Object.freeze([...CMP_DATE]), text: Object.freeze(["equals"]), none: Object.freeze(["empty", "notEmpty"]) });
export const CMP_LIST = Object.freeze([...CMP_ALL]);

// --- the structured claim table (RULED #82) -----------------------------------------
// One entry per `cells` op: the claim's keys, each key's type, and how the forms combine. BOTH the vocabulary's prose `claim` string
// (byte-identical to the strings that were hand-written here before) and `claimSchemaFor` (the JSON schema of the claim) are generated
// from it; a test pins the keys and types to the claim reader below. A type has `prose` and `schema(check)` (the check's signed fields
// pick the type where the reader does: `valueKind`, the date format).
const rowKeyMap = (item) => ({ type: "object", propertyNames: { pattern: "^[1-9][0-9]*$" }, additionalProperties: item });
const dateSchema = (c) => {
  const f = Array.isArray(c.dateFormats) ? c.dateFormats.find((e) => e.column === c.column)?.format : undefined;
  return { type: "string", ...(f !== undefined ? { description: `a date in the format ${f}` } : {}) };
};
const T = {
  int: { prose: "integer", schema: () => ({ type: "integer" }) },
  num: { prose: "number", schema: () => ({ type: "number" }) },
  bool: { prose: "boolean", schema: () => ({ type: "boolean" }) },
  lookupValue: { prose: "string|number", schema: (c) => (c.valueKind === "number" ? { type: "number" } : c.valueKind === "date" ? dateSchema(c) : { type: "string" }) },
  rowList: { prose: "integer[]", schema: () => ({ type: "array", items: { type: "integer", minimum: 2 } }) },
  keyList: { prose: "string[]", schema: (c) => ({ type: "array", items: { type: c.valueKind === "number" ? "number" : "string" } }) },
  numList: { prose: "number[]", schema: () => ({ type: "array", items: { type: "number" } }) },
  strList: { prose: "string[]", schema: () => ({ type: "array", items: { type: "string" } }) },
  pairs: { prose: "[{ group: string, total: number }]", schema: () => ({ type: "array", items: { type: "object", properties: { group: { type: "string" }, total: { type: "number" } }, required: ["group", "total"], additionalProperties: false } }) },
  bandMap: { prose: '{ "<rowNumber>": "<band name>" }', schema: () => rowKeyMap({ type: "string" }) },
  dayMap: { prose: '{ "<rowNumber>": integer }', schema: () => rowKeyMap({ type: "integer" }) },
  dateValue: { prose: "date in the column's signed format", schema: (c) => dateSchema(c) },
  aggValue: { prose: "number", schema: (c) => ({ type: c.aggregate?.fn === "count" ? "integer" : "number" }) },
};
const one = (t) => ({ forms: [{ props: [["value", t]] }] });
/** @type {Record<string, {forms: {props: any[][], with?: string, when?: string}[], join?: string, suffix?: string, merge?: boolean}>} */
const CLAIM_SPEC = {
  count: one(T.int), rowCount: one(T.int), countEmpty: one(T.int), countIf: one(T.int), uniqueCount: one(T.int), daysBetween: one(T.int),
  sum: one(T.num), sumIf: one(T.num), average: one(T.num), averageIf: one(T.num), median: one(T.num), min: one(T.num), max: one(T.num), percentOfTotal: one(T.num),
  found: one(T.bool),
  lookup: one(T.lookupValue),
  rows: { forms: [{ props: [["rows", T.rowList]] }, { props: [["keys", T.keyList]] }], suffix: "(keys needs keyColumn; valueKind text|number, default text)", merge: true },
  topN: { forms: [{ props: [["rows", T.rowList]] }, { props: [["values", T.numList]] }], merge: true },
  duplicates: { forms: [{ props: [["values", T.strList]] }, { props: [["rows", T.rowList]] }], join: " and/or ", merge: true },
  groupTotals: { forms: [{ props: [["totals", T.pairs]] }] },
  band: { forms: [{ props: [["bands", T.bandMap]] }] },
  daysSince: { forms: [{ props: [["value", T.int]], with: "`cell`", when: "cell" }, { props: [["days", T.dayMap]], with: "`column`", when: "column" }], join: "; ", suffix: "(exactly one of cell, column)" },
  earliest: one(T.dateValue), latest: one(T.dateValue),
  formula: { forms: [{ props: [["value", T.aggValue]], with: "`aggregate`", when: "aggregate" }, { props: [["rows", T.rowList]], with: "no `aggregate`" }], join: "; " },
};
function claimProse(spec) {
  const forms = spec.forms.map((f) => `{ ${f.props.map(([k, t]) => `${k}: ${t.prose}`).join(", ")} }${f.with !== undefined ? ` with ${f.with}` : ""}`);
  return forms.join(spec.join ?? " or ") + (spec.suffix !== undefined ? ` ${spec.suffix}` : "");
}
for (const op of Object.keys(OPS.cells)) {
  if (!Object.hasOwn(CLAIM_SPEC, op)) throw new Error(`rubric-cells: cells op ${op} has no CLAIM_SPEC entry`);
  OPS.cells[op].claim = claimProse(CLAIM_SPEC[op]);
}
for (const op of Object.keys(CLAIM_SPEC)) if (!Object.hasOwn(OPS.cells, op)) throw new Error(`rubric-cells: CLAIM_SPEC names unknown op ${op}`);
/** The claim keys of an op as the structured table has them: `{ key: prose type }` per form (for the test that pins the table to the reader). */
export const CLAIM_KEYS_BY_OP = Object.freeze(Object.fromEntries(Object.entries(CLAIM_SPEC).map(([op, sp]) => [op, Object.freeze(sp.forms.flatMap((f) => f.props.map(([k]) => k)))])));

/**
 * The JSON schema of the claim a signed `cells` check expects (the object under its `claim` field name), built from CLAIM_SPEC and the
 * check's signed fields; null when the check is not a valid `cells` check. Fresh object per call. Pure; the caller passes a plain copy.
 * @param {any} c a signed check copy
 */
export function claimSchemaOf(c) {
  if (!isNonArrayObject(c) || c.rule !== "cells" || signedProblem("cells", c) !== null) return null;
  const spec = CLAIM_SPEC[c.op];
  if (spec === undefined) return null;
  const forms = spec.merge ? spec.forms : [spec.forms.find((f) => f.when === undefined || c[f.when] !== undefined) ?? spec.forms[0]];
  /** @type {Record<string, any>} */
  const properties = {};
  for (const f of forms) for (const [k, t] of f.props) if (!(c.op === "rows" && k === "keys" && c.keyColumn === undefined)) properties[k] = t.schema(c);
  const keys = Object.keys(properties);
  // exactly one key offered: it is required. Alternative keys (two or more): at least one is required (anyOf, never oneOf: both present stays red claim-malformed at checkStep)
  const out = { type: "object", properties, ...(spec.merge && keys.length > 1 ? { minProperties: 1, anyOf: keys.map((k) => ({ required: [k] })) } : { required: keys }), additionalProperties: false };
  return out;
}

const COL = { type: "string", maxLength: MAX_SIGNED };
/** Field docs for `rubricVocabulary` (one entry per field name; `required` is per op, listed in `ops`). */
export const FIELD_DOCS = {
  table: { type: "name", required: true, maxLength: MAX_NAME, description: "the name of the table the caller passes in opts.tables" },
  claim: { type: "name", required: true, maxLength: MAX_NAME, description: "the output field holding the claim object (shape per op)" },
  before: { type: "name", required: true, maxLength: MAX_NAME, description: "the name of the BEFORE table in opts.tables" },
  after: { type: "name", required: true, maxLength: MAX_NAME, description: "the name of the AFTER table in opts.tables" },
  keyColumn: { ...COL, required: false, description: "diff: REQUIRED, the key column rows are aligned by (blank or repeated keys are red); rows/lookup: the key column" },
  op: { type: "enum", required: true, description: "the operation; the closed list per rule is in `ops`" },
  column: { ...COL, required: false, description: "a column header of the table, exact" },
  groupColumn: { ...COL, required: false, description: "groupTotals: the column whose distinct values are the groups" },
  range: { type: "range", required: false, description: "{ from, to }: integers >= 2, from <= to; only rows with from <= rowNumber <= to are in scope" },
  where: { type: "condition-list", required: false, description: `1-${MAX_CONDS} conditions, ALL must hold (AND only). { column, cmp: ${CMP_ALL.map((c) => JSON.stringify(c)).join(" | ")}, value | lo + hi }. Number cmps (gt gte lt lte eq, between inclusive) take finite numbers; date cmps (before and after strict, dateBetween inclusive, dateOn) take "YYYY-MM-DD" strings and need a dateFormats entry for the column; equals takes an exact string (no trim, no case folding, no wildcard); empty and notEmpty take none. A blank cell never satisfies a number or date condition.` },
  aggregate: { type: "aggregate", required: false, description: 'formula: { fn: "count" | "sum" | "average" | "min" | "max", column? } over the rows where `where` is true (all rows in range without `where`). column is required except for count; count without column counts rows, with column its non-blank cells' },
  percentColumns: { type: "percent-column-list", required: false, description: `formula, formulaAll: [{ column, as }] for a column a { percent } node is compared with, as one of ${PERCENT_AS.map((f) => JSON.stringify(f)).join(" | ")} (15% written 0.15 or 15); one entry per column, every entry used` },
  lang: { type: "enum", required: false, enum: [...MONTH_LANGS], description: "formula, formulaAll: the language of dates as the person wrote them, read by groundedLiterals only (absent = ISO YYYY-MM-DD only)" },
  unreadable: { type: "enum", required: false, enum: ["skip"], description: 'formula: "skip" leaves out, and names in `skipped`, a row the tree cannot decide only because of cells holding no digit (or exactly #DIV/0!) in a column that also reads; absent = such a row is red unreadable-cell. Refused with aggregate or an { agg } leaf. Set by the caller with the person\'s consent, not by a drafter' },
  tolerance: { type: "number", required: false, description: "float ops only: absolute tolerance, finite and >= 0; default 0.005 (plus a 1e-9 relative float-noise slack). Counts, row sets, days and uniqueCount are exact and refuse it" },
  allowEmpty: { type: "boolean", required: false, description: "default false: a blank operand (row math, per-row ops) or a blank cell (allNumbers, allDates) is red; true: a blank operand reads as 0 (row math) or is skipped (per-row ops) or is allowed (shape checks)" },
  needle: { type: "string", required: false, maxLength: MAX_SIGNED, description: "found: the signed value to look for" },
  keyValue: { type: "string", required: false, maxLength: MAX_SIGNED, description: "lookup: the signed key value (exact)" },
  valueKind: { type: "enum", required: false, enum: ["text", "number", "date"], description: "found, rows, uniqueCount: text (exact string, default) or number; lookup (required): text, number or date" },
  n: { type: "integer", required: false, min: 0, description: "topN: >= 1; rowCount, rowsAdded, rowsDeleted: >= 0" },
  order: { type: "enum", required: false, enum: ["desc", "asc"], default: "desc", description: "topN direction" },
  ties: { type: "enum", required: false, enum: ["any", "all"], default: "any", description: "topN: any = any valid pick of the tied rows is green; all = every tied row at the cutoff is required" },
  fn: { type: "enum", required: false, enum: FNS, description: "row math: add, sub, mul, div, pct (a as a percent of b)" },
  a: { type: "operand", required: false, description: "row math: the column name of the left operand" },
  b: { type: "operand", required: false, description: "row math: a column name, or { const: finite number }" },
  result: { ...COL, required: false, description: "row math: the column that must hold the result (a blank result is red result-empty)" },
  asOf: { type: "date", required: false, description: 'a signed fixed date "YYYY-MM-DD" (never the clock)' },
  dateFormats: { type: "date-format-list", required: false, description: `[{ column, format }]: the format of every date column the check reads, one entry per column, format one of ${DATE_FORMATS.map((f) => JSON.stringify(f)).join(" | ")}; exactly the date columns the check uses` },
  decimals: { type: "decimal-list", required: false, description: `[{ column, decimal }]: the decimal style of a number column, one entry per column, decimal one of ${DECIMAL_STYLES.map((f) => JSON.stringify(f)).join(" | ")}. A column with no entry reads as before ("." style: 1,250.50). With "," a number is 1.250,50 or 1 250,50 (SEP "." or one space, one kind per cell) or 12,5 (a comma is always the decimal point; 12,500 is 12.5). Only columns the check reads as numbers (where number conditions, column, needle, keyColumn with valueKind number, a, b, result); never a date column. Signed values and claims stay JS numbers` },
  bands: { type: "band-list", required: false, description: `1-${MAX_BANDS} bands { name, gt | gte, lt | lte } with unique names and no overlap; a row in no band is red no-band` },
  from: { type: "cell", required: false, description: "{ column, row }: a date cell (row >= 2)" },
  to: { type: "cell", required: false, description: "{ column, row }: a date cell (row >= 2)" },
  cell: { type: "cell", required: false, description: "{ column, row }: one date cell (row >= 2)" },
  columns: { type: "string-list", required: false, description: `0-${MAX_KEYS} column headers allowed to change (an empty list = nothing may change)` },
  exceptKeys: { type: "string-list", required: false, description: `0-${MAX_KEYS} key values (of keyColumn) whose rows may differ` },
};
// RULED #82: which fields of a check name a COLUMN of a table, and where inside the field the header string sits (verified against
// validateSigned / runCells / runDiff): "self" = the field value (`b` also admits { const }), "self.column" = `<field>.column`,
// "each.column" = `<field>[].column`, "each" = every element. Every other string field (needle, keyValue, exceptKeys, bands[].name, claim,
// table, before, after, id, text) is a VALUE or a name, not a header. One table beside FIELD_DOCS: a field cannot be marked and undocumented.
const COLUMN_AT = { column: "self", keyColumn: "self", groupColumn: "self", result: "self", a: "self", b: "self", from: "self.column", to: "self.column", cell: "self.column", where: "each.column", aggregate: "self.column", percentColumns: "each.column", dateFormats: "each.column", decimals: "each.column", columns: "each" };
for (const [k, at] of Object.entries(COLUMN_AT)) {
  if (!Object.hasOwn(FIELD_DOCS, k)) throw new Error(`rubric-cells: columnAt names undocumented field ${k}`);
  /** @type {any} */ (FIELD_DOCS)[k].columnAt = at;
}
/** The fields of a check that name a column, and where (see COLUMN_AT). */
export const COLUMN_FIELDS = Object.freeze({ ...COLUMN_AT });
// the where comparison list, from the constants the validator uses (not a second list); `cmpKinds` says which take value / lo+hi / nothing
/** @type {any} */ (FIELD_DOCS).where.cmps = [...CMP_ALL];
/** @type {any} */ (FIELD_DOCS).where.cmpKinds = { number: [...CMP_NUM], date: [...CMP_DATE], text: ["equals"], none: ["empty", "notEmpty"] };
// the node list of the formula tree (RULED #93); on ops formula / formulaAll `where` is ONE node, and `columnAt` covers its `col` / `column` keys
/** @type {any} */ (FIELD_DOCS).where.formula = 'ops formula / formulaAll: `where` is ONE boolean node instead of the condition list. leaves { col } | { num } | { percent } | { date: "YYYY-MM-DD" } | { agg, column? } (whole table or range). math { op: "plus"|"minus"|"times"|"divide", args: [a, b] } | { op: "percentOf", pct: { percent }, of } | { op: "daysBetween", from, to }. compare { op: "gt"|"gte"|"lt"|"lte"|"eq", left, right } (both numbers or both dates). text { op: "equals", col, text } | { op: "containsPhrase", col, phrase } | { op: "isEmpty", col }. logic { op: "and"|"or", args: [2-16] } | { op: "not", arg }. A column is a date column when dateFormats names it. { percent } only as pct, or compared with a percentColumns column. At most 64 nodes, depth 8. A blank or unreadable cell or a divide by zero is UNKNOWN. containsPhrase matches in Unicode NFC. A check estimated, before any math, above 5,000,000 units of work (from rows, tree size and cell lengths) is red formula-too-large.';
// One worked example per op: the signed check and (cells) the matching step `output` ({ answer: <claim> }), against EXAMPLE_TABLES. Every one runs green
// (test/rubric-cells-gate.test.js), so the vocabulary cannot drift from the code. Key typing to copy: `rows` are integers,
// `value` is a JS number (never "17"), `days` / `bands` are objects with digit-string row keys and number / string values.
const ISO_DUE = [{ column: "Due", format: "YYYY-MM-DD" }];
const BANDS_EX = [{ name: "Current", lte: 0 }, { name: "1-30", gte: 1, lte: 30 }, { name: "31+", gt: 30 }];
const TAX_ROW = { fn: "add", a: "Amount", b: "Tax", result: "Total" };
/** @type {Record<string, Record<string, {check: object, claim?: object}>>} */
const EXAMPLES = {
  cells: {
    count: { check: { column: "Amount" }, claim: { value: 3 } },
    countEmpty: { check: { column: "Tax" }, claim: { value: 1 } },
    countIf: { check: { where: [{ column: "Amount", cmp: "gt", value: 100 }] }, claim: { value: 2 } },
    sum: { check: { column: "Amount" }, claim: { value: 950 } },
    sumIf: { check: { column: "Amount", where: [{ column: "Amount", cmp: "gt", value: 100 }] }, claim: { value: 900 } },
    average: { check: { column: "Amount" }, claim: { value: 316.67 } },
    averageIf: { check: { column: "Amount", where: [{ column: "Amount", cmp: "gt", value: 100 }] }, claim: { value: 450 } },
    median: { check: { column: "Amount" }, claim: { value: 300 } },
    min: { check: { column: "Amount" }, claim: { value: 50 } },
    max: { check: { column: "Amount" }, claim: { value: 600 } },
    found: { check: { column: "Id", needle: "a2" }, claim: { value: true } },
    lookup: { check: { column: "Amount", keyColumn: "Id", keyValue: "a1", valueKind: "number" }, claim: { value: 600 } },
    rows: { check: { where: [{ column: "Amount", cmp: "gt", value: 100 }] }, claim: { rows: [2, 3] } },
    topN: { check: { column: "Amount", n: 1 }, claim: { rows: [2] } },
    uniqueCount: { check: { column: "Cat" }, claim: { value: 2 } },
    duplicates: { check: { column: "Cat" }, claim: { values: ["food"] } },
    groupTotals: { check: { column: "Amount", groupColumn: "Cat" }, claim: { totals: [{ group: "food", total: 650 }, { group: "rent", total: 300 }] } },
    percentOfTotal: { check: { column: "Amount", where: [{ column: "Amount", cmp: "gt", value: 100 }] }, claim: { value: 94.74 } },
    band: { check: { column: "Due", asOf: "2026-10-31", dateFormats: ISO_DUE, bands: BANDS_EX }, claim: { bands: { 2: "1-30", 3: "1-30", 4: "Current" } } },
    daysBetween: { check: { from: { column: "Due", row: 2 }, to: { column: "Due", row: 3 }, dateFormats: ISO_DUE }, claim: { value: 19 } },
    daysSince: { check: { column: "Due", asOf: "2026-10-31", dateFormats: ISO_DUE }, claim: { days: { 2: 30, 3: 11, 4: 0 } } },
    earliest: { check: { column: "Due", dateFormats: ISO_DUE }, claim: { value: "2026-10-01" } },
    latest: { check: { column: "Due", dateFormats: ISO_DUE }, claim: { value: "2026-10-31" } },
    rowCount: { check: {}, claim: { value: 3 } },
    formula: { check: { where: { op: "gte", left: { col: "Tax" }, right: { op: "percentOf", pct: { percent: 10 }, of: { col: "Amount" } } } }, claim: { rows: [2, 4] } },
  },
  table: {
    allNumbers: { check: { column: "Amount" } },
    allDates: { check: { column: "Due", dateFormats: ISO_DUE } },
    noEmpty: { check: { column: "Id" } },
    noDuplicates: { check: { column: "Id" } },
    rowCount: { check: { n: 3 } },
    rowMath: { check: { ...TAX_ROW, allowEmpty: true } },
    noEmptyRows: { check: {} },
    formulaAll: { check: { where: { op: "gte", left: { col: "Total" }, right: { col: "Amount" } } } },
  },
  diff: {
    onlyColumnsChanged: { check: { columns: ["Tax", "Total"] } },
    untouchedIdentical: { check: { exceptKeys: ["a2"] } },
    rowsAdded: { check: { n: 0 } },
    rowsDeleted: { check: { n: 0 } },
    newColumnRule: { check: { ...TAX_ROW } },
  },
};
const EX_HEADER = ["Id", "Amount", "Tax", "Due", "Cat", "Total"];
/** The tiny tables every example runs against: `t` (signed as the table / the diff's before) and `a` (a diff's after, unsigned). */
export const EXAMPLE_TABLES = {
  t: { header: EX_HEADER, rows: [
    { rowNumber: 2, cells: ["a1", "600", "60", "2026-10-01", "food", "660"] },
    { rowNumber: 3, cells: ["a2", "300", "", "2026-10-20", "rent", "300"] },
    { rowNumber: 4, cells: ["a3", "50", "5", "2026-10-31", "food", "55"] },
  ] },
  e: { header: ["Id", "Amount"], rows: [
    { rowNumber: 2, cells: ["a1", "1.250,50"] },
    { rowNumber: 3, cells: ["a2", "99,90"] },
    { rowNumber: 4, cells: ["a3", "12,5"] },
  ] },
  a: { header: EX_HEADER, rows: [
    { rowNumber: 2, cells: ["a1", "600", "60", "2026-10-01", "food", "660"] },
    { rowNumber: 3, cells: ["a2", "300", "30", "2026-10-20", "rent", "330"] },
    { rowNumber: 4, cells: ["a3", "50", "5", "2026-10-31", "food", "55"] },
  ] },
};
/** RULED #89: the worked `decimals` example (its own table `e`, a "," style column), run green by test/rubric-cells-decimals.test.js. */
export const DECIMALS_EXAMPLE = Object.freeze({
  check: { id: "ex-decimals", rule: "cells", table: "e", claim: "answer", op: "sum", column: "Amount", decimals: [{ column: "Amount", decimal: "," }] },
  output: { answer: { value: 1362.9 } },
});
function example(rule, op) {
  const e = EXAMPLES[rule][op];
  const base = rule === "cells" ? { table: "t", claim: "answer" } : rule === "table" ? { table: "t" } : { before: "t", after: "a", keyColumn: "Id" };
  // `output` is the FULL step output a cells check reads: the claim sits under the signed `claim` field name ("answer")
  return { check: { id: `ex-${op}`, rule, ...base, op, ...e.check }, ...(e.claim ? { output: { answer: e.claim } } : {}) };
}

export const VOCAB_OPS = Object.fromEntries(
  Object.entries(OPS).map(([rule, ops]) => [
    rule,
    Object.fromEntries(Object.entries(ops).map(([op, d]) => [op, { summary: d.summary, requires: d.req, allows: d.opt, ...(d.claim ? { claim: d.claim } : {}), example: example(rule, op) }])),
  ]),
);
/** The field names a rule accepts (for the unknown-field refusal and the rule table). */
export function ruleFieldNames(rule) {
  const s = new Set(COMMON[rule]);
  for (const d of Object.values(OPS[rule])) for (const k of [...d.req, ...d.opt]) s.add(k);
  return [...s];
}
export const CELLS_RULES = Object.freeze(Object.keys(OPS));

// --- validating the SIGNED check (createRubric refuses; at runtime an Invalid = stopped check-invalid) ---

function onlyKeys(o, allowed, path) {
  for (const k of Object.keys(o)) if (!allowed.includes(k)) throw new Invalid(path ? `${path}.${k}` : k, "is not a recognised field");
}
function nameStr(v, path, max = MAX_SIGNED) {
  if (typeof v !== "string" || v.trim() === "") throw new Invalid(path, "must be a non-blank string");
  if (v.length > max) throw new Invalid(path, `must be at most ${max} characters`);
}
function finite(v, path) {
  if (typeof v !== "number" || !Number.isFinite(v)) throw new Invalid(path, "must be a finite number");
}
function isoDate(v, path) {
  if (typeof v !== "string" || readIso(v) === null) throw new Invalid(path, 'must be one real date string "YYYY-MM-DD"');
}
function cellAddr(v, path) {
  if (!isNonArrayObject(v)) throw new Invalid(path, "must be { column, row }");
  onlyKeys(v, ["column", "row"], path);
  nameStr(v.column, `${path}.column`);
  if (!isInt(v.row) || v.row < 2) throw new Invalid(`${path}.row`, "must be an integer >= 2");
}
function stringList(v, path, minItems) {
  if (!Array.isArray(v) || v.length < minItems || v.length > MAX_KEYS) throw new Invalid(path, `must be a list of ${minItems}-${MAX_KEYS} strings`);
  v.forEach((s, i) => nameStr(s, `${path}[${i}]`));
  if (new Set(v).size !== v.length) throw new Invalid(path, "must not contain duplicates");
}
/** The number columns a `where` reads as dates (cmp before/after/dateBetween/dateOn). */
function condDateColumns(where) {
  return Array.isArray(where) ? where.filter((c) => CMP_DATE.includes(c.cmp)).map((c) => c.column) : [];
}
function checkConds(v, path) {
  if (!Array.isArray(v) || v.length < 1 || v.length > MAX_CONDS) throw new Invalid(path, `must be a list of 1-${MAX_CONDS} conditions`);
  v.forEach((c, i) => {
    const p = `${path}[${i}]`;
    if (!isNonArrayObject(c)) throw new Invalid(p, "must be an object");
    if (!CMP_ALL.includes(c.cmp)) throw new Invalid(`${p}.cmp`, `must be one of ${CMP_ALL.map((x) => JSON.stringify(x)).join(", ")}`);
    nameStr(c.column, `${p}.column`);
    const between = c.cmp === "between" || c.cmp === "dateBetween";
    const valued = !between && c.cmp !== "empty" && c.cmp !== "notEmpty";
    onlyKeys(c, ["column", "cmp", ...(between ? ["lo", "hi"] : valued ? ["value"] : [])], p);
    const chk = CMP_NUM.includes(c.cmp) ? finite : CMP_DATE.includes(c.cmp) ? isoDate : (x, q) => nameStr(x, q);
    if (between) {
      chk(c.lo, `${p}.lo`);
      chk(c.hi, `${p}.hi`);
      const [lo, hi] = c.cmp === "between" ? [c.lo, c.hi] : [readIso(c.lo), readIso(c.hi)];
      if (lo > hi) throw new Invalid(`${p}.lo`, "must be <= hi");
    } else if (valued) chk(c.value, `${p}.value`);
  });
}
function checkDecimals(v, path) {
  if (!Array.isArray(v) || v.length < 1 || v.length > MAX_DECIMALS) throw new Invalid(path, `must be a list of 1-${MAX_DECIMALS} { column, decimal }`);
  v.forEach((e, i) => {
    const p = `${path}[${i}]`;
    if (!isNonArrayObject(e)) throw new Invalid(p, "must be { column, decimal }");
    onlyKeys(e, ["column", "decimal"], p);
    nameStr(e.column, `${p}.column`);
    if (!DECIMAL_STYLES.includes(e.decimal)) throw new Invalid(`${p}.decimal`, `must be one of ${DECIMAL_STYLES.map((f) => JSON.stringify(f)).join(", ")}`);
  });
  if (new Set(v.map((e) => e.column)).size !== v.length) throw new Invalid(path, "must hold one entry per column");
}
function checkPercentColumns(v, path) {
  if (!Array.isArray(v) || v.length < 1 || v.length > MAX_DECIMALS) throw new Invalid(path, `must be a list of 1-${MAX_DECIMALS} { column, as }`);
  v.forEach((e, i) => {
    const p = `${path}[${i}]`;
    if (!isNonArrayObject(e)) throw new Invalid(p, "must be { column, as }");
    onlyKeys(e, ["column", "as"], p);
    nameStr(e.column, `${p}.column`);
    if (!PERCENT_AS.includes(e.as)) throw new Invalid(`${p}.as`, `must be one of ${PERCENT_AS.map((f) => JSON.stringify(f)).join(", ")}`);
  });
  if (new Set(v.map((e) => e.column)).size !== v.length) throw new Invalid(path, "must hold one entry per column");
}
/** The columns a formula check reads (type-checking its tree and aggregate as it goes: throws Invalid with the node's path). */
function formulaUse(c) {
  const names = (list) => new Set(Array.isArray(list) ? list.map((e) => e.column) : []);
  return checkFormula(c.where, c.aggregate, names(c.dateFormats), names(c.percentColumns), (path, msg) => {
    throw new Invalid(path, msg);
  });
}
/** The signed decimal style of a column ("." when the check signs none). Reads a validated check. */
const decOf = (c, column) => (Array.isArray(c.decimals) ? c.decimals.find((e) => e.column === column)?.decimal : undefined);
/** The columns a check reads as NUMBERS (RULED #89, cells-prd §12.3): the one place that says where a `decimals` entry applies. */
function numberColumns(rule, c) {
  const used = new Set();
  if (Array.isArray(c.where)) for (const w of c.where) if (CMP_NUM.includes(w.cmp)) used.add(w.column);
  for (const col of OPS[rule][c.op].num?.(c) ?? []) used.add(col);
  return used;
}
function checkBands(v, path) {
  if (!Array.isArray(v) || v.length < 1 || v.length > MAX_BANDS) throw new Invalid(path, `must be a list of 1-${MAX_BANDS} bands`);
  const iv = v.map((b, i) => {
    const p = `${path}[${i}]`;
    if (!isNonArrayObject(b)) throw new Invalid(p, "must be an object");
    onlyKeys(b, ["name", "gt", "gte", "lt", "lte"], p);
    nameStr(b.name, `${p}.name`, MAX_NAME);
    for (const k of ["gt", "gte", "lt", "lte"]) if (b[k] !== undefined) finite(b[k], `${p}.${k}`);
    if (b.gt !== undefined && b.gte !== undefined) throw new Invalid(p, "takes at most one lower bound (gt or gte)");
    if (b.lt !== undefined && b.lte !== undefined) throw new Invalid(p, "takes at most one upper bound (lt or lte)");
    const lo = b.gt !== undefined ? { v: b.gt, inc: false } : b.gte !== undefined ? { v: b.gte, inc: true } : { v: -Infinity, inc: false };
    const hi = b.lt !== undefined ? { v: b.lt, inc: false } : b.lte !== undefined ? { v: b.lte, inc: true } : { v: Infinity, inc: false };
    if (lo.v > hi.v || (lo.v === hi.v && !(lo.inc && hi.inc))) throw new Invalid(p, "is an empty band");
    return { lo, hi };
  });
  if (new Set(v.map((b) => b.name)).size !== v.length) throw new Invalid(path, "band names must be unique");
  const overlap = (a, b) => {
    const lo = a.lo.v > b.lo.v || (a.lo.v === b.lo.v && !a.lo.inc) ? a.lo : b.lo; // the tighter lower bound
    const hi = a.hi.v < b.hi.v || (a.hi.v === b.hi.v && !a.hi.inc) ? a.hi : b.hi;
    return lo.v < hi.v || (lo.v === hi.v && lo.inc && hi.inc);
  };
  for (let i = 0; i < iv.length; i++) for (let j = i + 1; j < iv.length; j++) if (overlap(iv[i], iv[j])) throw new Invalid(path, `bands ${i} and ${j} overlap`);
}
function checkOperand(v, path, allowConst) {
  if (allowConst && isNonArrayObject(v)) {
    onlyKeys(v, ["const"], path);
    return finite(v.const, `${path}.const`);
  }
  nameStr(v, path);
}
function checkDateFormats(v, path) {
  if (!Array.isArray(v) || v.length < 1 || v.length > MAX_DATE_FORMATS) throw new Invalid(path, `must be a list of 1-${MAX_DATE_FORMATS} { column, format }`);
  v.forEach((e, i) => {
    const p = `${path}[${i}]`;
    if (!isNonArrayObject(e)) throw new Invalid(p, "must be { column, format }");
    onlyKeys(e, ["column", "format"], p);
    nameStr(e.column, `${p}.column`);
    if (!DATE_FORMATS.includes(e.format)) throw new Invalid(`${p}.format`, `must be one of ${DATE_FORMATS.map((f) => JSON.stringify(f)).join(", ")}`);
  });
  if (new Set(v.map((e) => e.column)).size !== v.length) throw new Invalid(path, "must hold one entry per column");
}

/**
 * Validate a signed cells/table/diff check. Throws Invalid(path, msg). Pure; reads only own data of a plain object.
 * @param {"cells"|"table"|"diff"} rule @param {any} c
 */
export function validateSigned(rule, c) {
  if (!isNonArrayObject(c)) throw new Invalid("", "must be an object");
  const ops = OPS[rule];
  if (typeof c.op !== "string" || !Object.hasOwn(ops, c.op)) throw new Invalid("op", `must be one of ${Object.keys(ops).map((o) => JSON.stringify(o)).join(", ")}`);
  const def = ops[c.op];
  const op = c.op;
  onlyKeys(c, ["id", "rule", "text", ...COMMON[rule], ...def.req, ...def.opt], "");
  for (const k of COMMON[rule]) if (k !== "op" && c[k] === undefined) throw new Invalid(k, `is required for ${rule}`);
  for (const k of def.req) if (c[k] === undefined) throw new Invalid(k, `is required for ${rule} op ${op}`);
  for (const k of ["table", "claim", "before", "after"]) if (COMMON[rule].includes(k)) nameStr(c[k], k, MAX_NAME);
  if (rule === "diff") {
    nameStr(c.keyColumn, "keyColumn");
    if (c.before === c.after) throw new Invalid("after", "must name a different table than before");
  }
  for (const k of ["column", "groupColumn", "result", "needle", "keyValue"]) if (c[k] !== undefined) nameStr(c[k], k);
  if (rule !== "diff" && c.keyColumn !== undefined) nameStr(c.keyColumn, "keyColumn");
  if (c.range !== undefined) {
    if (!isNonArrayObject(c.range)) throw new Invalid("range", "must be { from, to }");
    onlyKeys(c.range, ["from", "to"], "range");
    if (!isInt(c.range.from) || c.range.from < 2) throw new Invalid("range.from", "must be an integer >= 2");
    if (!isInt(c.range.to) || c.range.to < c.range.from) throw new Invalid("range.to", "must be an integer >= from");
  }
  const formula = op === "formula" || op === "formulaAll"; // their `where` is a tree, checked below
  if (c.where !== undefined && !formula) checkConds(c.where, "where");
  if (c.tolerance !== undefined) {
    if (!def.float) throw new Invalid("tolerance", `is refused on op ${op}: counts, row sets, days and uniqueCount are exact`);
    if (typeof c.tolerance !== "number" || !Number.isFinite(c.tolerance) || c.tolerance < 0) throw new Invalid("tolerance", "must be a finite number >= 0");
  }
  if (c.tolerance !== undefined && op === "lookup" && c.valueKind !== "number") throw new Invalid("tolerance", "applies only to lookup with valueKind number");
  if (c.allowEmpty !== undefined && typeof c.allowEmpty !== "boolean") throw new Invalid("allowEmpty", "must be a boolean");
  if (c.valueKind !== undefined) {
    const allowed = op === "lookup" ? ["text", "number", "date"] : ["text", "number"];
    if (!allowed.includes(c.valueKind)) throw new Invalid("valueKind", `must be one of ${allowed.map((x) => JSON.stringify(x)).join(", ")} for op ${op}`);
  }
  if (c.n !== undefined) {
    const min = op === "topN" ? 1 : 0;
    if (!isInt(c.n) || c.n < min) throw new Invalid("n", `must be an integer >= ${min}`);
  }
  /** @type {[string, string[]][]} */
  const enums = [["order", ["desc", "asc"]], ["ties", ["any", "all"]], ["fn", FNS]];
  for (const [k, vals] of enums) {
    if (c[k] !== undefined && !vals.includes(c[k])) throw new Invalid(k, `must be one of ${vals.map((x) => JSON.stringify(x)).join(", ")}`);
  }
  if (c.asOf !== undefined) isoDate(c.asOf, "asOf");
  if (c.bands !== undefined) checkBands(c.bands, "bands");
  if (c.a !== undefined) checkOperand(c.a, "a", false);
  if (c.b !== undefined) checkOperand(c.b, "b", true);
  for (const k of ["from", "to", "cell"]) if (c[k] !== undefined) cellAddr(c[k], k);
  if (c.dateFormats !== undefined) checkDateFormats(c.dateFormats, "dateFormats");
  if (c.decimals !== undefined) checkDecimals(c.decimals, "decimals");
  if (c.percentColumns !== undefined) checkPercentColumns(c.percentColumns, "percentColumns");
  if (c.lang !== undefined && !MONTH_LANGS.includes(c.lang)) throw new Invalid("lang", `must be one of ${MONTH_LANGS.map((x) => JSON.stringify(x)).join(", ")}`);
  if (c.columns !== undefined) stringList(c.columns, "columns", 0);
  if (c.exceptKeys !== undefined) stringList(c.exceptKeys, "exceptKeys", 0);
  if (c.text !== undefined && typeof c.text !== "string") throw new Invalid("text", "must be a string (the signer's explanation)");

  // op-specific conditions
  if (op === "found" && c.valueKind === "number" && readCellNumberAs(c.needle, decOf(c, c.column)) === null) throw new Invalid("needle", "must read as a number when valueKind is number");
  if (op === "rows" && c.valueKind !== undefined && c.keyColumn === undefined) throw new Invalid("valueKind", "applies to the keys form: sign a keyColumn");
  if (op === "daysSince") {
    if ((c.cell === undefined) === (c.column === undefined)) throw new Invalid("cell", "daysSince needs exactly one of cell, column");
    if (c.cell !== undefined && (c.where !== undefined || c.range !== undefined || c.allowEmpty !== undefined)) throw new Invalid("cell", "a single-cell daysSince refuses where, range and allowEmpty");
  }
  if (op === "band" && c.asOf !== undefined && c.dateFormats === undefined) throw new Invalid("dateFormats", "is required with asOf (the column is then a date column)");
  if (op === "band" && c.asOf === undefined && c.dateFormats !== undefined && condDateColumns(c.where).length === 0) throw new Invalid("dateFormats", "applies only with asOf or a date condition");
  if (op === "rowMath" || op === "newColumnRule") {
    if (typeof c.a !== "string") throw new Invalid("a", "must be a column name");
  }
  // every date column the check reads needs exactly one dateFormats entry, and every entry must be used
  const used = new Set(condDateColumns(c.where));
  if (formula) {
    if (c.where === undefined && c.aggregate === undefined) throw new Invalid("where", "is required unless aggregate is signed");
    if (c.tolerance !== undefined && (c.aggregate === undefined || c.aggregate?.fn === "count")) throw new Invalid("tolerance", "applies only to the value claim of a sum, average, min or max aggregate (rows and counts are exact)");
    const use = formulaUse(c);
    if (c.unreadable !== undefined) {
      if (c.unreadable !== "skip") throw new Invalid("unreadable", 'must be "skip"');
      if (c.aggregate !== undefined) throw new Invalid("unreadable", "is refused with aggregate: a left-out row would change the value");
      if (use.agg) throw new Invalid("unreadable", "is refused with an { agg } leaf: it reads the whole column");
    }
    for (const col of use.date) used.add(col);
    for (const e of c.percentColumns ?? []) {
      if (!use.percent.has(e.column)) throw new Invalid("percentColumns", `has an entry for column ${JSON.stringify(clip(e.column, 60))}, which no { percent } node is compared with`);
      if ((c.dateFormats ?? []).some((d) => d.column === e.column)) throw new Invalid("percentColumns", `has an entry for column ${JSON.stringify(clip(e.column, 60))}, which is also a date column`);
    }
  }
  if (op === "earliest" || op === "latest" || op === "allDates") used.add(c.column);
  if (op === "lookup" && c.valueKind === "date") used.add(c.column);
  if (op === "band" && c.asOf !== undefined) used.add(c.column);
  if (op === "daysSince") used.add(c.cell !== undefined ? c.cell.column : c.column);
  if (op === "daysBetween") {
    used.add(c.from.column);
    used.add(c.to.column);
  }
  const have = new Set((c.dateFormats ?? []).map((e) => e.column));
  for (const col of used) if (!have.has(col)) throw new Invalid("dateFormats", `has no entry for date column ${JSON.stringify(col.length > 60 ? `${col.slice(0, 60)}...` : col)}`);
  for (const col of have) if (!used.has(col)) throw new Invalid("dateFormats", `has an entry for column ${JSON.stringify(col.length > 60 ? `${col.slice(0, 60)}...` : col)}, which the check does not read as a date`);
  // RULED #89: every decimals entry must name a column the check reads as a number, and a column is read one way (never also a date column)
  if (c.decimals !== undefined) {
    const nums = numberColumns(rule, c);
    for (const e of c.decimals) {
      const shown = JSON.stringify(e.column.length > 60 ? `${e.column.slice(0, 60)}...` : e.column);
      if (!nums.has(e.column)) throw new Invalid("decimals", `has an entry for column ${shown}, which the check does not read as a number`);
      if (have.has(e.column)) throw new Invalid("decimals", `has an entry for column ${shown}, which is also a date column`);
    }
  }
}

/**
 * The draft-time refusal of a signed cells/table/diff check: null when valid, else `{ path, message }` (path relative to the check).
 * @param {"cells"|"table"|"diff"} rule @param {any} c
 */
export function signedProblem(rule, c) {
  try {
    validateSigned(rule, c);
    return null;
  } catch (e) {
    if (e instanceof Invalid) return { path: e.path, message: e.message };
    return { path: "", message: "could not be read" };
  }
}

// --- tables ------------------------------------------------------------------

/**
 * One cell of the office form, read once: its text, and its kind when the kind has to be remembered (number, date and the
 * NO_ANSWER kinds; text, bool, error and empty are plain strings from here on). Null = not a valid cell.
 * @param {any} x @returns {{text: string, kind: string|undefined}|null}
 */
function typedCell(x) {
  if (!isNonArrayObject(x)) return null;
  const text = x.text;
  const kind = x.kind;
  if (typeof text !== "string" || !CELL_KINDS.includes(kind)) return null;
  const held = Object.hasOwn(NO_ANSWER, kind);
  if ((held || kind === "empty") && text !== "") return null;
  if (kind === "number" && (text.trim() === "" || !Number.isFinite(Number(text)))) return null;
  return { text, kind: held || kind === "number" || kind === "date" ? kind : undefined };
}

/**
 * Copy a caller table ONCE into a plain frozen-shape snapshot (a hostile getter, Proxy or later mutation cannot change what
 * the check reads). Structural trouble = Stop table-invalid; over the size caps = Big (red).
 * RULED #97: a cell is a string or `{ text, kind }`; `headerRow`, when given, puts the blank rows back and allows any header names.
 * Only a table holding a remembered kind carries more: `row.kinds` (sparse), `chars`, and `held` for a NO_ANSWER cell.
 * @returns {{header: string[], rows: {rowNumber:number, cells:string[], kinds?: string[]}[], byRow: Map<number, any>, chars?: number, held?: true}}
 */
export function snapshotTable(raw, name) {
  try {
    if (!isNonArrayObject(raw)) throw new Stop("table-invalid", `table ${clip(name)} is missing or not an object`);
    const header = raw.header;
    const rows = raw.rows;
    const headerRow = raw.headerRow;
    if (!Array.isArray(header) || !Array.isArray(rows)) throw new Stop("table-invalid", `table ${clip(name)} needs header and rows arrays`);
    if (headerRow !== undefined && (!isInt(headerRow) || headerRow < 1)) throw new Stop("table-invalid", `table ${clip(name)}: headerRow must be an integer >= 1`);
    const hl = header.length;
    const rl = rows.length;
    if (hl === 0) throw new Stop("table-invalid", `table ${clip(name)} has no header`);
    if (hl > TABLE_MAX_CELLS || hl * rl > TABLE_MAX_CELLS) throw new Big(hl * rl, TABLE_MAX_CELLS, "cells");
    let chars = 0;
    let remembered = false;
    let held = false;
    const h = new Array(hl);
    for (let i = 0; i < hl; i++) {
      let s = header[i];
      if (typeof s !== "string") {
        const c = typedCell(s);
        if (c === null) throw new Stop("table-invalid", `table ${clip(name)}: header ${i} is not a string`);
        s = c.text; // a header is a name: its kind changes nothing, and a merged or no-result header is an empty name
      }
      chars += s.length;
      h[i] = s;
    }
    if (headerRow === undefined && new Set(h).size !== hl) throw new Stop("table-invalid", `table ${clip(name)} has a duplicate header`);
    let out = new Array(rl);
    const byRow = new Map();
    let last = headerRow ?? 1;
    for (let r = 0; r < rl; r++) {
      const row = rows[r];
      if (!isNonArrayObject(row)) throw new Stop("table-invalid", `table ${clip(name)}: row ${r} is not an object`);
      const rn = row.rowNumber;
      const cs = row.cells;
      if (!isInt(rn) || rn < 2 || rn <= last) throw new Stop("table-invalid", `table ${clip(name)}: row ${r} rowNumber must be an integer >= 2, strictly increasing${headerRow === undefined ? "" : ", after headerRow"}`);
      if (!Array.isArray(cs) || cs.length !== hl) throw new Stop("table-invalid", `table ${clip(name)}: row ${rn} is ragged (needs ${hl} cells)`);
      const cells = new Array(hl);
      let kinds;
      for (let i = 0; i < hl; i++) {
        let s = cs[i];
        if (typeof s !== "string") {
          const c = typedCell(s);
          if (c === null) throw new Stop("table-invalid", `table ${clip(name)}: row ${rn} cell ${i} is not a string`);
          s = c.text;
          if (c.kind !== undefined) {
            (kinds ??= new Array(hl))[i] = c.kind;
            remembered = true;
            held ||= Object.hasOwn(NO_ANSWER, c.kind);
          }
        }
        chars += s.length;
        cells[i] = s;
      }
      if (chars > TABLE_MAX_CHARS) throw new Big(chars, TABLE_MAX_CHARS, "chars");
      last = rn;
      const e = kinds === undefined ? { rowNumber: rn, cells } : { rowNumber: rn, cells, kinds };
      out[r] = e;
      byRow.set(rn, e);
    }
    if (headerRow !== undefined && rl > 0 && last - headerRow > rl) {
      // put the blank rows back (so a sheet and its CSV count alike); the size is checked before anything is built
      const total = last - headerRow;
      if (total * hl > TABLE_MAX_CELLS) throw new Big(total * hl, TABLE_MAX_CELLS, "cells");
      const blank = new Array(hl).fill(""); // shared: nothing writes to a snapshot's cells
      const all = new Array(total);
      for (let j = 0; j < total; j++) {
        const rn = headerRow + 1 + j;
        let e = byRow.get(rn);
        if (e === undefined) byRow.set(rn, (e = { rowNumber: rn, cells: blank }));
        all[j] = e;
      }
      out = all;
    }
    return { header: h, rows: out, byRow, ...(remembered ? { chars } : {}), ...(held ? { held: /** @type {true} */ (true) } : {}) };
  } catch (e) {
    if (e instanceof Stop || e instanceof Big) throw e;
    throw new Stop("table-invalid", `table ${clip(name)} is unreadable`);
  }
}

const PLAIN_NUMBER = /^-?\d+(\.\d+)?$/;
/** A number cell's text in a column's style. Any other way of writing it (1e-7, 1e+21, " 5 ") means the number `Number` reads. */
function numberText(s, comma) {
  const t = PLAIN_NUMBER.test(s) ? s : plainDecimal(Number(s));
  return comma ? t.replace(".", ",") : t;
}
/** A date cell's text in a column's signed format: only a plain real YYYY-MM-DD day is rewritten (a time stays, and is unreadable). */
function dateText(s, format) {
  const m = RE_ISO.exec(s);
  if (m === null || format === undefined || realDay(+m[1], +m[2], +m[3]) === null) return s;
  const [, y, mo, d] = m;
  if (format === "DD/MM/YYYY") return `${d}/${mo}/${y}`;
  if (format === "MM/DD/YYYY") return `${mo}/${d}/${y}`;
  if (format === "D MMM YYYY") return `${+d} ${MONTHS[+mo - 1][0].toUpperCase()}${MONTHS[+mo - 1].slice(1)} ${y}`;
  return s;
}

/**
 * RULED #97, the ONE step from a snapshot to the strings a check reads, for its signed `dateFormats` and `decimals`: checks, grading,
 * `cellsAnswer`, `formulaRows` and `tableText` all call this. A table with nothing to rewrite (every plain string table) comes back
 * as the same object. `held` is what a NO_ANSWER cell becomes.
 * @param {any} t a snapshot @param {any[]|undefined} dateFormats @param {any[]|undefined} decimals @param {string} held
 */
function textTable(t, dateFormats, decimals, held) {
  if (t.chars === undefined) return t;
  const formats = new Map((dateFormats ?? []).map((e) => [e.column, e.format]));
  const commas = new Set((decimals ?? []).filter((e) => e.decimal === ",").map((e) => e.column));
  const format = t.header.map((h) => formats.get(h));
  const comma = t.header.map((h) => commas.has(h));
  let chars = t.chars;
  const byRow = new Map();
  const rows = t.rows.map((r) => {
    let e = r;
    if (r.kinds !== undefined) {
      const cells = r.cells.slice();
      r.kinds.forEach((kind, i) => {
        if (kind !== "number" && kind !== "date") cells[i] = held;
        else {
          cells[i] = kind === "number" ? numberText(r.cells[i], comma[i]) : dateText(r.cells[i], format[i]);
          chars += cells[i].length - r.cells[i].length;
        }
      });
      // the character cap holds for the text too: a number written out can be far longer than it was
      if (chars > TABLE_MAX_CHARS) throw new Big(chars, TABLE_MAX_CHARS, "chars");
      e = { rowNumber: r.rowNumber, cells };
    }
    byRow.set(e.rowNumber, e);
    return e;
  });
  return { header: t.header, rows, byRow };
}

/** The column-bearing fields of a signed check, in COLUMN_FIELDS order: [{ field: "where[1].column", column, row? }]. `c` is a snapshot. */
export function columnRefs(c) {
  /** @type {{field: string, column: string, row?: number}[]} */
  const out = [];
  for (const [k, at] of Object.entries(COLUMN_FIELDS)) {
    const v = c[k];
    if (v === undefined) continue;
    if (at === "self") {
      if (typeof v === "string") out.push({ field: k, column: v }); // `b` may be { const }: not a column
    } else if (at === "self.column") {
      if (isNonArrayObject(v) && typeof v.column === "string") out.push({ field: `${k}.column`, column: v.column, ...(isInt(v.row) ? { row: v.row } : {}) });
    } else if (k === "where" && isNonArrayObject(v)) { // a formula tree (RULED #93)
      walkFormula(v, (node, path) => {
        for (const f of ["col", "column"]) if (node !== null && typeof node[f] === "string") out.push({ field: `${path}.${f}`, column: node[f] });
      });
    } else if (at === "each.column" && Array.isArray(v)) {
      v.forEach((e, i) => {
        if (isNonArrayObject(e) && typeof e.column === "string") out.push({ field: `${k}[${i}].column`, column: e.column });
      });
    }
    // `columns` ("each", diff onlyColumnsChanged) names no header the engine reads: it is not checked
  }
  return out;
}

/**
 * RULED #97: the NO_ANSWER cells a check reads, per kind in NO_ANSWER order and in table order, or null when there are none. A check
 * reads its columns' cells in the rows in range; a `from` / `to` / `cell` address only its own cell; a diff every column of both
 * tables (its row ops only the key column), and each of a diff's cells names its table in `side`, the before table's first. Found
 * before any claim is read or anything is computed.
 * @param {string} rule @param {any} c a validated check @param {any[]} tables the snapshots it reads
 * @returns {{kind: string, bad: {row: number, column: string, side?: "before"|"after"}[]}[]|null}
 */
function heldCells(rule, c, tables) {
  if (!tables.some((t) => t.held)) return null;
  const found = new Map(Object.keys(NO_ANSWER).map((k) => [k, /** @type {{row: number, column: string, side?: "before"|"after"}[]} */ ([])]));
  const scan = (t, rows, cols, side) => {
    for (const r of rows) {
      if (r.kinds === undefined) continue;
      for (const i of cols) found.get(r.kinds[i])?.push({ row: r.rowNumber, column: t.header[i], ...(side === undefined ? {} : { side }) });
    }
  };
  const inOrder = (cols) => [...new Set(cols)].sort((a, b) => a - b);
  if (rule === "diff") {
    const keyOnly = c.op === "rowsAdded" || c.op === "rowsDeleted";
    tables.forEach((t, n) => scan(t, t.rows, keyOnly ? [colIdx(t, c.keyColumn)] : t.header.map((_, i) => i), n === 0 ? "before" : "after"));
  } else {
    const [t] = tables;
    const refs = columnRefs(c);
    const cells = refs.filter((r) => r.row !== undefined);
    if (cells.length === 0) scan(t, scoped(t, c), inOrder(refs.map((r) => colIdx(t, r.column))));
    else {
      const at = new Map(); // row -> column indexes
      for (const r of cells) (at.get(r.row) ?? at.set(r.row, []).get(r.row)).push(colIdx(t, r.column));
      if ([...at.keys()].some((row) => !t.byRow.has(row))) return null; // the evaluator stops: the row is not in the table
      for (const row of [...at.keys()].sort((a, b) => a - b)) scan(t, [t.byRow.get(row)], inOrder(at.get(row)));
    }
  }
  const out = [...found].filter(([, bad]) => bad.length).map(([k, bad]) => ({ kind: NO_ANSWER[k].gap, bad }));
  return out.length ? out : null;
}

/**
 * RULED #98: the cells of a column the check reads AS TEXT whose number or date is written another way than the text they are compared
 * with, so the compare would silently miss (`couldBe`, rubric-written.js). Rows in range; never for a diff. A signed literal and a
 * phrase name the stored number or date cells; a column compared with itself names the text cells. A signed `decimals` or
 * `dateFormats` entry for the column settles how a text is read. Of a diff, only `newColumnRule`'s `where`, on the after table.
 * Found after `heldCells`, before any claim is read or anything is computed. A table with no number or date cell costs nothing.
 * @param {string} rule @param {any} c a validated check @param {any} t the snapshot (kinds) @param {any} text its strings, as the evaluators see them
 * @returns {{kind: string, bad: {row: number, column: string, side?: "before"|"after"}[]}[]|null}
 */
function writtenCells(rule, c, t, text) {
  if ((rule === "diff" && c.op !== "newColumnRule") || t.chars === undefined) return null;
  const literals = []; // [column, signed text]
  const phrases = []; // [column, signed phrase]
  if (Array.isArray(c.where)) {
    for (const w of c.where) if (w.cmp === "equals") literals.push([w.column, w.value]);
  } else if (c.where !== undefined) {
    walkFormula(c.where, (node) => {
      if (node?.op === "equals") literals.push([node.col, node.text]);
      else if (node?.op === "containsPhrase") phrases.push([node.col, node.phrase]);
    });
  }
  if (c.op === "found" && c.valueKind !== "number") literals.push([c.column, c.needle]);
  if (c.op === "lookup") literals.push([c.keyColumn, c.keyValue]);
  // the column an op compares with itself, as text
  const own = c.op === "noDuplicates" || c.op === "duplicates" || (c.op === "uniqueCount" && c.valueKind !== "number") ? c.column
    : c.op === "groupTotals" ? c.groupColumn
    : c.op === "rows" && c.valueKind !== "number" ? c.keyColumn
    : undefined;

  const rows = scoped(t, c);
  const columns = new Map(); // column index -> { stored: its number and date cells, plain: its other non-blank cells }
  const read = (name) => {
    const i = colIdx(t, name);
    let col = columns.get(i);
    if (col === undefined) {
      col = { i, stored: [], plain: [] };
      for (const r of rows) {
        const kind = r.kinds?.[i];
        const s = text.byRow.get(r.rowNumber).cells[i];
        if (kind === "number" || kind === "date") col.stored.push({ row: r.rowNumber, ...storedCell(kind, r.cells[i], s) });
        else if (!isBlank(s)) col.plain.push({ row: r.rowNumber, s });
      }
      columns.set(i, col);
    }
    return col;
  };
  /** `writtenReadings` of a text compared with column `name`, under what the check signs for that column. */
  const readingsOf = (name, s) => {
    const format = (c.dateFormats ?? []).find((e) => e.column === name)?.format;
    const day = format === undefined ? null : readCellDate(s, format);
    return writtenReadings(s, (c.decimals ?? []).find((e) => e.column === name)?.decimal, day === null ? null : dayToIso(day));
  };
  const width = t.header.length;
  const found = new Set(); // row * width + column, so sorting gives table order
  const flag = (col, cell) => found.add(cell.row * width + col.i);

  for (const [name, literal] of literals) {
    const col = read(name);
    if (col.stored.length === 0) continue;
    // `found` asks only whether some cell is the needle: when one is, "true" is right whatever else the column holds
    if (c.op === "found" && (col.stored.some((x) => x.s === literal) || col.plain.some((x) => x.s === literal))) continue;
    const readings = readingsOf(name, literal);
    for (const cell of col.stored) if (couldBe(readings, cell)) flag(col, cell);
  }
  for (const [name, phrase] of phrases) {
    const col = read(name);
    if (col.stored.length === 0) continue;
    // containsPhrase matches folded (case, NFC, spaces), so "the same spelling" does too
    const readings = readingsOf(name, phrase);
    const folded = foldCarry(phrase);
    const plain = decOf(c, name) === "," ? /^(0|[1-9]\d*)(,\d+)?$/ : /^(0|[1-9]\d*)(\.\d+)?$/;
    const format = (c.dateFormats ?? []).find((e) => e.column === name)?.format ?? "YYYY-MM-DD";
    const other = (readings.numbers.length > 0 && !plain.test(phrase) && col.stored.some((x) => x.v !== undefined))
      || (readings.dates.length > 0 && readCellDate(phrase, format) === null && col.stored.some((x) => x.v === undefined));
    if (other || col.stored.some((cell) => couldBe(readings, cell) && (cell.folded ??= foldCarry(cell.s)) !== folded)) {
      for (const cell of col.stored) flag(col, cell);
    }
  }
  if (own !== undefined) {
    const col = read(own);
    if (col.stored.length > 0) {
      const has = writtenIndex(col.stored);
      for (const cell of col.plain) if (has(readingsOf(own, cell.s))) flag(col, cell);
    }
  }
  if (found.size === 0) return null;
  const side = rule === "diff" ? { side: /** @type {const} */ ("after") } : {};
  const bad = [...found].sort((a, b) => a - b).map((at) => ({ row: Math.floor(at / width), column: t.header[at % width], ...side }));
  return [{ kind: WRITTEN, bad }];
}

/**
 * The tables a validated check reads, as the evaluators see them (name -> table of strings), or the cells that give it no answer.
 * @param {string} rule @param {any} c @param {(name: string) => any} table returns a snapshot or throws Stop/Big
 */
function readTables(rule, c, table) {
  const names = rule === "diff" ? [c.before, c.after] : [c.table];
  const tables = names.map((n) => table(n));
  // a diff matches columns by name: a repeated name (allowed with headerRow) has no partner
  if (rule === "diff") tables.forEach((t, i) => { if (new Set(t.header).size !== t.header.length) throw new Stop("table-invalid", `table ${clip(names[i])} has a duplicate header`); });
  const held = heldCells(rule, c, tables);
  if (held !== null) return { held };
  const strings = tables.map((t) => textTable(t, c.dateFormats, c.decimals, NOT_BLANK));
  const n = rule === "diff" ? 1 : 0; // a diff's `where` (newColumnRule) reads the after table
  const written = writtenCells(rule, c, tables[n], strings[n]);
  if (written !== null) return { held: written };
  return { held: null, tables: new Map(strings.map((t, i) => [names[i], t])) };
}

/**
 * The body of `tableText` (rubric.js, RULED #97): `o` = { dateFormats?, decimals? }, already copied. Never throws.
 * @param {any} table @param {any} o
 * @returns {any}
 */
export function tableTextOf(table, o) {
  try {
    const badFormats = { ok: false, kind: "check-invalid" };
    if (o.dateFormats !== undefined) checkDateFormats(o.dateFormats, "dateFormats");
    if (o.decimals !== undefined) checkDecimals(o.decimals, "decimals");
    const dated = new Set((o.dateFormats ?? []).map((e) => e.column));
    if ((o.decimals ?? []).some((e) => dated.has(e.column))) return badFormats; // a column is read one way
    try {
      const t = snapshotTable(table, "table");
      for (const e of [...(o.dateFormats ?? []), ...(o.decimals ?? [])]) {
        try {
          colIdx(t, e.column);
        } catch {
          return badFormats;
        }
      }
      const text = textTable(t, o.dateFormats, o.decimals, "");
      const lists = Object.fromEntries(Object.values(NO_ANSWER).map((k) => [k.list, /** @type {any[]} */ ([])]));
      for (const r of t.rows) r.kinds?.forEach((kind, i) => { if (Object.hasOwn(NO_ANSWER, kind)) lists[NO_ANSWER[kind].list].push({ row: r.rowNumber, column: t.header[i], index: i }); });
      return { ok: true, header: t.header.slice(), rows: text.rows.map((r) => ({ rowNumber: r.rowNumber, cells: r.cells.slice() })), ...lists };
    } catch (e) {
      return e instanceof Big ? { ok: false, kind: e.kind, measured: e.measured, limit: e.limit } : { ok: false, kind: "table-invalid" };
    }
  } catch {
    return { ok: false, kind: "check-invalid" };
  }
}

function clip(s, n = CLIP) {
  const t = typeof s === "string" ? s : String(s);
  return t.length > n ? `${t.slice(0, n)}...` : t;
}
function colIdx(t, name) {
  const i = t.header.indexOf(name);
  if (i < 0) throw new Stop("check-invalid", `column ${JSON.stringify(clip(name))} is not in the table`);
  if (t.header.indexOf(name, i + 1) >= 0) throw new Stop("check-invalid", `column ${JSON.stringify(clip(name))} is in the table more than once`);
  return i;
}
const own = (o, k) => (o !== null && typeof o === "object" && Object.hasOwn(o, k) ? o[k] : undefined);

// --- run context -------------------------------------------------------------

function mkCtx() {
  return { gaps: /** @type {any[]} */ ([]), unreadable: new Set(), keep: UNREAD_KEEP, expected: null, matches: /** @type {{rows: number[], unknown: number[], skipped?: object[]}|null} */ (null) };
}
const UNREAD_KEEP = 100_000; // unreadable cells remembered per check (the gap shows 20; past this itemsTotal is a floor)
function unread(ctx, cell) {
  if (ctx.unreadable.size < ctx.keep) ctx.unreadable.add(cell);
}
function gap(ctx, kind, items, more = {}) {
  /** @type {any} */
  const g = { kind, ...more };
  if (items !== undefined) {
    g.items = (items.length > ITEMS ? items.slice(0, ITEMS) : items).map((x) => (typeof x === "string" ? x : String(x)));
    if (items.length > ITEMS) g.itemsTotal = items.length;
  }
  ctx.gaps.push(g);
}
function expect(ctx, key, v) {
  (ctx.expected ??= {})[key] = v;
}
function expectRows(ctx, key, rows) {
  expect(ctx, key, rows.slice(0, EXPECTED_ROWS));
  if (rows.length > EXPECTED_ROWS) expect(ctx, `${key}Total`, rows.length);
}

// --- conditions (AND only) -------------------------------------------------------

function fmtOf(plan, column) {
  const e = (plan.dateFormats ?? []).find((x) => x.column === column);
  if (!e) throw new Stop("check-invalid", `no dateFormats entry for column ${JSON.stringify(clip(column))}`);
  return e.format;
}
function compileConds(t, plan) {
  return (plan.where ?? []).map((c) => {
    const o = { i: colIdx(t, c.column), cmp: c.cmp, col: c.column, value: c.value, lo: c.lo, hi: c.hi, dec: decOf(plan, c.column) };
    if (CMP_DATE.includes(c.cmp)) {
      o.fmt = fmtOf(plan, c.column);
      if (c.cmp === "dateBetween") { o.lo = readIso(c.lo); o.hi = readIso(c.hi); } else o.value = readIso(c.value);
    }
    return o;
  });
}
function matchRow(row, conds, ctx) {
  for (const c of conds) {
    const s = row.cells[c.i];
    let ok;
    if (c.cmp === "empty") ok = isBlank(s);
    else if (c.cmp === "notEmpty") ok = !isBlank(s);
    else if (c.cmp === "equals") ok = s === c.value; // exact: no trim, no case folding, no wildcards
    else if (isBlank(s)) ok = false; // a blank never satisfies a number or date condition
    else if (CMP_NUM.includes(c.cmp)) {
      const n = readCellNumberAs(s, c.dec);
      if (n === null) { unread(ctx, `${row.rowNumber}:${c.col}`); ok = false; }
      else ok = c.cmp === "gt" ? n > c.value : c.cmp === "gte" ? n >= c.value : c.cmp === "lt" ? n < c.value : c.cmp === "lte" ? n <= c.value : c.cmp === "eq" ? n === c.value : n >= c.lo && n <= c.hi;
    } else {
      const d = readCellDate(s, c.fmt);
      if (d === null) { unread(ctx, `${row.rowNumber}:${c.col}`); ok = false; }
      else ok = c.cmp === "before" ? d < c.value : c.cmp === "after" ? d > c.value : c.cmp === "dateOn" ? d === c.value : d >= c.lo && d <= c.hi;
    }
    if (!ok) return false;
  }
  return true;
}
function scoped(t, plan) {
  const r = plan.range;
  return r === undefined ? t.rows : t.rows.filter((x) => x.rowNumber >= r.from && x.rowNumber <= r.to);
}
/** Non-blank numbers of column over rows; a non-blank non-number is recorded as unreadable (red). */
function numbers(rows, i, col, ctx, dec) {
  const out = [];
  for (const r of rows) {
    const s = r.cells[i];
    if (isBlank(s)) continue;
    const v = readCellNumberAs(s, dec);
    if (v === null) unread(ctx, `${r.rowNumber}:${col}`);
    else out.push({ row: r.rowNumber, v, s });
  }
  return out;
}

// --- tolerance -----------------------------------------------------------------

const tolOf = (plan, def) => (def.float ? (plan.tolerance ?? MONEY_TOL) : 0);
// A non-finite side never matches: an Infinity slack term would make ANY claim "close" (backstop; the callers also report `value-overflow`).
const close = (a, b, tol, float) => Number.isFinite(a) && Number.isFinite(b) && (float ? Math.abs(a - b) <= tol + FLOAT_SLACK * Math.max(1, Math.abs(a), Math.abs(b)) : a === b);

// --- claim reading: ANY throw while touching the claim is red (Law 1) ---------------

const BADV = Symbol("bad");
const prim = (v) => (typeof v === "number" || typeof v === "string" || typeof v === "boolean" ? v : BADV);
function copyList(v, k) {
  if (!Array.isArray(v)) throw new Bad("claim-malformed", k);
  const len = v.length;
  if (len > CLAIM_MAX) throw new Bad("claim-too-large", k);
  const out = new Array(len);
  for (let j = 0; j < len; j++) out[j] = prim(v[j]);
  return out;
}
function copyPairs(v, k) {
  if (!Array.isArray(v)) throw new Bad("claim-malformed", k);
  const len = v.length;
  if (len > CLAIM_MAX) throw new Bad("claim-too-large", k);
  const out = new Array(len);
  for (let j = 0; j < len; j++) {
    const e = v[j];
    out[j] = isNonArrayObject(e) ? { group: prim(own(e, "group")), total: prim(own(e, "total")) } : { group: BADV, total: BADV };
  }
  return out;
}
const ROW_KEY = /^[1-9][0-9]*$/;
function copyRowMap(v, k) {
  if (!isNonArrayObject(v)) throw new Bad("claim-malformed", k);
  const keys = Object.keys(v);
  if (keys.length > CLAIM_MAX) throw new Bad("claim-too-large", k);
  const out = new Map();
  for (const key of keys) {
    if (!ROW_KEY.test(key)) throw new Bad("claim-malformed", k);
    out.set(+key, prim(v[key]));
  }
  return out;
}
const CLAIM_KEYS = { value: "p", rows: "list", keys: "list", values: "list", totals: "pairs", days: "map", bands: "map" };

function readClaim(raw, keys, field) {
  if (raw.missing) throw new Bad("claim-missing", field);
  if (raw.unreadable) throw new Bad("claim-unreadable", field);
  try {
    const v = raw.value;
    if (!isNonArrayObject(v)) throw new Bad("claim-malformed", field);
    const out = Object.create(null);
    for (const k of keys) {
      const x = own(v, k);
      if (x === undefined) continue;
      const kind = CLAIM_KEYS[k];
      out[k] = kind === "p" ? prim(x) : kind === "list" ? copyList(x, k) : kind === "pairs" ? copyPairs(x, k) : copyRowMap(x, k);
    }
    return out;
  } catch (e) {
    throw e instanceof Bad ? e : new Bad("claim-unreadable", field);
  }
}
function need(claim, k) {
  if (claim[k] === undefined) throw new Bad("claim-missing", k);
  return claim[k];
}
// STRICT claim types (hamr 2026-10-22, strict for spreadsheets): a claimed number is a finite JS number, never a numeric string
// ({value: "17"} is red claim-malformed). Text claims are strings, date claims are strings in the column's format, row lists are
// integers, row-keyed map keys are digit strings (JSON object keys) and their values are numbers (days) or strings (bands).
function claimNumber(v) {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  throw new Bad("claim-malformed", "number");
}
function claimRowList(list, k) {
  for (const r of list) if (!isInt(r) || r < 2) throw new Bad("claim-malformed", k);
  return list;
}

// --- comparisons that fill gaps ----------------------------------------------------

function compareScalar(ctx, claimed, actual, tol, float) {
  // finite cells can still sum / multiply past the largest double: a computed value that is not a finite number is never compared
  if (!Number.isFinite(actual)) return gap(ctx, "value-overflow");
  expect(ctx, "value", actual);
  if (!close(claimed, actual, tol, float)) gap(ctx, "value-mismatch", undefined, { measured: claimed });
}
function compareRowSets(ctx, claimedRows, trueRows) {
  const seen = new Set();
  const dup = [];
  for (const r of claimedRows) {
    if (seen.has(r)) dup.push(r);
    seen.add(r);
  }
  const truth = new Set(trueRows);
  const missing = trueRows.filter((r) => !seen.has(r));
  const extra = [...seen].filter((r) => !truth.has(r));
  if (missing.length) gap(ctx, "rows-missing", missing);
  if (extra.length) gap(ctx, "rows-extra", extra);
  if (dup.length) gap(ctx, "rows-duplicated", dup);
}

// --- formula (RULED #93): the ONE evaluator of ops formula / formulaAll and of `formulaRows` -------------

/** count: rows (no column) or non-blank cells. sum/average/min/max: exact, blanks skipped, unreadable cells listed; `value` null = no values. */
function exactAggregate(fn, column, rows, idx, dec) {
  if (column === undefined) return { value: ratOfInt(rows.length), unreadable: [] };
  const i = idx.get(column);
  const full = rows.filter((r) => !isBlank(r.cells[i]));
  if (fn === "count") return { value: ratOfInt(full.length), unreadable: [] };
  const unreadable = [];
  let value = null;
  let n = 0;
  for (const r of full) {
    const d = readCellDecimal(r.cells[i], dec);
    if (d === null) { unreadable.push(`${r.rowNumber}:${column}`); continue; }
    const v = ratOfDec(d);
    n++;
    if (value === null) value = v;
    else if (fn === "min" || fn === "max") value = compareRat(v, value) === (fn === "min" ? -1 : 1) ? v : value;
    else value = addDecimalRat(value, v);
  }
  if (fn === "sum") value ??= ratOfInt(0);
  else if (fn === "average" && value !== null) value = averageRat(value, n);
  return { value, unreadable };
}

/** One name per distinct aggregate: nodes with the same `fn` and `column` are computed, and counted, once. */
const aggKey = (fn, column) => JSON.stringify([fn, column]);

/** UTF-16 units of combining marks in column `i` over `rows`. */
function markUnits(rows, i) {
  let units = 0;
  for (const r of rows) {
    for (const run of r.cells[i].match(/\p{M}+/gu) ?? []) units += run.length;
  }
  return units;
}

/**
 * The work of a formula check, estimated BEFORE any of its math from the tree and the cells' lengths, never a clock. Each row pays for
 * every node, more for long numbers (an unreduced result has at most the digits of its operands together). Each column read as a
 * number or a date, and each distinct aggregate, pays once over the rows; `containsPhrase` pays for its column's text.
 * @param {any} plan @param {any[]} scope the rows in range @param {Map<string, number>} idx column name -> index
 */
function formulaWork(plan, scope, idx) {
  const rows = scope.length;
  const dates = new Set((plan.dateFormats ?? []).map((e) => e.column));
  const columns = new Map(); // name -> { digits, chars }, measured once
  const measure = (name) => {
    let m = columns.get(name);
    if (m === undefined) {
      const i = /** @type {number} */ (idx.get(name));
      let longest = 0;
      let chars = 0;
      for (const r of scope) {
        const n = r.cells[i].length;
        chars += n;
        if (n > longest) longest = n;
      }
      columns.set(name, (m = { digits: Math.min(longest, FORMULA_MAX_DIGITS), chars }));
    }
    return m;
  };
  const reads = new Set(); // columns read as a number or a date
  const phraseColumns = new Set();
  const aggregates = new Map(); // key -> that aggregate's work
  const addAggregate = (key, fn, column) => {
    if (column === undefined) aggregates.set(key, rows);
    else if (fn === "count") aggregates.set(key, rows + measure(column).chars / FORMULA_CHARS_PER_READ);
    else aggregates.set(key, rows * FORMULA_READ_UNITS + measure(column).chars / FORMULA_CHARS_PER_ADD);
  };
  let perRow = 1;
  let phraseChars = 0;
  /** Adds the node to `perRow`; returns how many digits its value can have. */
  const walk = (node) => {
    let digits = 0;
    const op = node.op;
    if (op === "containsPhrase") {
      phraseColumns.add(node.col);
      phraseChars += measure(node.col).chars;
    } else if (op === "equals" || op === "isEmpty") {
      // the node alone
    } else if (op !== undefined) {
      for (const child of node.args ?? [node.arg, node.left, node.right, node.from, node.to, node.pct, node.of]) {
        if (child !== undefined) digits += walk(child);
      }
    } else if (node.col !== undefined) {
      reads.add(node.col);
      digits = dates.has(node.col) ? FORMULA_SHORT_DIGITS : measure(node.col).digits;
    } else if (node.agg !== undefined) {
      addAggregate(aggKey(node.agg, node.column), node.agg, node.column);
      digits = node.agg === "count" ? FORMULA_SHORT_DIGITS : measure(node.column).digits;
    } else if (node.date !== undefined) digits = FORMULA_SHORT_DIGITS;
    else digits = plainDecimal(node.num ?? node.percent).length;
    perRow += 1 + digits / FORMULA_DIGITS_PER_UNIT;
    return digits;
  };
  if (plan.where !== undefined) walk(plan.where);
  // the top-level aggregate runs over the matching rows, at most the rows in range
  if (plan.aggregate !== undefined) addAggregate("top", plan.aggregate.fn, plan.aggregate.column);

  let work = rows * perRow + phraseChars / FORMULA_CHARS_PER_PHRASE;
  for (const name of reads) work += rows * FORMULA_READ_UNITS + measure(name).chars / FORMULA_CHARS_PER_READ;
  for (const w of aggregates.values()) work += w;
  for (const name of phraseColumns) work += markUnits(scope, /** @type {number} */ (idx.get(name))) / FORMULA_MARKS_PER_UNIT;
  return Math.ceil(work);
}

/** The column of a "row:column" cell: split at the FIRST colon, since a header name may hold one. */
const columnOf = (cell) => cell.slice(cell.indexOf(":") + 1);

/** A "row:column" cell as the { row, column, kind } item `formulaRows` (`bad`, `skipped`) and `full.matches` (`skipped`) hand out. */
const unreadableItem = (cell) => ({ row: +cell.slice(0, cell.indexOf(":")), column: columnOf(cell), kind: /** @type {const} */ ("unreadable") });

/** "row:column" cells by row, then by column as in the table (`idx`: column name -> index). */
function inTableOrder(cells, idx) {
  return [...cells].sort((x, y) => {
    const a = unreadableItem(x);
    const b = unreadableItem(y);
    return a.row - b.row || /** @type {number} */ (idx.get(a.column)) - /** @type {number} */ (idx.get(b.column));
  });
}

/** RULED #95: a cell that cannot be a number or a date in another format (no digit at all), or a spreadsheet's divide error. */
const skippableCell = (s) => !/\p{N}/u.test(s) || s.trim() === "#DIV/0!";

/**
 * Run a validated formula check over a table snapshot. `rows` = the rows where the tree is TRUE (every row in range without `where`),
 * `unknown` = where it is unknown, `failed` = the rows `formulaAll` reports, `agg` = the top-level aggregate over `rows`.
 * `badCells` ("row:column") and `divRows` = what is BAD and DECIDES: the unreadable cells and the rows dividing by zero behind an
 * unknown row (a bad value in a branch another side decides is not listed), plus unreadable cells of the top-level aggregate. Any of
 * them makes the check red, as an unreadable cell in a `where` condition does. Blank cells are never listed. Over the work limit it
 * throws `Big` before any math.
 * With `unreadable: "skip"` (RULED #95) `skipped` holds the cells of the rows left out instead of listed in `badCells`: every deciding
 * cause is a skippable cell (no divide by zero) in a column where some row in range reads. Not signed = `skipped` undefined.
 */
function runFormula(t, plan) {
  const idx = new Map();
  for (const name of formulaUse(plan).all) idx.set(name, colIdx(t, name)); // an unknown column is stopped, whether or not a row reads it
  const scope = scoped(t, plan);
  const work = formulaWork(plan, scope, idx);
  if (work > FORMULA_MAX_WORK) throw new Big(work, FORMULA_MAX_WORK, "work", "formula-too-large");
  const leaves = new Map(); // { agg } node -> its value
  const aggregates = new Map(); // aggKey -> the same value, computed once however many nodes name it
  // one read per row and column, however many nodes name it (rows are evaluated one at a time)
  const perCell = (read) => {
    const last = new Map(); // column -> { row, v }
    return (col, row) => {
      let hit = last.get(col);
      if (hit === undefined) last.set(col, (hit = { row: null, v: undefined }));
      if (hit.row !== row) {
        hit.v = read(row.cells[idx.get(col)], col);
        hit.row = row;
      }
      return hit.v;
    };
  };
  const reads = new Set(); // columns with a cell in range that reads as its number or date (the tree never short-circuits)
  const numberAt = perCell((s, col) => {
    if (isBlank(s)) return BLANK;
    const d = readCellDecimal(s, decOf(plan, col));
    if (d === null) return BAD;
    reads.add(col);
    return ratOfDec(d);
  });
  const dateAt = perCell((s, col) => {
    if (isBlank(s)) return BLANK;
    const d = readCellDate(s, fmtOf(plan, col));
    if (d === null) return BAD;
    reads.add(col);
    return ratOfInt(d);
  });
  const skip = plan.unreadable === "skip";
  const skippable = perCell(skippableCell);
  const held = []; // RULED #95: per row, the cells that may be left out; decided after the loop, when `reads` is complete
  const env = {
    bad: /** @type {any[]} */ ([]), // this row's BAD sources: "row:column", a row number (divide by zero), or an { agg } leaf's cell list
    dates: new Set((plan.dateFormats ?? []).map((e) => e.column)),
    percentAs: new Map((plan.percentColumns ?? []).map((e) => [e.column, e.as])),
    text: (col, row) => row.cells[idx.get(col)],
    blank: perCell((s) => isBlank(s)),
    folded: perCell((s) => foldCarry(s)),
    number(col, row) {
      const v = numberAt(col, row);
      if (v === BAD) this.bad.push(`${row.rowNumber}:${col}`);
      return v;
    },
    date(col, row) {
      const v = dateAt(col, row);
      if (v === BAD) this.bad.push(`${row.rowNumber}:${col}`);
      return v;
    },
    day: (iso) => ratOfInt(/** @type {number} */ (readIso(iso))),
    agg(node) {
      let v = leaves.get(node);
      if (v === undefined) {
        const key = aggKey(node.agg, node.column);
        v = aggregates.get(key);
        if (v === undefined) {
          const a = exactAggregate(node.agg, node.column, scope, idx, decOf(plan, node.column));
          aggregates.set(key, (v = a.unreadable.length ? { mask: BAD, cells: a.unreadable } : { mask: a.value ?? BLANK }));
        }
        leaves.set(node, v);
      }
      if (v.cells !== undefined) this.bad.push(v.cells); // the list itself, expanded once at the end (never per row)
      return v.mask;
    },
  };
  const rows = [];
  const unknown = [];
  const failed = [];
  const matched = [];
  const badCells = new Set();
  const badLists = new Set();
  const divRows = new Set();
  for (const r of scope) {
    env.bad.length = 0;
    const got = plan.where === undefined ? true : evalFormula(plan.where, r, env);
    if (got === true) {
      rows.push(r.rowNumber);
      matched.push(r);
      continue;
    }
    if (got !== false) {
      unknown.push(r.rowNumber);
      if (got & BAD) {
        if (skip && env.bad.every((e) => typeof e === "string" && skippable(columnOf(e), r))) held.push(env.bad.slice());
        else for (const e of env.bad) (typeof e === "number" ? divRows : typeof e === "string" ? badCells : badLists).add(e);
      }
    }
    // allowEmpty excuses a row only when nothing but blanks made it unknown (an unreadable cell or a divide by zero never)
    if (!(got === BLANK && plan.allowEmpty === true)) failed.push(r.rowNumber);
  }
  const a = plan.aggregate;
  const agg = a === undefined ? null : exactAggregate(a.fn, a.column, matched, idx, decOf(plan, a.column));
  if (agg !== null) badLists.add(agg.unreadable);
  for (const list of badLists) for (const cell of list) badCells.add(cell);
  const skipped = new Set();
  for (const cells of held) {
    const into = cells.every((cell) => reads.has(columnOf(cell))) ? skipped : badCells;
    for (const cell of cells) into.add(cell);
  }
  return { rows, unknown, failed, agg, badCells: inTableOrder(badCells, idx), divRows: [...divRows].sort((x, y) => x - y), skipped: skip ? inTableOrder(skipped, idx).map(unreadableItem) : undefined };
}

// --- the cells ops ---------------------------------------------------------------------
// One evaluator for grading and for `cellsAnswer` (RULED #96), in two steps per op:
// - prepare (`cellsOp`): everything that happens before the claim is read (column lookups, conditions, the formula run);
// - `compute()`: the op's math. It returns `grade(claim)`, which compares a claim and adds the gaps, and `answer()`, which
//   returns `{ answer, blank, ... }` or, when there is no answer, `{ fail: { kind, ... } }`. Unreadable cells are in `ctx`.
// `early(claim)` is the part of the claim check that runs before the math.

/** The exact form of a number cell the float reader read as `v`; a cell too long for the exact reader enters as the double it reads as. */
function sumCell(s, dec, v) {
  const d = exactDecimal(s, dec);
  if (d !== null) return d;
  const t = plainDecimal(v);
  const neg = t.charCodeAt(0) === 45;
  return { .../** @type {{int: string, frac: string}} */ (parseGrammar(t, neg ? 1 : 0, t.length)), neg };
}
/** The exact sum {n, k} of `numbers()` entries. */
function exactSum(entries, dec) {
  const by = [];
  for (const x of entries) addDecimal(by, sumCell(x.s, dec, x.v));
  return joinDecimals(by);
}
const blankRows = (rows, i) => rows.filter((r) => isBlank(r.cells[i])).map((r) => r.rowNumber);

function cellsOp(plan, t, ctx) {
  const op = plan.op;
  const def = OPS.cells[op];
  const col = () => colIdx(t, plan.column);
  const rows = scoped(t, plan);
  const tol = tolOf(plan, def);
  const scalar = (claim) => claimNumber(need(claim, "value"));
  const matched = (conds) => rows.filter((r) => matchRow(r, conds, ctx));
  /** An op whose whole answer is one exact number: no float tolerance, no failure of its own. */
  const exact = (value, blank = []) => ({
    grade: (claim) => compareScalar(ctx, scalar(claim), value, 0, false),
    answer: () => ({ answer: { value }, blank }),
  });
  const value = (compute) => ({ keys: ["value"], compute });

  switch (op) {
    case "count": case "countEmpty": {
      const i = col();
      return value(() => exact(rows.filter((r) => isBlank(r.cells[i]) === (op === "countEmpty")).length, op === "count" ? blankRows(rows, i) : []));
    }
    case "rowCount":
      return value(() => exact(rows.length));
    case "countIf": {
      const conds = compileConds(t, plan);
      return value(() => ({
        // the claim value is checked BEFORE the rows are matched: a bad claim lists no unreadable cell (as since ruling #67)
        grade(claim) {
          const c = scalar(claim);
          compareScalar(ctx, c, matched(conds).length, 0, false);
        },
        answer: () => ({ answer: { value: matched(conds).length }, blank: [] }),
      }));
    }
    case "sum": case "sumIf": case "average": case "averageIf": case "median": case "min": case "max": {
      const i = col();
      const conds = compileConds(t, plan);
      return value(() => {
        const base = conds.length ? matched(conds) : rows;
        const dec = decOf(plan, plan.column);
        const entries = numbers(base, i, plan.column, ctx, dec);
        const vs = entries.map((x) => x.v);
        const none = !vs.length && op !== "sum" && op !== "sumIf";
        let a = NaN;
        if (op === "sum" || op === "sumIf") a = decimalNumber(exactSum(entries, dec));
        else if (none) a = NaN;
        else if (op === "average" || op === "averageIf") {
          const s = exactSum(entries, dec);
          a = ratioNumber(s.n, BigInt(vs.length) * 10n ** BigInt(s.k));
        } else if (op === "min") a = vs.reduce((x, y) => (y < x ? y : x));
        else if (op === "max") a = vs.reduce((x, y) => (y > x ? y : x));
        else if (vs.length % 2) a = Float64Array.from(vs).sort()[vs.length >> 1];
        else { // the exact mean of the middle two cells' text; cells that read as the same double keep sheet order (the sort is stable)
          const byValue = [...entries].sort((x, y) => x.v - y.v);
          const two = exactSum(byValue.slice(vs.length / 2 - 1, vs.length / 2 + 1), dec);
          a = ratioNumber(two.n, 2n * 10n ** BigInt(two.k));
        }
        return {
          grade(claim) {
            const c = scalar(claim);
            if (none) return gap(ctx, "no-values");
            compareScalar(ctx, c, a, tol, true);
          },
          answer() {
            if (none) return { fail: { kind: "no-values" } };
            if (!Number.isFinite(a)) return { fail: { kind: "value-overflow" } };
            return { answer: { value: a }, blank: blankRows(base, i) };
          },
        };
      });
    }
    case "found": {
      const i = col();
      return value(() => {
        const kind = plan.valueKind ?? "text";
        const dec = decOf(plan, plan.column);
        const want = kind === "number" ? readCellNumberAs(plan.needle, dec) : null;
        let hit = false;
        for (const r of rows) {
          const s = r.cells[i];
          if (kind !== "number") {
            if (s === plan.needle) { hit = true; break; }
            continue;
          }
          if (isBlank(s)) continue;
          const v = readCellNumberAs(s, dec);
          if (v === null) unread(ctx, `${r.rowNumber}:${plan.column}`);
          else if (v === want) hit = true;
        }
        return {
          grade(claim) {
            const c = need(claim, "value");
            if (typeof c !== "boolean") throw new Bad("claim-malformed", "value");
            expect(ctx, "value", hit);
            if (c !== hit) gap(ctx, "value-mismatch", undefined, { measured: String(c) });
          },
          answer: () => ({ answer: { value: hit }, blank: [] }),
        };
      });
    }
    case "lookup": {
      const i = col();
      const k = colIdx(t, plan.keyColumn);
      const kind = plan.valueKind;
      const fmt = kind === "date" ? fmtOf(plan, plan.column) : null;
      return value(() => {
        const hits = rows.filter((r) => r.cells[k] === plan.keyValue);
        const one = hits.length === 1;
        const cell = one ? hits[0].cells[i] : "";
        let read = null; // the number or day of the cell; a text cell is taken as it is
        if (one && kind === "number") read = readCellNumberAs(cell, decOf(plan, plan.column));
        else if (one && kind === "date") read = readCellDate(cell, fmt);
        const unreadable = one && (kind === "number" || kind === "date") && read === null;
        return {
          grade(claim) {
            if (!one) return gap(ctx, "lookup-not-unique", undefined, { measured: hits.length });
            const c = need(claim, "value");
            if (unreadable) return gap(ctx, "lookup-unreadable", [hits[0].rowNumber]);
            if (kind === "number") return compareScalar(ctx, claimNumber(c), read, tol, true);
            if (kind === "date") {
              const cd = readCellDate(c, fmt);
              if (cd === null) throw new Bad("claim-malformed", "date");
              expect(ctx, "value", cell);
              if (cd !== read) gap(ctx, "value-mismatch", undefined, { measured: clip(String(c)) });
              return;
            }
            if (typeof c !== "string") throw new Bad("claim-malformed", "value");
            expect(ctx, "value", cell);
            if (c !== cell) gap(ctx, "value-mismatch", undefined, { measured: clip(c) });
          },
          answer() {
            if (!one) return { fail: { kind: "lookup-not-unique", measured: hits.length } };
            if (unreadable) return { fail: { kind: "lookup-unreadable", rows: [hits[0].rowNumber] } };
            return { answer: { value: kind === "number" ? read : cell }, blank: [] };
          },
        };
      });
    }
    case "rows": {
      const conds = compileConds(t, plan);
      const kcol = plan.keyColumn !== undefined ? colIdx(t, plan.keyColumn) : -1;
      return {
        keys: ["rows", "keys"],
        compute() {
          const trueRows = matched(conds);
          const nums = trueRows.map((r) => r.rowNumber);
          const number = plan.valueKind === "number";
          const kdec = decOf(plan, plan.keyColumn);
          /** The key of a matching row; null (and listed unreadable) when valueKind is number and the cell is not one. */
          const keyOf = (r) => {
            const s = r.cells[kcol];
            const key = number ? readCellNumberAs(s, kdec) : s;
            if (key === null) unread(ctx, `${r.rowNumber}:${plan.keyColumn}`);
            return key;
          };
          return {
            grade(claim) {
              expectRows(ctx, "rows", nums);
              // Both forms in one claim is ambiguous (the old code graded rows and ignored keys): red, pointing at the second field.
              if (claim.rows !== undefined && claim.keys !== undefined) throw new Bad("claim-malformed", "keys");
              if (claim.rows !== undefined) return compareRowSets(ctx, claimRowList(claim.rows, "rows"), nums);
              if (claim.keys === undefined) throw new Bad("claim-missing", "rows|keys");
              if (kcol < 0) throw new Bad("claim-malformed", "keys");
              const pool = new Map(); // key -> count among the true rows
              const poolRows = new Map();
              for (const r of trueRows) {
                const key = keyOf(r);
                if (key === null) continue;
                pool.set(key, (pool.get(key) ?? 0) + 1);
                (poolRows.get(key) ?? poolRows.set(key, []).get(key)).push(r.rowNumber);
              }
              const extra = [];
              for (const k of claim.keys) {
                const key = number ? claimNumber(k) : k;
                if (!number && typeof key !== "string") throw new Bad("claim-malformed", "keys");
                const n = pool.get(key) ?? 0;
                if (n > 0) pool.set(key, n - 1);
                else extra.push(clip(String(key)));
              }
              const missing = [];
              for (const [key, n] of pool) {
                if (n <= 0) continue;
                const rs = poolRows.get(key);
                for (let j = rs.length - n; j < rs.length; j++) missing.push(rs[j]);
              }
              missing.sort((a, b) => a - b);
              if (missing.length) gap(ctx, "rows-missing", missing);
              if (extra.length) gap(ctx, "keys-extra", extra);
            },
            answer: () => ({ answer: { rows: nums, ...(kcol < 0 ? {} : { keys: trueRows.map(keyOf) }) }, blank: [] }),
          };
        },
      };
    }
    case "topN": {
      const i = col();
      const conds = compileConds(t, plan);
      const n = plan.n;
      const order = plan.order ?? "desc";
      const ties = plan.ties ?? "any";
      return {
        keys: ["rows", "values"],
        // Both forms in one claim is ambiguous (the old code graded values and ignored rows): red claim-malformed pointing at the second field, before any other outcome.
        early(claim) {
          if (claim.rows !== undefined && claim.values !== undefined) throw new Bad("claim-malformed", "values");
        },
        compute() {
          const base = conds.length ? matched(conds) : rows;
          const vs = numbers(base, i, plan.column, ctx, decOf(plan, plan.column));
          vs.sort((a, b) => (order === "desc" ? b.v - a.v : a.v - b.v));
          const few = vs.length < n;
          const cut = few ? NaN : vs[n - 1].v;
          const better = vs.filter((x) => (order === "desc" ? x.v > cut : x.v < cut)).map((x) => x.row);
          const tied = vs.filter((x) => x.v === cut).map((x) => x.row);
          const need2 = n - better.length; // how many of the tied pool belong
          const open = ties !== "all" && tied.length > need2; // the tie does not fit: which of the tied rows belong is free
          const certain = open ? better : [...better, ...tied];
          const values = few ? [] : vs.slice(0, n).map((x) => x.v);
          return {
            grade(claim) {
              if (few) return gap(ctx, "fewer-than-n", undefined, { measured: vs.length });
              expectRows(ctx, "rows", certain);
              expect(ctx, "tied", open ? { rows: tied.slice(0, EXPECTED_ROWS), take: need2, ...(tied.length > EXPECTED_ROWS ? { rowsTotal: tied.length } : {}) } : null);
              if (claim.values !== undefined) {
                const cv = claim.values.map(claimNumber).sort((a, b) => (order === "desc" ? b - a : a - b));
                if (cv.length !== n || cv.some((x, j) => !close(x, values[j], tol, true))) gap(ctx, "topn-values-mismatch", undefined, { measured: cv.length, limit: n });
                return;
              }
              if (claim.rows === undefined) throw new Bad("claim-missing", "rows|values");
              const cr = claimRowList(claim.rows, "rows");
              const S = new Set(cr);
              const B = new Set(better);
              const T = new Set(tied);
              if (S.size !== cr.length) {
                const seenRows = new Set();
                const dupRows = [];
                for (const r of cr) {
                  if (seenRows.has(r)) dupRows.push(r);
                  seenRows.add(r);
                }
                gap(ctx, "rows-duplicated", dupRows);
              }
              const miss = better.filter((r) => !S.has(r));
              const other = [...S].filter((r) => !B.has(r) && !T.has(r));
              const tiedIn = tied.filter((r) => S.has(r));
              if (miss.length) gap(ctx, "rows-missing", miss);
              if (other.length) gap(ctx, "rows-extra", other);
              if (ties === "all") {
                const mt = tied.filter((r) => !S.has(r));
                if (mt.length) gap(ctx, "tied-rows-missing", mt);
              } else if (tiedIn.length < need2) gap(ctx, "tied-rows-missing", undefined, { measured: tiedIn.length, limit: need2 });
              else if (tiedIn.length > need2) gap(ctx, "rows-extra", tiedIn.slice(need2));
            },
            answer() {
              if (few) return { fail: { kind: "fewer-than-n", measured: vs.length, limit: n } };
              return { answer: { rows: certain, values }, blank: blankRows(base, i), ...(open ? { tied: { rows: tied, take: need2 } } : {}) };
            },
          };
        },
      };
    }
    case "uniqueCount": {
      const i = col();
      return value(() => {
        const number = plan.valueKind === "number";
        const dec = decOf(plan, plan.column);
        const set = new Set();
        for (const r of rows) {
          const s = r.cells[i];
          if (isBlank(s)) continue;
          if (number) {
            const n = readCellNumberAs(s, dec);
            if (n === null) unread(ctx, `${r.rowNumber}:${plan.column}`);
            else set.add(n);
          } else set.add(s);
        }
        return exact(set.size, blankRows(rows, i));
      });
    }
    case "duplicates": {
      const i = col();
      return {
        keys: ["values", "rows"],
        compute() {
          const m = new Map();
          for (const r of rows) {
            const s = r.cells[i];
            if (isBlank(s)) continue;
            (m.get(s) ?? m.set(s, []).get(s)).push(r.rowNumber);
          }
          const groups = [...m].filter(([, rs]) => rs.length > 1);
          const values = () => groups.map(([v]) => v);
          const all = () => groups.flatMap(([, rs]) => rs).sort((a, b) => a - b);
          return {
            grade(claim) {
              if (claim.values === undefined && claim.rows === undefined) throw new Bad("claim-missing", "values|rows");
              if (claim.values !== undefined) {
                if (claim.values.some((v) => typeof v !== "string")) throw new Bad("claim-malformed", "values");
                const T = new Set(values());
                const C = new Set();
                const twice = new Set(); // claimed more than once
                for (const v of claim.values) {
                  if (C.has(v)) twice.add(v);
                  C.add(v);
                }
                // the gap names the ROWS of an omitted value, never its text (the expected answer stays in full.expected)
                const miss = groups.filter(([v]) => !C.has(v)).flatMap(([, rs]) => rs).sort((a, b) => a - b);
                const ex = [...C].filter((v) => !T.has(v));
                if (miss.length) gap(ctx, "values-missing", miss);
                if (ex.length) gap(ctx, "values-extra", ex.map((v) => clip(v)));
                if (twice.size) gap(ctx, "values-duplicated", [...twice].map((v) => clip(v)));
                expectRows(ctx, "values", values());
              }
              if (claim.rows !== undefined) {
                const trueRows = all();
                expectRows(ctx, "rows", trueRows);
                compareRowSets(ctx, claimRowList(claim.rows, "rows"), trueRows);
              }
            },
            answer: () => ({ answer: { values: values(), rows: all() }, blank: blankRows(rows, i) }),
          };
        },
      };
    }
    case "groupTotals": {
      const i = col();
      const g = colIdx(t, plan.groupColumn);
      const conds = compileConds(t, plan);
      return {
        keys: ["totals"],
        compute() {
          const base = conds.length ? matched(conds) : rows;
          const dec = decOf(plan, plan.column);
          const sums = new Map(); // group -> its exact running sum, in the order of each group's first counted row
          const firstRow = new Map(); // group -> its first row number (a gap names the row, never the group text)
          for (const r of base) {
            const s = r.cells[i];
            if (isBlank(s)) continue;
            const n = readCellNumberAs(s, dec);
            if (n === null) { unread(ctx, `${r.rowNumber}:${plan.column}`); continue; }
            const key = r.cells[g];
            let by = sums.get(key);
            if (by === undefined) { sums.set(key, (by = [])); firstRow.set(key, r.rowNumber); }
            addDecimal(by, sumCell(s, dec, n));
          }
          const tot = new Map();
          const overflow = [];
          for (const [k, by] of sums) {
            const v = decimalNumber(joinDecimals(by));
            if (Number.isFinite(v)) tot.set(k, v);
            else overflow.push(firstRow.get(k)); // an overflowed group is reported as value-overflow, never compared
          }
          overflow.sort((a, b) => a - b);
          const list = () => [...tot].map(([group, total]) => ({ group, total }));
          return {
            grade(claim) {
              if (overflow.length) gap(ctx, "value-overflow", overflow);
              expectRows(ctx, "totals", list());
              const ct = new Map();
              const dups = [];
              for (const e of need(claim, "totals")) {
                if (typeof e.group !== "string") throw new Bad("claim-malformed", "totals");
                const total = claimNumber(e.total);
                if (ct.has(e.group)) dups.push(clip(e.group));
                ct.set(e.group, total);
              }
              const miss = [...tot.keys()].filter((k) => !ct.has(k));
              const ex = [...ct.keys()].filter((k) => !tot.has(k));
              const wrong = [...ct].filter(([k, v]) => tot.has(k) && !close(v, tot.get(k), tol, true)).map(([k]) => k);
              if (miss.length) gap(ctx, "groups-missing", miss.map((k) => firstRow.get(k)).sort((a, b) => a - b));
              if (ex.length) gap(ctx, "groups-extra", ex.map((v) => clip(v)));
              if (dups.length) gap(ctx, "groups-duplicated", dups);
              if (wrong.length) gap(ctx, "group-total-mismatch", wrong.map((v) => clip(v)));
            },
            answer() {
              if (overflow.length) return { fail: { kind: "value-overflow", rows: overflow } };
              return { answer: { totals: list() }, blank: blankRows(base, i) };
            },
          };
        },
      };
    }
    case "percentOfTotal": {
      const i = col();
      const conds = compileConds(t, plan);
      return value(() => {
        const dec = decOf(plan, plan.column);
        const all = exactSum(numbers(rows, i, plan.column, ctx, dec), dec);
        const part = exactSum(numbers(matched(conds), i, plan.column, ctx, dec), dec);
        let fail = null;
        if (!Number.isFinite(decimalNumber(all)) || !Number.isFinite(decimalNumber(part))) fail = "value-overflow";
        else if (all.n === 0n) fail = "no-values";
        const pct = fail ? NaN : ratioNumber(part.n * 100n * 10n ** BigInt(all.k), all.n * 10n ** BigInt(part.k));
        return {
          grade(claim) {
            if (fail) return gap(ctx, fail);
            compareScalar(ctx, scalar(claim), pct, tol, true);
          },
          answer() {
            if (fail) return { fail: { kind: fail } };
            if (!Number.isFinite(pct)) return { fail: { kind: "value-overflow" } };
            return { answer: { value: pct }, blank: blankRows(rows, i) };
          },
        };
      });
    }
    case "band": case "daysSince":
      if (op === "daysSince" && plan.cell !== undefined) return daysSinceCellOp(plan, t, ctx);
      return perRowOp(plan, t, ctx, rows);
    case "daysBetween": {
      const addr = (a) => {
        const r = t.byRow.get(a.row);
        if (!r) throw new Stop("check-invalid", `row ${a.row} is not in the table`);
        const s = r.cells[colIdx(t, a.column)];
        const d = readCellDate(s, fmtOf(plan, a.column));
        if (d === null) unread(ctx, `${a.row}:${a.column}`);
        return d;
      };
      const a = addr(plan.from);
      const b = addr(plan.to);
      return value(() => dayCount(a === null || b === null ? null : b - a, ctx));
    }
    case "earliest": case "latest": {
      const i = col();
      const fmt = fmtOf(plan, plan.column);
      return value(() => {
        let best = null;
        let text = ""; // the cell's own text, from the first row that holds the date
        for (const r of rows) {
          const s = r.cells[i];
          if (isBlank(s)) continue;
          const d = readCellDate(s, fmt);
          if (d === null) { unread(ctx, `${r.rowNumber}:${plan.column}`); continue; }
          if (best === null || (op === "earliest" ? d < best : d > best)) { best = d; text = s; }
        }
        return {
          grade(claim) {
            if (best === null) return gap(ctx, "no-values");
            const c = need(claim, "value");
            const cd = readCellDate(c, fmt);
            if (cd === null) throw new Bad("claim-malformed", "date");
            expect(ctx, "value", dayToIso(best));
            if (cd !== best) gap(ctx, "value-mismatch", undefined, { measured: clip(String(c)) });
          },
          answer: () => (best === null ? { fail: { kind: "no-values" } } : { answer: { value: text }, blank: blankRows(rows, i) }),
        };
      });
    }
    case "formula": {
      const r = runFormula(t, plan);
      ctx.matches = { rows: r.rows, unknown: r.unknown, ...(r.skipped ? { skipped: r.skipped } : {}) };
      for (const cell of r.badCells) unread(ctx, cell);
      if (r.divRows.length) gap(ctx, "div-zero", r.divRows);
      const { agg } = r;
      return {
        keys: ["value", "rows"],
        // both forms in one claim is ambiguous: red claim-malformed pointing at the one this check does not read
        early(claim) {
          if (claim.value !== undefined && claim.rows !== undefined) throw new Bad("claim-malformed", agg === null ? "value" : "rows");
        },
        compute: () => ({
          grade(claim) {
            if (agg === null) {
              expectRows(ctx, "rows", r.rows);
              compareRowSets(ctx, claimRowList(need(claim, "rows"), "rows"), r.rows);
              return;
            }
            const c = scalar(claim);
            if (agg.value === null) return gap(ctx, "no-values");
            const count = plan.aggregate.fn === "count";
            compareScalar(ctx, c, ratToNumber(agg.value), count ? 0 : tol, !count);
          },
          answer() {
            if (r.divRows.length) return { fail: { kind: "div-zero", rows: r.divRows } };
            const marks = { unknown: r.unknown, ...(r.skipped ? { skipped: r.skipped } : {}) };
            if (agg === null) return { answer: { rows: r.rows }, blank: [], ...marks };
            if (agg.value === null) return { fail: { kind: "no-values" } };
            const v = ratToNumber(agg.value);
            if (!Number.isFinite(v)) return { fail: { kind: "value-overflow" } };
            const column = plan.aggregate.column;
            const blank = column === undefined ? [] : blankRows(r.rows.map((row) => t.byRow.get(row)), colIdx(t, column));
            return { answer: { value: v }, blank, ...marks };
          },
        }),
      };
    }
    default:
      throw new Stop("check-invalid", `unknown op ${JSON.stringify(clip(String(op)))}`);
  }
}

function runCells(plan, env, ctx) {
  const t = env.table(plan.table);
  const p = cellsOp(plan, t, ctx);
  const claim = readClaim(env.claim(), p.keys, plan.claim);
  p.early?.(claim);
  p.compute().grade(claim);
}

/** `daysBetween` and the single-cell `daysSince`: whole days, or null when a date cell did not read (it is listed in `ctx`). */
function dayCount(days, ctx) {
  return {
    grade(claim) {
      if (days === null) return;
      compareScalar(ctx, claimNumber(need(claim, "value")), days, 0, false);
    },
    answer: () => ({ answer: { value: days }, blank: [] }),
  };
}

function daysSinceCellOp(plan, t, ctx) {
  const r = t.byRow.get(plan.cell.row);
  if (!r) throw new Stop("check-invalid", `row ${plan.cell.row} is not in the table`);
  const s = r.cells[colIdx(t, plan.cell.column)];
  return {
    keys: ["value"],
    compute() {
      const d = readCellDate(s, fmtOf(plan, plan.cell.column));
      if (d === null) unread(ctx, `${plan.cell.row}:${plan.cell.column}`);
      return dayCount(d === null ? null : /** @type {number} */ (readIso(plan.asOf)) - d, ctx);
    },
  };
}

/** `band` and per-row `daysSince`: one number per in-scope row (the cell, or with asOf the days since the date cell). */
function perRowOp(plan, t, ctx, rows) {
  const i = colIdx(t, plan.column);
  const conds = compileConds(t, plan);
  const isBand = plan.op === "band";
  const fmt = plan.asOf !== undefined ? fmtOf(plan, plan.column) : null;
  const asOf = plan.asOf !== undefined ? readIso(plan.asOf) : null;
  const dec = decOf(plan, plan.column);
  const key = isBand ? "bands" : "days";
  const nameOf = (v) => {
    for (const b of plan.bands) {
      if (b.gt !== undefined ? v <= b.gt : b.gte !== undefined && v < b.gte) continue;
      if (b.lt !== undefined ? v >= b.lt : b.lte !== undefined && v > b.lte) continue;
      return b.name;
    }
    return null;
  };
  return {
    keys: [key],
    early(claim) {
      for (const v of need(claim, key).values()) {
        if (isBand ? typeof v !== "string" : typeof v !== "number" || !Number.isFinite(v)) throw new Bad("claim-malformed", key);
      }
    },
    compute() {
      const inScope = conds.length ? rows.filter((r) => matchRow(r, conds, ctx)) : rows;
      const empties = [];
      const emptyRows = [];
      const expectedAt = new Map(); // row -> expected number
      for (const r of inScope) {
        const s = r.cells[i];
        if (isBlank(s)) {
          if (plan.allowEmpty !== true) { empties.push(`${r.rowNumber}:${plan.column}`); emptyRows.push(r.rowNumber); }
          continue;
        }
        let v;
        if (fmt !== null) {
          const d = readCellDate(s, fmt);
          v = d === null ? null : /** @type {number} */ (asOf) - d;
        } else v = readCellNumberAs(s, dec);
        if (v === null) unread(ctx, `${r.rowNumber}:${plan.column}`);
        else expectedAt.set(r.rowNumber, v);
      }
      const noBand = [];
      const exp = [];
      for (const [row, v] of expectedAt) {
        const want = isBand ? nameOf(v) : v;
        if (want === null) noBand.push(row);
        else exp.push([row, want]);
      }
      return {
        grade(claim) {
          const claimed = claim[key];
          if (empties.length) gap(ctx, "empty-operand", empties);
          const wrong = [];
          for (const [row, want] of exp) if (claimed.has(row) && claimed.get(row) !== want) wrong.push(row);
          expectRows(ctx, key, exp.map(([row, v]) => ({ row, [isBand ? "band" : "days"]: v })));
          if (noBand.length) gap(ctx, "no-band", noBand);
          const expectedSet = new Set(exp.map(([r]) => r));
          const missing = [...expectedAt.keys()].filter((r) => expectedSet.has(r) && !claimed.has(r));
          const extra = [...claimed.keys()].filter((r) => !expectedSet.has(r));
          if (missing.length) gap(ctx, "rows-missing", missing);
          if (extra.length) gap(ctx, "rows-extra", extra);
          if (wrong.length) gap(ctx, isBand ? "band-mismatch" : "days-mismatch", wrong);
        },
        answer() {
          if (empties.length) return { fail: { kind: "empty-operand", rows: emptyRows } };
          if (noBand.length) return { fail: { kind: "no-band", rows: noBand } };
          return { answer: { [key]: Object.fromEntries(exp) }, blank: blankRows(inScope, i) };
        },
      };
    },
  };
}

// --- row math (table.rowMath and diff.newColumnRule) ------------------------------------

function rowMath(ctx, t, plan, rows) {
  const ia = colIdx(t, plan.a);
  const ir = colIdx(t, plan.result);
  const bConst = isNonArrayObject(plan.b);
  const ib = bConst ? -1 : colIdx(t, plan.b);
  const conds = compileConds(t, plan);
  const tol = plan.tolerance ?? MONEY_TOL;
  const allow = plan.allowEmpty === true;
  const bad = [], empties = [], divz = [], noResult = [], over = [];
  let checked = 0;
  const decA = decOf(plan, plan.a);
  const decB = bConst ? undefined : decOf(plan, plan.b);
  const decR = decOf(plan, plan.result);
  const rd = (r, i, name, dec) => {
    const s = r.cells[i];
    if (isBlank(s)) {
      if (allow) return 0;
      empties.push(`${r.rowNumber}:${name}`);
      return null;
    }
    const n = readCellNumberAs(s, dec);
    if (n === null) unread(ctx, `${r.rowNumber}:${name}`);
    return n;
  };
  for (const r of rows) {
    if (!matchRow(r, conds, ctx)) continue;
    checked++;
    const a = rd(r, ia, plan.a, decA);
    const b = bConst ? plan.b.const : rd(r, ib, plan.b, decB);
    if (a === null || b === null) continue;
    let exp;
    if (plan.fn === "add") exp = a + b;
    else if (plan.fn === "sub") exp = a - b;
    else if (plan.fn === "mul") exp = a * b;
    else {
      if (b === 0) { divz.push(r.rowNumber); continue; }
      exp = plan.fn === "div" ? a / b : (a / b) * 100; // pct: a as a percent of b
    }
    if (!Number.isFinite(exp)) { over.push(r.rowNumber); continue; } // the row's own arithmetic overflowed: never compared
    const rs = r.cells[ir];
    if (isBlank(rs)) { noResult.push(r.rowNumber); continue; }
    const got = readCellNumberAs(rs, decR);
    if (got === null) { unread(ctx, `${r.rowNumber}:${plan.result}`); continue; }
    if (!close(got, exp, tol, true)) bad.push(r.rowNumber);
  }
  if (checked === 0) gap(ctx, "no-rows-checked");
  if (empties.length) gap(ctx, "empty-operand", empties);
  if (over.length) gap(ctx, "value-overflow", over);
  if (bad.length) gap(ctx, "row-math-mismatch", bad);
  if (noResult.length) gap(ctx, "result-empty", noResult);
  if (divz.length) gap(ctx, "div-zero", divz);
}

// --- table (no claim) ---------------------------------------------------------------------

function runTable(plan, env, ctx) {
  const t = env.table(plan.table);
  const rows = scoped(t, plan);
  const op = plan.op;
  if (op === "rowCount") {
    if (rows.length !== plan.n) gap(ctx, "row-count", undefined, { measured: rows.length, limit: plan.n });
    return;
  }
  if (op === "rowMath") return rowMath(ctx, t, plan, rows);
  if (op === "formulaAll") {
    const r = runFormula(t, plan);
    ctx.matches = { rows: r.rows, unknown: r.unknown };
    for (const cell of r.badCells) unread(ctx, cell);
    if (r.divRows.length) gap(ctx, "div-zero", r.divRows);
    if (r.failed.length) gap(ctx, "formula-failed", r.failed);
    return;
  }
  if (op === "noEmptyRows") {
    const e = rows.filter((r) => r.cells.every(isBlank)).map((r) => r.rowNumber);
    if (e.length) gap(ctx, "empty-rows", e);
    return;
  }
  const i = colIdx(t, plan.column);
  const allow = plan.allowEmpty === true;
  if (op === "noEmpty") {
    const e = rows.filter((r) => isBlank(r.cells[i])).map((r) => r.rowNumber);
    if (e.length) gap(ctx, "empty-cells", e);
  } else if (op === "noDuplicates") {
    const seen = new Map();
    const d = new Set();
    for (const r of rows) {
      const s = r.cells[i];
      if (isBlank(s)) continue;
      if (seen.has(s)) { d.add(seen.get(s)); d.add(r.rowNumber); } else seen.set(s, r.rowNumber);
    }
    if (d.size) gap(ctx, "duplicate-values", [...d].sort((a, b) => a - b));
  } else {
    const fmt = op === "allDates" ? fmtOf(plan, plan.column) : null;
    const dec = decOf(plan, plan.column);
    const bad = [];
    for (const r of rows) {
      const s = r.cells[i];
      if (isBlank(s)) { if (!allow) bad.push(r.rowNumber); continue; }
      if ((fmt === null ? readCellNumberAs(s, dec) : readCellDate(s, fmt)) === null) bad.push(r.rowNumber);
    }
    if (bad.length) gap(ctx, op === "allNumbers" ? "not-number" : "not-date", bad);
  }
}

// --- diff (before vs after, aligned by a signed key) ----------------------------------------

function keyed(t, k, label, ctx) {
  const m = new Map();
  const bad = [];
  for (const r of t.rows) {
    const v = r.cells[k];
    if (isBlank(v) || m.has(v)) bad.push(`${label}:${r.rowNumber}`);
    else m.set(v, r);
  }
  if (bad.length) { gap(ctx, "key-not-unique", bad); return null; }
  return m;
}
function runDiff(plan, env, ctx) {
  const before = env.table(plan.before);
  const after = env.table(plan.after);
  const kb = colIdx(before, plan.keyColumn);
  const ka = colIdx(after, plan.keyColumn);
  const op = plan.op;
  if (op === "newColumnRule") {
    colIdx(after, plan.result);
  }
  const mb = keyed(before, kb, "before", ctx);
  const ma = keyed(after, ka, "after", ctx);
  if (!mb || !ma) return;
  const added = [...ma.keys()].filter((k) => !mb.has(k));
  const deleted = [...mb.keys()].filter((k) => !ma.has(k));
  if (op === "rowsAdded" || op === "rowsDeleted") {
    const got = op === "rowsAdded" ? added : deleted;
    // the rows' numbers (in the after table for added, the before table for deleted), never their key text
    const at = op === "rowsAdded" ? ma : mb;
    if (got.length !== plan.n) gap(ctx, op === "rowsAdded" ? "rows-added-count" : "rows-deleted-count", got.map((k) => at.get(k).rowNumber), { measured: got.length, limit: plan.n });
    return;
  }
  // header -> index maps, built once (an indexOf per column is quadratic at width, and the AFTER header is agent-controlled)
  const afterPos = new Map();
  for (let i = 0; i < after.header.length; i++) afterPos.set(after.header[i], i);
  const beforePos = new Map();
  for (let i = 0; i < before.header.length; i++) beforePos.set(before.header[i], i);
  const afterIdx = new Int32Array(before.header.length); // before column -> after column, -1 when removed
  const goneCols = [];
  for (let i = 0; i < before.header.length; i++) {
    const j = afterPos.get(before.header[i]);
    afterIdx[i] = j === undefined ? -1 : j;
    if (j === undefined) goneCols.push(before.header[i]);
  }
  const newCols = after.header.filter((h) => !beforePos.has(h));
  // Changed cells of the aligned rows. Only counts and the first few entries are kept (a wide or tall table must not allocate per cell).
  const changed = new Map(); // column -> { n, rows: first 5 before-row numbers }
  const except = op === "untouchedIdentical" ? new Set(plan.exceptKeys ?? []) : null;
  const cellItems = []; // untouchedIdentical: the first ITEMS changed cells outside the excepted rows, as "row:Column"
  let cellTotal = 0;
  for (const [key, rb] of mb) {
    const ra = ma.get(key);
    if (!ra) continue;
    const skip = except !== null && except.has(key);
    const bc = rb.cells;
    const ac = ra.cells;
    for (let i = 0; i < afterIdx.length; i++) {
      const j = afterIdx[i];
      if (j < 0 || bc[i] === ac[j]) continue;
      const h = before.header[i];
      let c = changed.get(h);
      if (c === undefined) changed.set(h, (c = { n: 0, rows: [] }));
      c.n++;
      if (c.rows.length < 5) c.rows.push(rb.rowNumber);
      if (except !== null && !skip) {
        cellTotal++;
        if (cellItems.length < ITEMS) cellItems.push(`${rb.rowNumber}:${h}`);
      }
    }
  }
  if (op === "onlyColumnsChanged") {
    const allowed = new Set(plan.columns);
    if (goneCols.length) gap(ctx, "column-removed", goneCols);
    const viol = [];
    let violTotal = 0;
    for (const [h, c] of changed) {
      if (allowed.has(h)) continue;
      violTotal++;
      if (viol.length < ITEMS) viol.push(`${h}:${c.rows.join(",")}${c.n > 5 ? `,... (${c.n} rows)` : ""}`);
    }
    if (violTotal) {
      gap(ctx, "column-changed", viol);
      if (violTotal > ITEMS) ctx.gaps[ctx.gaps.length - 1].itemsTotal = violTotal;
    }
    const badNew = newCols.filter((c) => !allowed.has(c));
    if (badNew.length) gap(ctx, "column-added", badNew);
  } else if (op === "untouchedIdentical") {
    if (goneCols.length) gap(ctx, "column-removed", goneCols);
    if (newCols.length) gap(ctx, "column-added", newCols);
    if (cellTotal) {
      gap(ctx, "untouched-cell-changed", cellItems);
      if (cellTotal > ITEMS) ctx.gaps[ctx.gaps.length - 1].itemsTotal = cellTotal;
    }
  } else if (op === "newColumnRule") {
    const rc = plan.result;
    if (beforePos.has(rc) && !changed.has(rc)) gap(ctx, "column-not-new-or-changed", [rc]);
    rowMath(ctx, after, plan, after.rows);
  }
}

// --- entry ---------------------------------------------------------------------------------------

/** sha256 (hex) over the canonical form of a table snapshot: the header, then each row's rowNumber and cells (JSON, so it is injective). Blank rows put back are rows like any other. */
export function canonTableSha(t) {
  // RULED #97: a number, date or no-answer cell goes in as a [kind, text] pair, which no string can spell; the rest are strings
  const cells = (r) => (r.kinds === undefined ? r.cells : r.cells.map((s, i) => (r.kinds[i] === undefined ? s : [r.kinds[i], s])));
  const canon = JSON.stringify([t.header, t.rows.map((r) => [r.rowNumber, cells(r)])]);
  return createHash("sha256").update(canon, "utf8").digest("hex");
}
/** The sha256 of a typed table, or null when it is not a valid typed table (malformed, hostile, or over the size caps). Never throws. */
export function tableShaOf(raw) {
  try {
    return canonTableSha(snapshotTable(raw, "table"));
  } catch {
    return null;
  }
}

/** The snapshot of the table a check names, out of the caller's `tables`; throws Stop/Big (or whatever `tables` throws). */
function callerTable(c, tables) {
  return snapshotTable(isNonArrayObject(tables) && Object.hasOwn(tables, c.table) ? tables[c.table] : undefined, c.table);
}
/** True only when `inputs` (a spec's) names the table with another sha256. */
function shaMismatch(t, name, inputs) {
  if (inputs === undefined) return false;
  const want = inputs.find((i) => i.name === name)?.sha256;
  return want !== undefined && canonTableSha(t) !== want;
}

/**
 * The body of `cellsAnswer` (rubric.js, RULED #96), with `c` already copied by createRubric's own `snapshot`. The grading evaluator
 * without the compare step. Never throws.
 * @param {any} c @param {any} tables @param {any} [inputs]
 * @returns {any}
 */
export function cellsAnswerOf(c, tables, inputs) {
  const over = (e) => ({ ok: false, kind: e.kind, measured: e.measured, limit: e.limit });
  try {
    if (c?.rule !== "cells" || signedProblem("cells", c) !== null) return { ok: false, kind: "check-invalid" };
    let t;
    try {
      t = callerTable(c, tables);
    } catch (e) {
      return e instanceof Big ? over(e) : { ok: false, kind: "table-invalid" };
    }
    if (shaMismatch(t, c.table, inputs)) return { ok: false, kind: "sha-mismatch" };
    const read = readTables("cells", c, () => t);
    if (read.held !== null) return { ok: false, ...read.held[0] };
    t = read.tables.get(c.table);
    const ctx = mkCtx();
    ctx.keep = Infinity; // every unreadable cell is listed (a table holds at most TABLE_MAX_CELLS)
    const { fail, ...found } = cellsOp(c, t, ctx).compute().answer();
    if (ctx.unreadable.size) { // wins over every other reason the data gives no answer
      const bad = inTableOrder(ctx.unreadable, new Map(t.header.map((name, i) => [name, i]))).map((cell) => ({ row: unreadableItem(cell).row, column: columnOf(cell) }));
      return { ok: false, kind: "unreadable-cell", bad };
    }
    return fail ? { ok: false, ...fail } : { ok: true, ...found };
  } catch (e) {
    return e instanceof Big ? over(e) : { ok: false, kind: "check-invalid" };
  }
}

/**
 * The body of `formulaRows` (rubric.js), which hands in `c` already copied by createRubric's own `snapshot`: the ONE gate on a check's
 * shape and depth, so the two cannot accept different trees. Never throws.
 * @param {any} c @param {any} tables @param {any} [inputs]
 * @returns {{ ok: true, rows: number[], unknown: number[], bad: ({row: number, column: string, kind: "unreadable"}|{row: number, kind: "divide-by-zero"})[], skipped?: {row: number, column: string, kind: "unreadable"}[], value?: number } | { ok: false, kind: string, bad?: {row: number, column: string}[] }}
 */
export function formulaRowsOf(c, tables, inputs) {
  try {
    const rule = c?.op === "formula" ? "cells" : c?.op === "formulaAll" ? "table" : null;
    if (rule === null || c.rule !== rule || signedProblem(rule, c) !== null) return { ok: false, kind: "check-invalid" };
    let t;
    try {
      t = callerTable(c, tables);
    } catch {
      return { ok: false, kind: "table-invalid" };
    }
    if (shaMismatch(t, c.table, inputs)) return { ok: false, kind: "sha-mismatch" };
    const read = readTables(rule, c, () => t);
    if (read.held !== null) return { ok: false, ...read.held[0] };
    t = read.tables.get(c.table);
    const { rows, unknown, agg, badCells, divRows, skipped } = runFormula(t, c);
    const bad = [
      ...badCells.map(unreadableItem),
      ...divRows.map((row) => ({ row, kind: /** @type {const} */ ("divide-by-zero") })),
    ];
    const value = agg === null || agg.value === null || bad.length ? NaN : ratToNumber(agg.value);
    return { ok: true, rows, unknown, bad, ...(skipped ? { skipped } : {}), ...(Number.isFinite(value) ? { value } : {}) };
  } catch (e) {
    if (e instanceof Big) return { ok: false, kind: e.kind === "formula-too-large" ? e.kind : "table-invalid" };
    return { ok: false, kind: "check-invalid" };
  }
}

/**
 * Build the environment `evaluate` reads: tables come from `getTables()` (the caller's `opts.tables`), snapshotted ONCE per
 * name into `cache` (so every check of a checkpoint sees the same copy); the claim from `readClaimField()`.
 */
export function makeEnv(cache, getTables, readClaimField, signedSha) {
  return {
    table(name) {
      let hit = cache.get(name);
      if (hit === undefined) {
        try {
          let tables;
          try {
            tables = getTables();
          } catch {
            throw new Stop("table-invalid", "opts.tables is unreadable");
          }
          let raw;
          try {
            raw = isNonArrayObject(tables) && Object.hasOwn(tables, name) ? tables[name] : undefined;
          } catch {
            throw new Stop("table-invalid", `table ${clip(name)} is unreadable`);
          }
          hit = { t: snapshotTable(raw, name) };
          const want = signedSha ? signedSha(name) : undefined;
          // a table the spec signed (spec.inputs) must hash to its sha256, like a cited source: else the instrument cannot trust it
          if (want !== undefined && canonTableSha(hit.t) !== want) throw new Stop("missing-measurement", `table ${clip(name)} does not match its signed sha256`, true);
        } catch (e) {
          hit = { e };
        }
        cache.set(name, hit);
      }
      if (hit.e) throw hit.e;
      return hit.t;
    },
    claim: readClaimField,
  };
}

/**
 * Evaluate one signed `cells` / `table` / `diff` check. Never throws.
 * @param {"cells"|"table"|"diff"} rule
 * @param {any} check the signed check
 * @param {{ table: (name: string) => any, claim: () => {value?: any, missing?: true, unreadable?: true} }} env `table(name)` returns a snapshot or throws Stop/Big; `claim()` reads the claim field
 * @returns {{ stopped: {kind: string, detail: string, sha?: boolean}|null, gaps: object[], expected: object|null, matches?: {rows: number[], unknown: number[], skipped?: object[]} }}
 */
export function evaluate(rule, check, env) {
  const ctx = mkCtx();
  let stopped = null;
  try {
    try {
      validateSigned(rule, check);
    } catch (e) {
      if (e instanceof Invalid) throw new Stop("check-invalid", `${e.path || "check"} ${e.message}`);
      throw e;
    }
    const read = readTables(rule, check, env.table);
    if (read.held !== null) for (const h of read.held) gap(ctx, h.kind, h.bad.map((x) => `${x.side === undefined ? "" : `${x.side}:`}${x.row}:${x.column}`));
    else {
      const strings = { table: (name) => read.tables.get(name), claim: env.claim };
      if (rule === "cells") runCells(check, strings, ctx);
      else if (rule === "table") runTable(check, strings, ctx);
      else runDiff(check, strings, ctx);
    }
  } catch (e) {
    if (e instanceof Bad) gap(ctx, e.kind, [clip(String(e.detail))]);
    else if (e instanceof Big) gap(ctx, e.kind, [e.what], { measured: e.measured, limit: e.limit });
    else if (e instanceof Stop) stopped = { kind: e.kind, detail: e.detail, ...(e.sha ? { sha: true } : {}) };
    else stopped = { kind: "exception", detail: clip(e instanceof Error ? e.message : "unexpected error", 200) };
  }
  if (stopped) return { stopped, gaps: [], expected: null };
  if (ctx.unreadable.size) {
    gap(ctx, "unreadable-cell", [...ctx.unreadable]);
  }
  // a data problem in the table is listed BEFORE a claim problem, so gaps[0] shows it (stable within each group)
  const data = ctx.gaps.filter((g) => DATA_KINDS.has(g.kind));
  const gaps = data.length && data.length < ctx.gaps.length ? [...data, ...ctx.gaps.filter((g) => !DATA_KINDS.has(g.kind))] : ctx.gaps;
  return { stopped: null, gaps, expected: ctx.expected, ...(ctx.matches ? { matches: ctx.matches } : {}) };
}

/** Gap kinds that say the TABLE (not the claim) is the problem; they sort first. */
const DATA_KINDS = new Set([...Object.values(NO_ANSWER).map((k) => k.gap), WRITTEN, "unreadable-cell", "empty-operand", "result-empty", "div-zero", "no-values", "no-rows-checked", "no-band", "lookup-unreadable", "lookup-not-unique", "value-overflow", "key-not-unique", "fewer-than-n", "table-too-large", "formula-too-large"]);

/** Gap kinds minted by this module (the renderer's list; each has its own name, Law 12). */
export const CELLS_GAP_KINDS = Object.freeze({
  "value-mismatch": "claimed value does not match",
  "rows-missing": "claim omits rows",
  "rows-extra": "claim names rows that do not qualify",
  "rows-duplicated": "claim lists rows twice",
  "keys-extra": "claim names keys that do not qualify",
  "tied-rows-missing": "claim omits tied rows",
  "topn-values-mismatch": "claimed values do not match",
  "fewer-than-n": "fewer qualifying rows than n",
  "values-missing": "claim omits duplicated values in rows",
  "values-extra": "claim names values that do not qualify",
  "values-duplicated": "claim lists values twice",
  "groups-missing": "claim omits groups first seen in rows",
  "groups-extra": "claim names groups that do not exist",
  "groups-duplicated": "claim lists groups twice",
  "group-total-mismatch": "claimed group totals do not match",
  "lookup-not-unique": "lookup key does not match exactly one row",
  "lookup-unreadable": "lookup cell is unreadable",
  "no-values": "no values to compute over",
  "value-overflow": "computed value is too large to be a number",
  "no-result": "cells with a formula and no stored result",
  "merged-cell": "cells covered by a merged area",
  [WRITTEN]: "text written differently from a stored number or date (write it the stored way, or compare with eq or dateOn)",
  "unreadable-cell": "unreadable cells",
  "empty-operand": "blank operands",
  "result-empty": "blank result cells",
  "div-zero": "division by zero",
  "row-math-mismatch": "rows where the result is wrong",
  "no-rows-checked": "no rows were checked",
  "band-mismatch": "claimed band is wrong",
  "days-mismatch": "claimed days are wrong",
  "no-band": "rows in no band",
  "formula-failed": "rows where the formula is not true",
  "not-number": "cells that are not numbers",
  "not-date": "cells that are not dates",
  "empty-cells": "blank cells",
  "duplicate-values": "rows sharing a value",
  "row-count": "wrong row count",
  "column-changed": "columns that changed",
  "column-added": "columns that were added",
  "column-removed": "columns that were removed",
  "untouched-cell-changed": "cells that must not change but did",
  "rows-added-count": "wrong number of rows added, listed by after-table row",
  "rows-deleted-count": "wrong number of rows deleted, listed by before-table row",
  "key-not-unique": "blank or repeated keys",
  "column-not-new-or-changed": "result column is neither new nor changed",
  "table-too-large": "table is over the size cap",
  "formula-too-large": "formula over this table is over the work limit",
  "claim-missing": "claim field is missing",
  "claim-malformed": "claim is malformed",
  "claim-unreadable": "claim is unreadable",
  "claim-too-large": "claim is too large",
});
