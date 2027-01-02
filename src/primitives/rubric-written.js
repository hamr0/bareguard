// "Written differently" (RULED #98, cells-prd §17.7): could a piece of text be a stored number or date, written the way a person or a
// spreadsheet shows it? Used only to turn a silent non-match into a red: nothing here ever makes two values match. Pure; a LEAF
// module (rubric-cells.js picks the columns). Fixed regexes over at most WRITTEN_MAX characters, so none can backtrack badly.

import { MONTH_LANGS, monthTable } from "./rubric-months.js";

/** A text longer than this (trimmed) is not read: every form below fits in about 45 characters (a 17-digit number with thousands marks, a currency code and brackets). */
const WRITTEN_MAX = 64;
const CURRENCIES = new Set(Intl.supportedValuesOf("currency"));
/** Every built-in language's month names: no word means two different months. */
const MONTH_WORDS = new Map(MONTH_LANGS.flatMap((l) => [.../** @type {Map<string, number>} */ (monthTable(l))]));

const SIGN = /^[+\-−]|[+\-−]$/;
const SYMBOL = /^\p{Sc}|\p{Sc}$/u;
const CODE = /^[A-Z]{3}(?!\p{L})|(?<!\p{L})[A-Z]{3}$/u;
// whole part: plain digits, thousands groups, or lakh groups (12,34,567); then the decimal mark. "." and "," each take the other's role.
const NUMBER_FORMS = [
  { group: /,/g, re: /^(\d+|\d{1,3}(,\d{3})+|\d{1,2}(,\d\d)+,\d{3})?(\.\d*)?$/, mark: "." },
  { group: /\./g, re: /^(\d+|\d{1,3}(\.\d{3})+|\d{1,2}(\.\d\d)+\.\d{3})?(,\d*)?$/, mark: "," },
];

/**
 * Every number the text could be, each with half a unit of its last shown decimal (a shown number is a rounded one).
 * `decimal` = the column's signed decimal mark: the only one read when the text reads under it at all; else, and when undefined, both.
 */
function numberReadings(text, decimal) {
  let s = text;
  let neg = false;
  let pct = false;
  // each decoration is taken off at most once, in whatever order it is nested: "($ 1,250.00)", "-€5", "5 % "
  const seen = new Set();
  const strip = (name, re) => {
    if (seen.has(name)) return false;
    const m = re.exec(s);
    if (m === null || (name === "code" && !CURRENCIES.has(m[0]))) return false;
    seen.add(name);
    s = (s.slice(0, m.index) + s.slice(m.index + m[0].length)).trim();
    if (name === "sign") neg ||= m[0] !== "+";
    return true;
  };
  for (;;) {
    if (!seen.has("brackets") && s.startsWith("(") && s.endsWith(")")) {
      seen.add("brackets");
      s = s.slice(1, -1).trim();
      neg = true;
    } else if (strip("percent", /%$/)) pct = true;
    else if (!strip("sign", SIGN) && !strip("symbol", SYMBOL) && !strip("code", CODE)) break;
  }
  const body = s.replace(/(?<=\d)[\s'’](?=\d)/g, "");
  const out = [];
  if (!/\d/.test(body)) return out;
  const fits = NUMBER_FORMS.filter((f) => f.re.test(body));
  const signed = fits.filter((f) => f.mark === decimal);
  for (const f of signed.length ? signed : fits) {
    const plain = body.replace(f.group, "").replace(f.mark, ".");
    const dot = plain.indexOf(".");
    const v = (neg ? -1 : 1) * Number(plain);
    const half = 0.5 * 10 ** -(dot < 0 ? 0 : plain.length - dot - 1);
    out.push({ v, half });
    if (pct) out.push({ v: v / 100, half: half / 100 });
  }
  return out;
}

const NUMERIC_DATE = /^(\d{1,4})([/. -])(\d{1,2})\2(\d{1,4})$/;
const DAY_NAME_YEAR = /^(\d{1,2})[ ./-]{0,2}([\p{L}\p{M}]+\.?)[ ,./-]{0,2}(\d{4}|\d\d)$/u;
const NAME_DAY_YEAR = /^([\p{L}\p{M}]+\.?)[ ./-]{0,2}(\d{1,2})[ ,./-]{1,2}(\d{4}|\d\d)$/u;

/** Every day the text could be, as keys `y-m-d`; a 2-digit year keeps its own key `~yy-m-d` (any century). */
function dateReadings(text) {
  const s = text.normalize("NFC").replace(/\s+/g, " ").toLowerCase();
  const out = [];
  const add = (y, m, d) => {
    if ((y.length === 2 || y.length === 4) && +m >= 1 && +m <= 12 && +d >= 1 && +d <= 31) out.push(`${y.length === 2 ? "~" : ""}${+y}-${+m}-${+d}`);
  };
  let m;
  if ((m = NUMERIC_DATE.exec(s))) {
    const [, a, , b, c] = m;
    if (c.length <= 2) add(a, b, c); // year first
    if (a.length <= 2) {
      add(c, b, a); // day first
      add(c, a, b); // month first
    }
  } else if ((m = DAY_NAME_YEAR.exec(s)) && MONTH_WORDS.has(m[2])) add(m[3], String(MONTH_WORDS.get(m[2])), m[1]);
  else if ((m = NAME_DAY_YEAR.exec(s)) && MONTH_WORDS.has(m[1])) add(m[3], String(MONTH_WORDS.get(m[1])), m[2]);
  return out;
}

/**
 * What `text` could be read as: `{ text, numbers, dates }`. A blank or overlong text reads as nothing. A signed format settles the
 * reading: `decimal` = the column's signed decimal mark (see `numberReadings`); `day` = the "YYYY-MM-DD" the text reads as in the column's signed date
 * format (null = none signed, or the text does not read in it), and then that day is the only one.
 * @param {string} text @param {string} [decimal] @param {string|null} [day]
 */
export function writtenReadings(text, decimal, day = null) {
  const t = text.trim();
  const read = t.length <= WRITTEN_MAX && /\d/.test(t);
  const dates = day !== null ? [day.split("-").map(Number).join("-")] : read ? dateReadings(t) : [];
  return { text, numbers: read ? numberReadings(t, decimal) : [], dates };
}

/**
 * A stored cell as `couldBe` compares it: `s` = the string the check sees; `v` = a number cell's value; `days` = the keys of a date
 * cell's day (a time of day is ignored; a time alone has none).
 * @param {string} kind "number" | "date" @param {string} stored the cell's stored text @param {string} s
 */
export function storedCell(kind, stored, s) {
  if (kind === "number") return { s, v: Number(stored), days: [] };
  const m = /^(\d{4})-(\d\d)-(\d\d)(?:$|[T ])/.exec(stored);
  return { s, v: undefined, days: m === null ? [] : [`${+m[1]}-${+m[2]}-${+m[3]}`, `~${+m[1] % 100}-${+m[2]}-${+m[3]}`] };
}

// float noise only: a spreadsheet shows at most 15 significant digits
const slack = (n) => n.half + 5e-15 * Math.max(Math.abs(n.v), n.half);
const near = (v, n) => Math.abs(v - n.v) <= slack(n);

/** The one predicate (RULED #98): the cell is NOT that string, but the string could be the cell's value as shown. */
export function couldBe(read, cell) {
  if (cell.s === read.text) return false;
  return cell.v === undefined ? read.dates.some((k) => cell.days.includes(k)) : read.numbers.some((n) => near(cell.v, n));
}

/**
 * `cells.some((c) => couldBe(read, c))` for many texts, in n log n: numbers sorted and searched, days looked up. Cells are kept once
 * per string, so at most one of those a text finds can be the text itself.
 * @param {ReturnType<typeof storedCell>[]} cells @returns {(read: ReturnType<typeof writtenReadings>) => boolean}
 */
export function writtenIndex(cells) {
  const unique = [...new Map(cells.map((c) => [c.s, c])).values()];
  const numbers = unique.filter((c) => c.v !== undefined).sort((a, b) => /** @type {number} */ (a.v) - /** @type {number} */ (b.v));
  const days = new Map(); // day key -> up to two cells with that day
  for (const c of unique) {
    for (const k of c.days) {
      const at = days.get(k) ?? days.set(k, []).get(k);
      if (at.length < 2) at.push(c);
    }
  }
  return (read) => {
    for (const n of read.numbers) {
      let lo = 0;
      let hi = numbers.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (/** @type {number} */ (numbers[mid].v) < n.v - slack(n)) lo = mid + 1;
        else hi = mid;
      }
      for (let i = lo; i < numbers.length && near(/** @type {number} */ (numbers[i].v), n); i++) if (numbers[i].s !== read.text) return true;
    }
    return read.dates.some((k) => days.get(k)?.some((c) => c.s !== read.text) === true);
  };
}
