// The signed FORMULA tree (docs/product/cells-prd.md §14, ruling #93): the closed node list, its types and caps, exact fraction math
// and three-valued evaluation. It knows nothing about tables: rubric-cells.js reads the cells and hands them in through `env`.
// Not a language: no parser, no text, no user code, no regex built from input. LEAF module (imports only leaves).

import { plainDecimal, parseGrammar } from "./rubric-decimal.js";
import { carriesOnEdges, foldCarry } from "./rubric-carry.js";
import { isIsoDay } from "./rubric-months.js";
import { isNonArrayObject } from "./plain-object.js";

export const MAX_NODES = 64;
export const MAX_DEPTH = 8;
export const MAX_ARGS = 16; // of `and` / `or` (at least 2)
export const PHRASE_MAX = 100;
export const PERCENT_AS = Object.freeze(["fraction", "points"]);
export const AGG_FNS = Object.freeze(["count", "sum", "average", "min", "max"]);
export const MATH_OPS = Object.freeze(["plus", "minus", "times", "divide"]);
export const COMPARE_OPS = Object.freeze(["gt", "gte", "lt", "lte", "eq"]);
const LEAF_KEYS = Object.freeze({ col: ["col"], num: ["num"], percent: ["percent"], date: ["date"], agg: ["agg", "column"] });

/** Why a value is UNKNOWN (a bit mask): a BLANK cell (or an aggregate over no values), or BAD (unreadable cell, divide by zero). */
export const BLANK = 1;
export const BAD = 2;

const shown = (v) => (typeof v === "string" ? JSON.stringify(v.length > 60 ? `${v.slice(0, 60)}...` : v) : String(typeof v));

// --- validation (createRubric) ------------------------------------------------------------------

/** `{ fn | agg, column? }`: the rules an aggregate and an `{ agg }` leaf share. `key` is "fn" or "agg". */
function checkAggParts(node, key, path, fail, dates, use) {
  if (!AGG_FNS.includes(node[key])) fail(`${path}.${key}`, `must be one of ${AGG_FNS.map((f) => JSON.stringify(f)).join(", ")}`);
  if (node.column === undefined) {
    if (node[key] !== "count") fail(`${path}.column`, `is required for ${node[key]}`);
    return;
  }
  if (typeof node.column !== "string" || node.column.trim() === "") fail(`${path}.column`, "must be a non-blank string");
  use.all.add(node.column);
  if (node[key] === "count") return;
  if (dates.has(node.column)) fail(`${path}.column`, `${node[key]} needs a number column, ${shown(node.column)} is a date column`);
  use.number.add(node.column);
}

/**
 * Type-check a signed `where` tree and `aggregate`; `fail(path, message)` throws. A column is a DATE column when the check signs a
 * `dateFormats` entry for it, else a number column. Returns the columns the check reads: `all`, as `number`, as `date`, and the
 * `percentColumns` entries used; and `agg`: whether the tree holds an `{ agg }` leaf.
 * @param {any} where @param {any} aggregate @param {Set<string>} dates @param {Set<string>} percentCols
 * @param {(path: string, message: string) => never} fail
 */
export function checkFormula(where, aggregate, dates, percentCols, fail) {
  const use = { all: new Set(), number: new Set(), date: new Set(), percent: new Set(), agg: false };
  let nodes = 0;

  if (aggregate !== undefined) {
    if (!isNonArrayObject(aggregate)) fail("aggregate", "must be { fn, column? }");
    for (const k of Object.keys(aggregate)) if (k !== "fn" && k !== "column") fail(`aggregate.${k}`, "is not a recognised field");
    checkAggParts(aggregate, "fn", "aggregate", fail, dates, use);
  }

  function enter(node, path, depth) {
    if (!isNonArrayObject(node)) fail(path, "must be a formula node (an object)");
    if (++nodes > MAX_NODES) fail(path, `the tree holds more than ${MAX_NODES} nodes`);
    if (depth > MAX_DEPTH) fail(path, `the tree is deeper than ${MAX_DEPTH}`);
  }
  function keys(node, allowed, path) {
    for (const k of Object.keys(node)) if (!allowed.includes(k)) fail(`${path}.${k}`, "is not a recognised field");
    for (const k of allowed) if (node[k] === undefined && k !== "column") fail(`${path}.${k}`, "is required");
  }
  const str = (v, path) => {
    if (typeof v !== "string" || v.trim() === "" || v.length > 1000) fail(path, "must be a non-blank string of at most 1000 characters");
  };
  function column(name, path) {
    str(name, path);
    use.all.add(name);
  }
  function percentLeaf(node, path, depth) {
    enter(node, path, depth);
    keys(node, ["percent"], path);
    if (typeof node.percent !== "number" || !Number.isFinite(node.percent)) fail(`${path}.percent`, "must be a finite number");
  }

  /** @returns {"number"|"date"|"boolean"} */
  function walk(node, path, depth) {
    enter(node, path, depth);
    const op = node.op;
    if (op === undefined) {
      const leaf = Object.keys(LEAF_KEYS).find((k) => node[k] !== undefined);
      if (leaf === undefined) fail(path, "is not a known formula node");
      keys(node, LEAF_KEYS[leaf], path);
      if (leaf === "col") {
        column(node.col, `${path}.col`);
        const type = dates.has(node.col) ? "date" : "number";
        use[type].add(node.col);
        return type;
      }
      if (leaf === "num") {
        if (typeof node.num !== "number" || !Number.isFinite(node.num)) fail(`${path}.num`, "must be a finite number");
        return "number";
      }
      if (leaf === "date") {
        if (!isIsoDay(node.date)) fail(`${path}.date`, 'must be one real date string "YYYY-MM-DD"');
        return "date";
      }
      if (leaf === "agg") {
        checkAggParts(node, "agg", path, fail, dates, use);
        use.agg = true;
        return "number";
      }
      return fail(path, "a { percent } is allowed only as pct of percentOf, or compared directly with a column listed in percentColumns");
    }
    const want = (child, p, type) => {
      const got = walk(child, p, depth + 1);
      if (got !== type) fail(p, `must be a ${type}, not a ${got}${type === "date" ? " (a date column needs a dateFormats entry)" : ""}`);
    };
    if (MATH_OPS.includes(op)) {
      keys(node, ["op", "args"], path);
      if (!Array.isArray(node.args) || node.args.length !== 2) fail(`${path}.args`, `${op} takes exactly 2 args`);
      node.args.forEach((a, i) => want(a, `${path}.args[${i}]`, "number"));
      return "number";
    }
    if (op === "percentOf") {
      keys(node, ["op", "pct", "of"], path);
      percentLeaf(node.pct, `${path}.pct`, depth + 1);
      want(node.of, `${path}.of`, "number");
      return "number";
    }
    if (op === "daysBetween") {
      keys(node, ["op", "from", "to"], path);
      want(node.from, `${path}.from`, "date");
      want(node.to, `${path}.to`, "date");
      return "number";
    }
    if (COMPARE_OPS.includes(op)) {
      keys(node, ["op", "left", "right"], path);
      const side = isNonArrayObject(node.left) && node.left.percent !== undefined ? "left" : isNonArrayObject(node.right) && node.right.percent !== undefined ? "right" : null;
      if (side !== null) {
        const other = side === "left" ? "right" : "left";
        percentLeaf(node[side], `${path}.${side}`, depth + 1);
        const o = node[other];
        if (!isNonArrayObject(o) || o.col === undefined || !percentCols.has(o.col)) fail(`${path}.${side}`, "a { percent } can be compared only with { col } of a column listed in percentColumns");
        want(o, `${path}.${other}`, "number");
        use.percent.add(o.col);
        return "boolean";
      }
      const l = walk(node.left, `${path}.left`, depth + 1);
      if (l === "boolean") fail(`${path}.left`, "must be a number or a date");
      const r = walk(node.right, `${path}.right`, depth + 1);
      if (l !== r) fail(`${path}.right`, `must be a ${l} like the left side, not a ${r} (a date column needs a dateFormats entry)`);
      return "boolean";
    }
    if (op === "equals") {
      keys(node, ["op", "col", "text"], path);
      column(node.col, `${path}.col`);
      str(node.text, `${path}.text`);
      return "boolean";
    }
    if (op === "containsPhrase") {
      keys(node, ["op", "col", "phrase"], path);
      column(node.col, `${path}.col`);
      const p = node.phrase;
      // the carriesAny phrase rule (RULED #69): only single ASCII spaces, a letter or digit at both ends
      if (typeof p !== "string" || p.length > PHRASE_MAX || !/^[\p{L}\p{Nd}](?:[^\s]| (?! ))*$/u.test(p) || !/[\p{L}\p{Nd}]$/u.test(p)) {
        fail(`${path}.phrase`, `must be 1-${PHRASE_MAX} characters, words joined by ONE space, starting and ending with a letter or digit`);
      }
      return "boolean";
    }
    if (op === "isEmpty") {
      keys(node, ["op", "col"], path);
      column(node.col, `${path}.col`);
      return "boolean";
    }
    if (op === "and" || op === "or") {
      keys(node, ["op", "args"], path);
      if (!Array.isArray(node.args) || node.args.length < 2 || node.args.length > MAX_ARGS) fail(`${path}.args`, `${op} takes 2 to ${MAX_ARGS} args`);
      node.args.forEach((a, i) => want(a, `${path}.args[${i}]`, "boolean"));
      return "boolean";
    }
    if (op === "not") {
      keys(node, ["op", "arg"], path);
      want(node.arg, `${path}.arg`, "boolean");
      return "boolean";
    }
    return fail(`${path}.op`, `${shown(op)} is not a known formula op`);
  }

  if (where !== undefined && walk(where, "where", 1) !== "boolean") fail("where", "must be a boolean node (a compare, a text test, and, or, not)");
  return use;
}

// --- walking a tree of unknown shape (checkTables, groundedLiterals) --------------------------------

const CHILDREN = ["left", "right", "from", "to", "of", "pct", "arg"];
/**
 * Visit every node of a tree that may be malformed, in reading order. `visit(node, path, parent)`; a child that is not a plain
 * object, is past the caps or throws when read is visited as `null`.
 */
export function walkFormula(root, visit) {
  let nodes = 0;
  const go = (node, path, parent, depth) => {
    let children;
    try {
      if (!isNonArrayObject(node) || depth > MAX_DEPTH || nodes >= MAX_NODES) return visit(null, path, parent);
      nodes++;
      children = [];
      const args = node.args;
      if (args !== undefined) {
        if (!Array.isArray(args) || args.length > MAX_ARGS) return visit(null, `${path}.args`, parent);
        for (let i = 0; i < args.length; i++) children.push([args[i], `${path}.args[${i}]`]);
      }
      for (const k of CHILDREN) if (node[k] !== undefined) children.push([node[k], `${path}.${k}`]);
      visit(node, path, parent);
    } catch {
      return visit(null, path, parent);
    }
    for (const [child, p] of children) go(child, p, node, depth + 1);
  };
  go(root, "where", null, 1);
}

// --- exact fractions ----------------------------------------------------------------------------

const gcd = (a, b) => {
  let x = a < 0n ? -a : a;
  let y = b;
  while (y) [x, y] = [y, x % y];
  return x;
};
// A cell or a running sum is reduced only once its denominator passes this: a gcd on every cell was the main cost. Math in the tree is
// never reduced (at most MAX_NODES steps, and compares cross-multiply); an average's one divide is.
const REDUCE_OVER = 1n << 64n;
// gcd(n, d) for d = 2^x * 5^y (a cell, or a sum of cells): each common factor is a 2 or a 5, so it shows in the remainders mod 10^18.
// The same result as `gcd`, without its long walk down two long numbers on every row of a sum holding one long-decimal cell.
const TEN = 10n ** 18n;
function decimalGcd(n, d) {
  let g = 1n;
  for (;;) {
    const c = gcd(gcd(n % TEN, TEN), d % TEN); // `n % TEN` goes first: `gcd` drops the sign of its first argument only
    if (c === 1n) return g;
    g *= c; n /= c; d /= c;
  }
}
/**
 * A fraction; `d` must be > 0, and 2^x * 5^y when `common` is `decimalGcd`. Without `common` it is left unreduced.
 * @param {bigint} n @param {bigint} [d] @param {(n: bigint, d: bigint) => bigint} [common] @returns {Rat}
 */
function rat(n, d = 1n, common) {
  if (common !== undefined && d > REDUCE_OVER) {
    const g = common(n, d);
    if (g > 1n) { n /= g; d /= g; }
  }
  return { n, d };
}
/** @typedef {{n: bigint, d: bigint}} Rat */
const POW10 = []; // 10^k by k, built once; k is at most the digits of one cell or one signed number
/** An exact decimal `{neg, int, frac}` (rubric-decimal.js) as a fraction. */
export function ratOfDec(dec) {
  const n = BigInt(dec.int + dec.frac);
  const k = dec.frac.length;
  return rat(dec.neg ? -n : n, (POW10[k] ??= 10n ** BigInt(k)), decimalGcd);
}
/** A finite JS number as the fraction of its shortest decimal form (0.1 is exactly one tenth). */
export function ratOfNumber(v) {
  const s = plainDecimal(v);
  const neg = s.charCodeAt(0) === 45;
  const dec = /** @type {{neg: boolean, int: string, frac: string}} */ (parseGrammar(s, neg ? 1 : 0, s.length)); // a plain decimal always parses
  dec.neg = neg;
  return ratOfDec(dec);
}
export const ratOfInt = (i) => ({ n: BigInt(i), d: 1n });
/** @param {Rat} a @param {Rat} b @param {(n: bigint, d: bigint) => bigint} [common] */
export const addRat = (a, b, common) => (a.d === b.d ? rat(a.n + b.n, a.d, common) : rat(a.n * b.d + b.n * a.d, a.d * b.d, common));
/** `addRat` for two decimals (cells, or sums of cells), the running sum of a column. @param {Rat} a @param {Rat} b */
export const addDecimalRat = (a, b) => addRat(a, b, decimalGcd);
/** @param {Rat} a @param {Rat} b @param {(n: bigint, d: bigint) => bigint} [common] */
const divRat = (a, b, common) => (b.n < 0n ? rat(-a.n * b.d, a.d * -b.n, common) : rat(a.n * b.d, a.d * b.n, common));
/** A column's sum over its count, reduced by the full gcd: computed once and read as a number. @param {Rat} sum @param {number} count */
export const averageRat = (sum, count) => divRat(sum, ratOfInt(count), gcd);
/** @param {Rat} a @param {Rat} b */
const subRat = (a, b) => addRat(a, { n: -b.n, d: b.d });
/** @param {Rat} a @param {Rat} b */
const mulRat = (a, b) => rat(a.n * b.n, a.d * b.d);
/** @param {Rat} a @param {Rat} b */
export const compareRat = (a, b) => {
  const x = a.d === b.d ? a.n - b.n : a.n * b.d - b.n * a.d;
  return x < 0n ? -1 : x > 0n ? 1 : 0;
};
/** @param {Rat} r @returns {number} The nearest-enough JS number of a fraction (for a claim compare and `full.expected`); Infinity when too large. */
export function ratToNumber({ n, d }) {
  const bits = Math.max((n < 0n ? -n : n).toString(2).length, d.toString(2).length);
  if (bits > 1000) {
    const s = BigInt(bits - 1000);
    n >>= s;
    d >>= s;
  }
  return Number(n) / Number(d);
}

// --- evaluation (a tree checkFormula accepted) --------------------------------------------------

const HUNDREDTH = Object.freeze({ n: 1n, d: 100n });
const literals = new WeakMap(); // literal node -> its converted form (a signed node never changes; converting it per row is waste)
function literal(node, v, convert = ratOfNumber) {
  let r = literals.get(node);
  if (r === undefined) literals.set(node, (r = convert(v)));
  return r;
}

/**
 * @returns {any} a Rat, or a mask number
 *
 * The value of a number or date node on one row: a fraction (a date is its day number), or a BLANK / BAD mask.
 * `env`: `number(col, row)`, `date(col, row)` (both fraction or mask), `day(iso)`, `agg(node)`, and `bad`: the list of what made a
 * value BAD on this row (`number` / `date` / `agg` push their own; a divide by zero pushes the row number here).
 */
function value(node, row, env) {
  if (node.col !== undefined) return env.dates.has(node.col) ? env.date(node.col, row) : env.number(node.col, row);
  if (node.num !== undefined) return literal(node, node.num);
  if (node.date !== undefined) return env.day(node.date);
  if (node.agg !== undefined) return env.agg(node);
  const op = node.op;
  if (op === "percentOf") {
    const of = value(node.of, row, env);
    return typeof of === "number" ? of : mulRat(mulRat(literal(node.pct, node.pct.percent), of), HUNDREDTH);
  }
  const a = value(op === "daysBetween" ? node.from : node.args[0], row, env);
  const b = value(op === "daysBetween" ? node.to : node.args[1], row, env);
  // a zero divisor is a divide by zero whatever the other side is (a blank numerator does not excuse it)
  const byZero = op === "divide" && typeof b !== "number" && b.n === 0n;
  if (byZero) env.bad.push(row.rowNumber);
  if (typeof a === "number" || typeof b === "number" || byZero) return (typeof a === "number" ? a : 0) | (typeof b === "number" ? b : 0) | (byZero ? BAD : 0);
  if (op === "daysBetween") return subRat(b, a);
  if (op === "plus") return addRat(a, b);
  if (op === "minus") return subRat(a, b);
  if (op === "times") return mulRat(a, b);
  return divRat(a, b);
}

/**
 * A boolean node on one row: true, false, or UNKNOWN as a BLANK / BAD mask (Kleene: false decides `and`, true decides `or`;
 * `not` of unknown is unknown). `env` as in `value`, plus `text(col, row)` (the raw cell), `blank(col, row)`, `folded(col, row)`
 * (`foldCarry` of the cell) and `percentAs` (column -> "fraction"|"points").
 * @returns {boolean|number}
 */
export function evalFormula(node, row, env) {
  const op = node.op;
  if (op === "and" || op === "or") {
    const decides = op === "or";
    let unknown = 0;
    let decided = false;
    const mark = env.bad.length;
    for (const a of node.args) {
      const r = evalFormula(a, row, env);
      if (r === decides) decided = true;
      else if (typeof r === "number") unknown |= r;
    }
    if (decided || unknown === 0) env.bad.length = mark; // a decided branch: what was bad inside it decides nothing
    return decided ? decides : unknown || !decides;
  }
  if (op === "not") {
    const r = evalFormula(node.arg, row, env);
    return typeof r === "number" ? r : !r;
  }
  if (op === "isEmpty") return env.blank(node.col, row);
  if (op === "equals" || op === "containsPhrase") {
    if (env.blank(node.col, row)) return BLANK;
    return op === "equals" ? env.text(node.col, row) === node.text : carriesOnEdges(env.folded(node.col, row), literal(node, node.phrase, foldCarry));
  }
  const side = (n, other) => {
    if (n.percent === undefined) return value(n, row, env);
    const p = literal(n, n.percent);
    return env.percentAs.get(other.col) === "fraction" ? mulRat(p, HUNDREDTH) : p;
  };
  const a = side(node.left, node.right);
  const b = side(node.right, node.left);
  if (typeof a === "number" || typeof b === "number") return (typeof a === "number" ? a : 0) | (typeof b === "number" ? b : 0);
  const d = compareRat(a, b);
  return op === "gt" ? d > 0 : op === "gte" ? d >= 0 : op === "lt" ? d < 0 : op === "lte" ? d <= 0 : d === 0;
}
