// "Written differently" (RULED #98, cells-prd §17.7): a text that could be a stored number or date is red, never a silent miss.
import test from "node:test";
import assert from "node:assert/strict";
import { cellsAnswer, formulaRows, tableSha, runTableChecks, createRubric, checkStep, renderGaps } from "../src/index.js";

const S = (s) => ({ text: s, kind: "text" });
const N = (s) => ({ text: String(s), kind: "number" });
const D = (s) => ({ text: s, kind: "date" });
const office = (header, data) => ({ headerRow: 1, header, rows: data.map((cells, i) => ({ rowNumber: 2 + i, cells })) });
const C = (op, extra = {}) => ({ id: "c", rule: "cells", table: "t", claim: "a", op, ...extra });
const Tb = (op, extra = {}) => ({ id: "c", rule: "table", table: "t", op, ...extra });
const eq = (column, value) => [{ column, cmp: "equals", value }];
const sumIf = (value, extra = {}) => C("sumIf", { column: "V", where: eq("K", value), ...extra });
const dmy = [{ column: "K", format: "DD/MM/YYYY" }];
const KIND = "written-differently";
/** K = the cells under test, V = 5 on every row. */
const K = (...cells) => office(["K", "V"], cells.map((c) => [c, N(5)]));
const ask = (check, t) => cellsAnswer(check, { t });
/** The rows flagged in a column, or null when the check is not red for this reason. */
const flagged = (check, t) => {
  const r = check.rule === "cells" ? ask(check, t) : null;
  if (r !== null) return r.kind === KIND ? r.bad.map((x) => x.row) : null;
  const g = runTableChecks(createRubric({ schema: 1, goal: "g", inputs: [{ name: "t", sha256: tableSha(t) }], checkpoints: { s: { gating: true, checks: [check] } } }), "s", { t })[0].gaps.find((x) => x.kind === KIND);
  return g ? g.items.map((i) => Number(i.split(":")[0])) : null;
};
const grade = (check, t, claim) => {
  const rubric = createRubric({ schema: 1, goal: "g", inputs: [{ name: "t", sha256: tableSha(t) }], checkpoints: { cp: { gating: true, checks: [check] } } });
  return checkStep(rubric, "cp", { a: claim, done: "x" }, { tables: { t } });
};

test("the two reproduced wrong greens are red, before any claim is read", async () => {
  const t = office(["When", "V"], [[D("2026-03-04"), N(5)]]);
  const r = await grade(C("sumIf", { column: "V", where: eq("When", "04/03/2026") }), t, { value: 0 });
  assert.equal(r.verdict, "red");
  assert.deepEqual(r.gaps.map((g) => [g.kind, g.items]), [[KIND, ["2:When"]]]);
  assert.match(renderGaps(r.gaps), /written differently from a stored number or date \(write it the stored way\): 2:When/);
  assert.equal((await grade(C("sumIf", { column: "V", where: eq("When", "04/03/2026") }), t, "junk")).gaps[0].kind, KIND);
  assert.deepEqual(flagged(Tb("noDuplicates", { column: "K" }), K(N(2), S("2.00"))), [3]);
});

test("number readings of a signed text", () => {
  const forms = {
    1250: ["1,250", "1.250", "1 250", "1\u00a0250", "1\u202f250", "1'250", "1’250", " 1250 ", "01250", "+1250", "$1250", "1250 €", "USD 1250", "1,250.00 EUR", "£ 1,250.00", "1.250,00"],
    "-1250": ["-1,250", "1250-", "(1250)", "($1,250.00)", "-€1,250", "€-1,250", "−1250"],
    1.25: ["1,250", "1,25"],
    0.15: ["15%", "15 %"],
    15: ["15%"],
    125000: ["1,25,000"],
    7: ["007"],
  };
  for (const [stored, texts] of Object.entries(forms)) for (const text of texts) assert.deepEqual(flagged(sumIf(text), K(N(stored))), [2], `${text} ~ ${stored}`);
  for (const text of ["1251", "-1250", "12,50", "SKU 1250", "ABC1250", "Week 1250", "1250 kg", "1,2,50", "", "  ", "-", "1e3", "1250" + " ".repeat(2) + "x"]) {
    assert.equal(flagged(sumIf(text), K(N(1250))), null, text);
  }
  assert.equal(flagged(sumIf("1,250" + "0".repeat(70)), K(N(1250))), null);
});

test("a shown number is a rounded one, at the text's own decimals", () => {
  for (const [text, stored] of [["33.33", "33.333333333333336"], ["1250", "1250.4"], ["15%", "0.1512"], ["0.3", "0.30000000000000004"], ["33.34", "33.335"], ["33.33", "33.335"], ["2.68", "2.675"], ["1.01", "1.005"], ["3", "2.5"]]) {
    assert.deepEqual(flagged(sumIf(text), K(N(stored))), [2], `${text} ~ ${stored}`);
  }
  for (const [text, stored] of [["33.33", "33.336"], ["1250", "1250.6"], ["15%", "0.16"], ["0.30", "0.31"], ["1250.0", "1250.4"]]) {
    assert.equal(flagged(sumIf(text), K(N(stored))), null, `${text} !~ ${stored}`);
  }
});

test("green twins: the stored way is never flagged", async () => {
  assert.equal(ask(sumIf("1250"), K(N(1250), S("North"))).answer.value, 5);
  assert.equal(ask(sumIf("North"), K(N(1250), S("North"))).answer.value, 5);
  assert.equal(ask(sumIf("2026-03-04"), K(D("2026-03-04"))).answer.value, 5);
  // the same check signs the format, so the evaluator sees that string
  const both = C("sumIf", { column: "V", where: [...eq("K", "04/03/2026"), { column: "K", cmp: "dateOn", value: "2026-03-04" }], dateFormats: dmy });
  assert.equal(ask(both, K(D("2026-03-04"))).answer.value, 5);
  assert.equal(ask(sumIf("1,5", { where: [...eq("K", "1,5"), { column: "K", cmp: "gt", value: 1 }], decimals: [{ column: "K", decimal: "," }] }), K(N(1.5))).answer.value, 5);
  assert.equal((await grade(sumIf("1250"), K(N(1250)), { value: 5 })).verdict, "green");
});

test("date readings of a signed text: both day orders, year first, names, 2-digit years", () => {
  const forms = [
    "04/03/2026", "03/04/2026", "4/3/2026", "04.03.2026", "04-03-2026", "04 03 2026", "4/3/26", "2026/03/04", "2026.3.4", "2026 03 04", "2026-3-4", "26-03-04",
    "4 Mar 2026", "4 March 2026", "04-Mar-26", "4. März 2026", "4 mars 2026", "4 maart 2026", "Mar 4, 2026", "March 4 2026", "mar. 4, 2026",
  ];
  for (const text of forms) assert.deepEqual(flagged(sumIf(text), K(D("2026-03-04"))), [2], text);
  for (const text of ["05/03/2026", "04/03/2025", "04/03-2026", "Mar 2026", "2026", "4 Mars Bar 2026", "Wednesday"]) assert.equal(flagged(sumIf(text), K(D("2026-03-04"))), null, text);
});

test("a date cell with a time could be its day; a time alone could be none", () => {
  const t = K(D("2026-03-04T13:30:00"), D("13:30:00"));
  assert.deepEqual(flagged(sumIf("2026-03-04"), t), [2]);
  assert.deepEqual(flagged(sumIf("4 Mar 2026"), t), [2]);
});

test("a signed format the evaluator sees is the spelling that matches", () => {
  const where = (v) => [...eq("K", v), { column: "K", cmp: "after", value: "2000-01-01" }];
  const check = (v) => C("sumIf", { column: "V", where: where(v), dateFormats: dmy });
  assert.deepEqual(flagged(check("2026-03-04"), K(D("2026-03-04"))), [2]);
  assert.deepEqual(flagged(check("4/3/2026"), K(D("2026-03-04"))), [2]);
  assert.equal(flagged(check("04/03/2026"), K(D("2026-03-04"))), null);
});

test("every signed text op: where (cells and table), formula equals, found, lookup", () => {
  const t = K(N(1250), S("x"), N(7));
  const checks = [
    C("countIf", { where: eq("K", "1,250") }), sumIf("1,250"), C("averageIf", { column: "V", where: eq("K", "1,250") }),
    C("rows", { where: eq("K", "1,250") }), C("topN", { column: "V", n: 1, where: eq("K", "1,250") }), C("median", { column: "V", where: eq("K", "1,250") }),
    C("groupTotals", { column: "V", groupColumn: "V", where: eq("K", "1,250") }), C("percentOfTotal", { column: "V", where: eq("K", "1,250") }),
    C("found", { column: "K", needle: "1,250" }), C("lookup", { column: "V", keyColumn: "K", keyValue: "1,250", valueKind: "number" }),
    C("formula", { where: { op: "equals", col: "K", text: "1,250" } }),
    Tb("rowMath", { fn: "add", a: "V", b: { const: 0 }, result: "V", where: eq("K", "1,250") }),
    Tb("formulaAll", { where: { op: "not", arg: { op: "equals", col: "K", text: "1,250" } } }),
  ];
  for (const check of checks) {
    assert.deepEqual(flagged(check, t), [2], `${check.rule} ${check.op}`);
    assert.equal(flagged(JSON.parse(JSON.stringify(check).replaceAll("1,250", "1250")), t), null, `${check.rule} ${check.op} stored way`);
  }
  // number searches are by value and are not touched
  assert.equal(ask(C("found", { column: "K", needle: "1,250", valueKind: "number" }), K(N(1250))).answer.value, true);
});

test("a column compared with itself names the text cells", () => {
  const t = K(N(2), S("2.00"), S("two"), N(1.4), S("1"), S(""), S("2"));
  const checks = [Tb("noDuplicates", { column: "K" }), C("duplicates", { column: "K" }), C("uniqueCount", { column: "K" }), C("groupTotals", { column: "V", groupColumn: "K" }), C("rows", { where: [{ column: "V", cmp: "gt", value: 0 }], keyColumn: "K" })];
  // "2" is the string the number 2 reads as, so the ordinary compare sees that pair
  for (const check of checks) assert.deepEqual(flagged(check, t), [3, 6], check.op);
  for (const check of checks) assert.equal(flagged(check, K(N(2), S("2"), S("two"), N(1.4), S("3"))), null, check.op);
  assert.equal(flagged(C("uniqueCount", { column: "K", valueKind: "number" }), t), null);
  assert.equal(flagged(C("rows", { where: eq("V", "5"), keyColumn: "K", valueKind: "number" }), K(N(2), S("2.00"))), null);
  assert.deepEqual(flagged(C("duplicates", { column: "K" }), K(D("2026-03-04"), S("04.03.2026"))), [3]);
  // one string held by two kinds of a text is not "written differently" from itself, but another cell can still be
  assert.deepEqual(flagged(C("duplicates", { column: "K" }), K(N(1), N(1.2), S("1"))), [4]);
});

test("containsPhrase: a number column wants plain digits, a date column its own spelling", () => {
  const has = (phrase, extra = {}) => C("formula", { where: { op: "containsPhrase", col: "K", phrase }, ...extra });
  const nums = K(N(1250), S("paid"));
  for (const phrase of ["1,250", "1 250", "007", "USD 999", "999 EUR", "1250.00", "1.250"]) assert.deepEqual(flagged(has(phrase), nums), [2], phrase);
  for (const phrase of ["1250", "999", "250", "paid", "9.5"]) assert.equal(flagged(has(phrase), nums), null, phrase);
  assert.deepEqual(flagged(has("1250"), K(N(1250.4))), [2]);
  const dated = K(D("2026-03-04"), S("x"));
  for (const phrase of ["04/03/2026", "4 Mar 2026", "01/05/2030"]) assert.deepEqual(flagged(has(phrase), dated), [2], phrase);
  for (const phrase of ["2026-03-04", "2030-05-01", "x"]) assert.equal(flagged(has(phrase), dated), null, phrase);
  assert.deepEqual(flagged(has("2026-03-04"), K(D("2026-03-04T13:30:00"))), [2]);
  // signed D MMM YYYY: that spelling, in any case, is what containsPhrase matches
  const named = (p) => C("formula", { where: { op: "or", args: [has(p).where, { op: "gt", left: { col: "K" }, right: { date: "2000-01-01" } }] }, dateFormats: [{ column: "K", format: "D MMM YYYY" }] });
  assert.equal(flagged(named("4 mar 2026"), dated), null);
  assert.deepEqual(flagged(named("2026-03-04"), dated), [2]);
});

test("range, and a column with no stored number or date, change nothing", () => {
  const t = K(N(1250), S("a"), S("1,250"));
  assert.equal(flagged(sumIf("1,250", { range: { from: 3, to: 4 } }), t), null);
  assert.equal(flagged(Tb("noDuplicates", { column: "K", range: { from: 3, to: 4 } }), t), null);
  assert.deepEqual(flagged(Tb("noDuplicates", { column: "K" }), t), [4]);
  assert.equal(flagged(sumIf("1,250"), K(S("1250"), S("1,250"))), null);
});

test("a table of plain strings is untouched", () => {
  const plain = { header: ["K", "V"], rows: [{ rowNumber: 2, cells: ["1250", "5"] }, { rowNumber: 3, cells: ["1,250", "5"] }] };
  assert.deepEqual(ask(sumIf("1,250"), plain), { ok: true, answer: { value: 5 }, blank: [] });
  assert.equal(flagged(Tb("noDuplicates", { column: "K" }), plain), null);
});

test("shapes: every cell in cellsAnswer and formulaRows in table order, 20 items plus itemsTotal in grading", async () => {
  const t = office(["A", "B"], Array.from({ length: 25 }, () => [N(1250), N(1250)]));
  const check = C("countIf", { where: [...eq("B", "1,250"), ...eq("A", "1,250")] });
  const r = ask(check, t);
  assert.deepEqual(Object.keys(r), ["ok", "kind", "bad"]);
  assert.equal(r.bad.length, 50);
  assert.deepEqual(r.bad.slice(0, 3), [{ row: 2, column: "A" }, { row: 2, column: "B" }, { row: 3, column: "A" }]);
  const f = formulaRows(C("formula", { where: { op: "equals", col: "A", text: "1,250" } }), { t });
  assert.deepEqual([f.ok, f.kind, f.bad.length, f.bad[0]], [false, KIND, 25, { row: 2, column: "A" }]);
  const g = (await grade(check, t, { value: 0 })).gaps[0];
  assert.deepEqual([g.items.length, g.itemsTotal, g.items[1]], [20, 50, "2:B"]);
});

test("no-result and merged-cell win", () => {
  for (const [kind, gap] of [["none", "no-result"], ["merged", "merged-cell"]]) {
    const t = K(N(1250), { text: "", kind });
    assert.equal(ask(sumIf("1,250"), t).kind, gap);
    assert.deepEqual(flagged(sumIf("1,250"), t), null);
  }
});

test("a column compared with itself is searched, not compared pair by pair", () => {
  const n = 2000;
  const t = office(["K"], [...Array.from({ length: n }, (_, i) => [N(i)]), ...Array.from({ length: n }, (_, i) => [S(`${i + n * 2}.0`)])]);
  const abs = Math.abs;
  let calls = 0;
  Math.abs = (x) => (calls++, abs(x));
  try {
    assert.equal(ask(C("uniqueCount", { column: "K" }), t).ok, true);
  } finally {
    Math.abs = abs;
  }
  assert.ok(calls < 20 * n, `${calls} calls for ${n} texts beside ${n} numbers (pair by pair would be ${n * n})`);
});
