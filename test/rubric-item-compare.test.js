import test from "node:test";
import assert from "node:assert/strict";
import { createRubric, checkStep, rubricSha, rubricVocabulary } from "../src/index.js";

// itemShape `compare`, `requiredWhen`, `uniqueBy` (RULED #85, docs/product/rubric-prd.md "Spec of #85").

const wrap = (check) => ({ schema: 1, goal: "g", checkpoints: { a: { gating: true, checks: [check] } } });
const mkCheck = (fields, extra = {}) => ({ id: "shape", rule: "itemShape", field: "items", fields, ...extra });
const mk = (check) => createRubric(wrap(check));
const PATH = "spec.checkpoints.a.checks[0]";
const refused = (check) => {
  try { mk(check); } catch (e) { return e; }
  assert.fail("expected createRubric to refuse");
};
const pathOf = (check) => refused(check).path;
const reds = async (fields, items, extra) => {
  const r = await checkStep(mk(mkCheck(fields, extra)), "a", { items });
  return r.verdict === "green" ? [] : r.gaps[0].items ?? [r.gaps[0].kind];
};
const gapOf = async (fields, items, extra) => (await checkStep(mk(mkCheck(fields, extra)), "a", { items })).gaps?.[0];

const date = { kind: "date" };
const DATES = { "Invoice number": { kind: "text", required: true, minChars: 1 }, "Invoice date": { kind: "date", required: true }, "Due date": { kind: "date", required: true } };
const DUE = { compare: [{ field: "Due date", op: ">=", to: "Invoice date" }] };
const inv = (a, b) => ({ "Invoice number": "A-1", "Invoice date": a, "Due date": b });

// ---- rubricSha: a spec signing none of the three options is unchanged (pinned from the commit before the build) ---------------------

const pin = (fields, extra) => ({ ...mkCheck(fields, extra), id: "s" }); // the ids the shas were pinned with
const PIN_SPECS = {
  vocabularyExample: [wrap(rubricVocabulary.rules.itemShape.example.check), "e96c21a5431d0380079e635acf12436938cf122bab9afb1aeb5321cf651ba207"],
  nestedObject: [wrap(pin({ t: { kind: "text", required: true, minChars: 1 }, u: { kind: "url" }, o: { kind: "object", fields: { n: { kind: "number", min: 0 }, p: { kind: "object", fields: { q: { kind: "date" } } } } } }, { minItems: 1 })), "5f93e1353a9a3c614fec000fdcba4e0eb8a160370ec5dcdeb158814be6f7d697"],
  list: [wrap(pin({ tags: { kind: "list", of: { kind: "text", minChars: 1 }, minEntries: 1, maxEntries: 5, unique: true } })), "5c40005e63f8d74448da47d92b9db45567b7aec45673ee85519fb9e9037da79b"],
  everyKind: [wrap(pin({
    t: { kind: "text", required: true, minChars: 1, maxWords: 4 }, n: { kind: "number", min: 0, lt: 10, fromText: true }, o: { kind: "oneOf", values: ["a", "b"], ignoreCase: true },
    m: { kind: "money", currency: ["$", "€"], max: 99.5 }, d: { kind: "date", lang: "de" }, h: { kind: "time", gt: "08:00" }, u: { kind: "url" }, b: { kind: "boolean", equals: true },
    l: { kind: "list", of: { kind: "money", unit: ["EUR"] }, unique: true }, ob: { kind: "object", fields: { x: { kind: "text" } } },
  }, { maxItems: 9 })), "3cf0d06bd3969ab70aaf2636e3d191121c05457fc9b2207d8502229dfe875486"],
};
test("rubricSha: itemShape specs that sign none of compare / requiredWhen / uniqueBy keep their sha (pinned from before #85)", () => {
  for (const [name, [spec, sha]] of Object.entries(PIN_SPECS)) {
    createRubric(spec);
    assert.equal(rubricSha(spec), sha, name);
  }
  // signing an option changes the sha (it is part of the signed spec)
  const base = wrap(mkCheck(DATES));
  assert.notEqual(rubricSha(wrap(mkCheck(DATES, DUE))), rubricSha(base));
  assert.notEqual(rubricSha(wrap(mkCheck({ ...DATES, "Invoice number": { kind: "text", requiredWhen: { field: "Due date", in: ["x"] } } }, {}))), rubricSha(base));
});

// ---- reserved reason words ------------------------------------------------------------------------------------------------------------

test("the four new reason words are reserved at every nesting level and listed in reservedNames", () => {
  const names = rubricVocabulary.rules.itemShape.fields.fields.reservedNames;
  for (const w of ["compare-failed", "compare-unlike", "missing-when", "duplicate-of"]) {
    assert.ok(names.includes(w), w);
    assert.equal(pathOf(mkCheck({ [w]: { kind: "url" } })), `${PATH}.fields.${w}`);
    assert.equal(pathOf(mkCheck({ o: { kind: "object", fields: { [w]: { kind: "url" } } } })), `${PATH}.fields.o.fields.${w}`);
    assert.equal(pathOf(mkCheck({ o: { kind: "object", fields: { p: { kind: "object", fields: { [w]: { kind: "url" } } } } } })), `${PATH}.fields.o.fields.p.fields.${w}`);
  }
});

// ---- compare: refusals ----------------------------------------------------------------------------------------------------------------

const NUMS = { a: { kind: "number" }, b: { kind: "number" }, t: { kind: "text" }, l: { kind: "list", of: { kind: "number" } }, o: { kind: "object", fields: { x: { kind: "number" }, y: { kind: "number" }, z: { kind: "object", fields: { w: { kind: "number" }, s: { kind: "text" } } } } }, d: { kind: "date" }, m: { kind: "money", currency: ["$"] } };
const cmp = (...entries) => mkCheck(NUMS, { compare: entries });
const E = (over = {}) => ({ field: "a", op: "<", to: "b", ...over });

test("compare: createRubric refusals, each with its e.path", () => {
  const P = `${PATH}.compare`;
  for (const [bad, p] of [
    [{ x: 1 }, P], ["a<b", P], [[], P], [Array.from({ length: 21 }, (_, k) => E({ op: k % 2 ? "<" : ">", to: k % 3 ? "b" : "o.x", field: k < 6 ? "a" : k < 12 ? "o.y" : "o.z.w" })), P],
  ]) assert.equal(pathOf(mkCheck(NUMS, { compare: bad })), p);
  assert.equal(pathOf(cmp(5)), `${P}[0]`);
  assert.equal(pathOf(cmp(null)), `${P}[0]`);
  assert.equal(pathOf(cmp({ op: "<", to: "b" })), `${P}[0].field`);
  assert.equal(pathOf(cmp({ field: "a", to: "b" })), `${P}[0].op`);
  assert.equal(pathOf(cmp({ field: "a", op: "<" })), `${P}[0].to`);
  assert.equal(pathOf(cmp(E(), { ...E(), extra: 1 })), `${P}[1].extra`);
  assert.equal(pathOf(cmp(E({ op: "==" }))), `${P}[0].op`);
  assert.equal(pathOf(cmp(E({ op: 5 }))), `${P}[0].op`);
  assert.equal(pathOf(cmp(E({ field: "nope" }))), `${P}[0].field`);
  assert.equal(pathOf(cmp(E({ to: "nope" }))), `${P}[0].to`);
  assert.equal(pathOf(cmp(E({ field: "" }))), `${P}[0].field`);
  assert.equal(pathOf(cmp(E({ to: 5 }))), `${P}[0].to`);
  assert.equal(pathOf(cmp(E({ field: "o.nope" }))), `${P}[0].field`);
  assert.equal(pathOf(cmp(E({ field: "o.z.w.q" }))), `${P}[0].field`, "a path past a scalar");
  assert.equal(pathOf(cmp(E({ field: "a.x" }))), `${P}[0].field`, "a segment that is not an object where the path continues");
  assert.equal(pathOf(cmp(E({ field: "l.x" }))), `${P}[0].field`, "through a list");
  assert.equal(pathOf(cmp(E({ to: "l" }))), `${P}[0].to`, "ends in a list");
  assert.equal(pathOf(cmp(E({ field: "o" }))), `${P}[0].field`, "ends in an object");
  assert.equal(pathOf(cmp(E({ field: "o.z" }))), `${P}[0].field`);
  assert.match(refused(cmp(E({ field: "t" }))).message, /text field/);
  assert.match(refused(cmp(E({ to: "t" }))).message, /text field/);
  assert.equal(pathOf(cmp(E({ to: "a" }))), `${P}[0].to`, "field equal to to");
  assert.equal(pathOf(cmp(E({ to: "d" }))), `${P}[0].to`, "number against date");
  assert.equal(pathOf(cmp(E({ field: "d", to: "m" }))), `${P}[0].to`, "date against money");
  assert.equal(pathOf(cmp(E(), E({ op: ">" }), E())), `${P}[2]`, "an entry equal on all three keys, at the second");
  assert.doesNotThrow(() => mk(cmp(E(), E({ op: ">" }), E({ to: "o.x" }))));
});

test("compare: 20 entries are accepted, 21 refused; entries are not field specs (do not count toward the caps)", () => {
  const ops = ["=", "!=", "<", "<=", ">", ">="];
  const entries = [];
  for (const f of ["a", "o.x", "o.y", "o.z.w"]) for (const op of ops) entries.push({ field: f, op, to: "b" });
  assert.equal(entries.length, 24);
  assert.doesNotThrow(() => mk(mkCheck(NUMS, { compare: entries.slice(0, 20) })));
  assert.equal(pathOf(mkCheck(NUMS, { compare: entries.slice(0, 21) })), `${PATH}.compare`);
  const fields = {};
  for (let k = 0; k < 49; k++) fields[`n${k}`] = { kind: "number" };
  assert.doesNotThrow(() => mk(mkCheck({ ...fields, o: { kind: "object", fields: { a: { kind: "number" } } } }, { compare: entries.slice(0, 20).map((e, k) => ({ field: `n${k}`, op: e.op, to: "n48" })).filter((e) => e.field !== "n48") })));
});

test("compare: money sides must sign identical currency and unit sets (as sets)", () => {
  const f = (a, b) => mkCheck({ p: { kind: "money", ...a }, q: { kind: "money", ...b } }, { compare: [{ field: "p", op: "<=", to: "q" }] });
  assert.doesNotThrow(() => mk(f({ currency: ["$"] }, { currency: "$" })));
  assert.doesNotThrow(() => mk(f({ currency: ["$", "€"] }, { currency: ["€", "$"] })));
  assert.doesNotThrow(() => mk(f({ unit: ["EUR", "USD"] }, { unit: ["USD", "EUR"] })));
  assert.equal(pathOf(f({ currency: ["$"] }, { currency: ["€"] })), `${PATH}.compare[0].to`);
  assert.equal(pathOf(f({ currency: ["$"] }, { currency: ["$", "€"] })), `${PATH}.compare[0].to`);
  assert.equal(pathOf(f({ unit: ["EUR"] }, { unit: ["USD"] })), `${PATH}.compare[0].to`);
  assert.equal(pathOf(f({ currency: ["$"] }, { unit: ["EUR"] })), `${PATH}.compare[0].to`);
  // dates may differ in lang / months, numbers in fromText: parsed values are compared
  assert.doesNotThrow(() => mk(mkCheck({ p: { kind: "date", lang: "de" }, q: { kind: "date" } }, { compare: [{ field: "p", op: "<", to: "q" }] })));
  assert.doesNotThrow(() => mk(mkCheck({ p: { kind: "number", fromText: true }, q: { kind: "number" } }, { compare: [{ field: "p", op: "<", to: "q" }] })));
});

// ---- compare: evaluation ---------------------------------------------------------------------------------------------------------------

test("compare: fwd's invoice example (Due date >= Invoice date), equal passes, bad side skips", async () => {
  assert.deepEqual(await reds(DATES, [inv("2026-03-10", "2026-03-01")], DUE), ["#0:Due date:compare-failed:>=:Invoice date"]);
  assert.deepEqual(await reds(DATES, [inv("2026-03-10", "2026-03-10")], DUE), []);
  assert.deepEqual(await reds(DATES, [inv("2026-03-10", "2026-03-11")], DUE), []);
  assert.deepEqual(await reds(DATES, [inv("2026-03-10", "soon")], DUE), ["#0:Due date:bad-date"], "an unparsed side: only its own red");
  assert.deepEqual(await reds(DATES, [inv("later", "soon")], DUE), ["#0:Due date:bad-date", "#0:Invoice date:bad-date"]);
  // items are judged one by one: only the bad item is named
  assert.deepEqual(await reds(DATES, [inv("2026-03-01", "2026-03-02"), inv("2026-03-10", "2026-03-01"), inv("2026-03-01", "2026-03-01")], DUE), ["#1:Due date:compare-failed:>=:Invoice date"]);
});

test("compare: a missing, null, wrong-type, unreadable or absent-intermediate side is skipped (no compare red)", async () => {
  const f = { a: { kind: "date" }, b: { kind: "date" } };
  const ex = { compare: [{ field: "a", op: "<", to: "b" }] };
  assert.deepEqual(await reds(f, [{ a: "2026-05-02" }, { b: "2026-05-01" }, {}], ex), []);
  assert.deepEqual(await reds(f, [{ a: "2026-05-02", b: null }], ex), ["#0:b:wrong-type"]);
  assert.deepEqual(await reds(f, [{ a: 5, b: "2026-05-01" }], ex), ["#0:a:wrong-type"]);
  assert.deepEqual(await reds(f, [{ a: "2026-05-02", get b() { throw new Error("x"); } }], ex), ["#0:b:unreadable"]);
  const o = { values: { kind: "object", fields: { d0: date, d1: date } } };
  const oe = { compare: [{ field: "values.d0", op: "<=", to: "values.d1" }] };
  assert.deepEqual(await reds(o, [{}], oe), [], "an absent intermediate object");
  assert.deepEqual(await reds(o, [{ values: { d0: "2026-05-02" } }], oe), [], "d1 absent");
  assert.deepEqual(await reds(o, [{ values: { d0: "2026-05-02", d1: "2026-05-01" } }], oe), ["#0:values.d0:compare-failed:<=:values.d1"]);
  assert.deepEqual(await reds(o, [{ values: null }], oe), ["#0:values:wrong-type"]);
  const rv = Proxy.revocable({}, {}); rv.revoke();
  assert.deepEqual(await reds(f, [rv.proxy, { a: "2026-05-02", b: "2026-05-01" }], ex), ["#0:unreadable", "#1:a:compare-failed:<:b"]);
});

test("compare: a side that PARSED but is red only on a bound is still compared, so both reds appear", async () => {
  const f = { a: { kind: "date", max: "2026-12-31" }, b: { kind: "date" } };
  const ex = { compare: [{ field: "a", op: "<=", to: "b" }] };
  assert.deepEqual(await reds(f, [{ a: "2027-01-05", b: "2027-01-01" }], ex), ["#0:a:over", "#0:a:compare-failed:<=:b"]);
  assert.deepEqual(await reds(f, [{ a: "2027-01-05", b: "2027-01-09" }], ex), ["#0:a:over"], "the bound red alone when the compare holds");
  const n = { p: { kind: "number", min: 10 }, q: { kind: "number", lt: 5 } };
  assert.deepEqual(await reds(n, [{ p: 3, q: 7 }], { compare: [{ field: "p", op: ">", to: "q" }] }), ["#0:p:under", "#0:q:over", "#0:p:compare-failed:>:q"]);
  const m = { p: { kind: "money", currency: ["$"], min: 100 }, q: { kind: "money", currency: ["$"] } };
  assert.deepEqual(await reds(m, [{ p: "$50", q: "$20" }], { compare: [{ field: "p", op: "<", to: "q" }] }), ["#0:p:under", "#0:p:compare-failed:<:q"]);
  // a side that did not parse (bad-money) is skipped, even though a bound is signed
  assert.deepEqual(await reds(m, [{ p: "fifty", q: "$20" }], { compare: [{ field: "p", op: "<", to: "q" }] }), ["#0:p:bad-money"]);
});

test("compare: the six ops on numbers, -0 equals 0, fromText against a JS number", async () => {
  const f = { a: { kind: "number", fromText: true }, b: { kind: "number" } };
  const ok = async (op, a, b) => (await reds(f, [{ a, b }], { compare: [{ field: "a", op, to: "b" }] })).length === 0;
  const table = { "=": [[1, 1, true], [1, 2, false]], "!=": [[1, 2, true], [1, 1, false]], "<": [[1, 2, true], [2, 2, false], [3, 2, false]], "<=": [[2, 2, true], [1, 2, true], [3, 2, false]], ">": [[3, 2, true], [2, 2, false], [1, 2, false]], ">=": [[2, 2, true], [3, 2, true], [1, 2, false]] };
  for (const [op, cases] of Object.entries(table)) for (const [a, b, want] of cases) assert.equal(await ok(op, a, b), want, `${a} ${op} ${b}`);
  assert.equal(await ok("=", -0, 0), true);
  assert.equal(await ok("!=", -0, 0), false);
  assert.equal(await ok("=", "1,234.5", 1234.5), true, "fromText value");
  assert.deepEqual(await reds(f, [{ a: "n/a", b: 1 }], { compare: [{ field: "a", op: "<", to: "b" }] }), ["#0:a:bad-number"]);
  assert.deepEqual(await reds(f, [{ a: 1, b: Infinity }], { compare: [{ field: "a", op: "<", to: "b" }] }), ["#0:b:bad-number"]);
});

test("compare: dates by parsed value (two written forms are equal), times, money amounts", async () => {
  const f = { a: { kind: "date", lang: "en" }, b: { kind: "date" } };
  assert.deepEqual(await reds(f, [{ a: "3 March 2026", b: "2026-03-03" }], { compare: [{ field: "a", op: "=", to: "b" }] }), []);
  assert.deepEqual(await reds(f, [{ a: "3 March 2026", b: "2026-03-03" }], { compare: [{ field: "a", op: "!=", to: "b" }] }), ["#0:a:compare-failed:!=:b"]);
  assert.deepEqual(await reds(f, [{ a: "3 March 2026", b: "2026-03-04" }], { compare: [{ field: "a", op: "<", to: "b" }] }), []);
  const t = { a: { kind: "time" }, b: { kind: "time" } };
  assert.deepEqual(await reds(t, [{ a: "2:30 PM", b: "14:30" }], { compare: [{ field: "a", op: "=", to: "b" }] }), []);
  assert.deepEqual(await reds(t, [{ a: "9:00", b: "08:59" }], { compare: [{ field: "a", op: "<", to: "b" }] }), ["#0:a:compare-failed:<:b"]);
  const m = { paid: { kind: "money", currency: ["$"] }, total: { kind: "money", currency: ["$"] } };
  const ex = { compare: [{ field: "paid", op: "<=", to: "total" }] };
  assert.deepEqual(await reds(m, [{ paid: "$40.00", total: "$40" }, { paid: "$41", total: "$40.5" }], ex), ["#1:paid:compare-failed:<=:total"]);
  assert.deepEqual(await reds(m, [{ paid: "$1,000", total: "$999.99" }], ex), ["#0:paid:compare-failed:<=:total"]);
});

test("compare: money read with different currency symbols is compare-unlike, whatever the op; the same symbol is compared", async () => {
  const m = { p: { kind: "money", currency: ["$", "€"] }, q: { kind: "money", currency: ["$", "€"] } };
  for (const op of ["=", "!=", "<", "<=", ">", ">="]) assert.deepEqual(await reds(m, [{ p: "$5", q: "€5" }], { compare: [{ field: "p", op, to: "q" }] }), [`#0:p:compare-unlike:${op}:q`], op);
  assert.deepEqual(await reds(m, [{ p: "€5", q: "€9" }], { compare: [{ field: "p", op: "<", to: "q" }] }), []);
  assert.deepEqual(await reds(m, [{ p: "$9", q: "$5" }], { compare: [{ field: "p", op: "<", to: "q" }] }), ["#0:p:compare-failed:<:q"], "a failed order is not an unlike");
  const u = { p: { kind: "money", unit: ["EUR", "USD"] }, q: { kind: "money", unit: ["EUR", "USD"] } };
  assert.deepEqual(await reds(u, [{ p: "5 EUR", q: "5 USD" }, { p: "5 eur", q: "6 EUR" }], { compare: [{ field: "p", op: "<", to: "q" }] }).catch((e) => e), ["#0:p:compare-unlike:<:q", "#1:p:bad-money"].filter(Boolean));
});

test("compare: dotted paths two levels deep, loop-style fact names, spaces in names, signed order after field reds", async () => {
  const f = { name: { kind: "text", required: true, minChars: 1 }, values: { kind: "object", required: true, fields: { price: { kind: "number" }, budget: { kind: "number" }, deep: { kind: "object", fields: { lo: { kind: "number" }, hi: { kind: "number" } } } } } };
  const ex = { compare: [{ field: "values.price", op: "<=", to: "values.budget" }, { field: "values.deep.lo", op: "<", to: "values.deep.hi" }] };
  assert.deepEqual(await reds(f, [{ name: "x", values: { price: 320, budget: 300, deep: { lo: 5, hi: 5 } } }], ex), ["#0:values.price:compare-failed:<=:values.budget", "#0:values.deep.lo:compare-failed:<:values.deep.hi"]);
  assert.deepEqual(await reds(f, [{ name: "x", values: { price: 280, budget: 300 } }], ex), []);
  assert.deepEqual(await reds(f, [{ name: "x", values: { price: 280 } }], ex), []);
  // all of an item's field reds first, then its compare reds; items stay in index order
  assert.deepEqual(await reds(f, [{ name: "", values: { price: 9, budget: 1 } }, { name: "y", values: { price: 9, budget: 1 } }], ex), ["#0:name:too-short:chars:0<1", "#0:values.price:compare-failed:<=:values.budget", "#1:values.price:compare-failed:<=:values.budget"]);
  assert.deepEqual(await reds(DATES, [{ "Invoice number": "", "Invoice date": "2026-03-10", "Due date": "2026-03-01", extra: 1 }], DUE), ["#0:Due date:compare-failed:>=:Invoice date", "#0:Invoice number:too-short:chars:0<1", "#0:unknown-field:extra"].sort((a, b) => 0) && ["#0:Invoice number:too-short:chars:0<1", "#0:unknown-field:extra", "#0:Due date:compare-failed:>=:Invoice date"]);
});

test("compare: reds follow the signed order of the list; a list entry or a same-named nested field is never a side", async () => {
  const f = { a: { kind: "number" }, b: { kind: "number" }, c: { kind: "number" } };
  assert.deepEqual(await reds(f, [{ a: 3, b: 2, c: 1 }], { compare: [{ field: "c", op: ">", to: "a" }, { field: "a", op: "<", to: "b" }, { field: "b", op: "<", to: "c" }] }), ["#0:c:compare-failed:>:a", "#0:a:compare-failed:<:b", "#0:b:compare-failed:<:c"]);
  // `a` at top level is compared; the `a` inside a list's entries is not captured
  const g = { a: { kind: "number" }, b: { kind: "number" }, l: { kind: "list", of: { kind: "number" } } };
  assert.deepEqual(await reds(g, [{ b: 1, l: [5, 6] }], { compare: [{ field: "a", op: "<", to: "b" }] }), []);
});

test("compare: the 21st red keeps itemsTotal; a red never carries a worker value", async () => {
  const f = { a: { kind: "number" }, b: { kind: "number" } };
  const items = Array.from({ length: 25 }, () => ({ a: 123456, b: 7 }));
  const gap = await gapOf(f, items, { compare: [{ field: "a", op: "<", to: "b" }] });
  assert.equal(gap.items.length, 20);
  assert.equal(gap.itemsTotal, 25);
  assert.ok(gap.items.every((s) => !s.includes("123456")));
});

test("compare: each side is read once (a getter that changes its answer cannot split the reads)", async () => {
  let reads = 0;
  const item = { get a() { reads++; return reads === 1 ? "2026-01-01" : "2030-01-01"; }, b: "2026-06-01" };
  const f = { a: { kind: "date" }, b: { kind: "date" } };
  assert.deepEqual(await reds(f, [item], { compare: [{ field: "a", op: "<", to: "b" }, { field: "a", op: "<=", to: "b" }] }), []);
  assert.equal(reads, 1);
});

// ---- requiredWhen: refusals ------------------------------------------------------------------------------------------------------------

const RW = (rw, extra = {}) => mkCheck({ status: { kind: "oneOf", required: true, values: ["approved", "refund", "rejected"] }, note: { kind: "text" }, n: { kind: "number" }, approver: { kind: "text", requiredWhen: rw, ...extra } });
const WHEN = { field: "status", in: ["refund"] };
const RP = `${PATH}.fields.approver.requiredWhen`;

test("requiredWhen: createRubric refusals, each with its e.path", () => {
  assert.doesNotThrow(() => mk(RW(WHEN)));
  assert.doesNotThrow(() => mk(RW({ ...WHEN, ignoreCase: false })));
  assert.doesNotThrow(() => mk(RW(WHEN, { required: false })));
  assert.equal(pathOf(RW("status")), RP);
  assert.equal(pathOf(RW([])), RP);
  assert.equal(pathOf(RW({ in: ["refund"] })), `${RP}.field`);
  assert.equal(pathOf(RW({ field: "status" })), `${RP}.in`);
  assert.equal(pathOf(RW({ ...WHEN, extra: 1 })), `${RP}.extra`);
  assert.equal(pathOf(RW(WHEN, { required: true })), RP);
  assert.equal(pathOf(RW({ field: "nope", in: ["x"] })), `${RP}.field`);
  assert.equal(pathOf(RW({ field: "approver", in: ["x"] })), `${RP}.field`, "a trigger equal to the field itself");
  assert.equal(pathOf(RW({ field: "", in: ["x"] })), `${RP}.field`);
  assert.equal(pathOf(RW({ field: 5, in: ["x"] })), `${RP}.field`);
  assert.equal(pathOf(RW({ field: "n", in: ["x"] })), `${RP}.field`);
  assert.match(refused(RW({ field: "n", in: ["x"] })).message, /number field/);
  assert.equal(pathOf(RW({ field: "status.x", in: ["x"] })), `${RP}.field`, "no path: a plain sibling name");
  assert.equal(pathOf(RW({ ...WHEN, in: [] })), `${RP}.in`);
  assert.equal(pathOf(RW({ ...WHEN, in: "refund" })), `${RP}.in`);
  assert.equal(pathOf(RW({ ...WHEN, in: [""] })), `${RP}.in[0]`);
  assert.equal(pathOf(RW({ ...WHEN, in: ["refund", "refund"] })), `${RP}.in`);
  assert.equal(pathOf(RW({ field: "note", in: Array.from({ length: 51 }, (_, k) => `v${k}`) })), `${RP}.in`);
  assert.doesNotThrow(() => mk(RW({ field: "note", in: Array.from({ length: 50 }, (_, k) => `v${k}`) })));
  assert.equal(pathOf(RW({ field: "note", in: ["x".repeat(1001)] })), `${RP}.in[0]`);
  assert.doesNotThrow(() => mk(RW({ field: "note", in: ["x".repeat(1000)] })));
  assert.equal(pathOf(RW({ ...WHEN, ignoreCase: "yes" })), `${RP}.ignoreCase`);
  assert.equal(pathOf(RW({ field: "note", in: ["A", "a"], ignoreCase: true })), `${RP}.in`, "equal after the fold");
  assert.doesNotThrow(() => mk(RW({ field: "note", in: ["A", "a"] })), "distinct when case-sensitive");
  // a oneOf trigger: every in value must be one of its values (with the trigger's own fold)
  assert.equal(pathOf(RW({ field: "status", in: ["refund", "chargeback"] })), `${RP}.in[1]`);
  assert.equal(pathOf(RW({ field: "status", in: ["Refund"] })), `${RP}.in[0]`);
  assert.doesNotThrow(() => mk(mkCheck({ status: { kind: "oneOf", values: ["refund"], ignoreCase: true }, approver: { kind: "text", requiredWhen: { field: "status", in: ["REFUND"] } } })));
  // a text trigger takes any strings
  assert.doesNotThrow(() => mk(RW({ field: "note", in: ["anything"] })));
  // inside a list's `of`, requiredWhen is refused
  assert.equal(pathOf(mkCheck({ l: { kind: "list", of: { kind: "text", requiredWhen: WHEN } } })), `${PATH}.fields.l.of.requiredWhen`);
});

test("requiredWhen: a trigger is a sibling in the same fields object (nested objects have their own level); chains and cycles are fine", () => {
  const nested = (rw) => mkCheck({ status: { kind: "text" }, o: { kind: "object", fields: { s: { kind: "text" }, x: { kind: "text", requiredWhen: rw } } } });
  assert.doesNotThrow(() => mk(nested({ field: "s", in: ["a"] })));
  assert.equal(pathOf(nested({ field: "status", in: ["a"] })), `${PATH}.fields.o.fields.x.requiredWhen.field`, "a top-level trigger from inside an object: not a sibling");
  assert.doesNotThrow(() => mk(mkCheck({ a: { kind: "text", requiredWhen: { field: "b", in: ["1"] } }, b: { kind: "text", requiredWhen: { field: "a", in: ["1"] } } })));
});

// ---- requiredWhen: evaluation ---------------------------------------------------------------------------------------------------------

const RWF = { status: { kind: "oneOf", required: true, values: ["approved", "refund", "rejected"] }, approver: { kind: "text", requiredWhen: { field: "status", in: ["refund"] }, minChars: 1 } };

test("requiredWhen: the spec example (refund needs an approver)", async () => {
  assert.deepEqual(await reds(RWF, [{ status: "refund" }]), ["#0:approver:missing-when:status"]);
  assert.deepEqual(await reds(RWF, [{ status: "approved" }]), []);
  assert.deepEqual(await reds(RWF, [{ status: "refund", approver: "Dana" }]), []);
  assert.deepEqual(await reds(RWF, [{ status: "refund", approver: "" }]), ["#0:approver:too-short:chars:0<1"], "present: its own bounds apply, no missing-when");
  assert.deepEqual(await reds(RWF, [{ status: "approved", approver: "" }]), ["#0:approver:too-short:chars:0<1"], "a present value is checked as ever");
  assert.deepEqual(await reds(RWF, [{ status: "refund", approver: null }]), ["#0:approver:wrong-type"], "null is wrong-type, not absent");
  assert.deepEqual(await reds(RWF, [{ status: "refund", approver: undefined }]), ["#0:approver:missing-when:status"], "undefined is absent");
  assert.deepEqual(await reds(RWF, [{ status: "refund" }, { status: "rejected" }, { status: "refund" }]), ["#0:approver:missing-when:status", "#2:approver:missing-when:status"]);
});

test("requiredWhen: case-sensitive by default, ignoreCase opt-in folds with toLowerCase only; any in value triggers", async () => {
  const f = (rw) => ({ status: { kind: "text" }, approver: { kind: "text", requiredWhen: rw } });
  assert.deepEqual(await reds(f({ field: "status", in: ["refund"] }), [{ status: "Refund" }]), []);
  assert.deepEqual(await reds(f({ field: "status", in: ["refund"], ignoreCase: true }), [{ status: "Refund" }]), ["#0:approver:missing-when:status"]);
  assert.deepEqual(await reds(f({ field: "status", in: ["Refund"], ignoreCase: true }), [{ status: "rEFUND" }]), ["#0:approver:missing-when:status"]);
  assert.deepEqual(await reds(f({ field: "status", in: ["refund"], ignoreCase: true }), [{ status: " refund" }]), [], "no trim");
  assert.deepEqual(await reds(f({ field: "status", in: ["refund", "chargeback"] }), [{ status: "chargeback" }, { status: "refund" }, { status: "x" }]), ["#0:approver:missing-when:status", "#1:approver:missing-when:status"]);
});

test("requiredWhen: an absent, null, wrong-type or unreadable trigger does not match, and adds no red of its own", async () => {
  const f = { status: { kind: "text" }, approver: { kind: "text", requiredWhen: { field: "status", in: ["refund"] } } };
  assert.deepEqual(await reds(f, [{}]), []);
  assert.deepEqual(await reds(f, [{ status: null }]), ["#0:status:wrong-type"]);
  assert.deepEqual(await reds(f, [{ status: 5 }]), ["#0:status:wrong-type"]);
  assert.deepEqual(await reds(f, [{ get status() { throw new Error("x"); } }]), ["#0:status:unreadable"]);
  // a throwing dependent: unreadable, no missing-when on top
  assert.deepEqual(await reds(f, [{ status: "refund", get approver() { throw new Error("x"); } }]), ["#0:approver:unreadable"]);
});

test("requiredWhen: a trigger that sorts AFTER its dependent still counts; missing-when comes before unknown-field; dependents in sorted order", async () => {
  const f = { aaa: { kind: "text", requiredWhen: { field: "zzz", in: ["go"] } }, bbb: { kind: "text", requiredWhen: { field: "zzz", in: ["go"] } }, zzz: { kind: "text" } };
  assert.deepEqual(await reds(f, [{ zzz: "go", extra: 1 }]), ["#0:aaa:missing-when:zzz", "#0:bbb:missing-when:zzz", "#0:unknown-field:extra"]);
});

test("requiredWhen: inside an object the red names the dotted path and the sibling trigger name; chains and cycles read each trigger's own value", async () => {
  const f = { o: { kind: "object", fields: { s: { kind: "text" }, x: { kind: "text", requiredWhen: { field: "s", in: ["a"] } } } } };
  assert.deepEqual(await reds(f, [{ o: { s: "a" } }, { o: { s: "b" } }, { o: {} }, {}]), ["#0:o.x:missing-when:s"]);
  const g = { p: { kind: "text", requiredWhen: { field: "q", in: ["1"] } }, q: { kind: "text", requiredWhen: { field: "p", in: ["1"] } } };
  assert.deepEqual(await reds(g, [{ p: "1" }]), ["#0:q:missing-when:p"]);
  assert.deepEqual(await reds(g, [{ p: "1", q: "1" }]), []);
  assert.deepEqual(await reds(g, [{ p: "0", q: "0" }, {}]), []);
});

test("requiredWhen: a red never carries the trigger's value", async () => {
  const f = { status: { kind: "text" }, approver: { kind: "text", requiredWhen: { field: "status", in: ["SECRET-VALUE"] } } };
  const gap = await gapOf(f, [{ status: "SECRET-VALUE" }]);
  assert.deepEqual(gap.items, ["#0:approver:missing-when:status"]);
});

// ---- uniqueBy: refusals ---------------------------------------------------------------------------------------------------------------

const UF = { airline: { kind: "text", required: true }, flight: { kind: "text", required: true }, n: { kind: "number" }, price: { kind: "money", currency: ["$", "€"] }, d: { kind: "date" }, t: { kind: "time" }, u: { kind: "url" }, b: { kind: "boolean" }, o: { kind: "oneOf", values: ["a", "B"] }, l: { kind: "list", of: { kind: "text" } }, ob: { kind: "object", fields: { x: { kind: "text" }, z: { kind: "object", fields: { q: { kind: "number" } } } } } };
const uq = (...entries) => mkCheck(UF, { uniqueBy: entries });
const UP = `${PATH}.uniqueBy`;

test("uniqueBy: createRubric refusals, each with its e.path", () => {
  for (const bad of [{ x: 1 }, "a", [], Array.from({ length: 21 }, (_, k) => ({ fields: ["airline"], ignoreCase: k % 2 === 0, ...(k > 3 ? { fields: [k % 3 ? "flight" : "airline", ...(k > 8 ? ["n"] : [])].slice(0, 2).concat(k > 12 ? ["d"] : []).filter((x, i, a) => a.indexOf(x) === i) } : {}) }))]) assert.equal(pathOf(mkCheck(UF, { uniqueBy: bad })), UP);
  assert.equal(pathOf(uq(5)), `${UP}[0]`);
  assert.equal(pathOf(uq({})), `${UP}[0].fields`);
  assert.equal(pathOf(uq({ fields: "airline" })), `${UP}[0].fields`);
  assert.equal(pathOf(uq({ fields: [] })), `${UP}[0].fields`);
  assert.equal(pathOf(uq({ fields: ["airline", "flight", "n", "d", "t", "u"] })), `${UP}[0].fields`, "more than 5 paths");
  assert.doesNotThrow(() => mk(uq({ fields: ["airline", "flight", "n", "d", "t"] })));
  assert.equal(pathOf(uq({ fields: ["airline"], extra: 1 })), `${UP}[0].extra`);
  assert.equal(pathOf(uq({ fields: ["airline"], ignoreCase: "yes" })), `${UP}[0].ignoreCase`);
  assert.equal(pathOf(uq({ fields: ["nope"] })), `${UP}[0].fields[0]`);
  assert.equal(pathOf(uq({ fields: ["airline", "nope"] })), `${UP}[0].fields[1]`);
  assert.equal(pathOf(uq({ fields: [5] })), `${UP}[0].fields[0]`);
  assert.equal(pathOf(uq({ fields: ["l"] })), `${UP}[0].fields[0]`, "a list field");
  assert.equal(pathOf(uq({ fields: ["ob"] })), `${UP}[0].fields[0]`, "an object field");
  assert.match(refused(uq({ fields: ["l"] })).message, /list field/);
  assert.equal(pathOf(uq({ fields: ["l.x"] })), `${UP}[0].fields[0]`, "through a list");
  assert.equal(pathOf(uq({ fields: ["airline.x"] })), `${UP}[0].fields[0]`);
  assert.equal(pathOf(uq({ fields: ["airline", "airline"] })), `${UP}[0].fields[1]`, "a path twice");
  assert.equal(pathOf(uq({ fields: ["n"], ignoreCase: true })), `${UP}[0].ignoreCase`, "ignoreCase with nothing to fold");
  assert.doesNotThrow(() => mk(uq({ fields: ["n", "o"], ignoreCase: true })));
  assert.doesNotThrow(() => mk(uq({ fields: ["n", "airline"], ignoreCase: true })));
  assert.equal(pathOf(uq({ fields: ["airline", "flight"] }, { fields: ["airline", "flight"] })), `${UP}[1]`, "a repeated entry, at the second");
  assert.equal(pathOf(uq({ fields: ["airline"] }, { fields: ["airline"], ignoreCase: false })), `${UP}[1]`, "ignoreCase false is the default");
  assert.doesNotThrow(() => mk(uq({ fields: ["airline", "flight"] }, { fields: ["flight", "airline"] })), "order matters");
  assert.doesNotThrow(() => mk(uq({ fields: ["airline"] }, { fields: ["airline"], ignoreCase: true })));
  assert.doesNotThrow(() => mk(uq({ fields: ["ob.x"] }, { fields: ["ob.z.q"] })), "dotted paths, two levels");
});

test("uniqueBy: 20 entries accepted, 21 refused", () => {
  const entries = Array.from({ length: 21 }, (_, k) => ({ fields: [["airline", "flight", "n", "d", "t", "u", "b"][k % 7], ["airline", "flight", "n", "d", "t", "u", "b"][(k >> 3) % 7 === k % 7 ? (k + 1) % 7 : (k >> 3) % 7]] }));
  const uniq = [];
  for (const e of entries) if (!uniq.some((x) => JSON.stringify(x) === JSON.stringify(e))) uniq.push(e);
  // build 21 distinct ordered pairs of 7 fields
  const names = ["airline", "flight", "n", "d", "t", "u", "b"];
  const pairs = [];
  for (const a of names) for (const b of names) if (a !== b) pairs.push({ fields: [a, b] });
  assert.doesNotThrow(() => mk(mkCheck(UF, { uniqueBy: pairs.slice(0, 20) })));
  assert.equal(pathOf(mkCheck(UF, { uniqueBy: pairs.slice(0, 21) })), UP);
});

// ---- uniqueBy: evaluation --------------------------------------------------------------------------------------------------------------

const FL = { airline: { kind: "text", required: true, minChars: 1 }, flight: { kind: "text", required: true, minChars: 1 }, price: { kind: "money", required: true, currency: ["$"] } };
const FLIGHTS = [{ airline: "KL", flight: "641", price: "$310" }, { airline: "AF", flight: "641", price: "$300" }, { airline: "KL", flight: "641", price: "$290" }];

test("uniqueBy: bareloop's 3 distinct flights (the spec example); a part alone is not the key", async () => {
  const ex = { minItems: 3, maxItems: 3, uniqueBy: [{ fields: ["airline", "flight"] }] };
  assert.deepEqual(await reds(FL, FLIGHTS, ex), ["#2:duplicate-of:0:0"]);
  assert.deepEqual(await reds(FL, [FLIGHTS[0], FLIGHTS[1], { ...FLIGHTS[2], flight: "642" }], ex), []);
  assert.deepEqual(await reds(FL, FLIGHTS, { uniqueBy: [{ fields: ["flight"] }] }), ["#1:duplicate-of:0:0", "#2:duplicate-of:0:0"], "a third repeat names the FIRST holder, never the second");
  assert.deepEqual(await reds(FL, FLIGHTS, { uniqueBy: [{ fields: ["airline"] }] }), ["#2:duplicate-of:0:0"]);
});

test("uniqueBy: the first holder is never red; every later repeat names it; a different later key restarts", async () => {
  const f = { k: { kind: "text" } };
  const out = await reds(f, [{ k: "a" }, { k: "b" }, { k: "a" }, { k: "b" }, { k: "a" }, { k: "c" }], { uniqueBy: [{ fields: ["k"] }] });
  assert.deepEqual(out, ["#2:duplicate-of:0:0", "#3:duplicate-of:1:0", "#4:duplicate-of:0:0"]);
});

test("uniqueBy: compound keys are tuples (a part boundary is never confused), and each entry is its own rule with its own index", async () => {
  const f = { x: { kind: "text" }, y: { kind: "text" } };
  assert.deepEqual(await reds(f, [{ x: "ab", y: "c" }, { x: "a", y: "bc" }], { uniqueBy: [{ fields: ["x", "y"] }] }), []);
  assert.deepEqual(await reds(f, [{ x: 'a","b', y: "c" }, { x: "a", y: 'b","c' }], { uniqueBy: [{ fields: ["x", "y"] }] }), [], "a quote or comma inside a value cannot forge a boundary");
  assert.deepEqual(await reds(f, [{ x: "1", y: "p" }, { x: "1", y: "q" }, { x: "2", y: "p" }], { uniqueBy: [{ fields: ["x"] }, { fields: ["y"] }] }), ["#1:duplicate-of:0:0", "#2:duplicate-of:0:1"]);
  assert.deepEqual(await reds(f, [{ x: "1", y: "p" }, { x: "1", y: "p" }], { uniqueBy: [{ fields: ["x"] }, { fields: ["y"] }] }), ["#1:duplicate-of:0:0", "#1:duplicate-of:0:1"], "an item repeating under two entries gets two reds");
});

test("uniqueBy: ignoreCase on the entry folds text and oneOf parts only; the default is exact", async () => {
  const f = { s: { kind: "text" }, o: { kind: "oneOf", values: ["KL", "kl"] }, n: { kind: "number" } };
  assert.deepEqual(await reds(f, [{ s: "KL" }, { s: "kl" }], { uniqueBy: [{ fields: ["s"] }] }), []);
  assert.deepEqual(await reds(f, [{ s: "KL" }, { s: "kl" }], { uniqueBy: [{ fields: ["s"], ignoreCase: true }] }), ["#1:duplicate-of:0:0"]);
  assert.deepEqual(await reds(f, [{ s: " kl" }, { s: "kl" }], { uniqueBy: [{ fields: ["s"], ignoreCase: true }] }), [], "no trim");
  assert.deepEqual(await reds(f, [{ o: "KL" }, { o: "kl" }], { uniqueBy: [{ fields: ["o"] }] }), []);
  assert.deepEqual(await reds(f, [{ o: "KL" }, { o: "kl" }], { uniqueBy: [{ fields: ["o"], ignoreCase: true }] }), ["#1:duplicate-of:0:0"]);
  const g = { o: { kind: "oneOf", values: ["KL"], ignoreCase: true } };
  assert.deepEqual(await reds(g, [{ o: "KL" }, { o: "kl" }], { uniqueBy: [{ fields: ["o"] }] }), ["#1:duplicate-of:0:0"], "the oneOf's OWN ignoreCase fold");
  assert.deepEqual(await reds(f, [{ s: "A", n: 1 }, { s: "a", n: 2 }, { s: "a", n: 1 }], { uniqueBy: [{ fields: ["s", "n"], ignoreCase: true }] }), ["#2:duplicate-of:0:0"], "ignoreCase never touches the number part");
});

test("uniqueBy: key values by kind (number, money, date, time, url, boolean, text exact)", async () => {
  const u = (fields, items, by) => reds(fields, items, { uniqueBy: [{ fields: [by] }] });
  assert.deepEqual(await u({ n: { kind: "number", fromText: true } }, [{ n: 1 }, { n: "1" }, { n: 2 }, { n: -0 }, { n: 0 }], "n"), ["#1:duplicate-of:0:0", "#4:duplicate-of:3:0"]);
  const m = { price: { kind: "money", currency: ["$", "€"] } };
  assert.deepEqual(await u(m, [{ price: "$5" }, { price: "€5" }, { price: "$5.00" }, { price: "€6" }, { price: "€5.0" }], "price"), ["#2:duplicate-of:0:0", "#4:duplicate-of:1:0"], "money keyed on currency AND amount");
  const mu = { price: { kind: "money", unit: ["EUR", "eur"] } };
  assert.deepEqual(await u(mu, [{ price: "5 EUR" }, { price: "5 eur" }, { price: "5.0 EUR" }], "price"), ["#2:duplicate-of:0:0"], "unit text is exact case");
  assert.deepEqual(await u({ d: { kind: "date", lang: "en" } }, [{ d: "3 March 2026" }, { d: "2026-03-03" }, { d: "2026-03-04" }], "d"), ["#1:duplicate-of:0:0"]);
  assert.deepEqual(await u({ t: { kind: "time" } }, [{ t: "2:30 PM" }, { t: "14:30" }, { t: "14:31" }], "t"), ["#1:duplicate-of:0:0"]);
  assert.deepEqual(await u({ u: { kind: "url" } }, [{ u: "https://x.io/a" }, { u: " https://x.io/a " }, { u: "https://x.io/A" }], "u"), ["#1:duplicate-of:0:0"]);
  assert.deepEqual(await u({ b: { kind: "boolean" } }, [{ b: true }, { b: false }, { b: true }], "b"), ["#2:duplicate-of:0:0"]);
  assert.deepEqual(await u({ s: { kind: "text" } }, [{ s: "a" }, { s: "a " }, { s: "a" }], "s"), ["#2:duplicate-of:0:0"]);
});

test("uniqueBy: dotted keys inside objects, two levels", async () => {
  const f = { ob: { kind: "object", fields: { x: { kind: "text" }, z: { kind: "object", fields: { q: { kind: "number" } } } } } };
  assert.deepEqual(await reds(f, [{ ob: { x: "a", z: { q: 1 } } }, { ob: { x: "b", z: { q: 1 } } }, { ob: { x: "a", z: { q: 2 } } }], { uniqueBy: [{ fields: ["ob.z.q"] }, { fields: ["ob.x"] }] }), ["#1:duplicate-of:0:0", "#2:duplicate-of:0:1"]);
});

test("uniqueBy: an item is left out of an entry when a key field did not parse; a side red only on a bound still takes part", async () => {
  const f = { n: { kind: "number", max: 10 }, s: { kind: "text" } };
  const by = { uniqueBy: [{ fields: ["n"] }] };
  // missing / null / wrong-type / bad-number: neither records a key nor collides
  assert.deepEqual(await reds(f, [{}, {}, { n: null }, { n: null }, { n: "x" }, { n: "x" }, { n: NaN }, { n: NaN }], by), ["#2:n:wrong-type", "#3:n:wrong-type", "#4:n:wrong-type", "#5:n:wrong-type", "#6:n:bad-number", "#7:n:bad-number"]);
  // read but red on a bound: both reds appear
  assert.deepEqual(await reds(f, [{ n: 50 }, { n: 50 }], by), ["#0:n:over", "#1:n:over", "#1:duplicate-of:0:0"]);
  // a compound key: one bad part leaves the item out of THAT entry only
  const g = { a: { kind: "text" }, b: { kind: "text" } };
  assert.deepEqual(await reds(g, [{ a: "x" }, { a: "x" }, { a: "x", b: "y" }, { a: "x", b: "y" }], { uniqueBy: [{ fields: ["a", "b"] }, { fields: ["a"] }] }), ["#1:duplicate-of:0:1", "#2:duplicate-of:0:1", "#3:duplicate-of:2:0", "#3:duplicate-of:0:1"]);
  assert.deepEqual(await reds(g, [{ a: "x" }, "no", null, [], { a: "x" }], { uniqueBy: [{ fields: ["a"] }] }), ["#1:item-not-object", "#2:item-not-object", "#3:item-not-object", "#4:duplicate-of:0:0"]);
  assert.deepEqual(await reds({ u: { kind: "url" } }, [{ u: "nope" }, { u: "nope" }], { uniqueBy: [{ fields: ["u"] }] }), ["#0:u:bad-url", "#1:u:bad-url", "#1:duplicate-of:0:0"], "a string that was read keys as its trimmed text");
  assert.deepEqual(await reds({ o: { kind: "oneOf", values: ["a"] } }, [{ o: "z" }, { o: "z" }], { uniqueBy: [{ fields: ["o"] }] }), ["#0:o:not-one-of", "#1:o:not-one-of", "#1:duplicate-of:0:0"]);
});

test("uniqueBy: order is an item's field reds, then its compare reds, then its uniqueBy reds; a count red reads no items", async () => {
  const f = { a: { kind: "number" }, b: { kind: "number" }, s: { kind: "text", maxChars: 1 } };
  const ex = { compare: [{ field: "a", op: "<", to: "b" }], uniqueBy: [{ fields: ["s"] }] };
  assert.deepEqual(await reds(f, [{ a: 1, b: 2, s: "x" }, { a: 9, b: 2, s: "x" }], ex), ["#1:a:compare-failed:<:b", "#1:duplicate-of:0:0"]);
  assert.deepEqual(await reds(f, [{ s: "x" }, { s: "x" }], { ...ex, minItems: 3 }), ["count-under"]);
  assert.deepEqual(await reds(f, [{ s: "x" }, { s: "x" }], { ...ex, maxItems: 1 }), ["count-over"]);
  const gap = await gapOf({ s: { kind: "text" } }, Array.from({ length: 30 }, () => ({ s: "same" })), { uniqueBy: [{ fields: ["s"] }] });
  assert.equal(gap.items.length, 20);
  assert.equal(gap.itemsTotal, 29);
  assert.ok(gap.items.every((x) => !x.includes("same")), "no worker value in a red");
});

// ---- hostile output --------------------------------------------------------------------------------------------------------------------

test("hostile output never throws: throwing getters, revoked Proxy, a lying length, cycles, __proto__ keys", async () => {
  const f = { a: { kind: "date" }, b: { kind: "date" }, s: { kind: "text" }, t: { kind: "text", requiredWhen: { field: "s", in: ["go"] } }, o: { kind: "object", fields: { x: { kind: "number" } } } };
  const ex = { compare: [{ field: "a", op: "<", to: "b" }, { field: "o.x", op: "<", to: "o.x2" }].slice(0, 1), uniqueBy: [{ fields: ["a", "s"] }, { fields: ["o.x"] }] };
  const c = mk(mkCheck(f, ex));
  const rv = Proxy.revocable({}, {}); rv.revoke();
  const rvArr = Proxy.revocable([], {}); rvArr.revoke();
  const cyc = { a: "2026-01-01", b: "2026-02-01", s: "go" }; cyc.self = cyc; cyc.o = { x: 1, back: cyc };
  const throwing = new Proxy({}, { get() { throw new Error("boom"); }, ownKeys() { throw new Error("boom"); }, has() { throw new Error("boom"); }, getOwnPropertyDescriptor() { throw new Error("boom"); } });
  const lying = new Proxy([{ a: "2026-01-01", b: "2026-02-01" }], { get: (t, k) => (k === "length" ? 1e9 : Reflect.get(t, k)) });
  const proto = JSON.parse('{"__proto__":{"a":"x"},"a":"2026-03-01","b":"2026-02-01","s":"go","o":{"__proto__":{"x":1}}}');
  const lists = [
    [rv.proxy, throwing, { get a() { throw new Error("x"); }, b: "2026-01-01", s: "go" }, cyc, cyc, proto, proto],
    [{ a: "2026-01-01", b: "2026-01-01", get s() { throw new Error("x"); } }, { a: "2026-01-01", b: "2026-01-01", get s() { throw new Error("x"); } }],
    [{ get o() { throw new Error("x"); }, a: "2026-02-01", b: "2026-01-01" }],
    [new Proxy({ a: "2026-02-01", b: "2026-01-01", s: "go" }, { ownKeys() { throw new Error("x"); } })],
    [{ a: "x".repeat(10 ** 6), b: "y".repeat(10 ** 6), s: "go" }],
  ];
  for (const items of lists) {
    const r = await checkStep(c, "a", { items });
    assert.ok(["green", "red"].includes(r.verdict), JSON.stringify(r.fault ?? r.verdict));
    assert.ok(!r.fault);
  }
  for (const items of [rvArr.proxy, lying]) {
    const r = await checkStep(c, "a", { items });
    assert.ok(!r.fault);
  }
  // the __proto__ key on the item is not a field: only own signed fields are read
  const pr = await checkStep(c, "a", { items: [proto] });
  assert.deepEqual(pr.gaps[0].items.filter((x) => x.includes("compare")), ["#0:a:compare-failed:<:b"]);
});

// ---- cost ------------------------------------------------------------------------------------------------------------------------------

test("linear cost: each field is read once per item however many compares and keys name it (20 compares x 20 keys x 5 fields)", async () => {
  const f = {};
  for (let k = 0; k < 8; k++) f[`n${k}`] = { kind: "number" };
  const compare = [];
  const ops = ["=", "!=", "<", "<=", ">", ">="];
  for (let k = 0; k < 20; k++) compare.push({ field: `n${k % 4}`, op: ops[k % 6], to: `n${4 + ((k >> 2) % 4)}` });
  const uniqueBy = [];
  for (let k = 0; k < 20; k++) uniqueBy.push({ fields: [`n${k % 8}`, `n${(k + 1) % 8}`, `n${(k + 2) % 8}`, `n${(k + 3) % 8}`, `n${(k + 4) % 8}`], ignoreCase: false, ...(k >= 16 ? { fields: [`n${k % 8}`, `n${(k + 2) % 8}`, `n${(k + 5) % 8}`] } : k >= 8 ? { fields: [`n${(k + 4) % 8}`, `n${(k + 3) % 8}`, `n${(k + 2) % 8}`, `n${(k + 1) % 8}`, `n${k % 8}`] } : {}) });
  const c = mk(mkCheck(f, { compare, uniqueBy }));
  const make = (n, counter) => Array.from({ length: n }, (_, i) => {
    const o = {};
    for (let k = 0; k < 8; k++) Object.defineProperty(o, `n${k}`, { enumerable: true, get() { counter.reads++; return (i * 7 + k * 3) % 11; } });
    return o;
  });
  const perItem = [];
  for (const n of [100, 800]) {
    const counter = { reads: 0 };
    const t0 = process.hrtime.bigint();
    const r = await checkStep(c, "a", { items: make(n, counter) });
    const ms = Number(process.hrtime.bigint() - t0) / 1e6;
    assert.ok(!r.fault);
    perItem.push({ reads: counter.reads / n, ms });
  }
  assert.deepEqual(perItem.map((p) => p.reads), [8, 8], "8 fields read once each per item, whatever the entries");
  assert.ok(perItem[1].ms < perItem[0].ms * 8 * 6 + 200, `8x the items took ${perItem[1].ms}ms vs ${perItem[0].ms}ms`);
});

// ---- vocabulary ------------------------------------------------------------------------------------------------------------------------

test("vocabulary: compare, uniqueBy and requiredWhen are documented, each with a worked example that is green and a red neighbour", async () => {
  const v = rubricVocabulary.rules.itemShape;
  assert.equal(v.fields.compare.type, "item-compare");
  assert.deepEqual(v.fields.compare.ops, ["=", "!=", "<", "<=", ">", ">="]);
  assert.equal(v.fields.compare.maxEntries, 20);
  assert.equal(v.fields.uniqueBy.type, "item-unique");
  assert.equal(v.fields.uniqueBy.maxEntries, 20);
  assert.equal(v.fields.uniqueBy.maxFields, 5);
  assert.equal(v.fields.fields.common.requiredWhen.type, "item-when");
  assert.deepEqual(Object.keys(v.fields.fields.common.requiredWhen.keys), ["field", "in", "ignoreCase"]);
  for (const k of ["compare", "uniqueBy", "requiredWhen"]) assert.ok(v.description.includes(k), k);
  assert.ok(v.fields.fields.conditions.some((s) => s.includes("requiredWhen")));
  for (const w of ["compare-failed", "compare-unlike", "missing-when", "duplicate-of"]) assert.ok(v.fields.fields.reservedNames.includes(w));
  const neighbours = {
    compare: [{ items: [{ "Invoice number": "A-1", "Invoice date": "2026-03-10", "Due date": "2026-03-01" }] }, ["#0:Due date:compare-failed:>=:Invoice date"]],
    uniqueBy: [{ items: [{ airline: "KL", flight: "641", price: "$310" }, { airline: "AF", flight: "641", price: "$300" }, { airline: "KL", flight: "641", price: "$290" }] }, ["#2:duplicate-of:0:0"]],
    requiredWhen: [{ items: [{ status: "refund" }] }, ["#0:approver:missing-when:status"]],
  };
  const examples = { compare: v.fields.compare.example, uniqueBy: v.fields.uniqueBy.example, requiredWhen: v.fields.fields.common.requiredWhen.example };
  for (const [name, ex] of Object.entries(examples)) {
    const rubric = mk(ex.check);
    assert.equal((await checkStep(rubric, "a", ex.output)).verdict, "green", `${name} example is green`);
    const [bad, want] = neighbours[name];
    assert.deepEqual((await checkStep(rubric, "a", bad)).gaps[0].items, want, `${name} red neighbour`);
  }
});
