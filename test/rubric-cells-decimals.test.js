import test from "node:test";
import assert from "node:assert/strict";
import { createRubric, checkStep, rubricSha, tableSha, rubricVocabulary, checkTables, checkSchema } from "../src/index.js";
import { readCellNumber, readCommaNumber } from "../src/primitives/rubric-cells.js";
import { runCheck, mk } from "./_cells-helpers.js";
import { validate } from "./_json-schema.js";

// Ruling #89 (docs/product/cells-prd.md §12): `decimals: [{ column, decimal }]` signs the decimal style of a number column. "," reads
// 1.250,50 / 1 250,50 / 12,5; "." and no entry read as before. Each test can fail: a wrong claim is red next to every green.

// the loop sheet: Customer;Status;Amount, European style (rows are 2..6)
const SHEET = mk(["Customer", "Status", "Amount"], [
  ["Acme", "Paid", "1.250,50"],
  ["Bolt", "Open", "99,90"],
  ["Cyan", "Open", "1.020,00"],
  ["Dune", "Paid", "45,10"],
  ["Echo", "Open", "12,35"],
]);
const COMMA = [{ column: "Amount", decimal: "," }];
const inputs = (tables) => Object.entries(tables).map(([name, t]) => ({ name, sha256: tableSha(t) }));
const rubricOf = (checks, tables = { t: SHEET }) => createRubric({ schema: 1, goal: "g", inputs: inputs(tables), checkpoints: { cp: { gating: true, checks } } });
const step = (check, output, tables = { t: SHEET }) => checkStep(rubricOf([check], tables), "cp", output ?? { a: 1 }, { tables });
const cells = (op, extra) => ({ id: "x", rule: "cells", table: "t", claim: "c", op, ...extra });
const bad = (check, re, tables) => assert.throws(() => rubricOf([check], tables), re);

// --- the reader, both styles ---------------------------------------------------------------------------------

test('readCommaNumber ("," style): the ruled grammar, accepted and refused forms', () => {
  const ok = [["1.250,00", 1250], ["12,50", 12.5], ["12,500", 12.5], ["1.250", 1250], ["1 250,00", 1250], ["1.250.000", 1250000], ["640", 640], ["-€1.250,50", -1250.5], ["+$12,5", 12.5], ["0,5", 0.5], ["1 250 000,5", 1250000.5]];
  for (const [s, want] of ok) assert.equal(readCommaNumber(s), want, JSON.stringify(s));
  const no = ["1,250.00", "1.25", "1.2500", "12,", "1.250.00", "1.250 000", "1  250", ",5", "1e3", "12%", "", "$-5", "1,2,3", "12,5,5", "1.250,", "1 250.5", "1 250,00"];
  for (const s of no) assert.equal(readCommaNumber(s), null, JSON.stringify(s));
});

test('"." style and no entry are today\'s reader: the same cells read the same either way', async () => {
  const dot = mk(["Amount"], [["$1,200.50"], ["300"], [" 5 "], ["1,20"]]);
  for (const extra of [{}, { decimals: [{ column: "Amount", decimal: "." }] }]) {
    const r = await step(cells("sum", { column: "Amount", ...extra }), { c: { value: 1505.5 } }, { t: mk(["Amount"], [["$1,200.50"], ["300"], [" 5 "]]) });
    assert.equal(r.verdict, "green", JSON.stringify(extra));
    const u = await step(cells("sum", { column: "Amount", ...extra }), { c: { value: 1 } }, { t: dot });
    assert.equal(u.verdict, "red");
    assert.ok(u.gaps.some((g) => g.kind === "unreadable-cell" && g.items[0] === "5:Amount"), JSON.stringify(u.gaps));
  }
  assert.equal(readCellNumber("1.250,50"), null, "today's reader is unchanged");
});

test('"," style trims a cell like the dot reader, and "," refuses the dot-style forms', async () => {
  const t = mk(["Amount"], [["  1.250,50 "], ["\t2,5\n"]]);
  assert.equal((await step(cells("sum", { column: "Amount", decimals: COMMA }), { c: { value: 1253 } }, { t })).verdict, "green");
  const dotForm = mk(["Amount"], [["1,250.50"]]);
  const r = await step(cells("sum", { column: "Amount", decimals: COMMA }), { c: { value: 1250.5 } }, { t: dotForm });
  assert.equal(r.verdict, "red");
  assert.ok(r.gaps.some((g) => g.kind === "unreadable-cell"));
});

// --- the loop sheet without the style stays red, as today ---------------------------------------------------

test("the same sheet WITHOUT decimals stays red unreadable-cell on every number op", async () => {
  for (const [check, claim] of [
    [cells("sum", { column: "Amount" }), { value: 2427.85 }],
    [cells("countIf", { where: [{ column: "Amount", cmp: "gt", value: 100 }] }), { value: 2 }],
    [cells("rows", { where: [{ column: "Amount", cmp: "gt", value: 100 }] }), { rows: [2, 4] }],
  ]) {
    const r = await step(check, { c: claim });
    assert.equal(r.verdict, "red", check.op);
    assert.ok(r.gaps.some((g) => g.kind === "unreadable-cell"), `${check.op}: ${JSON.stringify(r.gaps)}`);
  }
  const t = await step({ id: "n", rule: "table", table: "t", op: "allNumbers", column: "Amount" });
  assert.equal(t.verdict, "red");
  assert.ok(t.gaps.some((g) => g.kind === "not-number"));
});

// --- one end-to-end test per op family, green and a wrong claim red ---------------------------------------------

/** [name, check, right claim, wrong claim, the gap kind the wrong claim gives] */
const FAMILIES = [
  ["sum", cells("sum", { column: "Amount", decimals: COMMA }), { value: 2427.85 }, { value: 2427 }, "value-mismatch"],
  ["sumIf (where gt)", cells("sumIf", { column: "Amount", where: [{ column: "Amount", cmp: "gt", value: 100 }], decimals: COMMA }), { value: 2270.5 }, { value: 1250.5 }, "value-mismatch"],
  ["average", cells("average", { column: "Amount", decimals: COMMA }), { value: 485.57 }, { value: 485 }, "value-mismatch"],
  ["max (median, min, topN share the reader)", cells("max", { column: "Amount", decimals: COMMA }), { value: 1250.5 }, { value: 1250 }, "value-mismatch"],
  ["countIf", cells("countIf", { where: [{ column: "Amount", cmp: "between", lo: 40, hi: 100 }], decimals: COMMA }), { value: 2 }, { value: 3 }, "value-mismatch"],
  ["rows where gt", cells("rows", { where: [{ column: "Amount", cmp: "gt", value: 100 }], decimals: COMMA }), { rows: [2, 4] }, { rows: [2, 3] }, "rows-missing"],
  ["rows keys (valueKind number)", cells("rows", { keyColumn: "Amount", valueKind: "number", where: [{ column: "Status", cmp: "equals", value: "Open" }], decimals: COMMA }), { keys: [99.9, 1020, 12.35] }, { keys: [99.9, 1020, 12.3] }, "keys-extra"],
  ["lookup (valueKind number)", cells("lookup", { column: "Amount", keyColumn: "Customer", keyValue: "Bolt", valueKind: "number", decimals: COMMA }), { value: 99.9 }, { value: 99 }, "value-mismatch"],
  ["found (valueKind number, needle in the column's style)", cells("found", { column: "Amount", needle: "99,90", valueKind: "number", decimals: COMMA }), { value: true }, { value: false }, "value-mismatch"],
  ["uniqueCount (valueKind number)", cells("uniqueCount", { column: "Amount", valueKind: "number", decimals: COMMA }), { value: 5 }, { value: 4 }, "value-mismatch"],
  ["topN", cells("topN", { column: "Amount", n: 2, decimals: COMMA }), { rows: [2, 4] }, { rows: [2, 3] }, "rows-extra"],
  ["groupTotals", cells("groupTotals", { column: "Amount", groupColumn: "Status", decimals: COMMA }), { totals: [{ group: "Paid", total: 1295.6 }, { group: "Open", total: 1132.25 }] }, { totals: [{ group: "Paid", total: 1295.6 }, { group: "Open", total: 1132 }] }, "group-total-mismatch"],
  ["percentOfTotal", cells("percentOfTotal", { column: "Amount", where: [{ column: "Amount", cmp: "gt", value: 100 }], decimals: COMMA }), { value: 93.52 }, { value: 50 }, "value-mismatch"],
  ["band (no asOf)", cells("band", { column: "Amount", bands: [{ name: "small", lt: 100 }, { name: "big", gte: 100 }], decimals: COMMA }), { bands: { 2: "big", 3: "small", 4: "big", 5: "small", 6: "small" } }, { bands: { 2: "big", 3: "big", 4: "big", 5: "small", 6: "small" } }, "band-mismatch"],
];
for (const [name, check, good, wrong, kind] of FAMILIES) {
  test(`decimals "," end to end: ${name}`, async () => {
    const g = await step(check, { c: good });
    assert.equal(g.verdict, "green", JSON.stringify(g.gaps) + JSON.stringify(g.fault));
    const r = await step(check, { c: wrong });
    assert.equal(r.verdict, "red");
    assert.ok(r.gaps.some((x) => x.kind === kind), `${name}: wanted ${kind}, got ${JSON.stringify(r.gaps)}`);
  });
}

test("decimals: allNumbers (table rule) is green on the sheet and red on a cell that is not a comma-style number", async () => {
  const check = { id: "n", rule: "table", table: "t", op: "allNumbers", column: "Amount", decimals: COMMA };
  assert.equal((await step(check)).verdict, "green");
  const t = mk(["Amount"], [["1.250,50"], ["1,250.50"]]);
  const r = await step(check, undefined, { t });
  assert.equal(r.verdict, "red");
  assert.ok(r.gaps.some((g) => g.kind === "not-number" && g.items.join() === "3"));
});

test("decimals: where number cmps on two columns, each in its own style (a column with no entry stays dot)", async () => {
  const t = mk(["Id", "Eu", "Us"], [["a", "1.250,50", "1,250.50"], ["b", "99,90", "99.90"]]);
  const check = cells("rows", { where: [{ column: "Eu", cmp: "gt", value: 1000 }, { column: "Us", cmp: "gt", value: 1000 }], decimals: [{ column: "Eu", decimal: "," }] });
  assert.equal((await step(check, { c: { rows: [2] } }, { t })).verdict, "green");
  const flipped = cells("rows", { where: [{ column: "Eu", cmp: "gt", value: 1000 }, { column: "Us", cmp: "gt", value: 1000 }] });
  assert.equal((await step(flipped, { c: { rows: [2] } }, { t })).verdict, "red", "without the entry the Eu column is unreadable");
});

test("decimals: rowMath reads a, b and result in their own styles; a wrong total is red", () => {
  const t = mk(["Net", "Tax", "Total"], [["1.000,00", "190,00", "1.190,00"], ["10,5", "2,5", "13"]]);
  const check = { id: "m", rule: "table", table: "t", op: "rowMath", fn: "add", a: "Net", b: "Tax", result: "Total", decimals: ["Net", "Tax", "Total"].map((column) => ({ column, decimal: "," })) };
  assert.equal(runCheck(check, { t }).verdict, "green");
  const wrong = mk(["Net", "Tax", "Total"], [["1.000,00", "190,00", "1.191,00"]]);
  const r = runCheck(check, { t: wrong });
  assert.equal(r.verdict, "red");
  assert.ok(r.gaps.some((g) => g.kind === "row-math-mismatch"));
  const noStyle = runCheck({ ...check, decimals: undefined }, { t });
  assert.ok(noStyle.gaps.some((g) => g.kind === "unreadable-cell"), "without decimals it is unreadable");
});

test("decimals: diff newColumnRule reads the AFTER table with the signed style (before and after use the same entries)", () => {
  const before = mk(["Id", "Net", "Tax"], [["a", "1.000,00", "190,00"], ["b", "10,5", "2,5"]]);
  const after = mk(["Id", "Net", "Tax", "Total"], [["a", "1.000,00", "190,00", "1.190,00"], ["b", "10,5", "2,5", "13"]]);
  const check = { id: "d", rule: "diff", before: "b", after: "a", keyColumn: "Id", op: "newColumnRule", fn: "add", a: "Net", b: "Tax", result: "Total", decimals: ["Net", "Tax", "Total"].map((column) => ({ column, decimal: "," })) };
  assert.equal(runCheck(check, { b: before, a: after }).verdict, "green");
  const wrongAfter = mk(["Id", "Net", "Tax", "Total"], [["a", "1.000,00", "190,00", "1.190,00"], ["b", "10,5", "2,5", "14"]]);
  const r = runCheck(check, { b: before, a: wrongAfter });
  assert.equal(r.verdict, "red");
  assert.ok(r.gaps.some((g) => g.kind === "row-math-mismatch" && g.items.join() === "3"));
});

// --- the reader and the claim: signed values stay JS numbers ------------------------------------------------------

test('"12,500" reads as 12.5 (a comma is the decimal point), never 12500; "1.250" reads as 1250', async () => {
  const t = mk(["Amount"], [["12,500"]]);
  assert.equal((await step(cells("sum", { column: "Amount", decimals: COMMA }), { c: { value: 12.5 } }, { t })).verdict, "green");
  assert.equal((await step(cells("sum", { column: "Amount", decimals: COMMA }), { c: { value: 12500 } }, { t })).verdict, "red");
  const t2 = mk(["Amount"], [["1.250"]]);
  assert.equal((await step(cells("sum", { column: "Amount", decimals: COMMA }), { c: { value: 1250 } }, { t: t2 })).verdict, "green");
  assert.equal((await step(cells("sum", { column: "Amount", decimals: COMMA }), { c: { value: "1250,00" } }, { t: t2 })).verdict, "red", "a claim stays a JS number");
});

// --- a spec that does not sign decimals keeps its bytes ----------------------------------------------------------------

test("rubricSha of an existing spec (no decimals) is pinned: the field's arrival changed no bytes", () => {
  const spec = { schema: 1, goal: "g", inputs: [{ name: "t", sha256: "a".repeat(64) }], checkpoints: { cp: { gating: true, checks: [
    { id: "s", rule: "cells", table: "t", claim: "c", op: "sumIf", column: "Amt", where: [{ column: "Amt", cmp: "gt", value: 5 }], tolerance: 0.01 },
    { id: "n", rule: "table", table: "t", op: "allNumbers", column: "Amt", allowEmpty: true },
  ] } } };
  assert.equal(rubricSha(spec), "d3689cb169b6ddf8b46e8dfe914966110bff771f4ec9d47463a954dc2f191a9a"); // computed on main before this change
  const withStyle = structuredClone(spec);
  withStyle.checkpoints.cp.checks[0].decimals = [{ column: "Amt", decimal: "," }];
  assert.notEqual(rubricSha(withStyle), rubricSha(spec), "signing decimals is part of the signature");
});

// --- createRubric refusals ---------------------------------------------------------------------------------------------

test("createRubric refuses a malformed decimals", () => {
  const sum = (decimals) => cells("sum", { column: "Amount", decimals });
  bad(sum(","), /decimals must be a list of 1-50/);
  bad(sum([]), /decimals must be a list of 1-50/);
  bad(sum(["x"]), /decimals\[0\] must be \{ column, decimal \}/);
  bad(sum([null]), /decimals\[0\] must be \{ column, decimal \}/);
  bad(sum([{ column: "Amount", decimal: ",", extra: 1 }]), /decimals\[0\]\.extra is not a recognised field/);
  bad(sum([{ column: "Amount" }]), /decimals\[0\]\.decimal must be one of "\.", ","/);
  bad(sum([{ column: "Amount", decimal: ";" }]), /decimals\[0\]\.decimal must be one of/);
  bad(sum([{ column: "Amount", decimal: "comma" }]), /decimals\[0\]\.decimal must be one of/);
  bad(sum([{ column: "", decimal: "," }]), /decimals\[0\]\.column must be a non-blank string/);
  bad(sum([{ column: "Amount", decimal: "," }, { column: "Amount", decimal: "." }]), /decimals must hold one entry per column/);
  const many = Array.from({ length: 51 }, (_, i) => ({ column: `C${i}`, decimal: "," }));
  bad(sum(many), /decimals must be a list of 1-50/);
});

test("createRubric: an entry must name a column the check reads as a number", () => {
  bad(cells("sum", { column: "Amount", decimals: [{ column: "Status", decimal: "," }] }), /decimals has an entry for column "Status", which the check does not read as a number/);
  bad(cells("groupTotals", { column: "Amount", groupColumn: "Status", decimals: [{ column: "Status", decimal: "," }] }), /does not read as a number/);
  bad(cells("lookup", { column: "Amount", keyColumn: "Customer", keyValue: "Bolt", valueKind: "number", decimals: [{ column: "Customer", decimal: "," }] }), /does not read as a number/);
  bad(cells("lookup", { column: "Amount", keyColumn: "Customer", keyValue: "Bolt", valueKind: "text", decimals: COMMA }), /does not read as a number/);
  bad(cells("rows", { keyColumn: "Amount", where: [{ column: "Status", cmp: "equals", value: "Open" }], decimals: COMMA }), /does not read as a number/);
  bad(cells("countIf", { where: [{ column: "Status", cmp: "equals", value: "Open" }], decimals: COMMA }), /does not read as a number/);
  bad(cells("band", { column: "Due", asOf: "2026-01-01", dateFormats: [{ column: "Due", format: "YYYY-MM-DD" }], bands: [{ name: "a", gte: 0 }], decimals: COMMA }), /does not read as a number/);
});

test("createRubric: a column is read one way, never a date column and a decimals column", () => {
  const both = cells("countIf", { where: [{ column: "Amount", cmp: "gt", value: 1 }, { column: "Amount", cmp: "dateOn", value: "2026-01-01" }], dateFormats: [{ column: "Amount", format: "YYYY-MM-DD" }], decimals: COMMA });
  bad(both, /decimals has an entry for column "Amount", which is also a date column/);
});

test("createRubric: decimals is not a recognised field on an op that never reads a number", () => {
  for (const c of [
    cells("count", { column: "Amount" }), cells("countEmpty", { column: "Amount" }), cells("duplicates", { column: "Amount" }),
    cells("earliest", { column: "Amount", dateFormats: [{ column: "Amount", format: "YYYY-MM-DD" }] }),
    { id: "x", rule: "table", table: "t", op: "noEmpty", column: "Amount" },
    { id: "x", rule: "table", table: "t", op: "rowCount", n: 5 },
    { id: "x", rule: "table", table: "t", op: "noEmptyRows" },
    cells("rowCount", {}),
  ]) bad({ ...c, decimals: COMMA }, /decimals is not a recognised field/);
  bad({ id: "x", rule: "diff", before: "t", after: "t2", keyColumn: "Customer", op: "untouchedIdentical", decimals: COMMA }, /decimals is not a recognised field/, { t: SHEET });
});

test("createRubric: a found needle must read as a number in the column's style", () => {
  const f = (needle, decimals) => cells("found", { column: "Amount", needle, valueKind: "number", ...(decimals ? { decimals } : {}) });
  assert.doesNotThrow(() => rubricOf([f("99,90", COMMA)]));
  assert.doesNotThrow(() => rubricOf([f("99.90")]));
  bad(f("99.90", COMMA), /needle must read as a number when valueKind is number/);
  bad(f("99,90"), /needle must read as a number when valueKind is number/);
});

// --- found valueKind number flags unreadable cells (ruling #89 amendment, 2026-12-06) ------------------------------------

test("found number over comma cells without decimals is red unreadable-cell, whatever the claim", async () => {
  const f = cells("found", { column: "Amount", needle: "99.90", valueKind: "number" });
  for (const value of [false, true]) {
    const r = await step(f, { c: { value } });
    assert.equal(r.verdict, "red", String(value));
    const g = r.gaps.find((x) => x.kind === "unreadable-cell");
    assert.ok(g, JSON.stringify(r.gaps));
    assert.deepEqual(g.items, ["2:Amount", "3:Amount", "4:Amount", "5:Amount", "6:Amount"]);
  }
});

test("found number: the same column WITH decimals reads, green with the right claim, red with the wrong one", async () => {
  const f = cells("found", { column: "Amount", needle: "99,90", valueKind: "number", decimals: COMMA });
  assert.equal((await step(f, { c: { value: true } })).verdict, "green");
  assert.equal((await step(f, { c: { value: false } })).verdict, "red");
});

test("found number: a blank cell is skipped, readable numbers behave as before", async () => {
  const t = mk(["Amount"], [["5"], [""], ["7.5"]]);
  const f = cells("found", { column: "Amount", needle: "7.5", valueKind: "number" });
  assert.equal((await step(f, { c: { value: true } }, { t })).verdict, "green");
  assert.equal((await step(f, { c: { value: false } }, { t })).verdict, "red");
});

test("found number: one text cell is red unreadable-cell naming its row, even when the needle is found elsewhere", async () => {
  const t = mk(["Amount"], [["5"], ["abc"], ["7.5"]]);
  const r = await step(cells("found", { column: "Amount", needle: "7.5", valueKind: "number" }), { c: { value: true } }, { t });
  assert.equal(r.verdict, "red");
  assert.deepEqual(r.gaps.find((x) => x.kind === "unreadable-cell")?.items, ["3:Amount"]);
});

test("found text kind is unchanged: unreadable-looking cells are plain text, no unreadable-cell", async () => {
  const f = cells("found", { column: "Amount", needle: "99,90" });
  assert.equal((await step(f, { c: { value: true } })).verdict, "green");
  const r = await step(cells("found", { column: "Amount", needle: "99.90" }), { c: { value: false } });
  assert.equal(r.verdict, "green");
});

// --- the surface: vocabulary, schema, checkTables, the worked example ------------------------------------------------

test("vocabulary: decimals is listed per op that reads a number, marked as a column field, and its closed list is published", () => {
  const V = rubricVocabulary;
  assert.deepEqual(V.cells.decimals, [".", ","]);
  assert.equal(V.rules.cells.fields.decimals.columnAt, "each.column");
  assert.equal(V.rules.cells.fields.decimals.type, "decimal-list");
  for (const op of ["sum", "sumIf", "countIf", "rows", "topN", "groupTotals", "percentOfTotal", "band", "found", "lookup", "uniqueCount"]) assert.ok(V.rules.cells.ops[op].allows.includes("decimals"), op);
  for (const op of ["count", "countEmpty", "duplicates", "earliest", "latest", "daysBetween"]) assert.ok(!V.rules.cells.ops[op].allows.includes("decimals"), op);
  assert.ok(V.rules.table.ops.allNumbers.allows.includes("decimals") && V.rules.table.ops.rowMath.allows.includes("decimals"));
  assert.ok(!V.rules.table.ops.allDates.allows.includes("decimals"));
  assert.ok(V.rules.diff.ops.newColumnRule.allows.includes("decimals") && !V.rules.diff.ops.rowsAdded.allows.includes("decimals"));
});

test("checkSchema offers decimals as { column: header enum, decimal: enum }; a schema-valid entry passes createRubric", () => {
  const s = checkSchema({ rules: ["cells", "table"], columns: ["Customer", "Amount"], tables: ["t"] });
  const d = s.properties.decimals;
  assert.equal(d.type, "array");
  assert.equal(d.maxItems, 50);
  assert.deepEqual(d.items.properties.column.enum, ["Customer", "Amount"]);
  assert.deepEqual(d.items.properties.decimal.enum, [".", ","]);
  const ok = { id: "x", rule: "cells", table: "t", claim: "c", op: "sum", column: "Amount", decimals: COMMA };
  assert.deepEqual(validate(s, ok), []);
  assert.ok(validate(s, { ...ok, decimals: [{ column: "Nope", decimal: "," }] }).length > 0, "a column that is not a header is refused by the schema");
  assert.ok(validate(s, { ...ok, decimals: [{ column: "Amount", decimal: ";" }] }).length > 0);
});

test("checkTables finds a decimals entry whose column is not a header (field decimals[i].column)", () => {
  const check = { id: "x", rule: "cells", table: "t", claim: "c", op: "sum", column: "Amount", decimals: [{ column: "Nope", decimal: "," }] };
  // the entry is unused, so createRubric refuses the check first; the column problem appears once the entry names a real use
  const probs = checkTables({ schema: 1, goal: "g", inputs: inputs({ t: SHEET }), checkpoints: { cp: { gating: true, checks: [check] } } }, { t: SHEET });
  assert.equal(probs.length, 1);
  assert.equal(probs[0].kind, "refused");
  const okCheck = { ...check, op: "sumIf", where: [{ column: "Gone", cmp: "gt", value: 1 }], decimals: [{ column: "Gone", decimal: "," }] };
  const p2 = checkTables({ schema: 1, goal: "g", inputs: inputs({ t: SHEET }), checkpoints: { cp: { gating: true, checks: [okCheck] } } }, { t: SHEET });
  assert.deepEqual(p2.map((p) => p.field).sort(), ["decimals[0].column", "where[0].column"]);
});

test("the worked decimals example runs green through checkStep and a wrong claim is red", async () => {
  const ex = rubricVocabulary.cells.decimalsExample;
  const tables = { e: rubricVocabulary.cells.exampleTables.e };
  const rubric = createRubric({ schema: 1, goal: "g", inputs: inputs(tables), checkpoints: { cp: { gating: true, checks: [ex.check] } } });
  const g = await checkStep(rubric, "cp", ex.output, { tables });
  assert.equal(g.verdict, "green", JSON.stringify(g.gaps));
  const r = await checkStep(rubric, "cp", { answer: { value: 13629 } }, { tables });
  assert.equal(r.verdict, "red");
});

// One list of number-reading ops (the `num` flag in the OPS table of rubric-cells.js): a `decimals` entry is accepted for a column exactly
// when the op reads that column as a number. Catches an op that reads dot-style while `decimals` is refused, and an entry that is never applied.
// Covers: the worked example of every op of the cells, table and diff rules (a date column of the example is skipped: read as a date, never as
// a number), plus VARIANTS, the number forms the examples do not use (found/uniqueCount with valueKind number, rows with a number keyColumn,
// band without asOf). Together that reaches the `num` flag of all 8 ops that carry one: rows, found, uniqueCount, band, newColumnRule, rowMath,
// median, topN. Not covered: lookup number, and a date column.
const EX = rubricVocabulary.cells.exampleTables;
const food = [{ column: "Cat", cmp: "equals", value: "food" }];
const VARIANTS = {
  "found number": cells("found", { claim: "answer", column: "Amount", needle: "300", valueKind: "number" }),
  "uniqueCount number": cells("uniqueCount", { claim: "answer", column: "Amount", valueKind: "number" }),
  "rows keyColumn number": cells("rows", { claim: "answer", where: food, keyColumn: "Amount", valueKind: "number" }),
  "band without asOf": cells("band", { claim: "answer", column: "Amount", bands: [{ name: "small", lt: 100 }, { name: "big", gte: 100 }] }),
};
const CLAIMS = { "found number": { value: true }, "uniqueCount number": { value: 3 }, "rows keyColumn number": { keys: [600, 50] }, "band without asOf": { bands: { 2: "big", 3: "big", 4: "small" } } };

/** One check: for every column, `decimals` accepted by createRubric === a "," style cell in that column is read as a number. Returns how many columns accept it. */
async function sweepColumns(label, check, output) {
  const names = check.rule === "diff" ? [check.before, check.after] : [check.table];
  const dateCols = new Set((check.dateFormats ?? []).map((e) => e.column));
  let accepted = 0;
  for (const [j, col] of EX[names[0]].header.entries()) {
    if (dateCols.has(col)) continue;
    // the column in "," style in every table the check reads: a dot-style number read makes every cell unreadable
    const tables = { ...EX };
    for (const n of names) tables[n] = { header: EX[n].header, rows: EX[n].rows.map((r) => ({ rowNumber: r.rowNumber, cells: r.cells.map((c, k) => (k === j ? "1.250,50" : c)) })) };
    const specOf = (ck) => ({ schema: 1, goal: "g", inputs: names.map((n) => ({ name: n, sha256: tableSha(tables[n]) })), checkpoints: { cp: { gating: true, checks: [ck] } } });
    let takesEntry = true;
    try { createRubric(specOf({ ...check, decimals: [{ column: col, decimal: "," }] })); } catch { takesEntry = false; }
    const r = await checkStep(createRubric(specOf(check)), "cp", output ?? { answer: { value: "x" } }, { tables });
    const reads = /"kind":"(unreadable-cell|lookup-unreadable|not-number)"/.test(JSON.stringify(r));
    assert.equal(takesEntry, reads, `${label} column ${col}: decimals entry accepted=${takesEntry}, column read as a number=${reads}`);
    if (takesEntry) accepted++;
  }
  return accepted;
}

test("every worked example: a column is accepted in `decimals` if and only if the op reads it as a number", async () => {
  let accepted = 0;
  for (const rule of ["cells", "table", "diff"]) {
    for (const [op, d] of Object.entries(rubricVocabulary.rules[rule].ops)) accepted += await sweepColumns(`${rule}.${op}`, d.example.check, d.example.output);
  }
  assert.ok(accepted >= 10, "the sweep must reach number-reading ops, or the equality above proves nothing");
});

test("the number forms the worked examples do not use: a column is accepted in `decimals` if and only if read as a number", async () => {
  for (const [name, check] of Object.entries(VARIANTS)) assert.ok(await sweepColumns(name, check, { answer: CLAIMS[name] }) > 0, `${name}: no column takes a decimals entry, so the equality proves nothing`);
});
