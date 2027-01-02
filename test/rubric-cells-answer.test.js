// `cellsAnswer` (RULED #96, cells-prd §16): the whole computed answer of a `cells` check, exact sums, and the `full.expected` lists.
import test from "node:test";
import assert from "node:assert/strict";
import { cellsAnswer, createRubric, checkStep, tableSha, rubricVocabulary } from "../src/index.js";
import { mk } from "./_cells-helpers.js";

const C = (op, extra = {}) => ({ id: "c", rule: "cells", table: "t", claim: "a", op, ...extra });
async function grade(check, t, claim) {
  const rubric = createRubric({ schema: 1, goal: "g", inputs: [{ name: "t", sha256: tableSha(t) }], checkpoints: { cp: { gating: true, checks: [check] } } });
  return checkStep(rubric, "cp", { [check.claim]: claim }, { tables: { t } });
}
/** Each form of an ok answer, as its own claim. A topN tie: the certain rows plus the first `take` tied rows. */
function forms(check, r) {
  const a = r.answer;
  if (check.op === "topN") return [{ rows: [...a.rows, ...(r.tied ? r.tied.rows.slice(0, r.tied.take) : [])] }, { values: a.values }];
  return Object.keys(a).map((k) => ({ [k]: a[k] }));
}
/** cellsAnswer is ok and every form of it is green in checkStep. */
async function green(check, t) {
  const r = cellsAnswer(check, { t });
  assert.equal(r.ok, true, JSON.stringify(r).slice(0, 300));
  for (const claim of forms(check, r)) {
    const res = await grade(check, t, claim);
    assert.equal(res.verdict, "green", `${check.op} ${JSON.stringify(claim).slice(0, 200)} ${JSON.stringify(res.gaps).slice(0, 300)}`);
  }
  return r;
}
const expectedOf = async (check, t, claim) => (await grade(check, t, claim)).full.expected[0];

const ISO = [{ column: "Due", format: "YYYY-MM-DD" }];
const SHEET = mk(["Id", "Amount", "Cat", "Due"], [
  ["a", "600", "food", "2026-10-01"],
  ["b", "", "rent", ""],
  ["c", "300", "rent", "2026-10-20"],
  ["d", "50", "food", "2026-10-01"],
]);

test("every cells op: its worked example has an answer, and every form of it is green", async () => {
  for (const [op, d] of Object.entries(rubricVocabulary.rules.cells.ops)) {
    const t = rubricVocabulary.cells.exampleTables.t;
    await green(d.example.check, t).catch((e) => assert.fail(`${op}: ${e.message}`));
  }
});

test("answer shapes and blank: only the op's own column, only the rows it looks at", async () => {
  const where = [{ column: "Cat", cmp: "equals", value: "rent" }];
  const ans = async (check) => green(check, SHEET);
  assert.deepEqual(await ans(C("sum", { column: "Amount" })), { ok: true, answer: { value: 950 }, blank: [3] });
  assert.deepEqual(await ans(C("sumIf", { column: "Amount", where })), { ok: true, answer: { value: 300 }, blank: [3] });
  assert.deepEqual((await ans(C("sumIf", { column: "Amount", where: [{ column: "Cat", cmp: "equals", value: "food" }] }))).blank, [], "a blank outside the matching rows is not listed");
  assert.deepEqual((await ans(C("count", { column: "Amount" }))).blank, [3]);
  assert.deepEqual((await ans(C("countEmpty", { column: "Amount" }))).blank, []);
  assert.deepEqual((await ans(C("countIf", { where }))).blank, []);
  assert.deepEqual((await ans(C("percentOfTotal", { column: "Amount", where: [{ column: "Cat", cmp: "equals", value: "food" }] }))).blank, [3]);
  assert.deepEqual(await ans(C("rows", { where, keyColumn: "Id" })), { ok: true, answer: { rows: [3, 4], keys: ["b", "c"] }, blank: [] });
  assert.deepEqual(await ans(C("rows", { where })), { ok: true, answer: { rows: [3, 4] }, blank: [] });
  assert.deepEqual((await ans(C("duplicates", { column: "Cat" }))).answer, { values: ["food", "rent"], rows: [2, 3, 4, 5] });
  assert.deepEqual((await ans(C("groupTotals", { column: "Amount", groupColumn: "Cat" }))).answer, { totals: [{ group: "food", total: 650 }, { group: "rent", total: 300 }] });
  assert.deepEqual(await ans(C("daysSince", { column: "Due", asOf: "2026-10-31", dateFormats: ISO, allowEmpty: true })), { ok: true, answer: { days: { 2: 30, 4: 11, 5: 30 } }, blank: [3] });
  assert.deepEqual(await ans(C("band", { column: "Amount", allowEmpty: true, bands: [{ name: "lo", lt: 100 }, { name: "hi", gte: 100 }] })), { ok: true, answer: { bands: { 2: "hi", 4: "hi", 5: "lo" } }, blank: [3] });
  const over = { op: "gt", left: { col: "Amount" }, right: { num: 100 } };
  assert.deepEqual(await ans(C("formula", { where: over })), { ok: true, answer: { rows: [2, 4] }, blank: [], unknown: [3] });
  const all = await ans(C("formula", { aggregate: { fn: "sum", column: "Amount" } }));
  assert.deepEqual(all, { ok: true, answer: { value: 950 }, blank: [3], unknown: [] });
});

test("earliest, latest and lookup answer with the cell's own text, DD/MM dates included", async () => {
  const t = mk(["Id", "Due"], [["a", " 03/04/2026 "], ["b", "02/05/2026"], ["c", "03/04/2026"]]);
  const dateFormats = [{ column: "Due", format: "DD/MM/YYYY" }];
  assert.deepEqual((await green(C("earliest", { column: "Due", dateFormats }), t)).answer, { value: " 03/04/2026 " });
  assert.deepEqual((await green(C("latest", { column: "Due", dateFormats }), t)).answer, { value: "02/05/2026" });
  assert.deepEqual((await green(C("lookup", { column: "Due", keyColumn: "Id", keyValue: "b", valueKind: "date", dateFormats }), t)).answer, { value: "02/05/2026" });
  assert.deepEqual((await green(C("lookup", { column: "Due", keyColumn: "Id", keyValue: "a", valueKind: "text" }), t)).answer, { value: " 03/04/2026 " });
});

test("comma style: numbers are read as signed", async () => {
  const t = mk(["K", "V"], [["x", "1.250,50"], ["y", "99,90"], ["z", "12,5"]]);
  const decimals = [{ column: "V", decimal: "," }];
  assert.deepEqual((await green(C("sum", { column: "V", decimals }), t)).answer, { value: 1362.9 });
  assert.deepEqual((await green(C("lookup", { column: "V", keyColumn: "K", keyValue: "x", valueKind: "number", decimals }), t)).answer, { value: 1250.5 });
  assert.deepEqual((await green(C("median", { column: "V", decimals }), t)).answer, { value: 99.9 });
  // "1.250" also reads in the "." style (as 1.25): the exact sum must use the signed style
  assert.deepEqual((await green(C("sum", { column: "V", decimals }), mk(["V"], [["1.250"], ["1"]]))).answer, { value: 1251 });
});

test("failures: each kind, its fields, and no figure", () => {
  const f = (check, t) => cellsAnswer(check, { t });
  const bad = mk(["K", "V", "W"], [["a", "x", "1"], ["b", "2", "y"], ["c", "", "3"]]);
  assert.deepEqual(f(C("sum", { column: "V" }), bad), { ok: false, kind: "unreadable-cell", bad: [{ row: 2, column: "V" }] });
  // table order: row, then column, whatever order the op read them in
  assert.deepEqual(f(C("sumIf", { column: "V", where: [{ column: "W", cmp: "gt", value: 0 }] }), bad), { ok: false, kind: "unreadable-cell", bad: [{ row: 2, column: "V" }, { row: 3, column: "W" }] });
  assert.deepEqual(f(C("percentOfTotal", { column: "V", where: [{ column: "W", cmp: "gt", value: 0 }] }), bad), { ok: false, kind: "unreadable-cell", bad: [{ row: 2, column: "V" }, { row: 3, column: "W" }] });
  assert.deepEqual(f(C("rows", { where: [{ column: "K", cmp: "notEmpty" }], keyColumn: "W", valueKind: "number" }), bad), { ok: false, kind: "unreadable-cell", bad: [{ row: 3, column: "W" }] });
  assert.deepEqual(f(C("topN", { column: "V", n: 5 }), bad).kind, "unreadable-cell", "wins over fewer-than-n");
  assert.deepEqual(f(C("daysBetween", { from: { column: "K", row: 2 }, to: { column: "K", row: 3 }, dateFormats: [{ column: "K", format: "YYYY-MM-DD" }] }), bad), { ok: false, kind: "unreadable-cell", bad: [{ row: 2, column: "K" }, { row: 3, column: "K" }] });
  const t = mk(["K", "V"], [["a", ""], ["a", ""]]);
  for (const op of ["average", "min", "max", "median"]) assert.deepEqual(f(C(op, { column: "V" }), t), { ok: false, kind: "no-values" }, op);
  assert.deepEqual(f(C("earliest", { column: "V", dateFormats: [{ column: "V", format: "YYYY-MM-DD" }] }), t), { ok: false, kind: "no-values" });
  assert.deepEqual(f(C("percentOfTotal", { column: "V", where: [{ column: "K", cmp: "notEmpty" }] }), t), { ok: false, kind: "no-values" });
  assert.deepEqual(f(C("formula", { aggregate: { fn: "max", column: "V" } }), t), { ok: false, kind: "no-values" });
  assert.deepEqual(f(C("topN", { column: "V", n: 2 }), t), { ok: false, kind: "fewer-than-n", measured: 0, limit: 2 });
  assert.deepEqual(f(C("lookup", { column: "V", keyColumn: "K", keyValue: "a", valueKind: "text" }), t), { ok: false, kind: "lookup-not-unique", measured: 2 });
  assert.deepEqual(f(C("lookup", { column: "V", keyColumn: "K", keyValue: "z", valueKind: "text" }), t), { ok: false, kind: "lookup-not-unique", measured: 0 });
  assert.deepEqual(f(C("lookup", { column: "K", keyColumn: "K", keyValue: "q", valueKind: "number" }), mk(["K"], [["q"]])), { ok: false, kind: "lookup-unreadable", rows: [2] });
  assert.deepEqual(f(C("band", { column: "V", bands: [{ name: "b", gt: 0 }] }), t), { ok: false, kind: "empty-operand", rows: [2, 3] });
  assert.deepEqual(f(C("band", { column: "V", bands: [{ name: "b", gt: 0 }] }), mk(["V"], [["1"], ["-1"]])), { ok: false, kind: "no-band", rows: [3] });
  assert.deepEqual(f(C("formula", { where: { op: "gt", left: { op: "divide", args: [{ num: 1 }, { col: "V" }] }, right: { num: 0 } } }), mk(["V"], [["0"], ["1"], ["0"]])), { ok: false, kind: "div-zero", rows: [2, 4] });
  const big = "9".repeat(308);
  const huge = mk(["G", "V"], [["p", "1"], ["q", big], ["q", big], ["r", big], ["r", big]]);
  assert.deepEqual(f(C("sum", { column: "V" }), huge), { ok: false, kind: "value-overflow" });
  assert.deepEqual(f(C("groupTotals", { column: "V", groupColumn: "G" }), huge), { ok: false, kind: "value-overflow", rows: [3, 5] });
  assert.deepEqual(f(C("sum", { column: "Nope" }), t), { ok: false, kind: "check-invalid" });
  assert.deepEqual(f(C("daysSince", { cell: { column: "V", row: 99 }, asOf: "2026-01-01", dateFormats: [{ column: "V", format: "YYYY-MM-DD" }] }), t), { ok: false, kind: "check-invalid" });
  assert.deepEqual(f(C("sum"), t), { ok: false, kind: "check-invalid" });
  assert.deepEqual(f({ id: "c", rule: "table", table: "t", op: "noEmpty", column: "V" }, t), { ok: false, kind: "check-invalid" });
  assert.deepEqual(cellsAnswer(C("count", { column: "V" }), {}), { ok: false, kind: "table-invalid" });
  assert.deepEqual(cellsAnswer(C("count", { column: "V" }), { t }, [{ name: "t", sha256: "0".repeat(64) }]), { ok: false, kind: "sha-mismatch" });
  assert.equal(cellsAnswer(C("count", { column: "V" }), { t }, [{ name: "t", sha256: tableSha(t) }]).ok, true);
  const wide = { header: ["V"], rows: Array.from({ length: 500_001 }, (_, i) => ({ rowNumber: i + 2, cells: ["1"] })) };
  assert.deepEqual(f(C("sum", { column: "V" }), wide), { ok: false, kind: "table-too-large", measured: 500_001, limit: 500_000 });
  const long = mk(["V"], Array.from({ length: 300_000 }, () => ["1"]));
  const heavy = { op: "and", args: Array.from({ length: 16 }, () => ({ op: "gt", left: { col: "V" }, right: { num: 0 } })) };
  const r = f(C("formula", { where: heavy }), long);
  assert.equal(r.kind, "formula-too-large");
  assert.equal(r.limit, 5_000_000);
  assert.ok(r.measured > r.limit);
});

test("more than 100,000 unreadable cells: every one is listed; grading keeps its cap", async () => {
  const t = mk(["V"], Array.from({ length: 100_005 }, () => ["x"]));
  const r = cellsAnswer(C("sum", { column: "V" }), { t });
  assert.equal(r.kind, "unreadable-cell");
  assert.equal(r.bad.length, 100_005);
  assert.deepEqual(r.bad.at(-1), { row: 100_006, column: "V" });
  const res = await grade(C("sum", { column: "V" }), t, { value: 0 });
  assert.equal(res.gaps.find((g) => g.kind === "unreadable-cell").itemsTotal, 100_000);
});

test("201 and 1,500 groups: all in the answer; full.expected says how many there are", async () => {
  for (const n of [200, 201, 1500]) {
    const t = mk(["G", "V"], Array.from({ length: n }, (_, i) => [`g${i}`, "1"]));
    const check = C("groupTotals", { column: "V", groupColumn: "G" });
    const r = await green(check, t);
    assert.equal(r.answer.totals.length, n);
    const e = await expectedOf(check, t, { totals: r.answer.totals });
    assert.equal(e.totals.length, 200);
    assert.equal(e.totalsTotal, n > 200 ? n : undefined);
    assert.equal("totalsTotal" in e, n > 200);
  }
});

test("duplicates over 200: nothing cut in the answer, valuesTotal and rowsTotal in full.expected", async () => {
  const t = mk(["V"], Array.from({ length: 402 }, (_, i) => [`v${i % 201}`]));
  const r = await green(C("duplicates", { column: "V" }), t);
  assert.equal(r.answer.values.length, 201);
  assert.equal(r.answer.rows.length, 402);
  const e = await expectedOf(C("duplicates", { column: "V" }), t, r.answer);
  assert.equal(e.values.length, 200);
  assert.equal(e.valuesTotal, 201);
  assert.equal(e.rowsTotal, 402);
});

test("topN: the tie fits, the tie does not fit, ties all", async () => {
  const fits = mk(["V"], [["9"], ["5"], ["5"], ["1"]]);
  const check = C("topN", { column: "V", n: 3 });
  assert.deepEqual(await green(check, fits), { ok: true, answer: { rows: [2, 3, 4], values: [9, 5, 5] }, blank: [] });
  assert.deepEqual(await expectedOf(check, fits, { rows: [2, 3, 4] }), { check: "c", rows: [2, 3, 4], tied: null });

  const t = mk(["V"], [["5"], ["9"], ["5"], [""], ["5"], ["1"]]);
  assert.deepEqual(await green(check, t), { ok: true, answer: { rows: [3], values: [9, 5, 5] }, blank: [5], tied: { rows: [2, 4, 6], take: 2 } });
  assert.deepEqual(await expectedOf(check, t, { values: [9, 5, 5] }), { check: "c", rows: [3], tied: { rows: [2, 4, 6], take: 2 } });

  const all = C("topN", { column: "V", n: 3, ties: "all" });
  assert.deepEqual(await green(all, t), { ok: true, answer: { rows: [3, 2, 4, 6], values: [9, 5, 5] }, blank: [5] });
  assert.deepEqual(await expectedOf(all, t, { values: [9, 5, 5] }), { check: "c", rows: [3, 2, 4, 6], tied: null });

  const asc = C("topN", { column: "V", n: 1, order: "asc" });
  assert.deepEqual((await green(asc, t)).answer, { rows: [7], values: [1] });
});

test("topN ties over 200", async () => {
  const t = mk(["V"], Array.from({ length: 300 }, () => ["5"]));
  const check = C("topN", { column: "V", n: 250 });
  const r = await green(check, t);
  assert.deepEqual([r.answer.rows.length, r.answer.values.length, r.tied.rows.length, r.tied.take], [0, 250, 300, 250]);
  const e = await expectedOf(check, t, { values: r.answer.values });
  assert.equal(e.tied.rows.length, 200);
  assert.equal(e.tied.rowsTotal, 300);
  const fits = await expectedOf(C("topN", { column: "V", n: 300 }), t, { rows: [] });
  assert.deepEqual([fits.rows.length, fits.rowsTotal, fits.tied], [200, 300, null]);
});

test("exact sums: cancelling huge cells, an overflowing running sum, a true total of zero", async () => {
  const sum = C("sum", { column: "V" });
  const cancel = mk(["V"], [["10000000000000000"], ["1"], ["-10000000000000000"]]);
  assert.deepEqual((await green(sum, cancel)).answer, { value: 1 });
  assert.equal((await grade(sum, cancel, { value: 0 })).verdict, "red");
  assert.deepEqual((await green(C("average", { column: "V" }), cancel)).answer, { value: 1 / 3 });

  const big = "9".repeat(308);
  const swing = mk(["V"], [[big], [big], [`-${big}`], [`-${big}`], ["7"]]);
  assert.deepEqual((await green(sum, swing)).answer, { value: 7 });
  const two = mk(["V"], [[big], [big]]);
  assert.deepEqual((await green(C("average", { column: "V" }), two)).answer, { value: 1e308 });

  const zero = mk(["K", "V"], [["a", "0.1"], ["b", "0.2"], ["c", "-0.3"]]);
  const pct = C("percentOfTotal", { column: "V", where: [{ column: "K", cmp: "equals", value: "a" }] });
  assert.deepEqual(cellsAnswer(pct, { t: zero }), { ok: false, kind: "no-values" });
  assert.deepEqual((await grade(pct, zero, { value: 100 })).gaps.map((g) => g.kind), ["no-values"]);
  assert.deepEqual((await green(sum, zero)).answer, { value: 0 });

  const cents = mk(["V"], [["0.1"], ["0.2"]]);
  assert.equal((await expectedOf(sum, cents, { value: 0.3 })).value, 0.3);
  const groups = mk(["G", "V"], [["a", "10000000000000000"], ["a", "1"], ["a", "-10000000000000000"]]);
  assert.deepEqual((await green(C("groupTotals", { column: "V", groupColumn: "G" }), groups)).answer, { totals: [{ group: "a", total: 1 }] });
});

test("exact sums: a cell over 400 digits enters as the double it reads as", async () => {
  const long = `1.${"0".repeat(450)}1`;
  const t = mk(["V"], [[long], ["2"]]);
  assert.deepEqual((await green(C("sum", { column: "V" }), t)).answer, { value: 3 });
});

test("median: the exact mean of the middle two cells' text, as sum reads them", async () => {
  const median = async (cells) => (await green(C("median", { column: "V" }), mk(["V"], cells.map((c) => [c])))).answer.value;
  assert.equal(await median(["0.2", "0.1"]), 0.15);
  const big = `1${"0".repeat(308)}`;
  assert.equal(await median([big, big]), 1e308);
  assert.equal(await median(["10000000000000001", "-10000000000000000"]), 0.5);
  // two large cells that nearly cancel: their own text, not the shortest form of each double
  assert.equal(await median(["1180591620717411303424", "-1180591620717411041280"]), 131072);
  assert.equal(await median(["-3", "9", "1"]), 1);
});

test("hostile input never throws; a __proto__ group is an ordinary group", async () => {
  const t = mk(["G", "V"], [["__proto__", "1"], ["constructor", "2"], ["__proto__", "3"]]);
  const check = C("groupTotals", { column: "V", groupColumn: "G" });
  assert.deepEqual((await green(check, t)).answer, { totals: [{ group: "__proto__", total: 4 }, { group: "constructor", total: 2 }] });
  assert.deepEqual((await green(C("duplicates", { column: "G" }), t)).answer, { values: ["__proto__"], rows: [2, 4] });
  const sum = C("sum", { column: "V" });
  const boom = () => { throw new Error("boom"); };
  const trap = new Proxy({}, { get: boom, ownKeys: boom, getOwnPropertyDescriptor: boom, getPrototypeOf: boom });
  const revoked = Proxy.revocable({}, {});
  revoked.revoke();
  for (const check_ of [undefined, null, 1, "x", trap, revoked.proxy, { get op() { return boom(); } }]) assert.deepEqual(cellsAnswer(check_, { t }), { ok: false, kind: "check-invalid" });
  for (const tables of [undefined, null, 1, trap, revoked.proxy, { get t() { return boom(); } }, { t: trap }, { t: { header: ["G", "V"], get rows() { return boom(); } } }]) assert.deepEqual(cellsAnswer(sum, tables), { ok: false, kind: "table-invalid" });
  for (const inputs of [null, 1, trap, revoked.proxy]) assert.deepEqual(cellsAnswer(sum, { t }, inputs), { ok: false, kind: "check-invalid" });
});

test("the answer is a fresh object: changing it changes nothing", () => {
  const check = C("rows", { where: [{ column: "Cat", cmp: "notEmpty" }] });
  cellsAnswer(check, { t: SHEET }).answer.rows.push(99);
  assert.deepEqual(cellsAnswer(check, { t: SHEET }).answer.rows, [2, 3, 4, 5]);
});

test("countIf: a bad claim value is the only gap; the conditions are not read for it (order as before #96)", async () => {
  const check = C("countIf", { where: [{ column: "V", cmp: "gt", value: 0 }] });
  const t = mk(["V"], [["x"]]);
  assert.deepEqual((await grade(check, t, { value: "1" })).gaps.map((g) => g.kind), ["claim-malformed"]);
  assert.deepEqual((await grade(check, t, { value: 0 })).gaps.map((g) => g.kind), ["unreadable-cell"]);
  assert.deepEqual(cellsAnswer(check, { t }), { ok: false, kind: "unreadable-cell", bad: [{ row: 2, column: "V" }] });
});
