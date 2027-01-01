import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { Gate, createRubric, checkStep, checkTables, checkSchema, claimSchema, formulaRows, groundedLiterals, renderGaps, rubricSha, runTableChecks, tableSha, rubricVocabulary } from "../src/index.js";
import { validate } from "./_json-schema.js";
import { mk } from "./_cells-helpers.js";
import { makeTmpDir, cleanup, uniquePaths } from "./_helpers.js";
import { addDecimalRat, ratOfDec } from "../src/primitives/rubric-formula.js";

// Ruling #93 (docs/product/cells-prd.md §14): the signed formula tree. All data is invented.

const col = (c) => ({ col: c });
const num = (n) => ({ num: n });
const pct = (n, of) => ({ op: "percentOf", pct: { percent: n }, of });
const cmp = (op, left, right) => ({ op, left, right });
const math = (op, a, b) => ({ op, args: [a, b] });
const and = (...args) => ({ op: "and", args });
const or = (...args) => ({ op: "or", args });
const not = (arg) => ({ op: "not", arg });
const gt = (c, n) => cmp("gt", col(c), num(n));

const F = (where, extra = {}) => ({ id: "f", rule: "cells", table: "t", claim: "answer", op: "formula", ...(where ? { where } : {}), ...extra });
const A = (where, extra = {}) => ({ id: "a", rule: "table", table: "t", op: "formulaAll", where, ...extra });
const spec = (checks, t) => ({ schema: 1, goal: "g", inputs: [{ name: "t", sha256: t ? tableSha(t) : "a".repeat(64) }], checkpoints: { cp: { gating: true, checks } } });
const make = (check, t) => createRubric(spec([check], t));
const run = (check, t, claim) => checkStep(make(check, t), "cp", { answer: claim ?? {} }, { tables: { t } });
const kinds = (r) => r.gaps.map((g) => g.kind);
const refused = (check, path, re) =>
  assert.throws(() => make(check), (e) => {
    assert.equal(e.path, `spec.checkpoints.cp.checks[0]${path ? `.${path}` : ""}`, e.message);
    if (re) assert.match(e.message, re);
    return true;
  });

const DATES = [{ column: "D", format: "YYYY-MM-DD" }, { column: "E", format: "DD/MM/YYYY" }];
const T = mk(["A", "B", "S", "D", "E", "P"], [
  ["10", "5", "late payment", "2026-01-01", "05/01/2026", "0.15"], // row 2
  ["20", "20", "Late", "2026-03-01", "01/03/2026", "0.10"], // row 3
  ["30", "0", "chocolate", "2026-02-10", "10/02/2026", "0.20"], // row 4
]);
const rowsOf = (where, extra, t = T) => {
  const r = formulaRows(F(where, extra), { t });
  assert.equal(r.ok, true, JSON.stringify(r));
  return r.rows;
};

// --- NFC --------------------------------------------------------------------------------------------

test("containsPhrase matches NFC against NFD both directions; equals stays exact; 30 marks normalize, 31 stay as written", () => {
  const t = mk(["S"], [["caf\u00e9 au lait"], ["cafe\u0301 au lait"], [`e${"\u0301".repeat(30)}b`], [`e${"\u0301".repeat(31)}b`]]);
  const has = (phrase) => rowsOf({ op: "containsPhrase", col: "S", phrase }, {}, t);
  assert.deepEqual(has("CAF\u00c9 au"), [2, 3]);
  assert.deepEqual(has("cafe\u0301 au"), [2, 3]);
  assert.deepEqual(has(`\u00e9${"\u0301".repeat(29)}b`), [4]);
  assert.deepEqual(has(`\u00e9${"\u0301".repeat(30)}b`), []);
  assert.deepEqual(rowsOf({ op: "equals", col: "S", text: "caf\u00e9 au lait" }, {}, t), [2]);
});

test("groundedLiterals: a phrase is said in either Unicode form; equals text still needs the same characters", () => {
  const forms = ["caf\u00e9 au lait", "cafe\u0301 au lait"];
  for (const [mine, asked] of [forms, [...forms].reverse()]) {
    const phrase = groundedLiterals(F({ op: "containsPhrase", col: "S", phrase: mine }), `flag rows that mention ${asked} please`);
    assert.deepEqual(phrase, { ok: true, missing: [] }, JSON.stringify([mine, asked]));
    const exact = groundedLiterals(F({ op: "equals", col: "S", text: mine }), `rows that say ${asked}`);
    assert.deepEqual(exact.missing.map((m) => m.path), ["where.text"]);
    assert.equal(groundedLiterals(F({ op: "equals", col: "S", text: mine }), `rows that say ${mine}`).ok, true);
  }
});

// --- nodes ------------------------------------------------------------------------------------------

test("leaves, math and compares pick the right rows", () => {
  assert.deepEqual(rowsOf(gt("A", 10)), [3, 4]);
  assert.deepEqual(rowsOf(cmp("gte", col("A"), num(20))), [3, 4]);
  assert.deepEqual(rowsOf(cmp("lt", col("A"), num(20))), [2]);
  assert.deepEqual(rowsOf(cmp("lte", col("A"), num(20))), [2, 3]);
  assert.deepEqual(rowsOf(cmp("eq", col("A"), col("B"))), [3]);
  assert.deepEqual(rowsOf(cmp("eq", math("plus", col("A"), col("B")), num(15))), [2]);
  assert.deepEqual(rowsOf(cmp("eq", math("minus", col("A"), col("B")), num(5))), [2]);
  assert.deepEqual(rowsOf(cmp("eq", math("times", col("A"), col("B")), num(400))), [3]);
  assert.deepEqual(rowsOf(cmp("eq", math("divide", col("A"), num(4)), num(2.5))), [2]);
  assert.deepEqual(rowsOf(cmp("eq", math("divide", col("A"), num(-4)), num(-5))), [3], "a negative divisor keeps the sign right");
  assert.deepEqual(rowsOf(cmp("eq", pct(50, col("A")), col("B"))), [2]);
  assert.deepEqual(rowsOf(cmp("lt", math("divide", num(1), num(3)), num(0.3333333333333333))), [], "1/3 is more than its float");
  assert.deepEqual(rowsOf(cmp("gt", math("divide", num(1), num(3)), num(0.3333333333333333))), [2, 3, 4]);
});

test("dates: compare and daysBetween, in each column's signed format", () => {
  const x = { dateFormats: DATES };
  assert.deepEqual(rowsOf(cmp("lt", col("D"), { date: "2026-02-10" }), { dateFormats: [DATES[0]] }), [2]);
  assert.deepEqual(rowsOf(cmp("eq", col("D"), col("E")), x), [3, 4]);
  assert.deepEqual(rowsOf(cmp("eq", { op: "daysBetween", from: col("D"), to: col("E") }, num(4)), x), [2]);
  assert.deepEqual(rowsOf(cmp("gt", { op: "daysBetween", from: { date: "2026-01-01" }, to: col("D") }, num(40)), { dateFormats: [DATES[0]] }), [3]);
});

test("text: equals is exact and case-sensitive; containsPhrase is the carriesAny matcher (word edges, any case)", () => {
  assert.deepEqual(rowsOf({ op: "equals", col: "S", text: "Late" }), [3]);
  assert.deepEqual(rowsOf({ op: "equals", col: "S", text: "late" }), []);
  assert.deepEqual(rowsOf({ op: "containsPhrase", col: "S", phrase: "late" }), [2, 3]);
  assert.deepEqual(rowsOf({ op: "containsPhrase", col: "S", phrase: "LATE PAYMENT" }), [2]);
  assert.deepEqual(rowsOf({ op: "containsPhrase", col: "S", phrase: "chocolat" }), []);
});

test("logic, isEmpty and percentColumns in both writings", () => {
  assert.deepEqual(rowsOf(and(gt("A", 10), gt("B", 1))), [3]);
  assert.deepEqual(rowsOf(or(gt("A", 25), gt("B", 10))), [3, 4]);
  assert.deepEqual(rowsOf(not(gt("A", 10))), [2]);
  assert.deepEqual(rowsOf({ op: "isEmpty", col: "A" }), []);
  const frac = { percentColumns: [{ column: "P", as: "fraction" }] };
  assert.deepEqual(rowsOf(cmp("gte", col("P"), { percent: 15 }), frac), [2, 4]);
  assert.deepEqual(rowsOf(cmp("lt", { percent: 15 }, col("P")), frac), [4], "percent on the left side");
  const points = mk(["P"], [["15"], ["14.99"]]);
  assert.deepEqual(rowsOf(cmp("gte", col("P"), { percent: 15 }), { percentColumns: [{ column: "P", as: "points" }] }, points), [2]);
});

test("the comma decimal style applies to formula cells", () => {
  const t = mk(["A"], [["1.250,50"], ["99,90"]]);
  const x = { decimals: [{ column: "A", decimal: "," }] };
  assert.deepEqual(rowsOf(gt("A", 1000), x, t), [2]);
  assert.deepEqual(formulaRows(F(undefined, { ...x, aggregate: { fn: "sum", column: "A" } }), { t }), { ok: true, rows: [2, 3], unknown: [], bad: [], value: 1350.4 });
  assert.deepEqual(formulaRows(F(gt("A", 1000)), { t }).unknown, [2, 3], "without the style the cells are unreadable");
});

// --- createRubric refusals ----------------------------------------------------------------------------

const deep = (n) => (n === 1 ? gt("A", 1) : not(deep(n - 1))); // depth of the leaf = n + 1

test("caps: depth 8 is accepted, 9 refused; 64 nodes accepted, 65 refused; and/or take 2 to 16", () => {
  assert.doesNotThrow(() => make(F(deep(7))));
  assert.throws(() => make(F(deep(8))), /deeper than 8/);
  // gt = 3 nodes; and(16 x gt) = 49; or(that, and(4 gt)) = 1 + 49 + 13 = 63, one `not` more = 64
  const n = (k) => and(...Array.from({ length: k }, () => gt("A", 1)));
  assert.doesNotThrow(() => make(F(not(or(n(16), n(4))))));
  assert.throws(() => make(F(not(not(or(n(16), n(4)))))), /more than 64 nodes/);
  assert.doesNotThrow(() => make(F(n(16))));
  refused(F(n(17)), "where.args", /takes 2 to 16/);
  refused(F(and(gt("A", 1))), "where.args", /takes 2 to 16/);
});

test("types: the top node is boolean, dates never mix with numbers, errors name the node", () => {
  const d = { dateFormats: [DATES[0]] };
  refused(F(col("A")), "where", /boolean/);
  refused(F(math("plus", col("A"), num(1))), "where", /boolean/);
  refused(F(cmp("gt", col("D"), num(1)), d), "where.right", /like the left side/);
  refused(F(cmp("gt", col("A"), { date: "2026-01-01" })), "where.right", /date column needs a dateFormats entry/);
  refused(F(cmp("gt", math("plus", col("D"), num(1)), num(1)), d), "where.left.args[0]", /must be a number, not a date/);
  refused(F(cmp("gt", { op: "daysBetween", from: col("A"), to: { date: "2026-01-01" } }, num(1))), "where.left.from", /must be a date/);
  refused(F(cmp("gt", gt("A", 1), num(1))), "where.left", /number or a date/);
  refused(F(and(col("A"), gt("A", 1))), "where.args[0]", /boolean/);
  refused(F(and(gt("A", 1), cmp("gt", col("A"), col("D"))), d), "where.args[1].right");
});

test("bad leaves and unknown shapes are refused at their path", () => {
  refused(F(cmp("gt", col("A"), num("5"))), "where.right.num", /finite number/);
  refused(F(cmp("gt", col("A"), num(Infinity))), "where.right.num");
  refused(F(cmp("gt", { date: "2026-02-30" }, { date: "2026-01-01" })), "where.left.date", /real date/);
  refused(F(cmp("gt", { date: "1/1/2026" }, { date: "2026-01-01" })), "where.left.date");
  refused(F(cmp("between", col("A"), num(1))), "where.op", /not a known formula op/);
  refused(F({ op: "gt", left: col("A") }), "where.right", /required/);
  refused(F({ ...gt("A", 1), extra: 1 }), "where.extra", /not a recognised/);
  refused(F(cmp("gt", { col: "A", num: 1 }, num(1))), "where.left.num", /not a recognised/);
  refused(F(cmp("gt", {}, num(1))), "where.left", /not a known formula node/);
  refused(F(cmp("gt", math("plus", col("A"), 5), num(1))), "where.left.args[1]", /formula node/);
  refused(F(cmp("gt", { op: "plus", args: [num(1)] }, num(1))), "where.left.args", /exactly 2/);
  refused(F({ op: "equals", col: "S", text: "" }), "where.text", /non-blank/);
  for (const phrase of ["", " late", "late ", "late  payment", "late\tpayment", "(late)", "x".repeat(101), 5]) refused(F({ op: "containsPhrase", col: "S", phrase }), "where.phrase");
  refused(F([{ column: "A", cmp: "gt", value: 1 }]), "where", /formula node/);
});

test("percent placement: only pct of percentOf, or compared directly with a percentColumns column", () => {
  const p = { percentColumns: [{ column: "P", as: "fraction" }] };
  refused(F(cmp("gt", col("A"), { percent: 5 })), "where.right", /percentColumns/);
  refused(F(cmp("gt", { percent: 5 }, { percent: 5 })), "where.left", /percentColumns/);
  refused(F(cmp("gt", math("plus", col("P"), num(0)), { percent: 5 }), p), "where.right", /percentColumns/);
  refused(F(cmp("gt", col("A"), math("plus", { percent: 5 }, num(1)))), "where.right.args[0]", /allowed only/);
  refused(F(cmp("gt", col("A"), { op: "percentOf", pct: num(5), of: col("A") })), "where.right.pct.num", /not a recognised/);
  refused(F(cmp("gt", col("A"), { op: "percentOf", pct: { percent: "5" }, of: col("A") })), "where.right.pct.percent");
  refused(F(gt("P", 1), p), "percentColumns", /no \{ percent \} node/);
  refused(F(cmp("gt", col("P"), { percent: 5 }), { percentColumns: [{ column: "P", as: "ratio" }] }), "percentColumns[0].as");
  refused(F(cmp("gt", col("P"), { percent: 5 }), { percentColumns: [...p.percentColumns, ...p.percentColumns] }), "percentColumns", /one entry per column/);
});

test("aggregate, tolerance, where, dateFormats, decimals and lang refusals", () => {
  refused(F(undefined), "where", /required unless aggregate/);
  refused(F(undefined, { aggregate: { fn: "median", column: "A" } }), "aggregate.fn");
  refused(F(undefined, { aggregate: { fn: "sum" } }), "aggregate.column", /required for sum/);
  refused(F(undefined, { aggregate: { fn: "sum", column: "D" }, dateFormats: [DATES[0]] }), "aggregate.column", /date column/);
  refused(F(undefined, { aggregate: { fn: "count", col: "A" } }), "aggregate.col");
  refused(F(cmp("gt", col("A"), { agg: "max" })), "where.right.column", /required for max/);
  refused(F(gt("A", 1), { tolerance: 1 }), "tolerance");
  refused(F(undefined, { aggregate: { fn: "count" }, tolerance: 1 }), "tolerance");
  assert.doesNotThrow(() => make(F(undefined, { aggregate: { fn: "sum", column: "A" }, tolerance: 1 })));
  refused(A(gt("A", 1), { tolerance: 1 }), "tolerance", /not a recognised/);
  refused(F(gt("A", 1), { allowEmpty: true }), "allowEmpty", /not a recognised/);
  refused(F(gt("A", 1), { dateFormats: [DATES[0]] }), "dateFormats", /does not read as a date/);
  refused(F(gt("A", 1), { decimals: [{ column: "B", decimal: "," }] }), "decimals", /does not read as a number/);
  refused(F(undefined, { aggregate: { fn: "count", column: "A" }, decimals: [{ column: "A", decimal: "," }] }), "decimals", /does not read as a number/);
  refused(F(gt("A", 1), { lang: "xx" }), "lang");
  const { where: _where, ...noWhere } = A(gt("A", 1));
  refused(noWhere, "where", /required/);
  // the old ops take none of the new fields
  for (const f of ["aggregate", "percentColumns", "lang"]) refused({ id: "x", rule: "cells", table: "t", claim: "c", op: "countIf", where: [{ column: "A", cmp: "gt", value: 1 }], [f]: "en" }, f, /not a recognised/);
});

test("an unknown column is stopped check-invalid, even when no row would read it; formulaRows says check-invalid", async () => {
  const empty = mk(["A"], []);
  const r = await run(F(gt("Nope", 1)), empty, { rows: [] });
  assert.equal(r.verdict, "stopped");
  assert.equal(r.fault.kind, "check-invalid");
  assert.equal(r.full.matches, undefined);
  assert.deepEqual(formulaRows(F(gt("Nope", 1)), { t: empty }), { ok: false, kind: "check-invalid" });
});

// --- the two claims ---------------------------------------------------------------------------------

test("rows claim: exact set, with today's gap kinds", async () => {
  const c = F(gt("A", 10));
  assert.equal((await run(c, T, { rows: [4, 3] })).verdict, "green");
  assert.deepEqual(kinds(await run(c, T, { rows: [3] })), ["rows-missing"]);
  assert.deepEqual(kinds(await run(c, T, { rows: [2, 3, 4] })), ["rows-extra"]);
  assert.deepEqual(kinds(await run(c, T, { rows: [3, 3, 4] })), ["rows-duplicated"]);
  assert.deepEqual(kinds(await run(c, T, { value: 2 })), ["claim-missing"]);
  assert.deepEqual(kinds(await run(c, T, { rows: [3, 4], value: 2 })), ["claim-malformed"]);
  assert.deepEqual(kinds(await run(c, T, { rows: ["3", "4"] })), ["claim-malformed"]);
});

test("value claim: count exact and counts rows without a column; sum/average/min/max with tolerance", async () => {
  const t = mk(["A", "B"], [["10", "x"], ["20", ""], ["", "y"], ["5", ""]]);
  const agg = (fn, column, extra = {}) => F(extra.where, { aggregate: { fn, ...(column ? { column } : {}) }, ...(extra.tolerance !== undefined ? { tolerance: extra.tolerance } : {}) });
  const green = async (c, value) => assert.equal((await run(c, t, { value })).verdict, "green", `${JSON.stringify(c.aggregate)} ${value}`);
  const red = async (c, value, kind = "value-mismatch") => assert.deepEqual(kinds(await run(c, t, { value })), [kind], `${JSON.stringify(c.aggregate)} ${value}`);
  await green(agg("count"), 4);
  await green(agg("count", "B"), 2);
  await red(agg("count"), 3);
  await green(agg("sum", "A"), 35);
  await green(agg("sum", "A"), 35.005);
  await red(agg("sum", "A"), 35.01);
  await green(agg("sum", "A", { tolerance: 1 }), 36);
  await green(agg("average", "A"), 11.67);
  await red(agg("average", "A"), 11.66);
  await green(agg("min", "A"), 5);
  await green(agg("max", "A"), 20);
  await green(agg("sum", "A", { where: gt("A", 9) }), 30);
  await green(agg("count", undefined, { where: gt("A", 9) }), 2);
  await green(agg("sum", "A", { where: gt("A", 99) }), 0);
  await green(agg("count", undefined, { where: gt("A", 99) }), 0);
  for (const fn of ["average", "min", "max"]) await red(agg(fn, "A", { where: gt("A", 99) }), 0, "no-values");
  assert.deepEqual(kinds(await run(agg("sum", "A"), t, { rows: [2] })), ["claim-missing"]);
});

test("top-level aggregate: an unreadable cell on a matching row is red unreadable-cell, like sum; a row outside where is not read", async () => {
  const t = mk(["A", "B"], [["1", "10"], ["abc", "20"], ["2", "1"]]);
  const all = F(undefined, { aggregate: { fn: "sum", column: "A" } });
  const r = await run(all, t, { value: 3 });
  assert.deepEqual(kinds(r), ["unreadable-cell"]);
  assert.deepEqual(r.gaps[0].items, ["3:A"]);
  assert.equal("value" in formulaRows(all, { t }), false);
  assert.equal((await run(F(cmp("lt", col("B"), num(15)), { aggregate: { fn: "sum", column: "A" } }), t, { value: 3 })).verdict, "green");
});

test("a sum of long-decimal cells is the exact sum, in lowest terms once the denominator is long", () => {
  const gcd = (a, b) => (b === 0n ? (a < 0n ? -a : a) : gcd(b, a % b));
  const dec = (neg, int, frac) => ({ neg, int, frac });
  const long = "0".repeat(398) + "1";
  const cells = [dec(false, "0", long), dec(false, "123", "45"), dec(true, "7", "5"), dec(false, "0", "9".repeat(399)), dec(true, "0", long), dec(false, "0", "5".repeat(40)), dec(true, "900000", "")];
  for (let start = 0; start < cells.length; start++) {
    let sum = null;
    let scaled = 0n; // the oracle: every cell over one shared 10^399
    for (const c of [...cells.slice(start), ...cells.slice(0, start)]) {
      const v = BigInt(c.int + c.frac.padEnd(399, "0"));
      scaled += c.neg ? -v : v;
      sum = sum === null ? ratOfDec(c) : addDecimalRat(sum, ratOfDec(c));
      assert.equal(sum.n * 10n ** 399n, scaled * sum.d, "same value");
      if (sum.d > 1n << 64n) assert.equal(gcd(sum.n, sum.d), 1n, "lowest terms");
      assert.ok(sum.d > 0n);
    }
  }
});

test("{ agg } leaf: whole table or range, computed exactly; empty sum and count are 0, empty average/min/max and unreadable are unknown", () => {
  const t = mk(["A"], [["1"], ["2"], ["6"], [""]]);
  const leaf = (fn, extra) => formulaRows(F(cmp("gt", col("A"), { agg: fn, ...(fn === "count" ? {} : { column: "A" }) }), extra), { t });
  assert.deepEqual(leaf("average").rows, [4], "average of 1,2,6 is 3");
  assert.deepEqual(leaf("min").rows, [3, 4]);
  assert.deepEqual(leaf("max").rows, []);
  assert.deepEqual(leaf("count").rows, [4], "count of rows is 4, blank row included");
  assert.deepEqual(leaf("average", { range: { from: 2, to: 3 } }).rows, [3], "average over the range only");
  const blanks = mk(["A", "Z"], [["1", ""], ["2", ""]]);
  const vs = (fn) => formulaRows(F(cmp("gt", col("A"), { agg: fn, column: "Z" })), { t: blanks });
  assert.deepEqual(vs("sum").rows, [2, 3], "sum of no values is 0");
  for (const fn of ["average", "min", "max"]) assert.deepEqual(vs(fn), { ok: true, rows: [], unknown: [2, 3], bad: [] }, fn);
  const bad = mk(["A", "Z"], [["1", "x"], ["2", "3"]]);
  assert.deepEqual(formulaRows(F(cmp("gt", col("A"), { agg: "sum", column: "Z" })), { t: bad }), { ok: true, rows: [], unknown: [2, 3], bad: [{ row: 2, column: "Z", kind: "unreadable" }] });
});

// --- three-valued ------------------------------------------------------------------------------------

// row 2: A readable and true; row 3: A blank; rows 4-6: A unreadable; row 7: A readable and false; C is 0 in every row
const U = mk(["A", "B", "C"], [["9", "1", "0"], ["", "1", "0"], ["abc", "1", "0"], ["15%", "1", "0"], ["1E-05", "1", "0"], ["1", "1", "0"]]);
const aTrue = gt("A", 5);
const divZero = cmp("gt", math("divide", col("B"), col("C")), num(0));
const T1 = gt("B", 0); // always true
const F1 = gt("B", 5); // always false

test("formula: a blank, unreadable or divide-by-zero comparison is unknown, under not / and / or (Kleene)", () => {
  const got = (where) => {
    const r = formulaRows(F(where), { t: U });
    return [r.rows, r.unknown];
  };
  const unk = [3, 4, 5, 6];
  assert.deepEqual(got(aTrue), [[2], unk]);
  assert.deepEqual(got(not(aTrue)), [[7], unk], "not unknown is unknown, never true");
  assert.deepEqual(got(not(not(aTrue))), [[2], unk]);
  assert.deepEqual(got(and(aTrue, T1)), [[2], unk]);
  assert.deepEqual(got(and(aTrue, F1)), [[], []], "false and unknown is false");
  assert.deepEqual(got(not(and(aTrue, F1))), [[2, 3, 4, 5, 6, 7], []]);
  assert.deepEqual(got(or(aTrue, T1)), [[2, 3, 4, 5, 6, 7], []], "true or unknown is true");
  assert.deepEqual(got(or(aTrue, F1)), [[2], unk]);
  assert.deepEqual(got(and(F1, aTrue)), [[], []], "order does not matter");
  const all = [2, 3, 4, 5, 6, 7];
  assert.deepEqual(got(divZero), [[], all]);
  assert.deepEqual(got(not(divZero)), [[], all]);
  assert.deepEqual(got(or(divZero, T1)), [all, []]);
  assert.deepEqual(got(and(divZero, F1)), [[], []]);
  assert.deepEqual(got(cmp("gt", math("plus", col("A"), num(1)), num(0))), [[2, 7], unk], "math keeps unknown");
  assert.deepEqual(got(cmp("gt", pct(10, col("A")), num(0))), [[2, 7], unk]);
  assert.deepEqual(got({ op: "isEmpty", col: "A" }), [[3], []], "isEmpty is never unknown");
  assert.deepEqual(got({ op: "equals", col: "A", text: "abc" }), [[4], [3]], "text ops: only a blank is unknown");
  assert.deepEqual(got({ op: "containsPhrase", col: "A", phrase: "abc" }), [[4], [3]]);
  const dates = mk(["D"], [["2026-01-01"], [""], ["2026-13-01"]]);
  const r = formulaRows(F(cmp("gt", col("D"), { date: "2025-01-01" }), { dateFormats: [DATES[0]] }), { t: dates });
  assert.deepEqual([r.rows, r.unknown], [[2], [3, 4]]);
});

test("formulaAll: unknown is red; allowEmpty excuses ONLY rows unknown because of a blank", async () => {
  const failed = async (where, allowEmpty) => {
    const r = await run(A(where, allowEmpty ? { allowEmpty: true } : {}), U);
    if (r.verdict === "green") return [];
    assert.equal(r.verdict, "red", JSON.stringify(r.fault));
    return r.gaps.find((g) => g.kind === "formula-failed").items.map(Number);
  };
  assert.deepEqual(await failed(aTrue, false), [3, 4, 5, 6, 7]);
  assert.deepEqual(await failed(aTrue, true), [4, 5, 6, 7], "the blank row 3 is excused; unreadable rows are not");
  assert.deepEqual(await failed(not(aTrue), true), [2, 4, 5, 6]);
  assert.deepEqual(await failed(or(aTrue, T1), false), [], "a true row is green even with an unreadable cell in it");
  assert.deepEqual(await failed(and(aTrue, F1), true), [2, 3, 4, 5, 6, 7], "false stays red");
  assert.deepEqual(await failed(divZero, true), [2, 3, 4, 5, 6, 7], "divide by zero is never excused");
  // one unknown from a blank AND one from a divide by zero on the same row: not excused
  assert.deepEqual(await failed(and(aTrue, divZero), true), [2, 3, 4, 5, 6, 7]);
  assert.deepEqual(await failed(or(aTrue, divZero), true), [3, 4, 5, 6, 7]);
  const blankAgg = mk(["A", "Z"], [["1", ""]]);
  const c = A(cmp("gt", col("A"), { agg: "max", column: "Z" }), { allowEmpty: true });
  assert.equal((await run(c, blankAgg)).verdict, "green", "an aggregate over only blanks is a blank cause");
});

test("formulaAll: the gap names rows only, renders, honours range, and runTableChecks agrees", async () => {
  const c = A(gt("A", 15), { range: { from: 3, to: 4 } });
  assert.equal((await run(c, T)).verdict, "green");
  const r = await run(A(gt("A", 15)), T);
  assert.deepEqual(r.gaps[0].items, ["2"]);
  assert.match(renderGaps(r.gaps), /rows where the formula is not true: "?2/);
  assert.equal(runTableChecks(make(A(gt("A", 15)), T), "cp", { t: T })[0].verdict, "red");
  assert.equal((await run(A(gt("A", 1)), mk(["A"], []))).verdict, "green", "no rows: true on every row");
});

// --- exact math ---------------------------------------------------------------------------------------

test("exact ties: 'at least N% over budget' over budgets 1..2000 and percents 1..50 is exact, where floats misread", () => {
  const atLeast = (p) => cmp("gte", col("Spend"), math("plus", col("Budget"), pct(p, col("Budget"))));
  const hundredths = (n) => `${Math.floor(n / 100)}.${String(n % 100).padStart(2, "0")}`;
  let floatMisreads = 0;
  for (let p = 1; p <= 50; p++) {
    const data = [];
    for (let b = 1; b <= 2000; b++) {
      data.push([hundredths(b * (100 + p)), String(b)]); // the exact tie: matches
      data.push([hundredths(b * (100 + p) - 1), String(b)]); // one cent short: does not
      const spend = Number(data[data.length - 2][0]);
      if (!(spend >= b * (1 + p / 100))) floatMisreads++;
    }
    const t = mk(["Spend", "Budget"], data);
    const r = formulaRows(F(atLeast(p)), { t });
    assert.equal(r.rows.length, 2000, `percent ${p}`);
    assert.ok(r.rows.every((row) => row % 2 === 0), `percent ${p}: a near miss matched`);
  }
  assert.ok(floatMisreads > 100, `the grid must be one a float misreads (${floatMisreads})`);
});

test("exact ties: a sum of tenths equals its literal and a product equals the cell", () => {
  const t = mk(["A", "B", "C"], [["0.1", "0.2", "0.3"], ["1.14", "1", "1.14"]]);
  assert.deepEqual(rowsOf(cmp("eq", math("plus", col("A"), col("B")), col("C")), {}, t), [2]);
  assert.deepEqual(rowsOf(cmp("eq", math("times", col("B"), num(1.14)), col("C")), {}, t), [3]);
});

test("a number cell of more than 400 digits is unreadable", () => {
  const t = mk(["A"], [[`0.${"0".repeat(398)}1`], [`0.${"0".repeat(400)}1`]]);
  assert.deepEqual(formulaRows(F(gt("A", 0)), { t }), { ok: true, rows: [2], unknown: [3], bad: [{ row: 3, column: "A", kind: "unreadable" }] });
});

// --- formulaRows vs the check --------------------------------------------------------------------------

/** formulaRows' `bad` items are exactly the check's `unreadable-cell` and `div-zero` gap items (a gap shows 20 and counts the rest). */
const sameBad = (got, r, label) => {
  for (const [kind, gapKind, item] of [["unreadable", "unreadable-cell", (b) => `${b.row}:${b.column}`], ["divide-by-zero", "div-zero", (b) => String(b.row)]]) {
    const want = got.bad.filter((b) => b.kind === kind).map(item);
    const gap = r.gaps.find((g) => g.kind === gapKind);
    assert.deepEqual(gap?.items ?? [], want.slice(0, 20), `${kind} ${label}`);
    assert.equal(gap?.itemsTotal, want.length > 20 ? want.length : undefined, `${kind} ${label}`);
  }
};

test("formulaRows and checkStep give the same rows, unknown and value on random trees and tables", async () => {
  let seed = 93;
  const rnd = (n) => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return Math.floor((seed / 2147483648) * n);
  };
  const cells = ["", "0", "1", "2", "3", "10", "-4", "0.5", "abc", "5%"];
  const value = (d) => {
    const k = rnd(d > 2 ? 3 : 6);
    if (k === 0) return col("A");
    if (k === 1) return col("B");
    if (k === 2) return num(rnd(7) - 2);
    if (k === 3) return pct(rnd(100), value(d + 1));
    if (k === 4) return { agg: ["sum", "average", "max"][rnd(3)], column: "A" };
    return math(["plus", "minus", "times", "divide"][rnd(4)], value(d + 1), value(d + 1));
  };
  const cond = (d) => {
    const k = rnd(d > 2 ? 2 : 5);
    if (k === 0) return cmp(["gt", "gte", "lt", "lte", "eq"][rnd(5)], value(d), value(d));
    if (k === 1) return { op: "isEmpty", col: "B" };
    if (k === 2) return not(cond(d + 1));
    return (k === 3 ? and : or)(cond(d + 1), cond(d + 1));
  };
  let compared = 0;
  let valued = 0;
  let reddened = 0;
  for (let i = 0; i < 200; i++) {
    const t = mk(["A", "B"], Array.from({ length: 1 + rnd(6) }, () => [cells[rnd(cells.length)], cells[rnd(cells.length)]]));
    const fn = ["count", "sum", "average", "min", "max", null, null][rnd(7)];
    const check = F(cond(0), fn ? { aggregate: { fn, ...(fn === "count" ? {} : { column: "A" }) } } : {});
    let rubric;
    try { rubric = make(check, t); } catch (e) { assert.match(e.message, /nodes|deeper/); continue; }
    const got = formulaRows(check, { t }, rubric.inputs);
    assert.equal(got.ok, true);
    const claim = fn ? { value: got.value ?? 12345 } : { rows: got.rows };
    const r = await checkStep(rubric, "cp", { answer: claim }, { tables: { t } });
    assert.deepEqual(r.full.matches, [{ check: "f", rows: got.rows, unknown: got.unknown }]);
    sameBad(got, r, JSON.stringify([check, t]));
    if (got.bad.length === 0 && (!fn || got.value !== undefined)) assert.equal(r.verdict, "green", `${JSON.stringify(check)} ${JSON.stringify(r.gaps)}`);
    else assert.equal(r.verdict, "red");
    if (got.bad.length) {
      reddened++;
      assert.equal("value" in got, false);
    }
    if (fn && got.value !== undefined) {
      valued++;
      assert.equal(r.full.expected[0].value, got.value);
    }
    compared++;
  }
  assert.ok(compared > 150 && valued > 20 && reddened > 30, `${compared} ${valued} ${reddened}`);
});

test("formulaRows: table-invalid, sha-mismatch (only with inputs), check-invalid; never throws; does not mutate", () => {
  const c = F(gt("A", 10));
  const inputs = [{ name: "t", sha256: tableSha(T) }];
  const before = JSON.stringify([c, T]);
  assert.deepEqual(formulaRows(c, { t: T }, inputs), { ok: true, rows: [3, 4], unknown: [], bad: [] });
  assert.equal(JSON.stringify([c, T]), before);
  const other = mk(["A"], [["11"]]);
  assert.deepEqual(formulaRows(c, { t: other }, inputs), { ok: false, kind: "sha-mismatch" });
  assert.equal(formulaRows(c, { t: other }).ok, true);
  for (const tables of [undefined, null, {}, { t: null }, { t: { header: ["A"], rows: [{ rowNumber: 1, cells: ["1"] }] } }, Object.create({ t: T })]) {
    assert.deepEqual(formulaRows(c, tables), { ok: false, kind: "table-invalid" });
  }
  const loop = { op: "not" };
  loop.arg = loop;
  const throwing = { get op() { throw new Error("x"); } };
  for (const bad of [null, 5, "f", {}, throwing, F(loop), F(() => 1), { ...c, rule: "table" }, { ...c, op: "countIf" }, F(undefined)]) {
    assert.deepEqual(formulaRows(bad, { t: T }), { ok: false, kind: "check-invalid" });
  }
  assert.deepEqual(formulaRows(c, { t: T }, "nope"), { ok: false, kind: "check-invalid" });
});

// --- marks -------------------------------------------------------------------------------------------

test("full.matches: on green and red, absent otherwise, never in gaps or the audit line; capped at 100,000 over the call", async () => {
  const t = mk(["A"], [["1"], [""], ["3"]]);
  const want = [{ check: "f", rows: [4], unknown: [3] }];
  assert.deepEqual((await run(F(gt("A", 2)), t, { rows: [4] })).full.matches, want);
  assert.deepEqual((await run(F(gt("A", 2)), t, { rows: [] })).full.matches, want);
  assert.deepEqual((await run(F(gt("A", 2)), t, "nonsense")).full.matches, want, "a red from the claim still carries the marks");
  const old = await run({ id: "c", rule: "cells", table: "t", claim: "answer", op: "rowCount" }, t, { value: 3 });
  assert.equal("matches" in old.full, false);

  const big = mk(["A"], Array.from({ length: 60_000 }, (_, i) => [i % 3 === 0 ? "" : "1"]));
  const rubric = createRubric(spec([A(gt("A", 0), { allowEmpty: true }), { ...A(gt("A", 0)), id: "b" }], big));
  const r = await checkStep(rubric, "cp", { x: 1 }, { tables: { t: big } });
  const [first, second] = r.full.matches;
  assert.equal(first.rows.length, 40_000);
  assert.equal(first.unknown.length, 20_000);
  assert.equal("rowsTotal" in first, false);
  assert.equal(second.rows.length + second.unknown.length, 40_000);
  assert.equal(second.rows.length, 40_000);
  assert.equal(second.unknownTotal, 20_000);

  const dir = await makeTmpDir();
  try {
    const paths = uniquePaths(dir);
    const gate = new Gate({ audit: { path: paths.auditPath }, runId: paths.runId, rubric: { spec: make(F(gt("A", 2)), t), sha256: rubricSha(spec([F(gt("A", 2))], t)), advanceOn: ["done"] }, tools: { allowlist: ["*"] } });
    await gate.init();
    const res = await gate.checkStep("cp", { answer: { rows: [2] } }, { tables: { t } });
    assert.deepEqual(res.full.matches, want);
    const log = fs.readFileSync(paths.auditPath, "utf8");
    assert.ok(log.includes("rows-missing"));
    assert.ok(!log.includes("matches") && !log.includes("unknown\":["), log);
  } finally {
    await cleanup(dir);
  }
});

// --- grounding ----------------------------------------------------------------------------------------

test("groundedLiterals: a % number grounds only a percent leaf, and only a % number grounds one", () => {
  const five = F(gt("A", 5));
  assert.deepEqual(groundedLiterals(five, "more than 5% over"), { ok: false, missing: [{ path: "where.right.num", kind: "number", value: 5 }] });
  assert.equal(groundedLiterals(five, "more than 5 % over").ok, false);
  assert.equal(groundedLiterals(five, "more than 5 over").ok, true);
  assert.equal(groundedLiterals(five, "5% of the items, or more than 5").ok, true);
  const p = F(cmp("gt", col("A"), pct(5, col("B"))));
  for (const text of ["at least 5% over", "at least 5 % over"]) assert.equal(groundedLiterals(p, text).ok, true, text);
  assert.deepEqual(groundedLiterals(p, "at least 5 over").missing, [{ path: "where.right.pct.percent", kind: "percent", value: 5 }]);
  // the old ops keep today's reading
  assert.equal(groundedLiterals({ op: "countIf", where: [{ column: "A", cmp: "gt", value: 5 }] }, "more than 5% over").ok, true);
});

test("groundedLiterals: the caller's number words ground only in their role, at word edges", () => {
  const words = [{ word: "half", percent: 50 }, { word: "twice", num: 2 }];
  const half = F(cmp("lt", col("A"), pct(50, col("B"))));
  assert.equal(groundedLiterals(half, "under Half of it", words).ok, true);
  assert.equal(groundedLiterals(half, "under half of it").ok, false, "bareguard keeps no word table");
  assert.equal(groundedLiterals(half, "on behalf of them", words).ok, false);
  assert.equal(groundedLiterals(F(gt("A", 50)), "under half of it", words).ok, false, "a percent word is not a plain number");
  const twice = F(cmp("gt", col("A"), math("times", col("B"), num(2))));
  assert.equal(groundedLiterals(twice, "more than twice the rent", words).ok, true);
  assert.equal(groundedLiterals(F(cmp("gt", col("A"), math("times", num(2), col("B")))), "more than twice the rent", words).ok, true);
  assert.equal(groundedLiterals(F(gt("A", 2)), "more than twice the rent", words).ok, false, "a num word is not a compare bound");
  assert.equal(groundedLiterals(F(cmp("gt", col("A"), math("plus", col("B"), num(2)))), "twice", words).ok, false);
  for (const bad of [null, "x", [null, 5, {}, { word: 5 }, { word: "twice", num: "2" }, { word: "", num: 2 }], new Proxy([], { get() { throw new Error("x"); } })]) {
    assert.equal(groundedLiterals(twice, "twice", bad).ok, false);
  }
});

test("groundedLiterals: text and phrase must be said, at word edges, ignoring case", () => {
  const c = F(or({ op: "equals", col: "S", text: "Late" }, { op: "containsPhrase", col: "S", phrase: "not paid" }));
  assert.equal(groundedLiterals(c, "rows that are late or NOT  paid").ok, true);
  assert.deepEqual(groundedLiterals(c, "rows that are lately unpaid").missing, [
    { path: "where.args[0].text", kind: "text", value: "Late" },
    { path: "where.args[1].phrase", kind: "text", value: "not paid" },
  ]);
});

test("groundedLiterals: dates as written need a signed lang; their digits are then not numbers", () => {
  const c = (lang, extra = []) => F(and(cmp("lt", col("D"), { date: "2026-12-01" }), gt("A", 0), ...extra), { dateFormats: [DATES[0]], ...(lang ? { lang } : {}) });
  const text = "over 0, before 1 December 2026";
  assert.equal(groundedLiterals(c("en"), text).ok, true);
  assert.equal(groundedLiterals(c("en"), "over 0, before December 1, 2026").ok, true);
  assert.equal(groundedLiterals(c("de"), "over 0, before 1. Dezember 2026").ok, true);
  assert.equal(groundedLiterals(c(), "over 0, before 2026-12-01").ok, true);
  assert.deepEqual(groundedLiterals(c(), text).missing.map((m) => m.kind), ["date"]);
  assert.deepEqual(groundedLiterals(c("de"), text).missing.map((m) => m.kind), ["date"]);
  assert.deepEqual(groundedLiterals(c("en", [gt("A", 2026)]), text).missing.map((m) => m.value), [2026]);
  assert.equal(groundedLiterals(c(undefined, [gt("A", 2026)]), text).missing.length, 1, "without lang 2026 is a bare number, the date is missing");
  assert.doesNotThrow(() => make(c("en")));
});

test("groundedLiterals: never throws on a hostile tree", () => {
  const loop = { op: "not" };
  loop.arg = loop;
  const throwing = { get op() { throw new Error("x"); } };
  for (const where of [loop, throwing, null, 5, [], and(...Array(40).fill(gt("A", 1)))]) {
    const r = groundedLiterals(F(where) ?? { op: "formula", where }, "1");
    assert.ok(Array.isArray(r.missing));
  }
  assert.equal(groundedLiterals({ op: "formula", where: loop }, "1").missing[0].kind, "invalid");
  assert.equal(groundedLiterals(F(gt("A", 1)), 5).why, "not-a-string");
});

// --- drafter surface ------------------------------------------------------------------------------------

test("checkSchema without formula: true is exactly the 0.44.0 output (pin generated from main by git archive)", () => {
  const pin = JSON.parse(fs.readFileSync(new URL("./fixtures/check-schema-0.44.0.json", import.meta.url), "utf8"));
  const args = { rules: ["cells", "table"], columns: ["A", "B"], tables: ["t"] };
  for (const extra of [{}, { formula: false }, { formula: undefined }]) {
    const s = checkSchema({ ...args, ...extra });
    assert.deepEqual(s, pin, JSON.stringify(extra));
    assert.equal(JSON.stringify(s), JSON.stringify(pin), "key order too");
  }
  assert.notDeepEqual(checkSchema({ ...args, formula: true }), pin);
  for (const formula of [1, "true", null]) assert.throws(() => checkSchema({ ...args, formula }), /formula must be a boolean/);
});

test("checkSchema formula: true validates every bareloop fixture check, trees included", () => {
  const fx = JSON.parse(fs.readFileSync(new URL("./fixtures/formula-bareloop.json", import.meta.url), "utf8"));
  let trees = 0;
  for (const job of fx.jobs) {
    const s = checkSchema({ rules: ["cells", "table"], columns: job.table.header, tables: ["t"], formula: true });
    for (const rule of job.rules) {
      for (const check of [rule.ref, ...rule.replies]) {
        assert.deepEqual(validate(s, check), [], check.id);
        if (check.where) trees++;
      }
    }
  }
  assert.ok(trees >= 80, `${trees}`);
});

test("checkSchema offers the tree: what it accepts createRubric accepts, and it refuses the listed misshapes", () => {
  const s = checkSchema({ rules: ["cells", "table"], columns: ["A", "B", "S", "P"], tables: ["t"], formula: true });
  const good = [
    F(and(gt("A", 1), not({ op: "isEmpty", col: "B" }))),
    F(cmp("gt", col("P"), { percent: 5 }), { percentColumns: [{ column: "P", as: "points" }] }),
    F(cmp("gt", { agg: "count" }, pct(5, math("plus", col("A"), { agg: "sum", column: "B" }))), { aggregate: { fn: "count" } }),
    F(undefined, { aggregate: { fn: "max", column: "A" } }),
    A(or({ op: "equals", col: "S", text: "x" }, { op: "containsPhrase", col: "S", phrase: "x y" }), { allowEmpty: true, lang: "en" }),
  ];
  for (const c of good) {
    assert.deepEqual(validate(s, c), [], JSON.stringify(c));
    assert.doesNotThrow(() => make(c));
  }
  const bad = [
    F(cmp("gt", col("A"), { percent: 5, extra: 1 })),
    F(cmp("gt", math("plus", col("A"), { percent: 5 }), num(1))),
    F(cmp("between", col("A"), num(1))),
    F({ op: "and", args: [gt("A", 1)] }),
    F({ op: "containsPhrase", col: "S", phrase: "x".repeat(101) }),
    F(undefined, { aggregate: { fn: "sum" } }),
    F(cmp("gt", { agg: "sum" }, num(1))),
  ];
  for (const c of bad) {
    assert.notDeepEqual(validate(s, c), [], JSON.stringify(c));
    assert.throws(() => make(c), undefined, JSON.stringify(c));
  }
  // a column that is not in the header: the schema refuses it, createRubric cannot (no table); checkTables and checkStep do
  assert.notDeepEqual(validate(s, F(cmp("gt", col("Nope"), num(1)))), []);
});

test("claimSchema follows the aggregate; checkTables names a missing column inside the tree", () => {
  assert.deepEqual(Object.keys(claimSchema(F(gt("A", 1))).properties), ["rows"]);
  assert.equal(claimSchema(F(undefined, { aggregate: { fn: "count" } })).properties.value.type, "integer");
  assert.equal(claimSchema(F(undefined, { aggregate: { fn: "sum", column: "A" } })).properties.value.type, "number");
  const t = mk(["A"], [["1"]]);
  const check = F(and(gt("A", 1), cmp("gt", col("Nope"), { agg: "sum", column: "Gone" })), { aggregate: { fn: "sum", column: "Lost" } });
  assert.deepEqual(checkTables(spec([check], t), { t }).map((p) => [p.kind, p.field, p.column]), [
    ["not-a-column", "where.args[1].left.col", "Nope"],
    ["not-a-column", "where.args[1].right.column", "Gone"],
    ["not-a-column", "aggregate.column", "Lost"],
  ]);
});

test("existing checks keep their rubricSha (value computed on main before this ruling)", () => {
  const old = { schema: 1, goal: "pin", inputs: [{ name: "t", sha256: "a".repeat(64) }], checkpoints: { cp: { gating: true, checks: [
    { id: "a", rule: "cells", table: "t", claim: "c", op: "rows", where: [{ column: "Amount", cmp: "gt", value: 500 }] },
    { id: "b", rule: "table", table: "t", op: "noDuplicates", column: "Id" },
  ] } } };
  assert.equal(rubricSha(old), "a992dd909ab2766a6046ebc82f716ee3cb31ac940bfde872f9678dfb27c7ec3d");
});

// --- bareloop's test 2: real AI replies and hand-checked answers ------------------------------------

test("bareloop test 2: every reference formula and all 72 live AI formulas give the hand answers on both sheets, and their literals are grounded", async () => {
  const fx = JSON.parse(fs.readFileSync(new URL("./fixtures/formula-bareloop.json", import.meta.url), "utf8"));
  const words = [{ word: "half", percent: 50 }, { word: "quarter", percent: 25 }, { word: "twice", num: 2 }, { word: "double", num: 2 }];
  let verdicts = 0;
  for (const job of fx.jobs) {
    for (const rule of job.rules) {
      for (const check of [rule.ref, ...rule.replies]) {
        for (const [t, want] of [[job.table, rule.source], [job.twin, rule.twin]]) {
          const r = await checkStep(make(check, t), "cp", { answer: rule.kind === "value" ? { value: Number(want) } : { rows: want } }, { tables: { t } });
          if (check.rule === "cells") assert.equal(r.verdict, "green", `${check.id} ${JSON.stringify(r.gaps)}`);
          else assert.deepEqual(r.gaps[0].items.map(Number), want, check.id); // the rows that break an "every row" rule
          verdicts++;
        }
        if (check.op !== "noDuplicates") {
          const g = groundedLiterals({ lang: "en", ...check }, `${job.job}\n${rule.text}`, words);
          assert.deepEqual(g.missing, [], check.id);
        }
      }
    }
  }
  assert.equal(verdicts, 192);
});

// --- one gate for createRubric and formulaRows (tree depth is in NODES, not JSON levels) ----------------

const LEAF = { op: "isEmpty", col: "A" };
const nest = (start, levels, step) => {
  let v = start;
  for (let i = 0; i < levels; i++) v = step(v);
  return v;
};
// each builds a `where` whose tree is exactly `d` nodes deep, the chain made of ONE op kind
const AT_DEPTH = {
  and: (d) => nest(LEAF, d - 1, (w) => and(w, LEAF)),
  or: (d) => nest(LEAF, d - 1, (w) => or(LEAF, w)),
  not: (d) => nest(LEAF, d - 1, not),
  plus: (d) => cmp("gt", nest(num(1), d - 2, (v) => math("plus", v, num(1))), num(0)),
  minus: (d) => cmp("gt", nest(num(1), d - 2, (v) => math("minus", num(1), v)), num(0)),
  times: (d) => cmp("gt", nest(num(1), d - 2, (v) => math("times", v, num(1))), num(0)),
  divide: (d) => cmp("gt", nest(num(1), d - 2, (v) => math("divide", v, num(1))), num(0)),
  percentOf: (d) => cmp("gt", nest(col("A"), d - 2, (v) => pct(5, v)), num(0)),
  // daysBetween gives a number, so it cannot nest in itself: it sits at the bottom of a `plus` chain
  daysBetween: (d) => cmp("gt", nest({ op: "daysBetween", from: { date: "2026-01-01" }, to: { date: "2026-01-02" } }, d - 3, (v) => math("plus", v, num(1))), num(0)),
};
const bothSay = (check, t) => {
  let made = null;
  try {
    make(check, t);
  } catch (e) {
    made = e;
  }
  return { made, rows: formulaRows(check, { t }) };
};

test("depth 8 is accepted and depth 9 refused, by createRubric AND formulaRows, for every op kind", () => {
  const t = mk(["A"], [["1"]]);
  for (const [name, build] of Object.entries(AT_DEPTH)) {
    for (const [rule, check] of [["cells", F(build(8))], ["table", A(build(8))]]) {
      const got = bothSay(check, t);
      assert.equal(got.made, null, `${name} ${rule}: ${got.made?.message}`);
      assert.equal(got.rows.ok, true, `${name} ${rule}`);
    }
    const deeper = bothSay(F(build(9)), t);
    assert.match(deeper.made?.message ?? "accepted", /the tree is deeper than 8/, name);
    assert.match(deeper.made.path, /^spec\.checkpoints\.cp\.checks\[0\]\.where(\.[a-z]+(\[\d\])?){8}$/, name);
    assert.deepEqual(deeper.rows, { ok: false, kind: "check-invalid" }, name);
  }
});

test("the widest legal trees pass both: 16 args, 64 nodes, and 64 nodes at depth 8", () => {
  const t = mk(["A"], [["1"]]);
  const wide = (k) => and(...Array.from({ length: k }, () => gt("A", 0)));
  const sixtyFour = not(or(wide(16), wide(4)));
  const deepAndWide = nest(wide(16), 5, (w) => and(w, LEAF)); // wide(16) is depth 3, so depth 8; 49 + 5 * 2 = 59 nodes
  for (const where of [wide(16), sixtyFour, deepAndWide]) {
    const got = bothSay(F(where), t);
    assert.equal(got.made, null, got.made?.message);
    assert.equal(got.rows.ok, true);
  }
  assert.equal(claimSchema(F(AT_DEPTH.and(8))).required[0], "rows");
  assert.deepEqual(checkTables(spec([F(AT_DEPTH.plus(8))], t), { t }), []);
});

test("what createRubric will not copy, formulaRows refuses too", () => {
  class Node { constructor() { this.op = "isEmpty"; this.col = "A"; } }
  const t = mk(["A"], [["1"]]);
  for (const check of [F(new Node()), F(gt("A", 0), { range: undefined }), F(gt("A", 0), { text: () => 1 })]) {
    const got = bothSay(check, t);
    assert.notEqual(got.made, null);
    assert.deepEqual(got.rows, { ok: false, kind: "check-invalid" });
  }
});

test("the snapshot limit still refuses cycles, 10,000-deep objects, and everything outside a formula `where` as before", () => {
  const t = mk(["A"], [["1"]]);
  const deep = (n) => nest(1, n, (v) => ({ x: v }));
  const loop = { op: "not" };
  loop.arg = loop;
  const selfCheck = { id: "f", rule: "cells", table: "t", claim: "c", op: "formula" };
  selfCheck.where = selfCheck; // a cycle through `where`: the extension applies once only
  for (const check of [F(loop), F(deep(10_000)), selfCheck, F(gt("A", 0), { aggregate: deep(12) })]) {
    const got = bothSay(check, t);
    assert.match(got.made?.message ?? "accepted", /nested too deeply \(or cyclic\)/);
    assert.deepEqual(got.rows, { ok: false, kind: "check-invalid" });
  }
  // a non-formula check keeps the limit of 16 levels: the check is at level 4, so a `where` value deep(n) bites from n = 12
  const old = (value) => ({ id: "c", rule: "cells", table: "t", claim: "c", op: "countIf", where: value });
  assert.throws(() => make(old(deep(11)), t), /where must be a list/);
  assert.throws(() => make(old(deep(12)), t), /nested too deeply/);
  assert.throws(() => rubricSha(spec([old(deep(12))], t)), /nested too deeply/);
});

// --- BAD and deciding is red; BLANK is quiet (formula and formulaAll) ----------------------------------

// row 2 reads fine; row 3 blank; row 4 unreadable; row 5 reads fine but Z is 0
const Q = mk(["A", "Z", "B"], [["9", "1", "1"], ["", "1", "2"], ["abc", "1", "4"], ["7", "0", "8"]]);
const badA = { row: 4, column: "A", kind: "unreadable" };
const CLAIMS = [
  [undefined, { rows: [2, 5] }],
  [{ fn: "count" }, { value: 2 }],
  [{ fn: "sum", column: "B" }, { value: 9 }],
  [{ fn: "average", column: "B" }, { value: 4.5 }],
  [{ fn: "min", column: "B" }, { value: 1 }],
  [{ fn: "max", column: "B" }, { value: 8 }],
];

test("formula: an unreadable cell that decides is red unreadable-cell in every claim kind, though the claim itself is right", async () => {
  for (const [aggregate, claim] of CLAIMS) {
    const check = F(gt("A", 5), aggregate ? { aggregate } : {});
    const r = await run(check, Q, claim);
    assert.deepEqual(kinds(r), ["unreadable-cell"], JSON.stringify([aggregate, r.gaps]));
    assert.deepEqual(r.gaps[0].items, ["4:A"]);
    assert.deepEqual(r.full.matches[0].unknown, [3, 4], "the marks stay");
    const got = formulaRows(check, { t: Q });
    assert.deepEqual(got, { ok: true, rows: [2, 5], unknown: [3, 4], bad: [badA] });
  }
});

test("formula: a divide by zero that decides is red div-zero with the row, in every claim kind", async () => {
  const where = cmp("gt", math("divide", col("B"), col("Z")), num(0));
  for (const [aggregate, claim] of [[undefined, { rows: [2, 3, 4] }], [{ fn: "count" }, { value: 3 }], [{ fn: "sum", column: "B" }, { value: 7 }], [{ fn: "average", column: "B" }, { value: 2.33 }], [{ fn: "min", column: "B" }, { value: 1 }], [{ fn: "max", column: "B" }, { value: 4 }]]) {
    const check = F(where, aggregate ? { aggregate } : {});
    const r = await run(check, Q, claim);
    assert.deepEqual(kinds(r), ["div-zero"], JSON.stringify([aggregate, r.gaps]));
    assert.deepEqual(r.gaps[0].items, ["5"]);
    assert.deepEqual(formulaRows(check, { t: Q }).bad, [{ row: 5, kind: "divide-by-zero" }]);
    assert.equal("value" in formulaRows(check, { t: Q }), false);
  }
  // a blank numerator does not excuse the zero divisor
  const blank = mk(["A", "Z"], [["", "0"]]);
  assert.deepEqual(kinds(await run(F(cmp("gt", math("divide", col("A"), col("Z")), num(0))), blank, { rows: [] })), ["div-zero"]);
});

test("formula: a bad value that decides nothing is green; a blank is quiet; unknown beside unknown is red", async () => {
  const zero = cmp("gt", math("divide", col("B"), col("Z")), num(0));
  const isBad = gt("A", 5);
  const yes = gt("B", 0);
  const no = gt("B", 99);
  for (const where of [or(isBad, yes), and(isBad, no), or(yes, zero), and(no, zero), not(and(no, isBad)), and(no, or(isBad, zero))]) {
    const got = formulaRows(F(where), { t: Q });
    assert.deepEqual(got.bad, [], JSON.stringify(where));
    assert.equal((await run(F(where), Q, { rows: got.rows })).verdict, "green", JSON.stringify(where));
  }
  // only blanks: quiet
  const blanks = mk(["A"], [["9"], [""]]);
  assert.equal((await run(F(gt("A", 5)), blanks, { rows: [2] })).verdict, "green");
  assert.equal((await run(F(gt("A", 5), { aggregate: { fn: "sum", column: "A" } }), blanks, { value: 9 })).verdict, "green");
  // the bad side of an undecided and / or is red
  assert.deepEqual(formulaRows(F(or(isBad, no)), { t: Q }).bad, [badA]);
  assert.deepEqual(formulaRows(F(and(isBad, yes)), { t: Q }).bad, [badA]);
  assert.deepEqual(formulaRows(F(or(and(isBad, no), gt("A", 100))), { t: Q }).bad, [badA], "the second, undecided read of the same cell");
  assert.deepEqual(formulaRows(F(or(and(isBad, no), gt("B", 99))), { t: Q }).bad, []);
  // one row, two bad values: only the one in the UNDECIDED branch is listed, not the one `and(bad, false)` settled
  const two = mk(["A", "Z", "B"], [["abc", "0", "4"]]);
  assert.deepEqual(formulaRows(F(or(and(isBad, no), zero)), { t: two }).bad, [{ row: 2, kind: "divide-by-zero" }]);
  assert.deepEqual(kinds(await run(F(or(and(isBad, no), zero)), two, { rows: [] })), ["div-zero"]);
});

test("an unreadable cell inside an { agg } leaf is red when it decides a row, listing the cell itself once", async () => {
  const t = mk(["A", "B"], [["1", "2"], ["2", "oops"], ["3", "4"]]);
  const leaf = cmp("lt", col("A"), { agg: "max", column: "B" });
  const bad = [{ row: 3, column: "B", kind: "unreadable" }];
  assert.deepEqual(formulaRows(F(leaf), { t }), { ok: true, rows: [], unknown: [2, 3, 4], bad });
  const r = await run(F(leaf), t, { rows: [] });
  assert.deepEqual([kinds(r), r.gaps[0].items], [["unreadable-cell"], ["3:B"]]);
  assert.equal((await run(F(or(gt("A", 0), leaf)), t, { rows: [2, 3, 4] })).verdict, "green", "another side decides");
  const all = await run(A(leaf), t);
  assert.deepEqual(kinds(all), ["unreadable-cell", "formula-failed"]);
});

test("formulaAll uses unreadable-cell and div-zero beside formula-failed, which still lists every failing row", async () => {
  const r = await run(A(cmp("gt", math("divide", col("A"), col("Z")), num(5))), Q);
  assert.deepEqual(kinds(r), ["div-zero", "unreadable-cell", "formula-failed"]);
  assert.deepEqual(r.gaps.map((g) => g.items), [["5"], ["4:A"], ["3", "4", "5"]]);
  const allowed = await run(A(gt("A", 5), { allowEmpty: true }), Q);
  assert.deepEqual(kinds(allowed), ["unreadable-cell", "formula-failed"]);
  assert.deepEqual(kinds(await run(A(gt("A", 100), { allowEmpty: true }), mk(["A"], [["1"], [""]]))), ["formula-failed"]);
});

test("formulaRows bad items equal the check's gap items on random formulaAll checks too, past the 20-item gap bound", async () => {
  let seed = 7;
  const rnd = (n) => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return Math.floor((seed / 2147483648) * n);
  };
  const cells = ["", "0", "1", "2", "x", "5%"];
  let long = 0;
  for (let i = 0; i < 60; i++) {
    const t = mk(["A", "B:c"], Array.from({ length: 1 + rnd(80) }, () => [cells[rnd(cells.length)], cells[rnd(cells.length)]]));
    const where = (rnd(2) ? and : or)(cmp("gt", math("divide", col("A"), col("B:c")), num(1)), gt(rnd(2) ? "A" : "B:c", 1));
    const check = A(where, rnd(2) ? { allowEmpty: true } : {});
    const got = formulaRows(check, { t });
    const r = await run(check, t);
    sameBad(got, r, JSON.stringify([where, t]));
    if (got.bad.length > 25) long++;
  }
  assert.ok(long > 5, `${long}`);
});

// --- the work limit (RULED #93 amendment) -------------------------------------------------------------
// The limit is an ESTIMATE from the tree and the cell lengths, so these tests never read a clock.

const LIMIT = 5_000_000;
const several = (n, node) => ({ op: n > 1 ? "or" : "not", ...(n > 1 ? { args: Array.from({ length: n }, () => node) } : { arg: node }) });
const tooLarge = (r) => r.ok === false && r.kind === "formula-too-large";
/** how many times `fn` calls the String method `name` */
function calls(name, fn) {
  const real = String.prototype[name];
  let n = 0;
  String.prototype[name] = function (...a) { n++; return real.apply(this, a); };
  try { fn(); } finally { String.prototype[name] = real; }
  return n;
}

test("limit: just under and at 5,000,000 units are answered; one over is red formula-too-large, in formulaRows and checkStep, both ops", async () => {
  // 16 containsPhrase under one `or` over 1000 rows: 1000 x 18 nodes + 16 x chars / 8 = 18000 + 2 x chars
  const where = several(16, { op: "containsPhrase", col: "S", phrase: "zz" });
  const atLimit = (LIMIT - 18000) / 2;
  for (const [chars, over] of [[atLimit - 1, 0], [atLimit, 0], [atLimit + 1, 2]]) {
    const t = mk(["S"], Array.from({ length: 1000 }, (_, r) => ["a".repeat(Math.floor(chars / 1000) + (r < chars % 1000 ? 1 : 0))]));
    for (const [check, claim] of [[F(where), { rows: [] }], [A(where), undefined]]) {
      const rows = formulaRows(check, { t });
      const step = await run(check, t, claim);
      if (over) {
        assert.ok(tooLarge(rows) && rows.rows === undefined, JSON.stringify(rows));
        assert.equal(step.verdict, "red");
        assert.deepEqual(step.gaps.map((g) => [g.kind, g.items, g.measured, g.limit]), [["formula-too-large", ["work"], LIMIT + over, LIMIT]]);
        assert.equal(step.full.matches, undefined, "nothing partial");
      } else {
        assert.equal(rows.ok, true, `${chars}: ${rows.kind}`);
        assert.ok(!kinds(step).includes("formula-too-large"), `${chars}`);
      }
    }
  }
  assert.match(renderGaps((await run(F(where), mk(["S"], Array.from({ length: 1000 }, () => ["a".repeat(3000)])), { rows: [] })).gaps), /formula over this table is over the work limit/);
});

test("limit: combining marks in a column read by containsPhrase are charged", () => {
  const header = ["a", "b", "c", "d", "e", "f", "g", "h"];
  const where = { op: "or", args: header.map((col) => ({ op: "containsPhrase", col, phrase: "zz" })) };
  const table = (cell) => mk(header, Array.from({ length: 120 }, () => header.map(() => cell)));
  const plain = "a".repeat(10_000);
  const marks = ("a" + "\u0345\u0334".repeat(15)).repeat(323).slice(0, 10_000);
  assert.equal(formulaRows(F(where), { t: table(plain) }).ok, true);
  assert.ok(tooLarge(formulaRows(F(where), { t: table(marks) })));
});

test("limit: normal big jobs are not refused", () => {
  // the estimate reads only cell LENGTHS, so blank cells of a 20-digit number's length cost the same estimate and no math
  const cell = " ".repeat(22);
  for (const [rows, K] of [[100_000, 2], [100_000, 5]]) {
    const header = Array.from({ length: K }, (_, i) => `c${i}`);
    let n = 0;
    const tree = (d) => (d === 0 ? col(header[n++ % K]) : math(d % 2 ? "times" : "plus", tree(d - 1), tree(d - 1)));
    const where = cmp("gt", tree(2), tree(2)); // 15 nodes
    const r = formulaRows(F(where), { t: mk(header, Array.from({ length: rows }, () => header.map(() => cell))) });
    assert.equal(r.ok, true, `${K} columns: ${r.kind}`);
  }
  const r = formulaRows(F(cmp("gt", col("c0"), col("c1"))), { t: mk(["c0", "c1"], Array.from({ length: 250_000 }, () => [cell, cell])) });
  assert.equal(r.ok, true, r.kind);
});

test("limit: a column and an aggregate are charged once however many nodes name them", () => {
  const t = mk(["A"], Array.from({ length: 100_000 }, () => [" ".repeat(30)])); // charged per node, both would be over
  for (const leaf of [col("A"), { agg: "sum", column: "A" }]) {
    const r = formulaRows(F(several(8, cmp("gt", leaf, num(0)))), { t });
    assert.equal(r.ok, true, `${JSON.stringify(leaf)}: ${r.kind}`);
  }
});

test("each cell is read and folded once per row, and each aggregate computed once, however many nodes name it", () => {
  const t = mk(["A", "S"], Array.from({ length: 50 }, (_, i) => [String(i), `row ${i} late`]));
  const leaves = [
    ["trim", cmp("gt", col("A"), num(100))],
    ["trim", cmp("gt", { agg: "average", column: "A" }, num(100))],
    ["normalize", { op: "containsPhrase", col: "S", phrase: "zz" }],
  ];
  for (const [method, leaf] of leaves) {
    const count = (n) => calls(method, () => assert.equal(formulaRows(F(several(n, leaf)), { t }).ok, true));
    const one = count(1);
    // validating the tree and folding a signed phrase cost a few calls per NODE; a second read per row would cost 50 or more
    const eight = count(8);
    assert.ok(eight - one < t.rows.length, `${method}: ${one} -> ${eight}`);
  }
});

test("repeated aggregates and unreduced fractions keep their answers: negatives, divide by zero, blanks, unreadable cells, averages", () => {
  const t = mk(["A", "B"], [
    ["6", "3"], ["-6", "3"], ["6", "-4"], ["1", "0"], ["", "3"], ["x", "3"], ["0.1", "0.3"],
  ]); // rows 2..8
  const q = math("divide", col("A"), col("B"));
  const get = (where, extra) => {
    const { ok, rows, unknown, bad, value } = formulaRows(F(where, extra), { t });
    assert.equal(ok, true);
    return { rows, unknown, bad, value };
  };
  const bad = [{ row: 7, column: "A", kind: "unreadable" }, { row: 5, kind: "divide-by-zero" }];
  // (q + q) * B == 2A, over fractions that are never reduced, one with a negative divisor
  assert.deepEqual(get(cmp("eq", math("times", math("plus", q, q), col("B")), math("times", num(2), col("A")))), { rows: [2, 3, 4, 8], unknown: [5, 6, 7], bad, value: undefined });
  assert.deepEqual(get(cmp("lt", math("divide", q, math("minus", num(0), q)), num(0))).rows, [2, 3, 4, 8], "q / -q is -1");
  // two aggregates of one column and one of another stay apart; the same one named twice agrees with itself
  const only = mk(["A", "B"], [["1", "10"], ["-2", "20"], ["", "30"], ["2", "-60"]]);
  const agg = (fn, column) => ({ agg: fn, column });
  const rows = (where) => formulaRows(F(where), { t: only }).rows;
  assert.deepEqual(rows(cmp("eq", math("plus", agg("average", "A"), agg("average", "A")), math("divide", num(2), num(3)))), [2, 3, 4, 5]);
  assert.deepEqual(rows(cmp("eq", math("minus", agg("sum", "A"), agg("min", "A")), num(3))), [2, 3, 4, 5]);
  assert.deepEqual(rows(cmp("eq", math("plus", agg("sum", "A"), agg("sum", "B")), num(1))), [2, 3, 4, 5]);
  assert.deepEqual(rows(cmp("eq", agg("count", "A"), math("minus", { agg: "count" }, num(1)))), [2, 3, 4, 5]);
  // an average of matching rows, negative and non-terminating
  assert.equal(get(cmp("lt", col("B"), num(0)), { aggregate: { fn: "average", column: "B" } }).value, -4);
  assert.equal(formulaRows(F(cmp("lt", col("A"), num(2)), { aggregate: { fn: "average", column: "A" } }), { t: only }).value, -0.5);
  // an unreadable cell inside a repeated aggregate is listed once
  const u = formulaRows(F(several(3, cmp("gt", agg("sum", "A"), num(0)))), { t });
  assert.deepEqual(u.bad, [{ row: 7, column: "A", kind: "unreadable" }]);
});

// --- unreadable: "skip" (RULED #95, cells-prd §15) ---------------------------------------------------

const SK = (where, extra = {}) => F(where, { unreadable: "skip", ...extra });
const cellAt = (row, column) => ({ row, column, kind: "unreadable" });
const ask = (check, t) => formulaRows(check, { t });
const MMDD = [{ column: "D", format: "MM/DD/YYYY" }];

test("unreadable: every value but \"skip\" is refused at its path, as are aggregate and an { agg } leaf", () => {
  for (const unreadable of [null, true, false, 1, "", "Skip", "SKIP", " skip", ["skip"], {}]) {
    refused(F(gt("A", 1), { unreadable }), "unreadable", /must be "skip"/);
    assert.deepEqual(ask(F(gt("A", 1), { unreadable }), T), { ok: false, kind: "check-invalid" });
  }
  for (const where of [gt("A", 1), undefined]) {
    refused(SK(where, { aggregate: { fn: "count" } }), "unreadable", /refused with aggregate/);
  }
  const leaf = { agg: "sum", column: "A" };
  for (const where of [cmp("gt", col("A"), leaf), cmp("gt", { agg: "count" }, num(1)), and(gt("A", 1), not(cmp("lt", col("A"), pct(5, leaf))))]) {
    refused(SK(where), "unreadable", /refused with an \{ agg \} leaf/);
    make(F(where)); // the same tree without the field is fine
  }
});

test("unreadable: refused on every other op as an unknown field", () => {
  const others = [
    A(gt("A", 1)),
    { id: "a", rule: "table", table: "t", op: "noEmpty", column: "A" },
    { id: "c", rule: "cells", table: "t", claim: "answer", op: "count", column: "A" },
    { id: "c", rule: "cells", table: "t", claim: "answer", op: "rows", where: [{ column: "A", cmp: "notEmpty" }] },
  ];
  for (const check of others) {
    make(check);
    refused({ ...check, unreadable: "skip" }, "unreadable", /not a recognised field/);
  }
  assert.deepEqual(ask({ ...A(gt("A", 1)), unreadable: "skip" }, T), { ok: false, kind: "check-invalid" });
});

test("unreadable skip: a cell with no digit, or #DIV/0!, is skipped; any other unreadable text stays red", () => {
  for (const text of ["#N/A", "n/a", "TBD", "-", "#VALUE!", "#REF!", "two thousand", "#DIV/0!", "  #DIV/0!  "]) {
    const t = mk(["A"], [["5"], [text]]);
    assert.deepEqual(ask(SK(gt("A", 1)), t), { ok: true, rows: [2], unknown: [3], bad: [], skipped: [cellAt(3, "A")] }, text);
    assert.deepEqual(ask(F(gt("A", 1)), t), { ok: true, rows: [2], unknown: [3], bad: [cellAt(3, "A")] }, text);
  }
  for (const text of ["25/12/2026", "1.250,50", "USD 5", "(500)", "12%", "2026-12-01 10:00", "½", "١٢", "#div/0!", "#DIV/0! 2"]) {
    const t = mk(["A"], [["5"], [text]]);
    assert.deepEqual(ask(SK(gt("A", 1)), t), { ok: true, rows: [2], unknown: [3], bad: [cellAt(3, "A")], skipped: [] }, text);
  }
  // in a date column: a serial number and a date in another format hold digits
  const due = SK(cmp("gt", col("D"), { date: "2026-01-01" }), { dateFormats: [DATES[0]] });
  for (const text of ["46017", "25/12/2026", "2026-12-01 10:00"]) {
    const t = mk(["D"], [["2026-02-01"], [text]]);
    assert.deepEqual(ask(due, t), { ok: true, rows: [2], unknown: [3], bad: [cellAt(3, "D")], skipped: [] }, text);
  }
});

test("unreadable skip: a DD/MM sheet signed MM/DD stays red, and so do European amounts without decimals", async () => {
  const dates = mk(["D"], [["03/12/2026"], ["12/03/2026"], ["25/12/2026"]]);
  const due = SK(cmp("gt", col("D"), { date: "2026-06-01" }), { dateFormats: MMDD });
  assert.deepEqual(ask(due, dates), { ok: true, rows: [3], unknown: [4], bad: [cellAt(4, "D")], skipped: [] });
  const r = await run(due, dates, { rows: [3] });
  assert.equal(r.verdict, "red");
  assert.deepEqual(kinds(r), ["unreadable-cell"]);
  const money = mk(["A"], [["1.250"], ["1.250,50"], ["900,00"]]);
  assert.deepEqual(ask(SK(gt("A", 1000)), money), { ok: true, rows: [], unknown: [3, 4], bad: [cellAt(3, "A"), cellAt(4, "A")], skipped: [] });
});

test("unreadable skip: the column must read somewhere in the rows in range", () => {
  const words = mk(["A"], [["TBD"], ["n/a"]]);
  assert.deepEqual(ask(SK(gt("A", 1)), words), { ok: true, rows: [], unknown: [2, 3], bad: [cellAt(2, "A"), cellAt(3, "A")], skipped: [] });
  const t = mk(["A"], [["5"], ["TBD"], ["TBD"]]);
  assert.deepEqual(ask(SK(gt("A", 1), { range: { from: 3, to: 4 } }), t), { ok: true, rows: [], unknown: [3, 4], bad: [cellAt(3, "A"), cellAt(4, "A")], skipped: [] });
  assert.deepEqual(ask(SK(gt("A", 1), { range: { from: 2, to: 4 } }), t), { ok: true, rows: [2], unknown: [3, 4], bad: [], skipped: [cellAt(3, "A"), cellAt(4, "A")] });
  const last = mk(["A"], [["TBD"], ["5"]]); // the readable cell comes after the skipped one
  assert.deepEqual(ask(SK(gt("A", 1)), last), { ok: true, rows: [3], unknown: [2], bad: [], skipped: [cellAt(2, "A")] });
  const d = mk(["D"], [["TBD"], ["12/03/2026"]]);
  assert.deepEqual(ask(SK(cmp("gt", col("D"), { date: "2026-06-01" }), { dateFormats: MMDD }), d), { ok: true, rows: [3], unknown: [2], bad: [], skipped: [cellAt(2, "D")] });
});

test("unreadable skip: every deciding cell must be skippable, in a column that reads; a divide by zero is never skipped", () => {
  const both = and(gt("B", 0), gt("A", 0));
  const mixed = mk(["A", "B"], [["1", "1"], ["TBD", "12%"]]);
  assert.deepEqual(ask(SK(both), mixed), { ok: true, rows: [2], unknown: [3], bad: [cellAt(3, "A"), cellAt(3, "B")], skipped: [] });
  const half = mk(["A", "B"], [["1", "TBD"], ["TBD", "TBD"]]); // B never reads
  assert.deepEqual(ask(SK(both), half), { ok: true, rows: [], unknown: [2, 3], bad: [cellAt(2, "B"), cellAt(3, "A"), cellAt(3, "B")], skipped: [] });
  const two = mk(["A", "B"], [["1", "1"], ["TBD", "n/a"]]); // listed in table order, once, whatever the tree names first or twice
  assert.deepEqual(ask(SK(and(both, gt("B", 0))), two), { ok: true, rows: [2], unknown: [3], bad: [], skipped: [cellAt(3, "A"), cellAt(3, "B")] });
  const zero = mk(["A", "B"], [["1", "1"], ["#N/A", "0"]]);
  assert.deepEqual(ask(SK(cmp("gt", math("divide", col("A"), col("B")), num(0))), zero), {
    ok: true, rows: [2], unknown: [3], bad: [cellAt(3, "A"), { row: 3, kind: "divide-by-zero" }], skipped: [],
  });
});

test("unreadable skip: a blank beside it does not stop the skip; a decided branch and a blank row are not listed", () => {
  const t = mk(["A", "B"], [["1", "1"], ["#N/A", ""], ["", "1"]]);
  assert.deepEqual(ask(SK(and(gt("A", 0), gt("B", 0))), t), { ok: true, rows: [2], unknown: [3, 4], bad: [], skipped: [cellAt(3, "A")] });
  const u = mk(["A", "B"], [["1", "1"], ["#N/A", "1"]]);
  assert.deepEqual(ask(SK(or(gt("B", 0), gt("A", 0))), u), { ok: true, rows: [2, 3], unknown: [], bad: [], skipped: [] });
  assert.deepEqual(ask(SK(not(gt("A", 5))), u), { ok: true, rows: [2], unknown: [3], bad: [], skipped: [cellAt(3, "A")] });
});

test("unreadable skip: decimals \",\" and percentColumns columns", () => {
  const extra = { decimals: [{ column: "A", decimal: "," }], percentColumns: [{ column: "P", as: "points" }] };
  const where = and(gt("A", 1000), cmp("gt", col("P"), { percent: 10 }));
  const t = mk(["A", "P"], [["1.250,50", "15"], ["TBD", "15"], ["1.250,50", "n/a"], ["1,250.50", "15"], ["1.250,50", "12%"]]);
  assert.deepEqual(ask(SK(where, extra), t), {
    ok: true, rows: [2], unknown: [3, 4, 5, 6], bad: [cellAt(5, "A"), cellAt(6, "P")], skipped: [cellAt(3, "A"), cellAt(4, "P")],
  });
  const wrong = mk(["A", "P"], [["1,250.50", "15"], ["TBD", "15"]]); // under "," column A never reads
  assert.deepEqual(ask(SK(where, extra), wrong), { ok: true, rows: [], unknown: [2, 3], bad: [cellAt(2, "A"), cellAt(3, "A")], skipped: [] });
});

test("unreadable skip: the claim is judged on the rows left; full.matches agrees with formulaRows; never in gaps or the audit line", async () => {
  const t = mk(["A"], [["5"], ["#N/A"], ["0"]]);
  const check = SK(gt("A", 1));
  const want = [{ check: "f", rows: [2], unknown: [3], skipped: [cellAt(3, "A")] }];
  const green = await run(check, t, { rows: [2] });
  assert.equal(green.verdict, "green");
  assert.deepEqual(green.full.matches, want);
  assert.deepEqual(ask(check, t), { ok: true, rows: [2], unknown: [3], bad: [], skipped: want[0].skipped });
  const named = await run(check, t, { rows: [2, 3] });
  assert.deepEqual(named.gaps.map((g) => [g.kind, g.items]), [["rows-extra", ["3"]]]);
  assert.deepEqual(named.full.matches, want);
  const short = await run(check, t, { rows: [] });
  assert.deepEqual(short.gaps.map((g) => [g.kind, g.items]), [["rows-missing", ["2"]]]);
  assert.ok(!JSON.stringify([short.gaps, short.full]).includes("#N/A"), "never cell text");

  const dir = await makeTmpDir();
  try {
    const paths = uniquePaths(dir);
    const gate = new Gate({ audit: { path: paths.auditPath }, runId: paths.runId, rubric: { spec: make(check, t), sha256: rubricSha(spec([check], t)), advanceOn: ["done"] }, tools: { allowlist: ["*"] } });
    await gate.init();
    const res = await gate.checkStep("cp", { answer: { rows: [] } }, { tables: { t } });
    assert.deepEqual(res.full.matches, want);
    const log = fs.readFileSync(paths.auditPath, "utf8");
    assert.ok(log.includes("rows-missing"));
    assert.ok(!log.includes("skipped") && !log.includes("#N/A"), log);
  } finally {
    await cleanup(dir);
  }
});

test("unreadable skip: skipped has its own 100,000 room in full.matches, apart from rows and unknown", async () => {
  const both = (t, rows) => checkStep(createRubric(spec([SK(gt("A", 0)), { ...SK(gt("A", 0)), id: "g" }], t)), "cp", { answer: { rows } }, { tables: { t } });
  const sizes = (m) => [m.rows.length, m.rowsTotal, m.unknown.length, m.unknownTotal, m.skipped.length, m.skippedTotal];

  // 100,001 rows, 101 TBD: rows and unknown fill their room, and the first check fills it for the second
  const t = mk(["A"], Array.from({ length: 100_001 }, (_, i) => [i % 1000 === 0 ? "TBD" : "1"]));
  const readable = Array.from({ length: 100_001 }, (_, i) => i).filter((i) => i % 1000 !== 0).map((i) => i + 2);
  const [first, second] = (await both(t, readable)).full.matches;
  assert.deepEqual(sizes(first), [99_900, undefined, 100, 101, 101, undefined]);
  assert.deepEqual(sizes(second), [0, 99_900, 0, 101, 101, undefined]);

  // 120,000 skipped cells over the call are cut at 100,000
  const u = mk(["A"], Array.from({ length: 120_000 }, (_, i) => [i % 2 === 0 ? "1" : "TBD"]));
  const odd = Array.from({ length: 60_000 }, (_, i) => 2 + i * 2);
  const [a, b] = (await both(u, odd)).full.matches;
  assert.deepEqual(sizes(a), [60_000, undefined, 40_000, 60_000, 60_000, undefined]);
  assert.deepEqual(sizes(b), [0, 60_000, 0, 60_000, 40_000, 60_000]);
});

test("unreadable: a row number written with an exponent (1e21) is read whole, in bad and in the gap's order", async () => {
  const t = { header: ["A"], rows: [{ rowNumber: 2, cells: ["x"] }, { rowNumber: 1e21, cells: ["x"] }] };
  const check = F(gt("A", 1));
  assert.deepEqual(ask(check, t), { ok: true, rows: [], unknown: [2, 1e21], bad: [cellAt(2, "A"), cellAt(1e21, "A")] });
  const r = await run(check, t, { rows: [] });
  assert.deepEqual(r.gaps.map((g) => [g.kind, g.items]), [["unreadable-cell", ["2:A", "1e+21:A"]]]);
});

test("unreadable skip: a row number written with an exponent (1e21) is read whole, in skipped and in its order", () => {
  const t = { header: ["A"], rows: [{ rowNumber: 2, cells: ["x"] }, { rowNumber: 3, cells: ["5"] }, { rowNumber: 1e21, cells: ["x"] }] };
  assert.deepEqual(ask(SK(gt("A", 1)), t), { ok: true, rows: [3], unknown: [2, 1e21], bad: [], skipped: [cellAt(2, "A"), cellAt(1e21, "A")] });
});

test("unreadable off: the check without the field gives the 0.45.0 result and rubricSha, with no skipped key", async () => {
  const t = mk(["A"], [["5"], ["#N/A"]]);
  const check = F(gt("A", 1));
  assert.deepEqual(ask(check, t), { ok: true, rows: [2], unknown: [3], bad: [cellAt(3, "A")] });
  const r = await run(check, t, { rows: [2] });
  assert.equal(r.verdict, "red");
  assert.deepEqual(r.gaps.map((g) => [g.kind, g.items]), [["unreadable-cell", ["3:A"]]]);
  assert.deepEqual(r.full.matches, [{ check: "f", rows: [2], unknown: [3] }]);
  const pinned = F(gt("A", 10));
  assert.equal(rubricSha(spec([pinned])), "09c0651fe1d35de021f3901e2627cc67ce458d1e55428d5b76de110839d54262"); // taken from 0.45.0
});

test("unreadable: the vocabulary lists it, checkSchema never offers it, the other helpers take the check", () => {
  // sha256 of checkSchema's JSON at 0.45.0: the field adds not one byte, with formula: true included
  const at045 = [
    [["cells", "table"], "122363c7e174137daf6cdb797103f9f2700586a3c7efe288f40d724b724eca61"],
    [["cells"], "b5d5860878a3f88026af8277e92a2c9ba1e3a5124d98b4b3510e42df867d8f6f"],
    [["table"], "8b9a68c502d506fa9c2f1acacb308f46e74ed10903da8dff4a8699d4c9012b5e"],
  ];
  for (const [rules, sha] of at045) {
    const s = checkSchema({ rules, columns: ["A", "B"], tables: ["t"], formula: true });
    assert.equal(createHash("sha256").update(JSON.stringify(s)).digest("hex"), sha, rules.join("+"));
    assert.equal("unreadable" in checkSchema({ rules, columns: ["A"], tables: ["t"] }).properties, false);
  }
  const field = rubricVocabulary.rules.cells.fields.unreadable;
  assert.deepEqual(field.enum, ["skip"]);
  assert.match(field.description, /person's consent, not by a drafter/);
  assert.ok(JSON.stringify(rubricVocabulary.rules.cells.ops.formula).includes("unreadable"));

  const t = mk(["A"], [["5"]]);
  const check = SK(gt("A", 1));
  assert.deepEqual(checkTables(spec([check], t), { t }), []);
  assert.deepEqual(claimSchema(check), claimSchema(F(gt("A", 1))));
  assert.deepEqual(groundedLiterals(check, "more than 1"), { ok: true, missing: [] });
});
