import test from "node:test";
import assert from "node:assert/strict";
import { createRubric, checkStep, rubricSha, rubricVocabulary } from "../src/index.js";

// itemShape number `quantity` (RULED #87): ONE number read out of a sentence-like string.

const mkCheck = (fields, extra = {}) => ({ id: "shape", rule: "itemShape", field: "items", fields, ...extra });
const mk = (check) => createRubric({ schema: 1, goal: "g", checkpoints: { a: { gating: true, checks: [check] } } });
const refused = (check) => {
  try { mk(check); } catch (e) { return e; }
  assert.fail("expected createRubric to refuse");
};
const reds = async (fields, items, extra) => {
  const r = await checkStep(mk(mkCheck(fields, extra)), "a", { items });
  return r.verdict === "green" ? [] : r.gaps[0].items ?? [r.gaps[0].kind];
};
const q = (quantity, extra = {}) => ({ n: { kind: "number", quantity, ...extra } });
/** `s` reads exactly `want`: green at min=max=want, and one `over` / one `under` when the window is moved one side. */
const is = async (quantity, s, want) => {
  assert.deepEqual(await reds(q(quantity, { min: want, max: want }), [{ n: s }]), [], `${JSON.stringify(s)} reads ${want}`);
  assert.deepEqual(await reds(q(quantity, { gt: want }), [{ n: s }]), ["#0:n:under"], `${JSON.stringify(s)} is not above ${want}`);
  assert.deepEqual(await reds(q(quantity, { lt: want }), [{ n: s }]), ["#0:n:over"], `${JSON.stringify(s)} is not below ${want}`);
};
const bad = async (quantity, s) => assert.deepEqual(await reds(q(quantity), [{ n: s }]), ["#0:n:bad-number"], JSON.stringify(s));

test("unit: whole pieces, the number just before it", async () => {
  await is({ unit: "ft" }, "828 m (2,717 ft)", 2717);
  await is({ unit: "m" }, "828 m (2,717 ft)", 828);
  await is({ unit: "in" }, "1,810 mm (71.3 in)", 71.3);
  await is({ unit: "ft" }, "5,840 ft)[157]", 5840);
});

test("unit: repeats of ONE value are one value, different values are red, an unreadable repeat is red", async () => {
  await is({ unit: "km/h" }, "151 km/h [ 151 km/h ]", 151);
  await bad({ unit: "g/km" }, "97 g/km [ 96 g/km ]");
  await bad({ unit: "g/km" }, "115 g/km [ ? g/km ]");
});

test("unit: a lone citation ref piece is cleaned away, so it is no number; a parenthesised number is one", async () => {
  await bad({ unit: "cm" }, "[12] cm");
  await bad({ unit: "cm" }, "[[3]] cm");
  await is({ unit: "cm" }, "(3) cm", 3);
});

test("unit: a unit with no number before it is red, and no occurrence is red", async () => {
  await bad({ unit: "kg" }, "kg 5");
  await bad({ unit: "kg" }, "weight in kg");
  await bad({ unit: "kg" }, "five kg");
  await bad({ unit: "kg" }, "no unit here");
  await bad({ unit: "kg" }, "");
});

test("unit: multi-piece phrase and a list of units", async () => {
  await is({ unit: "US dollar" }, "from 450 US dollar (460 EUR)", 450);
  assert.deepEqual(await reds(q({ unit: "US dollar" }, { gt: 400 }), [{ n: "from 450 US dollar (460 EUR)" }]), []);
  assert.deepEqual(await reds(q({ unit: "US dollar" }, { lt: 400 }), [{ n: "from 450 US dollar (460 EUR)" }]), ["#0:n:over"]);
  await bad({ unit: "US dollar" }, "450 dollar");
  await bad({ unit: "US dollar" }, "450 US euro"); // only the first piece of the phrase matches
  await bad({ unit: "US dollar" }, "450 US");
  await bad({ unit: "kWh/100 km" }, "15 kWh/100 miles");
  await is({ unit: ["ft", "feet"] }, "2,717 feet", 2717);
  await bad({ unit: ["m", "ft"] }, "828 m (2,717 ft)"); // two units, two values
  await is({ unit: ["m", "ft"] }, "828 m (828 ft)", 828);
});

test("decimal comma: the comma is the decimal mark, the dot the thousands group", async () => {
  await is({ unit: "kWh/100 km", decimal: "," }, "15,1 kWh/100 km", 15.1);
  await is({ unit: "kg", decimal: "," }, "93.500 kg", 93500);
  await is({ unit: "kg" }, "93.500 kg", 93.5);
  await bad({ unit: "kg", decimal: "," }, "93,500.5 kg");
  await bad({ unit: "kg" }, "15,1 kg");
});

test("unit matches whole pieces only: m is never mm, m2, km or a glued 3.5mm", async () => {
  for (const s of ["25 mm", "25 m2", "25 km", "25m", "25 Km", "25 M"]) await bad({ unit: "m" }, s);
  await bad({ unit: "mm" }, "3.5mm");
  await is({ unit: "m" }, "25 m", 25);
  await is({ unit: "m" }, "25 m, 25 m.", 25);
});

test("ranges and variants are red", async () => {
  await bad({ unit: "cm" }, "74–76 cm");
  await bad({ unit: "kg" }, "750–795 kg");
  await bad({ unit: "kg" }, "93.500 kg LR: 97.000 kg");
  await bad({ unit: "cm" }, "74-76 cm");
});

test("cleaning: citation refs, brackets and trailing punctuation, repeated until stable", async () => {
  await is({ unit: "ft" }, "(2,717 ft).", 2717);
  await is({ unit: "ft" }, "2,717 ft[1][23]", 2717);
  await is({ unit: "ft" }, "[2,717 ft];", 2717);
  await is({ unit: "ft" }, "2,717 ft)[157],", 2717);
  await bad({ unit: "ft" }, "2,717 ft[x]"); // not digits: "ft[x" is not the unit
  await bad({ unit: "ft" }, "2,717x ft"); // "2,717x" is not a clean number
  await bad({ unit: "ft" }, "[1] ft"); // a bare citation ref is not a number
  await is({ unit: "ft" }, "2,717[1] ft", 2717); // a citation ref after the number is stripped too
});

test("no unit: the token rule", async () => {
  const t = {};
  await is(t, "56 n2m1", 56);
  await is(t, "A-102: 24.50", 24.5);
  await is(t, "25 m2", 25);
  await is(t, "CO2 4G 7", 7);
  await is(t, "- 43", 43);
  await is(t, "$24.50", 24.5);
  await is(t, "1,234.50", 1234.5);
  await is({ decimal: "," }, "15,1 kg", 15.1);
  for (const s of ["30-40 cm", "2 x 3 m", "2x3", "(24.50) 43", "9:09 43", "", "   ", "abc", "5 6"]) await bad(t, s);
});

test("no unit: a trailing . , ; does not spoil the number; brackets and citation refs are not stripped", async () => {
  const t = {};
  await is(t, "The answer is 5.", 5);
  await is(t, "about 5, maybe", 5);
  await is(t, "5;", 5);
  await is(t, "-5.", -5);
  await is({ decimal: "," }, "Es sind 1.234.", 1234);
  // "(5)" is -5 in accounting: it must never read as +5
  for (const s of ["(5)", "(5).", "about (5", "5)", "[5]", "5]", "5 [1]", "[12]", "5.[1]", "5. 6.", "(24.50) 43.", "5!"]) await bad(t, s);
});

test("a JS number: refused with a signed unit (#90), accepted without; a non-string non-number is wrong-type; the 200-char cap is bad-number", async () => {
  assert.deepEqual(await reds(q({ unit: "US dollars a month" }), [{ n: 99 }]), ["#0:n:bad-number"]);
  assert.deepEqual(await reds(q({ unit: ["ft", "m"] }), [{ n: 99 }]), ["#0:n:bad-number"]);
  assert.deepEqual(await reds(q({ unit: "US dollars a month" }), [{ n: "12 US dollars a month" }]), []);
  assert.deepEqual(await reds(q({ unit: "ft" }, { min: 100 }), [{ n: 5 }]), ["#0:n:bad-number"], "bounds do not run on a refused number");
  assert.deepEqual(await reds(q({ unit: "ft" }, { max: 1 }), [{ n: 5 }]), ["#0:n:bad-number"], "bounds do not run on a refused number");
  assert.deepEqual(await reds({ l: { kind: "list", of: { kind: "number", quantity: { unit: "ft" } } } }, [{ l: ["5 ft", 7] }]), ["#0:l[1]:bad-number"]);
  assert.deepEqual(await reds(q({}, { min: 5, max: 5 }), [{ n: 5 }]), [], "quantity with no unit: a JS number is accepted");
  assert.deepEqual(await reds(q({ decimal: "," }), [{ n: 5 }]), []);
  assert.deepEqual(await reds({ n: { kind: "number", min: 5, max: 5 } }, [{ n: 5 }]), [], "no quantity: a JS number is accepted");
  assert.deepEqual(await reds(q({ unit: "ft" }), [{ n: true }, { n: null }, { n: {} }]), ["#0:n:wrong-type", "#1:n:wrong-type", "#2:n:wrong-type"]);
  assert.deepEqual(await reds(q({ unit: "ft" }), [{ n: `5 ft ${"x".repeat(200)}` }]), ["#0:n:bad-number"]);
  assert.deepEqual(await reds(q({ unit: "ft" }), [{ n: `5 ft${" ".repeat(150)}` }]), [], "whitespace collapses; the cap counts the raw string");
});

test("bounds on the number read: min/max inclusive, gt/lt exclusive", async () => {
  const s = [{ n: "828 m (2,717 ft)" }];
  assert.deepEqual(await reds(q({ unit: "ft" }, { min: 2717 }), s), []);
  assert.deepEqual(await reds(q({ unit: "ft" }, { max: 2717 }), s), []);
  assert.deepEqual(await reds(q({ unit: "ft" }, { gt: 2717 }), s), ["#0:n:under"]);
  assert.deepEqual(await reds(q({ unit: "ft" }, { lt: 2717 }), s), ["#0:n:over"]);
  assert.deepEqual(await reds(q({ unit: "ft" }, { max: 2716 }), s), ["#0:n:over"]);
  assert.deepEqual(await reds(q({ unit: "ft" }, { min: 2718 }), s), ["#0:n:under"]);
});

test("compare and uniqueBy run on the number read", async () => {
  const f = { lo: { kind: "number", quantity: { unit: "m" } }, hi: { kind: "number", quantity: { unit: "ft" } } };
  assert.deepEqual(await reds(f, [{ lo: "828 m (2,717 ft)", hi: "828 m (2,717 ft)" }], { compare: [{ field: "lo", op: "<", to: "hi" }] }), []);
  assert.deepEqual(await reds(f, [{ lo: "828 m (2,717 ft)", hi: "828 m (2,717 ft)" }], { compare: [{ field: "lo", op: ">", to: "hi" }] }), ["#0:lo:compare-failed:>:hi"]);
  const u = { n: { kind: "number", quantity: { unit: "ft" } } };
  assert.deepEqual(await reds(u, [{ n: "1 m (2,717 ft)" }, { n: "9 m (2,717 ft)" }, { n: "2717 ft" }], { uniqueBy: [{ fields: ["n"] }] }), ["#1:duplicate-of:0:0", "#2:duplicate-of:0:0"]);
  assert.deepEqual(await reds(u, [{ n: "1 m (2,717 ft)" }, { n: "1 m (2,718 ft)" }], { uniqueBy: [{ fields: ["n"] }] }), []);
});

test("quantity works as the `of` of a list, with unique", async () => {
  const f = { h: { kind: "list", of: { kind: "number", quantity: { unit: "ft" } }, unique: true } };
  assert.deepEqual(await reds(f, [{ h: ["1 m (3 ft)", "2 m (6 ft)"] }]), []);
  assert.deepEqual(await reds(f, [{ h: ["1 m (3 ft)", "2 m (6 ft)", "9 m (3 ft)", "nope"] }]), ["#0:h[2]:duplicate", "#0:h[3]:bad-number"]);
});

test("createRubric refuses: quantity with fromText, bad unit, bad decimal, unknown key, on other kinds", () => {
  const P = "spec.checkpoints.a.checks[0].fields.n";
  const f = (spec) => refused(mkCheck({ n: spec }));
  assert.equal(f({ kind: "number", fromText: true, quantity: {} }).path, `${P}.fromText`);
  assert.doesNotThrow(() => mk(mkCheck({ n: { kind: "number", fromText: false, quantity: {} } })));
  assert.equal(f({ kind: "number", quantity: { unit: " " } }).path, `${P}.quantity.unit`);
  assert.equal(f({ kind: "number", quantity: { unit: "x".repeat(101) } }).path, `${P}.quantity.unit`);
  assert.equal(f({ kind: "number", quantity: { unit: [] } }).path, `${P}.quantity.unit`);
  assert.equal(f({ kind: "number", quantity: { unit: Array.from({ length: 11 }, (_, i) => `u${i}`) } }).path, `${P}.quantity.unit`);
  assert.equal(f({ kind: "number", quantity: { unit: ["a", "a"] } }).path, `${P}.quantity.unit`);
  assert.equal(f({ kind: "number", quantity: { unit: [1] } }).path, `${P}.quantity.unit[0]`);
  for (const u of [" km", "km ", "a  b", "a\tb", "(ft", "ft)", "ft,", "ft[1]", "ft."]) assert.equal(f({ kind: "number", quantity: { unit: u } }).path, `${P}.quantity.unit`, u);
  assert.equal(f({ kind: "number", quantity: { unit: ["ok", "ft)"] } }).path, `${P}.quantity.unit[1]`);
  assert.equal(f({ kind: "number", quantity: { decimal: ";" } }).path, `${P}.quantity.decimal`);
  assert.equal(f({ kind: "number", quantity: { currency: "$" } }).path, `${P}.quantity.currency`);
  assert.equal(f({ kind: "number", quantity: "ft" }).path, `${P}.quantity`);
  assert.equal(f({ kind: "number", quantity: [] }).path, `${P}.quantity`);
  assert.equal(f({ kind: "money", currency: "$", quantity: {} }).path, `${P}.quantity`);
  assert.equal(f({ kind: "text", quantity: {} }).path, `${P}.quantity`);
  for (const ok of [{}, { unit: "kWh/100 km" }, { unit: ["ft", "US dollar"], decimal: "," }, { decimal: "." }]) assert.doesNotThrow(() => mk(mkCheck({ n: { kind: "number", quantity: ok } })), JSON.stringify(ok));
});

test("a spec that does not sign quantity keeps its rubricSha (pinned from main before #87)", () => {
  const spec = { schema: 1, goal: "g", checkpoints: { a: { gating: true, checks: [{ id: "shape", rule: "itemShape", field: "items", fields: { n: { kind: "number", min: 1, fromText: true }, m: { kind: "list", of: { kind: "number", lt: 9 } } } }] } } };
  assert.equal(rubricSha(createRubric(spec)), "96be921a3587d0174c9f428a007c8b94049469eb5b7d53770b71b324dd949032");
});

test("vocabulary: quantity is listed, the description names it, and its worked example is green with red neighbours", async () => {
  const v = rubricVocabulary.rules.itemShape.fields.fields;
  assert.deepEqual(Object.keys(v.kinds.number.quantity.keys), ["unit", "decimal"]);
  assert.ok(rubricVocabulary.rules.itemShape.description.includes("quantity"));
  const ex = v.kinds.number.quantity.example;
  assert.equal((await checkStep(mk(ex.check), "a", ex.output)).verdict, "green");
  const r = await checkStep(mk(ex.check), "a", { items: [{ name: "x", ft: "828 m" }, { name: "y", ft: "900 ft" }, { name: "z", ft: "3,000 ft (1 ft)" }] });
  assert.deepEqual(r.gaps[0].items, ["#0:ft:bad-number", "#1:ft:under", "#2:ft:bad-number"]);
});

test("unit: an EARLIER number just before the read one (a range or a split number) is red unless cleared", async () => {
  for (const [u, s] of [["kg", "1 234 kg"], ["kg", "1\u00a0234 kg"], ["kg", "1\u202f234 kg"], ["cm", "2 – 3 cm"], ["cm", "2 to 3 cm"], ["cm", "about 2 or 3 cm"], ["cm", "2, 3 cm"], ["cm", "2; 3 cm"], ["cm", "(2) 3 cm"],
    ["mm", "1.9, 23 mm"], ["mm", "12 MP, f/ 1.9, 23 mm (wide)"], ["km", "2700 bis 6000 km"], ["cm", "186 at 74 cm (29 in) pitch"],
    ["kg", "9:09 5 kg"], ["cm", "1/2 3 cm"]]) await bad({ unit: u }, s); // the last two are earlier numbers that are not clean numbers
  await bad({ unit: "mm", decimal: "," }, "72,0 × 81,8 mm");
});

test("unit: an earlier number is cleared by a separator AND a letter piece between", async () => {
  await is({ unit: "m" }, "94 ft (29 m)", 29);
  await is({ unit: "kg" }, "110,000 lb (50,000 kg)", 50000);
  await is({ unit: "cm" }, "6.2 inches, 94.4 cm", 94.4);
  await is({ unit: "cm" }, "5 ft, 3 cm", 3);
  await is({ unit: "kg" }, "max. 20 kg", 20);
  await is({ unit: "USD" }, "A-102: 24.50 USD", 24.5);
  await is({ unit: "MP" }, "12 MP, f/ 1.9, 23 mm (wide)", 12);
  await is({ unit: "ft" }, "828 m (2,717 ft)", 2717);
  await is({ unit: "m" }, "828 m (2,717 ft)", 828);
  await is({ unit: "US dollar" }, "from 450 US dollar (460 EUR)", 450);
  await is({ unit: "ft" }, "94 m (2,717 ft)[1]", 2717);
  await is({ unit: "ft" }, "94 m)[3] 2,717 ft", 2717); // separator seen past a citation ref
  await bad({ unit: "ft" }, "94 m 2,717 ft"); // a letter but no separator
  await bad({ unit: "ft" }, "94 (2,717 ft)"); // a separator but no letter piece between
});

test("unit: an uncleared earlier number ANYWHERE before the read one is red, not only within two pieces", async () => {
  await bad({ unit: "cm" }, "2 up to 3 cm");
  assert.deepEqual(await reds(q({ unit: "cm" }, { gt: 2.5 }), [{ n: "2 up to 3 cm" }]), ["#0:n:bad-number"]);
  await bad({ unit: "cm" }, "from 2 to about 3 cm");
  await bad({ unit: "ft" }, "2[1] up to 3 ft"); // a citation ref glued to the earlier number is looked past, so that number stays uncleared
  await bad({ unit: "km" }, "2700 bis maximal 6000 km");
  assert.deepEqual(await reds(q({ unit: "km" }, { gt: 5000 }), [{ n: "2700 bis maximal 6000 km" }]), ["#0:n:bad-number"]);
  await bad({ unit: "kg" }, "Released 2019 weight 5 kg");
  await is({ unit: "cm" }, "94 ft (29 m) 3 cm", 3);
  await is({ unit: "kg" }, "Released 2019, weight 5 kg", 5);
});

test("unit: an occurrence's own number is not an earlier number, any other uncleared one still is", async () => {
  await is({ unit: "km/h" }, "151 km/h [ 151 km/h ]", 151);
  await bad({ unit: "km/h" }, "151 km/h [ 152 km/h ]");
  await bad({ unit: "kg" }, "3 kg 2 to 3 kg");
  await is({ unit: "kg" }, "3 kg (3 kg)", 3);
});
