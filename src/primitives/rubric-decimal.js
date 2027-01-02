// The exact-decimal number grammar (RULED #68), a LEAF module (it imports nothing): the `cited` readers (rubric-locate.js), `itemShape` and the
// `cells` decimal style (RULED #89, rubric-cells.js) all read numbers with it. Moved out of rubric-locate.js unchanged so rubric-cells.js can
// import it without a cycle (rubric-locate.js imports rubric.js, which imports rubric-cells.js).
// Digits are ASCII 0-9 only; a value is an EXACT decimal {neg, int, frac} of digit strings, never an IEEE float.

export const isDigit = (c) => c >= 48 && c <= 57;

/**
 * Parse text[a, b) as the numeric-run grammar `D+ ( "," D D D )* ( "." D+ )?` (first group 1-3 digits when
 * any "," is present, later groups exactly 3, at most one ".", then at least one digit). Null = malformed.
 * Returns an unsigned, normalized decimal {neg:false, int, frac}.
 */
export function parseGrammar(text, a, b, comma = false) {
  if (comma) return parseGrammarComma(text, a, b);
  let i = a;
  while (i < b && isDigit(text.charCodeAt(i))) i++;
  const first = i - a;
  if (first === 0) return null;
  let int;
  if (i < b && text.charCodeAt(i) === 44) {
    if (first > 3) return null;
    const parts = [text.slice(a, i)];
    while (i < b && text.charCodeAt(i) === 44) {
      if (i + 4 > b) return null; // need ",ddd" fully inside the run
      for (let k = 1; k <= 3; k++) if (!isDigit(text.charCodeAt(i + k))) return null;
      if (i + 4 < b && isDigit(text.charCodeAt(i + 4))) return null; // a 4th digit in the group
      parts.push(text.slice(i + 1, i + 4));
      i += 4;
    }
    int = parts.join("");
  } else {
    int = text.slice(a, i);
  }
  let frac = "";
  if (i < b) {
    if (text.charCodeAt(i) !== 46) return null;
    const f = i + 1;
    if (f >= b) return null;
    for (let k = f; k < b; k++) if (!isDigit(text.charCodeAt(k))) return null;
    frac = text.slice(f, b);
  }
  return normDec(false, int, frac);
}

/**
 * RULED #68, `decimal: ","`: the mirrored grammar `D+ | D{1,3} (SEP D{3})+` then optionally `"," D+`, SEP being "." or a single space, ONE
 * kind per run (mixing is malformed). The first group is 1-3 digits when grouped, later groups exactly 3. Null = malformed.
 */
function parseGrammarComma(text, a, b) {
  let i = a;
  while (i < b && isDigit(text.charCodeAt(i))) i++;
  const first = i - a;
  if (first === 0) return null;
  let int;
  const sep = text.charCodeAt(i);
  if (i < b && (sep === 46 || sep === 32)) {
    if (first > 3) return null;
    const parts = [text.slice(a, i)];
    while (i < b && text.charCodeAt(i) === sep) {
      if (i + 4 > b) return null; // need SEP + ddd fully inside the run
      for (let k = 1; k <= 3; k++) if (!isDigit(text.charCodeAt(i + k))) return null;
      if (i + 4 < b && isDigit(text.charCodeAt(i + 4))) return null; // a 4th digit in the group
      parts.push(text.slice(i + 1, i + 4));
      i += 4;
    }
    int = parts.join("");
  } else {
    int = text.slice(a, i);
  }
  let frac = "";
  if (i < b) {
    if (text.charCodeAt(i) !== 44) return null; // after the grouping only the decimal comma may follow (this also refuses a mixed SEP)
    const f = i + 1;
    if (f >= b) return null;
    for (let k = f; k < b; k++) if (!isDigit(text.charCodeAt(k))) return null;
    frac = text.slice(f, b);
  }
  return normDec(false, int, frac);
}

export function normDec(neg, int, frac) {
  let s = 0;
  while (s < int.length - 1 && int.charCodeAt(s) === 48) s++;
  if (s > 0) int = int.slice(s);
  let e = frac.length;
  while (e > 0 && frac.charCodeAt(e - 1) === 48) e--;
  if (e < frac.length) frac = frac.slice(0, e);
  if (int === "0" && frac === "") neg = false; // -0 equals 0
  return { neg, int, frac };
}

/** A finite JS number as a plain decimal string, never an exponent: the shortest repr of the double, exactly (1e-7 is "0.0000001", 1e21 is "1000000000000000000000"). */
export function plainDecimal(v) {
  const s = String(v);
  const m = /^(-?)(\d+)(?:\.(\d+))?e([+-]\d+)$/.exec(s);
  if (m === null) return s;
  const digits = m[2] + (m[3] ?? "");
  const point = m[2].length + +m[4]; // where the decimal point falls in `digits`
  if (point <= 0) return `${m[1]}0.${"0".repeat(-point)}${digits}`;
  if (point >= digits.length) return m[1] + digits + "0".repeat(point - digits.length);
  return `${m[1]}${digits.slice(0, point)}.${digits.slice(point)}`;
}
export function decToString(d) {
  return (d.neg ? "-" : "") + d.int + (d.frac ? "." + d.frac : "");
}

// --- exact sums (RULED #96) ------------------------------------------------------------------
// A running sum is a sparse array `by`, by[k] = the BigInt sum of the added values that have k decimals: no rescaling per add.

/** Add one exact decimal {neg, int, frac} into `by`, and hand `by` back. @param {bigint[]} by @param {{neg: boolean, int: string, frac: string}} d */
export function addDecimal(by, d) {
  const n = BigInt(d.int + d.frac);
  by[d.frac.length] = (by[d.frac.length] ?? 0n) + (d.neg ? -n : n);
  return by;
}
/** The exact total of `by` as n / 10^k. @param {bigint[]} by */
export function joinDecimals(by) {
  const k = Math.max(by.length - 1, 0);
  let n = 0n;
  by.forEach((s, i) => { n += s * 10n ** BigInt(k - i); }); // forEach skips the holes
  return { n, k };
}
/** The JS number nearest n / 10^k (Infinity when too large). @param {{n: bigint, k: number}} sum */
export const decimalNumber = ({ n, k }) => Number(`${n}e-${k}`);
// No two doubles' halfway point has more than 767 significant digits, so 800 digits and one digit for "there is more" round correctly.
const RATIO_DIGITS = 800;
/** The JS number nearest n / d (d not 0). @param {bigint} n @param {bigint} d */
export function ratioNumber(n, d) {
  if (n === 0n) return 0;
  const sign = n < 0n !== d < 0n ? "-" : "";
  if (n < 0n) n = -n;
  if (d < 0n) d = -d;
  const s = Math.max(RATIO_DIGITS - (String(n).length - String(d).length), 0);
  const x = n * 10n ** BigInt(s);
  return Number(`${sign}${x / d}${x % d === 0n ? "0" : "1"}e-${s + 1}`);
}
