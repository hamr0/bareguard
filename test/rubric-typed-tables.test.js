// Tables with typed cells, bareoffice's table() shape (RULED #97, cells-prd §17), and `tableText`.
import test from "node:test";
import assert from "node:assert/strict";
import { cellsAnswer, formulaRows, tableText, tableSha, checkTables, runTableChecks, createRubric, checkStep, renderGaps } from "../src/index.js";

// --- hand-made tables --------------------------------------------------------
const cell = (text, kind) => ({ text, kind });
const S = (s) => cell(s, "text");
const N = (s) => cell(String(s), "number");
const D = (s) => cell(s, "date");
const E = cell("", "empty");
const NONE = cell("", "none");
const MERGED = cell("", "merged");
/** header strings -> text cells; `data` = rows of cells at rows 2.. (or `[rowNumber, cells]` pairs with `at`). */
const office = (header, data, headerRow = 1) => ({ headerRow, header: header.map((h) => (typeof h === "string" ? (h === "" ? E : S(h)) : h)), rows: data.map((cells, i) => ({ rowNumber: headerRow + 1 + i, cells })) });
const at = (header, rows, headerRow = 1) => ({ headerRow, header: header.map(S), rows: rows.map(([rowNumber, cells]) => ({ rowNumber, cells })) });
const plain = (header, data) => ({ header, rows: data.map((cells, i) => ({ rowNumber: 2 + i, cells })) });

const C = (op, extra = {}) => ({ id: "c", rule: "cells", table: "t", claim: "a", op, ...extra });
const Tb = (op, extra = {}) => ({ id: "c", rule: "table", table: "t", op, ...extra });
const Df = (op, extra = {}) => ({ id: "c", rule: "diff", before: "t", after: "u", keyColumn: "Id", op, ...extra });
const rubricOf = (check, t) => createRubric({ schema: 1, goal: "g", inputs: [{ name: "t", sha256: tableSha(t) ?? "0".repeat(64) }], checkpoints: { cp: { gating: true, checks: [check] } } });
const grade = async (check, t, claim, u) => checkStep(rubricOf(check, t), "cp", { a: claim ?? {}, done: "x" }, { tables: { t, ...(u ? { u } : {}) } });
const kinds = (r) => r.gaps.map((g) => g.kind);
const ask = (check, t) => cellsAnswer(check, { t });
const value = (check, t) => {
  const r = ask(check, t);
  assert.equal(r.ok, true, JSON.stringify(r));
  return r.answer.value;
};
const dates = (format, ...columns) => columns.map((column) => ({ column, format }));

// --- point 1: input ----------------------------------------------------------

test("1. a typed table is taken by cellsAnswer, checkStep, formulaRows, tableSha, checkTables and runTableChecks", async () => {
  const t = office(["Id", "Amount"], [[S("a"), N(1)], [S("b"), N(2)]]);
  assert.equal(value(C("sum", { column: "Amount" }), t), 3);
  assert.equal((await grade(C("sum", { column: "Amount" }), t, { value: 3 })).verdict, "green");
  assert.equal((await grade(C("sum", { column: "Amount" }), t, { value: 4 })).verdict, "red");
  const over = { op: "gt", left: { col: "Amount" }, right: { num: 1 } };
  assert.deepEqual(formulaRows(C("formula", { where: over }), { t }).rows, [3]);
  assert.match(tableSha(t), /^[0-9a-f]{64}$/);
  const spec = { schema: 1, goal: "g", inputs: [{ name: "t", sha256: tableSha(t) }], checkpoints: { s: { gating: true, checks: [C("sum", { column: "Amount" })] } } };
  assert.deepEqual(checkTables(spec, { t }), []);
  const rubric = createRubric({ ...spec, checkpoints: { s: { gating: true, checks: [Tb("allNumbers", { column: "Amount" })] } } });
  assert.equal(runTableChecks(rubric, "s", { t })[0].verdict, "green");
});

test("1. string cells count as text, unknown fields and formula are ignored, and a typed text table hashes like the string table", async () => {
  const strings = plain(["Id", "Amount"], [["a", "1"], ["b", ""]]);
  const mixed = { headerRow: 1, header: ["Id", { ...S("Amount"), extra: 1 }], rows: [
    { rowNumber: 2, cells: [S("a"), { text: "1", kind: "bool", formula: "=1", other: {} }] },
    { rowNumber: 3, cells: ["b", E] },
  ], sheet: "x" };
  assert.equal(tableSha(mixed), tableSha(strings));
  assert.equal(value(C("sum", { column: "Amount" }), mixed), 1);
});

test("1. a bad cell is table-invalid", async () => {
  const bad = [
    { text: "x", kind: "string" }, { text: "x" }, { kind: "text" }, { text: 5, kind: "number" }, cell("", "number"), cell("  ", "number"), cell("abc", "number"), cell("Infinity", "number"),
    cell("x", "empty"), cell("x", "none"), cell("x", "merged"), 5, null, ["a"], cell("1", "toString"), cell("1", "__proto__"), cell("", "constructor"),
  ];
  for (const b of bad) {
    for (const t of [office(["A"], [[b]]), { headerRow: 1, header: [b], rows: [] }]) {
      assert.deepEqual(ask(C("rowCount"), t), { ok: false, kind: "table-invalid" }, JSON.stringify(b));
      assert.equal(tableSha(t), null, JSON.stringify(b));
      assert.deepEqual(tableText(t), { ok: false, kind: "table-invalid" });
    }
  }
});

test("1. hostile cells: getters are read once, a throwing getter or revoked Proxy is table-invalid, __proto__ is just an extra field", async () => {
  let reads = { text: 0, kind: 0 };
  const sly = { get text() { return ++reads.text === 1 ? "5" : "999"; }, get kind() { return ++reads.kind === 1 ? "number" : "none"; } };
  assert.equal(value(C("sum", { column: "A" }), office(["A"], [[sly]])), 5);
  assert.deepEqual(reads, { text: 1, kind: 1 });
  const boom = { get text() { throw new Error("x"); }, kind: "text" };
  const revoked = Proxy.revocable({}, {});
  revoked.revoke();
  for (const b of [boom, revoked.proxy]) assert.deepEqual(ask(C("rowCount"), office(["A"], [[b]])), { ok: false, kind: "table-invalid" });
  const proto = JSON.parse('{"__proto__":{"kind":"none"},"text":"7","kind":"number"}');
  assert.equal(value(C("sum", { column: "A" }), office(["A"], [[proto]])), 7);
});

// --- point 2: one conversion step --------------------------------------------

test("2. a number in a \",\" column keeps its value", async () => {
  const t = office(["A"], [[N(1.125)], [N(-2.5)]]);
  const decimals = [{ column: "A", decimal: "," }];
  assert.equal(value(C("sum", { column: "A", decimals }), t), -1.375);
  assert.equal(value(C("sum", { column: "A" }), t), -1.375);
  assert.deepEqual(tableText(t, { decimals }).rows.map((r) => r.cells[0]), ["1,125", "-2,5"]);
  assert.deepEqual(ask(C("found", { column: "A", needle: "1,125", valueKind: "number", decimals }), t).answer, { value: true });
});

test("2. text \"1.250,50\" still follows the signed style, beside real numbers", async () => {
  const t = office(["A"], [[S("1.250,50")], [N(1.125)]]);
  assert.equal(value(C("sum", { column: "A", decimals: [{ column: "A", decimal: "," }] }), t), 1251.625);
  assert.deepEqual(ask(C("sum", { column: "A" }), t), { ok: false, kind: "unreadable-cell", bad: [{ row: 2, column: "A" }] });
});

test("2. 1e-7 and 1e+21 are written out", async () => {
  const t = office(["A"], [[N(1e-7)], [N(1e21)], [N(-1.5e-7)]]);
  assert.deepEqual(tableText(t).rows.map((r) => r.cells[0]), ["0.0000001", "1000000000000000000000", "-0.00000015"]);
  assert.deepEqual(tableText(t, { decimals: [{ column: "A", decimal: "," }] }).rows[0].cells, ["0,0000001"]);
  assert.equal(value(C("min", { column: "A" }), t), -1.5e-7);
  assert.equal(value(C("max", { column: "A" }), t), 1e21);
});

test("2. a number written another way means the number, never a thousands group", async () => {
  const t = office(["A"], [[cell(" 1.250 ", "number")]]);
  assert.equal(value(C("sum", { column: "A", decimals: [{ column: "A", decimal: "," }] }), t), 1.25);
});

test("2. each signed date format is written out and accepted back as a claim", async () => {
  const t = office(["Due"], [[D("2026-03-05")], [D("2026-12-25")]]);
  const want = { "YYYY-MM-DD": "2026-03-05", "DD/MM/YYYY": "05/03/2026", "MM/DD/YYYY": "03/05/2026", "D MMM YYYY": "5 Mar 2026" };
  for (const [format, text] of Object.entries(want)) {
    const dateFormats = dates(format, "Due");
    assert.equal(tableText(t, { dateFormats }).rows[0].cells[0], text);
    const check = C("earliest", { column: "Due", dateFormats });
    assert.equal(value(check, t), text);
    assert.equal((await grade(check, t, { value: text })).verdict, "green", format);
    assert.equal((await grade(C("lookup", { column: "Due", keyColumn: "Due", keyValue: text, valueKind: "date", dateFormats }), t, { value: text })).verdict, "green", format);
  }
  assert.deepEqual(tableText(t).rows.map((r) => r.cells[0]), ["2026-03-05", "2026-12-25"]);
});

test("2. a date with a time, and a time alone, are unreadable in a date column", async () => {
  for (const text of ["2026-03-15T13:30:00", "13:30:00", "1900-01-01T12:00:00", "00:00:00"]) {
    for (const format of ["YYYY-MM-DD", "DD/MM/YYYY"]) {
      const r = ask(C("earliest", { column: "Due", dateFormats: dates(format, "Due") }), office(["Due"], [[D(text)]]));
      assert.deepEqual(r, { ok: false, kind: "unreadable-cell", bad: [{ row: 2, column: "Due" }] }, text);
    }
  }
});

test("2. kind wins over the column: a date in a number column and a number in a date column are unreadable", async () => {
  const bad = { ok: false, kind: "unreadable-cell", bad: [{ row: 2, column: "A" }] };
  assert.deepEqual(ask(C("sum", { column: "A" }), office(["A"], [[D("2026-03-15")]])), bad);
  for (const format of ["YYYY-MM-DD", "DD/MM/YYYY", "D MMM YYYY"]) {
    assert.deepEqual(ask(C("latest", { column: "A", dateFormats: dates(format, "A") }), office(["A"], [[N(20260315)]])), bad);
  }
});

test("2. bool and error are their text, empty is blank", async () => {
  const t = office(["A"], [[cell("TRUE", "bool")], [cell("#N/A", "error")], [E]]);
  assert.equal(value(C("count", { column: "A" }), t), 2);
  assert.equal(value(C("countEmpty", { column: "A" }), t), 1);
  assert.deepEqual(ask(C("sum", { column: "A" }), t).bad, [{ row: 2, column: "A" }, { row: 3, column: "A" }]);
});

// --- point 3: no-result and merged-cell ---------------------------------------

const held = (kindCell) => office(["Id", "Amount", "Due", "Note"], [
  [S("a"), N(1), D("2026-01-01"), S("x")],
  [S("b"), kindCell, D("2026-01-02"), S("y")],
]);
const ISO = dates("YYYY-MM-DD", "Due");

for (const [kindCell, kind] of [[NONE, "no-result"], [MERGED, "merged-cell"]]) {
  test(`3. ${kind}: every cells op that reads the column gives no answer and a red, before the claim`, async () => {
    const t = held(kindCell);
    const where = [{ column: "Amount", cmp: "gt", value: 100 }];
    const num = { column: "Amount" };
    const checks = [
      C("count", num), C("countEmpty", num), C("countIf", { where }), C("sum", num), C("sumIf", { column: "Id", where }), C("average", num),
      C("averageIf", { column: "Amount", where }), C("median", num), C("min", num), C("max", num), C("found", { column: "Amount", needle: "1" }),
      C("lookup", { column: "Id", keyColumn: "Amount", keyValue: "1", valueKind: "text" }), C("rows", { where }), C("topN", { column: "Amount", n: 1 }),
      C("uniqueCount", num), C("duplicates", num), C("groupTotals", { column: "Amount", groupColumn: "Id" }), C("groupTotals", { column: "Id", groupColumn: "Amount" }),
      C("percentOfTotal", { column: "Amount", where }), C("band", { column: "Amount", bands: [{ name: "all" }] }),
      C("formula", { where: { op: "gt", left: { col: "Amount" }, right: { num: 0 } } }), C("formula", { aggregate: { fn: "sum", column: "Amount" } }),
      C("formula", { where: { op: "gt", left: { col: "Amount" }, right: { num: 0 } }, unreadable: "skip" }),
    ];
    const bad = [{ row: 3, column: "Amount" }];
    for (const check of checks) {
      assert.deepEqual(ask(check, t), { ok: false, kind, bad }, check.op);
      const r = await grade(check, t, { value: "nonsense" });
      assert.equal(r.verdict, "red", check.op);
      assert.deepEqual(r.gaps.map((g) => [g.kind, g.items]), [[kind, ["3:Amount"]]], check.op);
      if (check.op === "formula") assert.deepEqual(formulaRows(check, { t }), { ok: false, kind, bad });
    }
  });

  test(`3. ${kind}: date ops, and from / to / cell read only their own rows`, async () => {
    const t = office(["Due", "End"], [[D("2026-01-01"), D("2026-01-05")], [kindCell, kindCell], [D("2026-01-03"), D("2026-01-04")]]);
    const dateFormats = dates("YYYY-MM-DD", "Due", "End");
    const due = dates("YYYY-MM-DD", "Due");
    for (const check of [
      C("earliest", { column: "Due", dateFormats: due }), C("latest", { column: "Due", dateFormats: due }),
      C("daysSince", { column: "Due", asOf: "2026-02-01", dateFormats: due }), C("band", { column: "Due", asOf: "2026-02-01", dateFormats: due, bands: [{ name: "all" }] }),
      C("daysBetween", { from: { column: "Due", row: 3 }, to: { column: "End", row: 2 }, dateFormats }),
      C("daysSince", { cell: { column: "End", row: 3 }, asOf: "2026-02-01", dateFormats: dates("YYYY-MM-DD", "End") }),
    ]) assert.equal(ask(check, t).kind, kind, check.op);
    assert.equal(value(C("daysBetween", { from: { column: "Due", row: 2 }, to: { column: "End", row: 4 }, dateFormats }), t), 3);
    assert.equal(value(C("daysSince", { cell: { column: "Due", row: 4 }, asOf: "2026-01-05", dateFormats: due }), t), 2);
    assert.deepEqual(ask(C("daysBetween", { from: { column: "End", row: 3 }, to: { column: "Due", row: 3 }, dateFormats }), t).bad, [{ row: 3, column: "Due" }, { row: 3, column: "End" }]);
    // a row the table does not have stays a broken check, not a red
    const gone = await grade(C("daysBetween", { from: { column: "Due", row: 3 }, to: { column: "End", row: 9 }, dateFormats }), t, { value: 1 });
    assert.deepEqual([gone.verdict, gone.fault.kind], ["stopped", "check-invalid"]);
  });

  test(`3. ${kind}: range, unread columns, rowCount and noEmptyRows`, async () => {
    const t = office(["Id", "Amount"], [[S("a"), N(1)], [E, kindCell]]);
    assert.equal(value(C("sum", { column: "Amount", range: { from: 2, to: 2 } }), t), 1);
    assert.equal(value(C("count", { column: "Id" }), t), 1);
    assert.equal(value(C("rowCount"), t), 2);
    assert.equal((await grade(Tb("rowCount", { n: 2 }), t)).verdict, "green");
    assert.equal((await grade(Tb("noEmptyRows"), t)).verdict, "green");
    assert.equal((await grade(Tb("noEmptyRows"), office(["Id", "Amount"], [[E, E]]))).verdict, "red");
  });

  test(`3. ${kind}: every table op that reads the column, and runTableChecks`, async () => {
    const t = held(kindCell);
    for (const check of [
      Tb("allNumbers", { column: "Amount", allowEmpty: true }), Tb("noEmpty", { column: "Amount" }), Tb("noDuplicates", { column: "Amount" }),
      Tb("rowMath", { fn: "add", a: "Amount", b: { const: 1 }, result: "Id" }), Tb("rowMath", { fn: "add", a: "Id", b: "Id", result: "Amount" }),
      Tb("formulaAll", { where: { op: "gt", left: { col: "Amount" }, right: { num: 0 } }, allowEmpty: true }),
    ]) {
      assert.deepEqual(kinds(await grade(check, t)), [kind], check.op);
      if (check.op === "formulaAll") assert.equal(formulaRows(check, { t }).kind, kind);
      const out = runTableChecks(rubricOf(check, t), "cp", { t })[0];
      assert.deepEqual([out.verdict, out.gaps[0].kind], ["red", kind]);
    }
    assert.deepEqual(kinds(await grade(Tb("allDates", { column: "Due", dateFormats: ISO }), t)), []);
    assert.deepEqual(kinds(await grade(Tb("allDates", { column: "Due", dateFormats: ISO }), office(["Due"], [[kindCell]]))), [kind]);
  });

  test(`3. ${kind}: diff reads every column of both tables, its row ops only the key column`, async () => {
    const clean = office(["Id", "V"], [[S("a"), N(1)]]);
    const other = office(["Id", "V"], [[S("a"), kindCell]]);
    for (const [before, after] of [[clean, other], [other, clean]]) {
      for (const check of [Df("onlyColumnsChanged", { columns: ["V"] }), Df("untouchedIdentical", { exceptKeys: ["a"] }), Df("newColumnRule", { fn: "add", a: "V", b: "V", result: "V" })]) {
        assert.deepEqual(kinds(await grade(check, before, {}, after)), [kind], check.op);
      }
      for (const op of ["rowsAdded", "rowsDeleted"]) assert.equal((await grade(Df(op, { n: 0 }), before, {}, after)).verdict, "green", op);
    }
    const key = office(["Id", "V"], [[kindCell, N(1)]]);
    assert.deepEqual(kinds(await grade(Df("rowsAdded", { n: 0 }), clean, {}, key)), [kind]);
  });

  test(`3. ${kind}: a diff item names its table, before-table cells first; one table's checks do not`, async () => {
    const before = office(["Id", "V"], [[S("a"), N(1)], [S("b"), kindCell]]);
    const after = office(["Id", "V"], [[S("a"), kindCell], [S("b"), N(1)]]);
    const items = async (check, t, u) => (await grade(check, t, {}, u)).gaps[0].items;
    assert.deepEqual(await items(Df("onlyColumnsChanged", { columns: ["V"] }), before, after), ["before:3:V", "after:2:V"]);
    const keys = office(["Id", "V"], [[kindCell, N(1)]]);
    assert.deepEqual(await items(Df("rowsDeleted", { n: 0 }), keys, keys), ["before:2:Id", "after:2:Id"]);
    assert.deepEqual(await items(Tb("noEmpty", { column: "V" }), before), ["3:V"]);
  });

  test(`3. ${kind}: 20 items plus itemsTotal in grading, every cell in cellsAnswer, table order`, async () => {
    const t = office(["A", "B"], Array.from({ length: 25 }, () => [kindCell, kindCell]));
    const check = C("sumIf", { column: "B", where: [{ column: "A", cmp: "notEmpty" }] });
    const g = (await grade(check, t, { value: 1 })).gaps[0];
    assert.deepEqual([g.items.length, g.itemsTotal, g.items.slice(0, 3)], [20, 50, ["2:A", "2:B", "3:A"]]);
    const r = ask(check, t);
    assert.equal(r.bad.length, 50);
    assert.deepEqual(r.bad.slice(0, 2), [{ row: 2, column: "A" }, { row: 2, column: "B" }]);
    assert.match(renderGaps((await grade(check, t, { value: 1 })).gaps), new RegExp(kind === "no-result" ? "cells with a formula and no stored result" : "cells covered by a merged area"));
  });
}

test("3. both kinds at once: one gap per kind, no-result first; the answer is no-result with its own cells", async () => {
  const t = office(["A"], [[MERGED], [NONE], [N(1)]]);
  const r = await grade(C("sum", { column: "A" }), t, { value: 1 });
  assert.deepEqual(r.gaps.map((g) => [g.kind, g.items]), [["no-result", ["3:A"]], ["merged-cell", ["2:A"]]]);
  assert.deepEqual(ask(C("sum", { column: "A" }), t), { ok: false, kind: "no-result", bad: [{ row: 3, column: "A" }] });
  assert.deepEqual(formulaRows(C("formula", { aggregate: { fn: "sum", column: "A" } }), { t }).bad, [{ row: 3, column: "A" }]);
});

test("3. \"North\" merged over rows 2 to 4: a sumIf would count one row of three", async () => {
  const t = office(["Region", "Sales"], [[S("North"), N(10)], [MERGED, N(20)], [MERGED, N(30)]]);
  const check = C("sumIf", { column: "Sales", where: [{ column: "Region", cmp: "equals", value: "North" }] });
  assert.deepEqual(ask(check, t), { ok: false, kind: "merged-cell", bad: [{ row: 3, column: "Region" }, { row: 4, column: "Region" }] });
});

test("3. a merged header cell is an empty header name", async () => {
  const t = office(["A", MERGED], [[N(1), N(2)]]);
  assert.deepEqual(tableText(t).header, ["A", ""]);
  assert.equal(value(C("sum", { column: "A" }), t), 1);
  assert.equal(tableSha(t), tableSha(office(["A", ""], [[N(1), N(2)]])));
});

// --- point 4: blank rows ------------------------------------------------------

test("4. blank rows at the top, middle and inside a range are put back", async () => {
  const t = at(["A"], [[5, [N(1)]], [8, [N(2)]]], 2);
  assert.equal(value(C("rowCount"), t), 6);
  assert.equal(value(C("countEmpty", { column: "A" }), t), 4);
  assert.equal(value(C("countEmpty", { column: "A", range: { from: 6, to: 7 } }), t), 2);
  assert.deepEqual((await grade(Tb("noEmptyRows"), t)).gaps[0].items, ["3", "4", "6", "7"]);
  assert.deepEqual(tableText(t).rows.map((r) => [r.rowNumber, r.cells[0]]), [[3, ""], [4, ""], [5, "1"], [6, ""], [7, ""], [8, "2"]]);
  const same = { header: ["A"], rows: [["", 3], ["", 4], ["1", 5], ["", 6], ["", 7], ["2", 8]].map(([s, rowNumber]) => ({ rowNumber, cells: [s] })) };
  assert.equal(tableSha(at(["A"], [[5, [S("1")]], [8, [S("2")]]], 2)), tableSha(same));
});

test("4. tableText gives each put-back row its own array", async () => {
  const out = tableText(at(["A"], [[4, [S("x")]]]));
  out.rows[0].cells[0] = "changed";
  assert.equal(out.rows[1].cells[0], "");
});

test("4. a far row is refused by size before anything is built; headerRow and rows must fit", async () => {
  const far = at(["A", "B"], [[1_000_000_000, [N(1), N(2)]]]);
  const limit = 500_000;
  assert.deepEqual(ask(C("rowCount"), far), { ok: false, kind: "table-too-large", measured: 1_999_999_998, limit });
  assert.deepEqual(tableText(far), { ok: false, kind: "table-too-large", measured: 1_999_999_998, limit });
  assert.equal(tableSha(far), null);
  assert.equal(value(C("rowCount"), at(["A"], [[500_001, [N(1)]]])), 500_000);
  assert.equal(ask(C("rowCount"), at(["A"], [[500_002, [N(1)]]])).measured, 500_001);
  assert.equal(formulaRows(C("formula", { aggregate: { fn: "count" } }), { t: far }).kind, "table-invalid");
  for (const headerRow of [null, 0, 1.5, "1", -1]) assert.equal(tableSha({ headerRow, header: [S("A")], rows: [] }), null, String(headerRow));
  assert.equal(tableSha({ headerRow: null, header: [], rows: [] }), null);
  assert.equal(tableSha({ headerRow: 1, header: [], rows: [] }), null);
  assert.equal(tableSha(at(["A"], [[3, [N(1)]]], 3)), null, "rows must start after headerRow");
});

// --- point 5: headers ---------------------------------------------------------

test("5. empty and repeated headers are allowed with headerRow; naming a repeated column is stopped", async () => {
  const t = office(["A", "B", "B", "", ""], [[N(1), N(2), N(3), S("x"), S("y")]]);
  assert.equal(value(C("sum", { column: "A" }), t), 1);
  assert.deepEqual(ask(C("sum", { column: "B" }), t), { ok: false, kind: "check-invalid" });
  for (const check of [C("sum", { column: "B" }), C("countIf", { where: [{ column: "B", cmp: "notEmpty" }] }), C("formula", { aggregate: { fn: "sum", column: "B" } })]) {
    const r = await grade(check, t, { value: 1 });
    assert.deepEqual([r.verdict, r.fault.kind], ["stopped", "check-invalid"], check.op);
  }
  assert.deepEqual(tableText(t).header, ["A", "B", "B", "", ""]);
  assert.deepEqual(tableText(t, { decimals: [{ column: "B", decimal: "," }] }), { ok: false, kind: "check-invalid" });
  const spec = { schema: 1, goal: "g", inputs: [{ name: "t", sha256: tableSha(t) }], checkpoints: { s: { gating: true, checks: [C("sum", { column: "B" })] } } };
  assert.deepEqual(checkTables(spec, { t }).map((p) => [p.kind, p.column]), [["not-a-column", "B"]]);
});

test("5. diff needs unique names; plain string tables refuse duplicates as before", async () => {
  const t = office(["Id", "B", "B"], [[S("a"), N(1), N(2)]]);
  const u = office(["Id", "B"], [[S("a"), N(1)]]);
  for (const [before, after] of [[t, u], [u, t]]) {
    const r = await grade(Df("rowsAdded", { n: 0 }), before, {}, after);
    assert.deepEqual([r.verdict, r.fault.kind], ["stopped", "table-invalid"]);
  }
  const spec = { schema: 1, goal: "g", inputs: [{ name: "t", sha256: tableSha(t) }], checkpoints: { s: { gating: true, checks: [Df("rowsAdded", { n: 0 })] } } };
  assert.deepEqual(checkTables(spec, { t }).map((p) => [p.kind, p.table]), [["unreadable-table", "t"]]);
  assert.equal(tableSha(plain(["B", "B"], [])), null);
});

// --- point 6 and 9: the hash ---------------------------------------------------

test("6. number, date, none and merged hash apart from each other and from any string", async () => {
  const one = (c) => tableSha(office(["A"], [[c]]));
  const shas = [
    one(S("5")), one(N(5)), one(D("5")), one(S("")), one(NONE), one(MERGED),
    one(S('["number","5"]')), one(S('"number","5"')), one(S("number:5")),
  ];
  assert.equal(new Set(shas).size, shas.length);
  assert.equal(one(S("5")), tableSha(plain(["A"], [["5"]])));
  for (const k of ["text", "bool", "error"]) assert.equal(one(cell("5", k)), one(S("5")), k);
  assert.equal(one(E), one(S("")));
  assert.equal(one({ ...N(5), formula: "=2+3" }), one(N(5)));
});

test("6. a check over a signed typed table is stopped when a kind changes", async () => {
  const t = office(["A"], [[S("5")]]);
  const r = await checkStep(rubricOf(C("sum", { column: "A" }), t), "cp", { a: { value: 5 } }, { tables: { t: office(["A"], [[N(5)]]) } });
  assert.deepEqual([r.verdict, r.fault.kind], ["stopped", "missing-measurement"]);
  assert.deepEqual(cellsAnswer(C("sum", { column: "A" }), { t }, [{ name: "t", sha256: tableSha(office(["A"], [[N(5)]])) }]), { ok: false, kind: "sha-mismatch" });
});

test("9. the sha and the answers survive a JSON round trip", async () => {
  const t = at(["Id", "Due", "V"], [[3, [S("a"), D("2026-03-15"), N(1e-7)]], [6, [MERGED, NONE, E]]]);
  const back = JSON.parse(JSON.stringify(t));
  assert.equal(tableSha(back), tableSha(t));
  assert.deepEqual(tableText(back), tableText(t));
});

// --- point 8: tableText ---------------------------------------------------------

test("8. tableText: shape, both lists, index, and a plain table comes back equal", async () => {
  const t = office(["A", "", ""], [[NONE, N(1), MERGED], [MERGED, NONE, E]]);
  assert.deepEqual(tableText(t), {
    ok: true, header: ["A", "", ""], rows: [{ rowNumber: 2, cells: ["", "1", ""] }, { rowNumber: 3, cells: ["", "", ""] }],
    noResult: [{ row: 2, column: "A", index: 0 }, { row: 3, column: "", index: 1 }],
    merged: [{ row: 2, column: "", index: 2 }, { row: 3, column: "A", index: 0 }],
  });
  const strings = plain(["A", "B"], [[" 1e-7 ", "2026-03-15"]]);
  assert.deepEqual(tableText(strings, { dateFormats: dates("DD/MM/YYYY", "B"), decimals: [{ column: "A", decimal: "," }] }), { ok: true, header: strings.header, rows: strings.rows, noResult: [], merged: [] });
});

test("8. tableText options are createRubric's; unknown keys and missing columns are check-invalid; never throws", async () => {
  const t = office(["A"], [[N(1)]]);
  const bad = { ok: false, kind: "check-invalid" };
  for (const [i, o] of [null, 5, [], "x", { other: 1 }, { dateFormats: [] }, { decimals: [] }, { dateFormats: {} }, { dateFormats: dates("DD-MM-YYYY", "A") },
    { decimals: [{ column: "A", decimal: ";" }] }, { decimals: [{ column: "A", decimal: ",", x: 1 }] }, { dateFormats: dates("DD/MM/YYYY", "A", "A") },
    { dateFormats: dates("DD/MM/YYYY", "Z") }, { decimals: [{ column: "Z", decimal: "," }] },
    { dateFormats: dates("DD/MM/YYYY", "A"), decimals: [{ column: "A", decimal: "," }] },
    { get decimals() { throw new Error("x"); } },
  ].entries()) assert.deepEqual(tableText(t, o), bad, String(i));
  assert.equal(tableText(t, { dateFormats: undefined, decimals: undefined }).ok, true);
  assert.equal(tableText(t, {}).ok, true);
  assert.deepEqual(tableText(undefined), { ok: false, kind: "table-invalid" });
  const revoked = Proxy.revocable({}, {});
  revoked.revoke();
  assert.deepEqual(tableText(revoked.proxy), { ok: false, kind: "table-invalid" });
  assert.deepEqual(tableText(t, revoked.proxy), bad);
});

test("8. writing numbers out counts toward the character cap", async () => {
  const t = office(["A"], Array.from({ length: 60_000 }, () => [N(5e-324)]));
  assert.equal(tableText(t).kind, "table-too-large");
  assert.equal(ask(C("sum", { column: "A" }), t).kind, "table-too-large");
  assert.equal(formulaRows(C("formula", { aggregate: { fn: "sum", column: "A" } }), { t }).kind, "table-invalid");
  assert.deepEqual(kinds(await grade(C("sum", { column: "A" }), t, { value: 1 })), ["table-too-large"]);
});

// --- the key property -----------------------------------------------------------

test("property: a typed table and tableText's plain table for the check's formats give identical results", async () => {
  let seed = 97;
  const rnd = (n) => {
    seed = (seed * 48271) % 2147483647;
    return seed % n;
  };
  const pick = (list) => list[rnd(list.length)];
  const num = () => pick([N(1), N(1.125), N(-3), N(1e-7), N(1e21), N(1250.5), S("1.250,50"), S("12,5"), S("5"), E, cell("#N/A", "error"), D("2026-03-15")]);
  const date = () => pick([D("2026-03-15"), D("2026-12-01"), D("2026-03-15T13:30:00"), S("15/03/2026"), N(45000), E]);
  const word = () => pick([S("x"), S("y"), N(2), D("2026-03-15"), cell("TRUE", "bool"), E]);
  let ran = 0;
  const seen = new Set();
  for (let n = 0; n < 1500; n++) {
    const format = pick(["YYYY-MM-DD", "DD/MM/YYYY", "MM/DD/YYYY", "D MMM YYYY"]);
    const dateFormats = dates(format, "Due");
    const decimals = rnd(2) ? [{ column: "V", decimal: "," }] : undefined;
    const dec = decimals ? { decimals } : {};
    const where = { op: "gt", left: { col: "V" }, right: { num: 1 } };
    const check = pick([
      C("sum", { column: "V", ...dec }), C("median", { column: "V", ...dec }), C("topN", { column: "V", n: 2, ...dec }), C("count", { column: "Name" }),
      C("duplicates", { column: "Name" }), C("groupTotals", { column: "V", groupColumn: "Name", ...dec }), C("earliest", { column: "Due", dateFormats }),
      C("rows", { where: [{ column: "Due", cmp: "after", value: "2026-03-01" }], keyColumn: "Name", dateFormats }),
      C("sumIf", { column: "V", where: [{ column: "Due", cmp: "dateOn", value: "2026-03-15" }], dateFormats, ...dec }),
      C("formula", { where, ...dec }), Tb("allDates", { column: "Due", dateFormats }), Tb("noEmptyRows"), Tb("rowCount", { n: 3 }),
      Tb("formulaAll", { where, ...dec }),
    ]);
    const data = [];
    let row = 1;
    for (let r = 0, len = 1 + rnd(4); r < len; r++) {
      row += 1 + (rnd(4) === 0 ? rnd(3) : 0);
      data.push([row, [word(), num(), date()]]);
    }
    const typed = at(["Name", "V", "Due"], data);
    const text = tableText(typed, { ...(check.dateFormats ? { dateFormats: check.dateFormats } : {}), ...(check.decimals ? { decimals: check.decimals } : {}) });
    assert.equal(text.ok, true);
    assert.deepEqual([text.noResult, text.merged], [[], []]);
    const flat = { header: text.header, rows: text.rows };
    const a = ask(check, typed);
    const b = ask(check, flat);
    assert.deepEqual(a, b, JSON.stringify([check, typed]));
    const rows = formulaRows(check, { t: typed });
    assert.deepEqual(rows, formulaRows(check, { t: flat }), JSON.stringify([check, typed]));
    const claim = a.ok ? (check.op === "topN" ? { values: a.answer.values } : a.answer) : { value: 1 };
    const strip = ({ verdict, gaps, fault, full }) => ({ verdict, gaps, fault, full });
    const one = strip(await grade(check, typed, claim));
    assert.deepEqual(one, strip(await grade(check, flat, claim)), JSON.stringify([check, typed]));
    seen.add(one.verdict);
    if (a.ok) ran++;
  }
  assert.ok(ran > 200, `answers: ${ran}`);
  assert.deepEqual([...seen].sort(), ["green", "red"]);
});
