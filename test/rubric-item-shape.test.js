import test from "node:test";
import assert from "node:assert/strict";
import { createRubric, checkStep, rubricSha, rubricVocabulary, renderGaps } from "../src/index.js";

// itemShape (RULED #83): a deterministic shape check over a list of items.

const mkCheck = (fields, extra = {}) => ({ id: "shape", rule: "itemShape", field: "items", fields, ...extra });
const mk = (check) => createRubric({ schema: 1, goal: "g", checkpoints: { a: { gating: true, checks: [check] } } });
const PATH = "spec.checkpoints.a.checks[0]";
const refused = (check) => {
  try { mk(check); } catch (e) { return e; }
  assert.fail("expected createRubric to refuse");
};
const run = (fields, items, extra) => checkStep(mk(mkCheck(fields, extra)), "a", { items });
const reds = async (fields, items, extra) => {
  const r = await run(fields, items, extra);
  return r.verdict === "green" ? [] : r.gaps[0].items ?? [r.gaps[0].kind];
};
const green = async (fields, items, extra) => assert.deepEqual(await reds(fields, items, extra), [], JSON.stringify(items));

// ---- the documented example -----------------------------------------------------------------------------------------------------------

test("the vocabulary example is green, and its failing neighbours are red", async () => {
  const ex = rubricVocabulary.rules.itemShape.example;
  const r = await checkStep(mk(ex.check), "a", ex.output);
  assert.equal(r.verdict, "green");
  const bad = [{ title: "", status: "open", summary: "x".repeat(201), link: "ftp://x", nonstop: false }, { title: "t", status: "closed", summary: "s" }];
  assert.deepEqual((await checkStep(mk(ex.check), "a", { items: bad })).gaps[0].items, [
    "#0:link:bad-url", "#0:nonstop:wrong-value", "#0:status:not-one-of", "#0:summary:too-long:chars:201>200", "#0:title:too-short:chars:0<1", "#1:link:missing", "#1:nonstop:missing",
  ]);
  assert.match(rubricVocabulary.rules.itemShape.description, /^itemShape\(\{ id, field:/);
});

// ---- whole-field gaps ---------------------------------------------------------------------------------------------------------------------

test("whole-field gaps: missing, unreadable, not-a-list, count-under, count-over", async () => {
  const c = mk(mkCheck({ a: { kind: "url" } }, { minItems: 2, maxItems: 3 }));
  const g = async (out) => (await checkStep(c, "a", out)).gaps[0];
  assert.equal((await g({ other: 1 })).kind, "missing");
  assert.equal((await g({ get items() { throw new Error("x"); } })).kind, "unreadable");
  const rv = Proxy.revocable([], {}); rv.revoke();
  assert.equal((await g({ items: rv.proxy })).kind, "unreadable", "a revoked Proxy items field");
  assert.equal((await g({ items: new Proxy([{}], { get: (t, k) => { if (k === "length") throw new Error("x"); return Reflect.get(t, k); } }) })).kind, "unreadable", "a throwing length");
  for (const [v, m] of [["[]", "type:string"], [{}, "type:object"], [null, "type:null"], [5, "type:number"]]) {
    const gap = await g({ items: v });
    assert.equal(gap.kind, "not-a-list");
    assert.equal(gap.measured, m);
  }
  const u = await g({ items: [{ a: "http://x.io" }] });
  assert.deepEqual([u.kind, u.measured, u.limit, u.direction], ["count-under", 1, 2, "at-least"]);
  const o = await g({ items: [{}, {}, {}, {}] });
  assert.deepEqual([o.kind, o.measured, o.limit, o.direction], ["count-over", 4, 3, "at-most"]);
  assert.equal(((await checkStep(c, "a", { items: [{ a: "http://x.io" }, { a: "http://y.io" }] })).verdict), "green", "min edge");
  assert.equal(((await checkStep(c, "a", { items: [{}, {}, {}].map(() => ({ a: "http://x.io" })) })).verdict), "green", "max edge");
});

test("minItems 0 and maxItems 1 are the smallest legal bounds; an empty list passes with only maxItems", async () => {
  await green({ a: { kind: "url" } }, [], { maxItems: 1 });
  await green({ a: { kind: "url" } }, [], { minItems: 0 });
  assert.deepEqual(await reds({ a: { kind: "url" } }, [], { minItems: 1 }), ["count-under"]);
});

// ---- text ------------------------------------------------------------------------------------------------------------------------------------

test("text: type, chars and words boundaries AT / UNDER / OVER", async () => {
  const f = { s: { kind: "text", required: true, minChars: 3, maxChars: 5, minWords: 2, maxWords: 3 } };
  await green(f, [{ s: "ab cd" }], {});
  assert.deepEqual(await reds(f, [{ s: "a b" }]), []);
  assert.deepEqual(await reds(f, [{ s: "ab" }]), ["#0:s:too-short:chars:2<3", "#0:s:too-short:words:1<2"]);
  assert.deepEqual(await reds(f, [{ s: "abcdef" }]), ["#0:s:too-long:chars:6>5", "#0:s:too-short:words:1<2"]);
  assert.deepEqual(await reds(f, [{ s: "a b c d" }]), ["#0:s:too-long:chars:7>5", "#0:s:too-long:words:4>3"]);
  assert.deepEqual(await reds(f, [{ s: 5 }]), ["#0:s:wrong-type"]);
  assert.deepEqual(await reds(f, [{ s: null }]), ["#0:s:wrong-type"]);
});

test("maxChars 200 -> 199 / 200 / 201; minChars 1 -> 0 / 1", async () => {
  const f = { s: { kind: "text", required: true, minChars: 1, maxChars: 200 } };
  for (const n of [1, 199, 200]) await green(f, [{ s: "x".repeat(n) }]);
  assert.deepEqual(await reds(f, [{ s: "x".repeat(201) }]), ["#0:s:too-long:chars:201>200"]);
  assert.deepEqual(await reds(f, [{ s: "" }]), ["#0:s:too-short:chars:0<1"]);
});

test("text counts code points, not UTF-16 units; words are whitespace-separated runs", async () => {
  const f = { s: { kind: "text", maxChars: 2 } };
  await green(f, [{ s: "\u{1F600}\u{1F600}" }]);
  assert.deepEqual(await reds(f, [{ s: "\u{1F600}\u{1F600}a" }]), ["#0:s:too-long:chars:3>2"]);
  const w = { s: { kind: "text", maxWords: 2 } };
  await green(w, [{ s: "  a \n\t b  " }]);
  assert.deepEqual(await reds(w, [{ s: "a b c" }]), ["#0:s:too-long:words:3>2"], "NBSP is whitespace (\\s)");
  await green({ s: { kind: "text", minWords: 0 } }, [{ s: "" }]);
});

test("an optional text field with no minChars accepts \"\"; null is wrong-type, undefined is absent", async () => {
  await green({ s: { kind: "text", maxChars: 5 } }, [{ s: "" }, {}, { s: undefined }]);
  assert.deepEqual(await reds({ s: { kind: "text" } }, [{ s: null }]), ["#0:s:wrong-type"]);
  assert.deepEqual(await reds({ s: { kind: "text", required: true } }, [{ s: undefined }]), ["#0:s:missing"]);
});

// ---- number ------------------------------------------------------------------------------------------------------------------------------------

test("number: finite JS numbers only; min / max inclusive; AT / UNDER / OVER", async () => {
  const f = { n: { kind: "number", required: true, min: 1, max: 10 } };
  for (const n of [1, 5, 10]) await green(f, [{ n }]);
  assert.deepEqual(await reds(f, [{ n: 0.99 }]), ["#0:n:under"]);
  assert.deepEqual(await reds(f, [{ n: 10.01 }]), ["#0:n:over"]);
  for (const v of ["5", true, null, [5], {}]) assert.deepEqual(await reds(f, [{ n: v }]), ["#0:n:wrong-type"], String(v));
  for (const v of [NaN, Infinity, -Infinity]) assert.deepEqual(await reds(f, [{ n: v }]), ["#0:n:bad-number"], String(v));
});

test("number fromText: a JS number AND a readable string; an unreadable string is bad-number", async () => {
  const f = { n: { kind: "number", required: true, fromText: true, min: 100, max: 2000 } };
  for (const v of [166, "166", "1,234.50", "$166", " 166 "]) await green(f, [{ n: v }]);
  for (const v of ["abc", "1e3", "12%", "", "1,23"]) assert.deepEqual(await reds(f, [{ n: v }]), ["#0:n:bad-number"], v);
  assert.deepEqual(await reds(f, [{ n: "99" }]), ["#0:n:under"]);
  assert.deepEqual(await reds(f, [{ n: "2,000.01" }]), ["#0:n:over"]);
  assert.deepEqual(await reds(f, [{ n: true }]), ["#0:n:wrong-type"]);
  assert.deepEqual(await reds(f, [{ n: Infinity }]), ["#0:n:bad-number"]);
});

test("exclusive bounds gt / lt: lt 450 -> 449.99 green, 450 red, 449.995 green; gt 0 -> 0 red", async () => {
  const f = { n: { kind: "number", required: true, lt: 450 } };
  await green(f, [{ n: 449.99 }, { n: 449.995 }]);
  assert.deepEqual(await reds(f, [{ n: 450 }]), ["#0:n:over"]);
  assert.deepEqual(await reds(f, [{ n: 450.001 }]), ["#0:n:over"]);
  const g = { n: { kind: "number", required: true, gt: 0 } };
  await green(g, [{ n: 0.001 }]);
  assert.deepEqual(await reds(g, [{ n: 0 }]), ["#0:n:under"]);
  assert.deepEqual(await reds(g, [{ n: -1 }]), ["#0:n:under"]);
  const both = { n: { kind: "number", required: true, gt: 1, lt: 3 } };
  await green(both, [{ n: 2 }]);
  assert.deepEqual(await reds(both, [{ n: 1 }, { n: 3 }]), ["#0:n:under", "#1:n:over"]);
});

// ---- oneOf -------------------------------------------------------------------------------------------------------------------------------------

test("oneOf: exact by default, folded with ignoreCase, wrong-type for non-strings", async () => {
  const f = { s: { kind: "oneOf", required: true, values: ["Closed", "open"] } };
  await green(f, [{ s: "Closed" }, { s: "open" }]);
  assert.deepEqual(await reds(f, [{ s: "closed" }, { s: "open " }, { s: "" }]), ["#0:s:not-one-of", "#1:s:not-one-of", "#2:s:not-one-of"]);
  assert.deepEqual(await reds(f, [{ s: 1 }]), ["#0:s:wrong-type"]);
  const g = { s: { kind: "oneOf", required: true, values: ["Closed"], ignoreCase: true } };
  await green(g, [{ s: "cLOSED" }]);
  assert.deepEqual(await reds(g, [{ s: "closed " }]), ["#0:s:not-one-of"]);
});

// ---- money -------------------------------------------------------------------------------------------------------------------------------------

test("money: the whole string is exactly one value; currency / unit / decimal; bounds", async () => {
  const f = { m: { kind: "money", required: true, currency: "$", min: 10, max: 500 } };
  await green(f, [{ m: "$10" }, { m: "$499.99" }, { m: "$500" }, { m: " $43.50 " }, { m: "43$" }]);
  assert.deepEqual(await reds(f, [{ m: "$9.99" }]), ["#0:m:under"]);
  assert.deepEqual(await reds(f, [{ m: "$500.01" }]), ["#0:m:over"]);
  for (const v of ["about $43", "$43 and $44", "43", "$43 USD", "€43", "", "  ", "$", "**$43**", "$43\n$44"]) assert.deepEqual(await reds(f, [{ m: v }]), ["#0:m:bad-money"], JSON.stringify(v));
  assert.deepEqual(await reds(f, [{ m: 43 }]), ["#0:m:wrong-type"]);
  const u = { m: { kind: "money", required: true, unit: ["USD", "US dollars"], currency: ["$", "€"] } };
  await green(u, [{ m: "166 US dollars" }, { m: "43 USD" }, { m: "$43 USD" }, { m: "€43" }]);
  assert.deepEqual(await reds(u, [{ m: "43 EUR" }]), ["#0:m:bad-money"]);
  const d = { m: { kind: "money", required: true, currency: "€", decimal: ",", lt: 100 } };
  await green(d, [{ m: "€43,50" }, { m: "€1.234,50".replace("1.234,50", "99,99") }]);
  assert.deepEqual(await reds(d, [{ m: "€100" }]), ["#0:m:over"]);
  assert.deepEqual(await reds([{ m: "€43,5x" }].length ? d : d, [{ m: "€43,5x" }]), ["#0:m:bad-money"]);
  const gt = { m: { kind: "money", required: true, currency: "$", gt: 10 } };
  assert.deepEqual(await reds(gt, [{ m: "$10" }, { m: "$10.01" }]), ["#0:m:under"]);
  assert.deepEqual(await reds(f, [{ m: "$" + "9".repeat(250) }]), ["#0:m:bad-money"], "over the 200-char read cap");
});

// ---- date --------------------------------------------------------------------------------------------------------------------------------------

test("date: ISO by default; lang / months; inclusive min / max and exclusive gt / lt", async () => {
  const f = { d: { kind: "date", required: true, min: "2026-01-01", max: "2026-12-31" } };
  await green(f, [{ d: "2026-01-01" }, { d: "2026-12-31" }, { d: " 2026-06-15 " }]);
  assert.deepEqual(await reds(f, [{ d: "2025-12-31" }]), ["#0:d:under"]);
  assert.deepEqual(await reds(f, [{ d: "2027-01-01" }]), ["#0:d:over"]);
  for (const v of ["2026-13-01", "2026-02-30", "Nov 18, 2026", "on 2026-06-15", "2026-06-15 2026-06-16", "26-06-15", ""]) assert.deepEqual(await reds(f, [{ d: v }]), ["#0:d:bad-date"], JSON.stringify(v));
  assert.deepEqual(await reds(f, [{ d: 20260615 }]), ["#0:d:wrong-type"]);
  const en = { d: { kind: "date", required: true, lang: "en" } };
  await green(en, [{ d: "Nov 18, 2026" }, { d: "2026-11-18" }]);
  assert.deepEqual(await reds(en, [{ d: "Nov 18, 2026 at noon" }]), ["#0:d:bad-date"]);
  const de = { d: { kind: "date", required: true, lang: "de" } };
  await green(de, [{ d: "18. November 2026" }]);
  assert.deepEqual(await reds(de, [{ d: "18. Nov 2026 abc" }]), ["#0:d:bad-date"]);
  const months = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Aug", "Sep", "Okt", "Nov", "Des"];
  await green({ d: { kind: "date", required: true, months } }, [{ d: "18 Okt 2026" }]);
  const ex = { d: { kind: "date", required: true, gt: "2026-01-01", lt: "2026-01-03" } };
  await green(ex, [{ d: "2026-01-02" }]);
  assert.deepEqual(await reds(ex, [{ d: "2026-01-01" }, { d: "2026-01-03" }]), ["#0:d:under", "#1:d:over"]);
});

// ---- time --------------------------------------------------------------------------------------------------------------------------------------

test("time: forms, inclusive 05:00..21:59 includes both ends, exclusive gt / lt", async () => {
  const f = { t: { kind: "time", required: true, min: "05:00", max: "21:59" } };
  await green(f, [{ t: "05:00" }, { t: "21:59" }, { t: "2:30 PM" }, { t: "14:30" }, { t: "9:05 PM" }]);
  assert.deepEqual(await reds(f, [{ t: "04:59" }]), ["#0:t:under"]);
  assert.deepEqual(await reds(f, [{ t: "22:00" }, { t: "10:00 PM" }]), ["#0:t:over", "#1:t:over"]);
  for (const v of ["25:00", "14:30 and more", "at 14:30", "2:30 pm", "14:30 14:31", "", "noon"]) assert.deepEqual(await reds(f, [{ t: v }]), ["#0:t:bad-time"], JSON.stringify(v));
  assert.deepEqual(await reds(f, [{ t: 1430 }]), ["#0:t:wrong-type"]);
  const ex = { t: { kind: "time", required: true, gt: "05:00", lt: "06:00" } };
  await green(ex, [{ t: "05:01" }, { t: "05:59" }]);
  assert.deepEqual(await reds(ex, [{ t: "05:00" }, { t: "06:00" }]), ["#0:t:under", "#1:t:over"]);
});

// ---- url ---------------------------------------------------------------------------------------------------------------------------------------

test("url: absolute http(s) with a host and no whitespace", async () => {
  const f = { u: { kind: "url", required: true } };
  await green(f, [{ u: "http://example.com" }, { u: "https://example.com/a?b=1#c" }, { u: " https://example.com " }, { u: "HTTPS://EXAMPLE.COM" }, { u: "http://127.0.0.1:8080/x" }, { u: "https://x.org" }, { u: "http://a.b/c?d#e" }]);
  for (const v of ["", "example.com", "ftp://example.com", "javascript:alert(1)", "http://", "http:example.com", "https:///path", "http:////x", "https:\\\\x.org", "https:/x.org", "https:x.org", "https://x.org\\y", "https://exa mple.com", "https://example.com/a b", "//example.com", "mailto:a@b.c"]) {
    assert.deepEqual(await reds(f, [{ u: v }]), ["#0:u:bad-url"], JSON.stringify(v));
  }
  assert.deepEqual(await reds(f, [{ u: 5 }]), ["#0:u:wrong-type"]);
});

// ---- items: required, unknown, not-object, gap bounds ---------------------------------------------------------------------------

test("required vs optional absent; unknown-field; item-not-object is exactly #<i>:item-not-object", async () => {
  const f = { a: { kind: "text", required: true }, b: { kind: "text" } };
  await green(f, [{ a: "x" }, { a: "x", b: "y" }]);
  assert.deepEqual(await reds(f, [{ b: "y" }, { a: "x", zzz: 1 }]), ["#0:a:missing", "#1:unknown-field:zzz"]);
  assert.deepEqual(await reds(f, [null, 5, "s", [], [{ a: "x" }], true]), ["#0:item-not-object", "#1:item-not-object", "#2:item-not-object", "#3:item-not-object", "#4:item-not-object", "#5:item-not-object"]);
  assert.deepEqual(await reds(f, [{ a: "x", ["k".repeat(300)]: 1 }]), [`#0:unknown-field:${"k".repeat(120)}`], "a worker key is clipped");
});

test("an inherited name is not a field of the item; __proto__ / constructor keys of the worker are plain unknown keys", async () => {
  const f = { a: { kind: "text", required: true } };
  assert.deepEqual(await reds(f, [Object.create({ a: "x" })]), ["#0:a:missing"]);
  assert.deepEqual(await reds(f, [JSON.parse('{"a":"x","__proto__":{"p":1}}')]), ["#0:unknown-field:__proto__"]);
  assert.deepEqual(await reds(f, [{ a: "x", constructor: 1 }]), ["#0:unknown-field:constructor"]);
});

test("gaps are bounded at 20 items with itemsTotal, in item order; never carry worker values", async () => {
  const f = { a: { kind: "text", required: true, maxChars: 3 } };
  const items = Array.from({ length: 30 }, (_, i) => ({ a: `SECRET-VALUE-${i}` }));
  const r = await run(f, items);
  const g = r.gaps[0];
  assert.equal(g.kind, "item-shape");
  assert.equal(g.items.length, 20);
  assert.equal(g.itemsTotal, 30);
  assert.equal(g.items[0], "#0:a:too-long:chars:14>3");
  assert.equal(g.items[19], "#19:a:too-long:chars:15>3");
  assert.equal(g.field, "items");
  assert.ok(!JSON.stringify(r).includes("SECRET"), "no worker text anywhere in the result");
  const exact = await run(f, items.slice(0, 20));
  assert.equal(exact.gaps[0].itemsTotal, undefined, "no itemsTotal when nothing was cut");
  assert.ok(renderGaps(r.gaps).startsWith('["a:shape'), "renders through the generic row");
});

test("fields are read in sorted-name order (the same signed spec always gives the same gap order)", async () => {
  const items = [{}];
  assert.deepEqual(await reds({ b: { kind: "text", required: true }, a: { kind: "text", required: true } }, items), ["#0:a:missing", "#0:b:missing"]);
});

// ---- object (nested) ---------------------------------------------------------------------------------------------------------------------

const NESTED = {
  quote: { kind: "text", required: true },
  values: { kind: "object", required: true, fields: { price: { kind: "number", required: true, fromText: true, min: 100, max: 1000 }, "departure time": { kind: "time", required: true } } },
};

test("object: real shape green; dropped / out-of-range / extra key / wrong shape reds with dotted paths", async () => {
  const ok = { quote: "...From 166 US dollars...", values: { price: "166", "departure time": "10:24 AM" } };
  await green(NESTED, [ok]);
  assert.deepEqual(await reds(NESTED, [{ ...ok, values: { "departure time": "10:24 AM" } }]), ["#0:values.price:missing"]);
  assert.deepEqual(await reds(NESTED, [{ ...ok, values: { price: "99", "departure time": "10:24 AM" } }]), ["#0:values.price:under"]);
  assert.deepEqual(await reds(NESTED, [{ ...ok, values: { price: "1,000.5", "departure time": "10:24 AM" } }]), ["#0:values.price:over"]);
  assert.deepEqual(await reds(NESTED, [{ ...ok, values: { ...ok.values, foo: 1 } }]), ["#0:values:unknown-field:foo"]);
  assert.deepEqual(await reds(NESTED, [{ quote: "q" }]), ["#0:values:missing"]);
  for (const v of [null, 5, "s", []]) assert.deepEqual(await reds(NESTED, [{ ...ok, values: v }]), ["#0:values:wrong-type"], JSON.stringify(v));
  assert.deepEqual(await reds(NESTED, [{ ...ok, values: { price: "x", "departure time": "later" } }]), ["#0:values.departure time:bad-time", "#0:values.price:bad-number"]);
});

test("object: two levels deep every red, optional object absent is fine, optional present is checked", async () => {
  const f = { o: { kind: "object", fields: { p: { kind: "object", required: true, fields: { n: { kind: "number", required: true } } } } } };
  await green(f, [{}, { o: { p: { n: 1 } } }]);
  assert.deepEqual(await reds(f, [{ o: {} }, { o: { p: { n: "1" } } }, { o: { p: { n: 1, z: 1 } } }, { o: { p: [] } }, { o: { y: 1, p: { n: 1 } } }]),
    ["#0:o.p:missing", "#1:o.p.n:wrong-type", "#2:o.p:unknown-field:z", "#3:o.p:wrong-type", "#4:o:unknown-field:y"]);
});

test("object: createRubric refuses a third object level (path at the offending kind) and accepts exactly two", () => {
  const two = { a: { kind: "object", fields: { b: { kind: "object", fields: { c: { kind: "text" } } } } } };
  assert.doesNotThrow(() => mk(mkCheck(two)));
  const three = { a: { kind: "object", fields: { b: { kind: "object", fields: { c: { kind: "object", fields: { d: { kind: "text" } } } } } } } };
  assert.equal(refused(mkCheck(three)).path, `${PATH}.fields.a.fields.b.fields.c.kind`);
  assert.equal(refused(mkCheck({ a: { kind: "object" } })).path, `${PATH}.fields.a.fields`);
  assert.equal(refused(mkCheck({ a: { kind: "object", fields: {} } })).path, `${PATH}.fields.a.fields`);
});

test("hostile nested: a throwing getter / revoked Proxy gives #<i>:<path>:unreadable", async () => {
  const bad = { quote: "q", get values() { throw new Error("x"); } };
  assert.deepEqual(await reds(NESTED, [bad]), ["#0:values:unreadable"]);
  const { proxy, revoke } = Proxy.revocable({}, {});
  revoke();
  assert.deepEqual(await reds(NESTED, [{ quote: "q", values: proxy }]), ["#0:values:unreadable"]);
  const inner = { quote: "q", values: { get price() { throw new Error("x"); }, "departure time": "10:24 AM" } };
  assert.deepEqual(await reds(NESTED, [inner]), ["#0:values.price:unreadable"]);
});

// ---- createRubric refusals, each with its path ----------------------------------------------------------------------------------

test("createRubric refusals carry e.path", () => {
  const url = { kind: "url" };
  const cases = [
    [mkCheck({ a: url }, { minItems: -1 }), `${PATH}.minItems`],
    [mkCheck({ a: url }, { minItems: 1.5 }), `${PATH}.minItems`],
    [mkCheck({ a: url }, { maxItems: 0 }), `${PATH}.maxItems`],
    [mkCheck({ a: url }, { minItems: 3, maxItems: 2 }), `${PATH}.maxItems`],
    [mkCheck({}), `${PATH}.fields`],
    [mkCheck([url]), `${PATH}.fields`],
    [mkCheck("x"), `${PATH}.fields`],
    [{ id: "s", rule: "itemShape", fields: { a: url } }, `${PATH}.field is required for itemShape`.split(" ")[0]],
    [{ id: "s", rule: "itemShape", field: "items" }, `${PATH}.fields`],
    [mkCheck({ a: "url" }), `${PATH}.fields.a`],
    [mkCheck({ a: {} }), `${PATH}.fields.a.kind`],
    [mkCheck({ a: { kind: "int" } }), `${PATH}.fields.a.kind`],
    [mkCheck({ a: { kind: "url", required: "yes" } }), `${PATH}.fields.a.required`],
    [mkCheck({ a: { kind: "url", extra: 1 } }), `${PATH}.fields.a.extra`],
    [mkCheck({ a: { kind: "text", fromText: true } }), `${PATH}.fields.a.fromText`],
    [mkCheck({ a: { kind: "text", minChars: -1 } }), `${PATH}.fields.a.minChars`],
    [mkCheck({ a: { kind: "text", maxChars: 0 } }), `${PATH}.fields.a.maxChars`],
    [mkCheck({ a: { kind: "text", minChars: 5, maxChars: 4 } }), `${PATH}.fields.a.maxChars`],
    [mkCheck({ a: { kind: "text", minWords: 3, maxWords: 2 } }), `${PATH}.fields.a.maxWords`],
    [mkCheck({ a: { kind: "text", maxWords: 1.5 } }), `${PATH}.fields.a.maxWords`],
    [mkCheck({ a: { kind: "number", min: "1" } }), `${PATH}.fields.a.min`],
    [mkCheck({ a: { kind: "number", min: 5, max: 4 } }), `${PATH}.fields.a.max`],
    [mkCheck({ a: { kind: "number", fromText: "yes" } }), `${PATH}.fields.a.fromText`],
    [mkCheck({ a: { kind: "oneOf" } }), `${PATH}.fields.a.values`],
    [mkCheck({ a: { kind: "oneOf", values: [] } }), `${PATH}.fields.a.values`],
    [mkCheck({ a: { kind: "oneOf", values: ["a", "a"] } }), `${PATH}.fields.a.values`],
    [mkCheck({ a: { kind: "oneOf", values: ["a", " "] } }), `${PATH}.fields.a.values[1]`],
    [mkCheck({ a: { kind: "oneOf", values: Array.from({ length: 51 }, (_, i) => `v${i}`) } }), `${PATH}.fields.a.values`],
    [mkCheck({ a: { kind: "oneOf", values: ["Mashy", "mashy"], ignoreCase: true } }), `${PATH}.fields.a.values`],
    [mkCheck({ a: { kind: "money" } }), `${PATH}.fields.a.currency`],
    [mkCheck({ a: { kind: "money", currency: "x" } }), `${PATH}.fields.a.currency`],
    [mkCheck({ a: { kind: "money", currency: "$", decimal: ";" } }), `${PATH}.fields.a.decimal`],
    [mkCheck({ a: { kind: "money", unit: ["USD", "USD"] } }), `${PATH}.fields.a.unit`],
    [mkCheck({ a: { kind: "money", currency: "$", min: "5" } }), `${PATH}.fields.a.min`],
    [mkCheck({ a: { kind: "money", currency: "$", min: 5, max: 4 } }), `${PATH}.fields.a.max`],
    [mkCheck({ a: { kind: "date", lang: "xx" } }), `${PATH}.fields.a.lang`],
    [mkCheck({ a: { kind: "date", lang: "en", months: ["a"] } }), `${PATH}.fields.a.months`],
    [mkCheck({ a: { kind: "date", min: "2026-02-30" } }), `${PATH}.fields.a.min`],
    [mkCheck({ a: { kind: "date", min: "2026-02-02", max: "2026-02-01" } }), `${PATH}.fields.a.max`],
    [mkCheck({ a: { kind: "date", currency: "$" } }), `${PATH}.fields.a.currency`],
    [mkCheck({ a: { kind: "time", min: "25:00" } }), `${PATH}.fields.a.min`],
    [mkCheck({ a: { kind: "time", min: "06:00", max: "05:00" } }), `${PATH}.fields.a.max`],
    [mkCheck({ a: { kind: "time", decimal: "," } }), `${PATH}.fields.a.decimal`],
    [mkCheck({ a: { kind: "url", min: 1 } }), `${PATH}.fields.a.min`],
    // exclusive bounds
    [mkCheck({ a: { kind: "number", min: 1, gt: 0 } }), `${PATH}.fields.a.gt`],
    [mkCheck({ a: { kind: "number", max: 5, lt: 9 } }), `${PATH}.fields.a.lt`],
    [mkCheck({ a: { kind: "number", gt: 5, lt: 5 } }), `${PATH}.fields.a.lt`],
    [mkCheck({ a: { kind: "number", min: 5, lt: 5 } }), `${PATH}.fields.a.lt`],
    [mkCheck({ a: { kind: "number", gt: 5, max: 5 } }), `${PATH}.fields.a.max`],
    [mkCheck({ a: { kind: "number", gt: 6, lt: 5 } }), `${PATH}.fields.a.lt`],
    [mkCheck({ a: { kind: "number", min: 6, max: 5 } }), `${PATH}.fields.a.max`],
    [mkCheck({ a: { kind: "money", currency: "$", gt: 5, lt: 5 } }), `${PATH}.fields.a.lt`],
    [mkCheck({ a: { kind: "date", gt: "2026-01-02", lt: "2026-01-02" } }), `${PATH}.fields.a.lt`],
    [mkCheck({ a: { kind: "time", min: "05:00", lt: "05:00" } }), `${PATH}.fields.a.lt`],
    [mkCheck({ a: { kind: "time", gt: "5 PM" } }), `${PATH}.fields.a.gt`],
    [mkCheck({ a: { kind: "text", gt: 1 } }), `${PATH}.fields.a.gt`],
    [mkCheck({ a: { kind: "text", lt: 1 } }), `${PATH}.fields.a.lt`],
    // names
    [mkCheck({ "a.b": url }), `${PATH}.fields.a.b`],
    [mkCheck({ "a:b": url }), `${PATH}.fields.a:b`],
    [mkCheck({ a: { kind: "object", fields: { "x.y": url } } }), `${PATH}.fields.a.fields.x.y`],
    [mkCheck({ a: { kind: "object", fields: { "x:y": url } } }), `${PATH}.fields.a.fields.x:y`],
    [mkCheck({ " ": url }), `${PATH}.fields`],
    [mkCheck({ ["n".repeat(129)]: url }), null],
    [mkCheck({ a: { kind: "object", fields: { __proto__x: 1 } } }), `${PATH}.fields.a.fields.__proto__x`],
  ];
  for (const [check, path] of cases) {
    const e = refused(check);
    if (path !== null) assert.equal(e.path, path, JSON.stringify(check));
    assert.match(e.message, /^invalid rubric: /);
  }
  assert.equal(refused(mkCheck({ a: { kind: "url" }, ["__proto__"]: 1 })).path.startsWith(PATH), true);
  assert.throws(() => mk({ id: "s", rule: "itemShape", field: "items", fields: JSON.parse('{"__proto__":{"kind":"url"}}') }), /reserved/);
});

test("field-name caps: 50 per fields object accepted, 51 refused; 200 specs across the check", () => {
  const names = (n, p = "f") => Object.fromEntries(Array.from({ length: n }, (_, i) => [`${p}${i}`, { kind: "url" }]));
  assert.doesNotThrow(() => mk(mkCheck(names(50))));
  assert.equal(refused(mkCheck(names(51))).path, `${PATH}.fields`);
  // 4 objects of 49 + 4 holders = 200 specs: ok; one more spec: refused
  const holder = (n) => Object.fromEntries(Array.from({ length: 4 }, (_, i) => [`o${i}`, { kind: "object", fields: names(n, `g${i}_`) }]));
  assert.doesNotThrow(() => mk(mkCheck(holder(49))));
  const e = refused(mkCheck(holder(50)));
  assert.equal(e.path, `${PATH}.fields.o3.fields`);
  assert.match(e.message, /200 field specs/);
});

test("a signed field name equal to a reason word is refused at every nesting level, e.path at the key", () => {
  const words = ["missing", "unknown-field", "wrong-type", "too-short", "too-long", "under", "over", "not-one-of", "bad-number", "bad-money", "bad-date", "bad-time", "bad-url", "item-not-object", "unreadable", "not-a-list", "count-under", "count-over", "too-many", "duplicate"];
  for (const w of words) {
    assert.equal(refused(mkCheck({ [w]: { kind: "url", required: true } })).path, `${PATH}.fields.${w}`, w);
    assert.equal(refused(mkCheck({ o: { kind: "object", fields: { i: { kind: "object", fields: { [w]: { kind: "url" } } } } } })).path, `${PATH}.fields.o.fields.i.fields.${w}`, w);
  }
  assert.match(refused(mkCheck({ "unknown-field": { kind: "url", required: true } })).message, /reserved reason word/);
  // near misses stay legal
  assert.doesNotThrow(() => mk(mkCheck({ missing_: { kind: "url" }, Missing: { kind: "url" }, "unknown-fields": { kind: "url" } })));
});

test("signed field name length: 128 accepted", () => {
  assert.doesNotThrow(() => mk(mkCheck({ ["n".repeat(128)]: { kind: "url" } })));
});

// ---- rubricSha / vocabulary ------------------------------------------------------------------------------------------------------------

test("a new rule leaves every existing rubricSha unchanged (shas computed on the commit before itemShape)", () => {
  const specs = [
    { schema: 1, goal: "Write the resume", checkpoints: { resume: { gating: true, checks: [{ id: "words-cap", rule: "maxWords", field: "text", value: 600 }] } } },
    { schema: 1, goal: "g", checkpoints: { a: { gating: true, checks: [{ id: "k", rule: "in", field: "f", values: ["x"], ignoreCase: true }, { id: "c", rule: "cited", claims: "c", source: "s", decides: [{ valueKind: "money", currency: "$", op: "lt", value: 5 }] }], b: { gating: false, checks: [{ id: "n", rule: "nonEmpty", field: "t" }] } } }, inputs: [{ name: "s", sha256: "a".repeat(64) }] },
  ];
  assert.deepEqual(specs.map(rubricSha), ["0e54a885f0b3fc0ea7b45d68a32b8b38b1dc42e1c011373689562fc9cb57bacd", "99bb46997db23319ffe49e84f8d877324de551a18b41ad083e7dc44b9cbfc8f0"]);
});

test("the sha of an itemShape spec does not depend on field order, and changes with any signed bound", () => {
  const a = createRubric({ schema: 1, goal: "g", checkpoints: { a: { gating: true, checks: [mkCheck({ x: { kind: "url" }, y: { kind: "text", maxChars: 5 } })] } } });
  const b = createRubric({ schema: 1, goal: "g", checkpoints: { a: { gating: true, checks: [mkCheck({ y: { maxChars: 5, kind: "text" }, x: { kind: "url" } })] } } });
  const c = createRubric({ schema: 1, goal: "g", checkpoints: { a: { gating: true, checks: [mkCheck({ x: { kind: "url" }, y: { kind: "text", maxChars: 6 } })] } } });
  assert.equal(rubricSha(a), rubricSha(b));
  assert.notEqual(rubricSha(a), rubricSha(c));
});

test("vocabulary: itemShape is the last rule, lists every kind and each option; the description is generated", () => {
  const v = rubricVocabulary.rules.itemShape;
  assert.equal(Object.keys(rubricVocabulary.rules).at(-1), "itemShape");
  assert.deepEqual(v.fields.fields.common.kind.enum, ["text", "number", "oneOf", "money", "date", "time", "url", "boolean", "object", "list"]);
  assert.deepEqual(Object.keys(v.fields.fields.kinds.number), ["min", "max", "gt", "lt", "fromText", "quantity"]);
  assert.equal(v.fields.fields.maxFields, 50);
  assert.equal(v.fields.fields.maxTotalFields, 200);
  assert.equal(v.fields.fields.maxObjectDepth, 2);
  for (const k of ["itemShape", "minItems", "maxItems", "fromText", "ignoreCase", "currency", "minEntries", "maxEntries", "unique", "equals"]) assert.ok(v.description.includes(k), k);
});

test("vocabulary: list kind options", () => {
  const k = rubricVocabulary.rules.itemShape.fields.fields.kinds.list;
  assert.deepEqual(Object.keys(k), ["of", "minEntries", "maxEntries", "unique"]);
  assert.equal(k.of.type, "item-of");
});

// ---- hostile output ---------------------------------------------------------------------------------------------------------------------

test("hostile outputs never throw: getters, revoked Proxy, lying length, cycles, __proto__, huge strings", async () => {
  const f = { a: { kind: "text", maxChars: 3 }, d: { kind: "date" }, m: { kind: "money", currency: "$" }, n: { kind: "object", fields: { x: { kind: "text" } } } };
  const c = mk(mkCheck(f));
  const go = (items) => checkStep(c, "a", { items });
  const { proxy: dead, revoke } = Proxy.revocable([], {});
  revoke();
  const liar = new Proxy([], { get: (t, k) => (k === "length" ? 2 ** 32 - 1 : Reflect.get(t, k)) });
  const liar2 = new Proxy([], { get: (t, k) => (k === "length" ? 3 : undefined) });
  const throwingLen = new Proxy([], { get: (t, k) => { if (k === "length") throw new Error("len"); return Reflect.get(t, k); } });
  const cyc = { a: "x" }; cyc.self = cyc; cyc.n = cyc;
  const arrCyc = []; arrCyc.push(arrCyc);
  const keyThrow = new Proxy({}, { ownKeys() { throw new Error("keys"); } });
  const outs = [dead, liar, liar2, throwingLen, [cyc], [arrCyc], [keyThrow], [dead], [{ get a() { throw new Error("g"); } }], [new Proxy({}, { get() { throw new Error("p"); } })],
    [JSON.parse('{"__proto__":1,"a":"x"}')], [{ a: "x".repeat(5_000_000), d: "9".repeat(5_000_000), m: "$".repeat(1_000_000) }], [Object.create(null)], [{ n: Object.create(null) }], [{ n: cyc }]];
  for (const out of outs) {
    const r = await go(out);
    assert.ok(["red", "green"].includes(r.verdict), `verdict ${r.verdict}`);
  }
  assert.equal((await go(liar)).gaps[0].kind, "too-many");
  assert.deepEqual((await go([{ get a() { throw new Error("g"); } }])).gaps[0].items, ["#0:a:unreadable"]);
  assert.deepEqual((await go([keyThrow])).gaps[0].items, ["#0:unreadable"]);
  assert.deepEqual((await go([dead])).gaps[0].items, ["#0:unreadable"], "a revoked Proxy item");
  assert.deepEqual((await go([cyc])).gaps[0].items, ["#0:n:unknown-field:a", "#0:n:unknown-field:self", "#0:n:unknown-field:n", "#0:unknown-field:self"], "a cyclic item is read to the signed depth only");
  assert.deepEqual((await go([{ a: "x".repeat(5_000_000) }])).gaps[0].items, ["#0:a:too-long:chars:5000000>3"]);
  assert.deepEqual((await go([{ d: "9".repeat(5_000_000) }])).gaps[0].items, ["#0:d:bad-date"]);
});

test("a hostile item with a throwing getter AFTER other reds keeps only #<i>:<path>:unreadable for that field", async () => {
  const f = { a: { kind: "text", maxChars: 1 }, b: { kind: "text" } };
  const item = { a: "xyz", get b() { throw new Error("x"); } };
  assert.deepEqual(await reds(f, [item]), ["#0:a:too-long:chars:3>1", "#0:b:unreadable"]);
});

// ---- linearity --------------------------------------------------------------------------------------------------------------------------

test("cost is linear in the output: 4x the items costs under 10x (best of 3)", async () => {
  const c = mk(mkCheck({
    t: { kind: "text", maxChars: 10, maxWords: 3 }, n: { kind: "number", fromText: true, min: 0 }, s: { kind: "oneOf", values: ["a", "b"] },
    m: { kind: "money", currency: "$", unit: "USD" }, d: { kind: "date", lang: "en" }, h: { kind: "time" }, u: { kind: "url" }, o: { kind: "object", fields: { x: { kind: "text" } } },
  }));
  const mkItems = (n) => Array.from({ length: n }, (_, i) => ({ t: "word ".repeat(i % 7), n: `${i}`, s: "a", m: `$${i}`, d: "Nov 18, 2026", h: "2:30 PM", u: "https://example.com/x", o: { x: "y", z: i }, extra: 1 }));
  const best = async (items) => {
    let b = Infinity;
    for (let i = 0; i < 3; i++) {
      const t = process.hrtime.bigint();
      await checkStep(c, "a", { items });
      b = Math.min(b, Number(process.hrtime.bigint() - t));
    }
    return b;
  };
  await best(mkItems(200));
  const small = await best(mkItems(2_000));
  const large = await best(mkItems(8_000));
  assert.ok(large < Math.max(small, 2_000_000) * 10, `${small} ns -> ${large} ns is not linear`);
  // one huge string and one wide item are linear too
  const wide = await best([Object.fromEntries(Array.from({ length: 40_000 }, (_, i) => [`k${i}`, 1]))]);
  assert.ok(wide < 2_000_000_000);
});

// ---- kind "list" (ruling #83 amendment, 2026-11-18) -----------------------------------------------------------------------------------------

const LIST = (of, extra = {}) => ({ m: { kind: "list", of, ...extra } });
const listReds = (of, extra, entries, item = {}) => reds(LIST(of, extra), [{ ...item, m: entries }]);

test("list: green, and each list red is spelled #<i>:<path>[<j>]:<reason> (0-based)", async () => {
  const f = { name: { kind: "text", required: true }, ...LIST({ kind: "text", maxChars: 40 }, { minEntries: 1, maxEntries: 30, unique: true }) };
  const long = "x".repeat(52);
  assert.deepEqual(await reds(f, [{ name: "n", m: ["a", "b"] }]), []);
  assert.deepEqual(await reds(f, [{ name: "n", m: "abc" }]), ["#0:m:not-a-list"]);
  assert.deepEqual(await reds(f, [{ name: "n", m: [] }]), ["#0:m:count-under:0<1"]);
  assert.deepEqual(await reds(f, [{ name: "n", m: Array.from({ length: 31 }, (_, i) => `e${i}`) }]), ["#0:m:count-over:31>30"]);
  assert.deepEqual(await reds(f, [{ name: "n", m: ["a", "b", long] }]), ["#0:m[2]:too-long:chars:52>40"]);
  assert.deepEqual(await reds(f, [{ name: "n", m: ["a", "b", "a"] }]), ["#0:m[2]:duplicate"]);
  assert.deepEqual(await reds(f, [{ name: "n", m: ["a", 5, null] }]), ["#0:m[1]:wrong-type", "#0:m[2]:wrong-type"]);
  assert.deepEqual(await reds(f, [{ name: "n", m: null }]), ["#0:m:not-a-list"]);
  assert.deepEqual(await reds(f, [{ name: "n" }, { name: "n", m: ["a"] }, { m: ["a"] }]), ["#2:name:missing"]);
});

test("list: required means present; an optional absent list is fine, a required absent one is #<i>:<path>:missing", async () => {
  assert.deepEqual(await reds(LIST({ kind: "url" }), [{}]), []);
  assert.deepEqual(await reds(LIST({ kind: "url" }, {}), [{ m: undefined }]), []);
  assert.deepEqual(await reds({ m: { kind: "list", required: true, of: { kind: "url" } } }, [{}]), ["#0:m:missing"]);
});

test("list: minEntries / maxEntries at, under and over", async () => {
  const e = (n) => Array.from({ length: n }, (_, i) => `v${i}`);
  const f = LIST({ kind: "text" }, { minEntries: 2, maxEntries: 4 });
  const r = (n) => reds(f, [{ m: e(n) }]);
  assert.deepEqual(await r(1), ["#0:m:count-under:1<2"]);
  assert.deepEqual(await r(2), []);
  assert.deepEqual(await r(4), []);
  assert.deepEqual(await r(5), ["#0:m:count-over:5>4"]);
  assert.deepEqual(await reds(LIST({ kind: "text" }, { minEntries: 0 }), [{ m: [] }]), []);
  // minEntries == maxEntries is a legal exact count
  assert.deepEqual(await reds(LIST({ kind: "text" }, { minEntries: 2, maxEntries: 2 }), [{ m: e(3) }]), ["#0:m:count-over:3>2"]);
});

test("list: the hard cap is 10,000 entries; above it is too-many without reading an entry", async () => {
  const f = LIST({ kind: "text", maxChars: 1 }, { unique: true });
  const atCap = Array.from({ length: 10_000 }, (_, i) => String(i % 10));
  // at the cap: entries ARE read (one duplicate-or-long red per entry, only the first 20 kept)
  const at = await run(f, [{ m: atCap }]);
  assert.equal(at.gaps[0].itemsTotal, 9_990); // 10 distinct digits are green, every later one is a duplicate
  const over = new Proxy(new Array(10_001), { get: (t, k) => { if (typeof k === "string" && /^\d+$/.test(k)) throw new Error("read"); return Reflect.get(t, k); } });
  assert.deepEqual(await reds(f, [{ m: over }]), ["#0:m:too-many:10001>10000"]);
  // maxEntries at the cap does not lift it (above the cap it is refused at createRubric, see below)
  assert.deepEqual(await reds(LIST({ kind: "text" }, { maxEntries: 10_000 }), [{ m: new Array(10_001).fill("a") }]), ["#0:m:too-many:10001>10000"]);
});

test("list: per-entry bounds follow the element kind, with the element kind's own spelling", async () => {
  assert.deepEqual(await listReds({ kind: "text", minChars: 2, maxWords: 1 }, {}, ["a", "ab cd", "ok"]), ["#0:m[0]:too-short:chars:1<2", "#0:m[1]:too-long:words:2>1"]);
  assert.deepEqual(await listReds({ kind: "number", min: 1, lt: 10 }, {}, [0, 5, 10, "3", NaN]), ["#0:m[0]:under", "#0:m[2]:over", "#0:m[3]:wrong-type", "#0:m[4]:bad-number"]);
  assert.deepEqual(await listReds({ kind: "number", fromText: true }, {}, ["12", "x"]), ["#0:m[1]:bad-number"]);
  assert.deepEqual(await listReds({ kind: "oneOf", values: ["a", "b"] }, {}, ["a", "c"]), ["#0:m[1]:not-one-of"]);
  assert.deepEqual(await listReds({ kind: "money", currency: "$", max: 50 }, {}, ["$40", "$60", "forty"]), ["#0:m[1]:over", "#0:m[2]:bad-money"]);
  assert.deepEqual(await listReds({ kind: "date", min: "2026-01-01" }, {}, ["2026-02-01", "2025-12-31", "soon"]), ["#0:m[1]:under", "#0:m[2]:bad-date"]);
  assert.deepEqual(await listReds({ kind: "time", gt: "09:00" }, {}, ["09:00", "9:01", "noon"]), ["#0:m[0]:under", "#0:m[2]:bad-time"]);
  assert.deepEqual(await listReds({ kind: "url" }, {}, ["https://a.example/", "ftp://a"]), ["#0:m[1]:bad-url"]);
});

test("list: inside a nested object the path is dotted then [j]", async () => {
  const f = { o: { kind: "object", fields: { tags: { kind: "list", of: { kind: "text", maxChars: 1 } } } } };
  assert.deepEqual(await reds(f, [{ o: { tags: ["a", "bb"] } }]), ["#0:o.tags[1]:too-long:chars:2>1"]);
  assert.deepEqual(await reds(f, [{ o: { tags: 3 } }]), ["#0:o.tags:not-a-list"]);
});

test("list: unique per element kind (an entry equal to an EARLIER one on its read value; the first is never red)", async () => {
  const u = (of, entries) => listReds(of, { unique: true }, entries);
  assert.deepEqual(await u({ kind: "text" }, ["a", "A", "a", " a", "a"]), ["#0:m[2]:duplicate", "#0:m[4]:duplicate"]); // text is exact
  assert.deepEqual(await u({ kind: "number" }, [1, 2, 1, 0, -0]), ["#0:m[2]:duplicate", "#0:m[4]:duplicate"]);
  assert.deepEqual(await u({ kind: "number", fromText: true }, [1, "1", "1.0", 1.5, "1.50"]), ["#0:m[1]:duplicate", "#0:m[2]:duplicate", "#0:m[4]:duplicate"]);
  assert.deepEqual(await u({ kind: "number" }, [1, "1"]), ["#0:m[1]:wrong-type"]); // without fromText "1" is not a number at all
  assert.deepEqual(await u({ kind: "oneOf", values: ["a", "B"] }, ["a", "a", "B"]), ["#0:m[1]:duplicate"]);
  assert.deepEqual(await u({ kind: "oneOf", values: ["a", "B"], ignoreCase: true }, ["a", "A", "b", "B"]), ["#0:m[1]:duplicate", "#0:m[3]:duplicate"]);
  assert.deepEqual(await u({ kind: "money", currency: "$" }, ["$43", "$43.00", "$43.5", "$43.50", "$44"]), ["#0:m[1]:duplicate", "#0:m[3]:duplicate"]);
  assert.deepEqual(await u({ kind: "date", lang: "en" }, ["2026-11-18", "Nov 18, 2026", "Nov 19, 2026"]), ["#0:m[1]:duplicate"]);
  assert.deepEqual(await u({ kind: "time" }, ["14:30", "2:30 PM", "2:31 PM", "02:30 PM"]), ["#0:m[1]:duplicate", "#0:m[3]:duplicate"]);
  assert.deepEqual(await u({ kind: "url" }, ["https://a.example/x", "https://a.example/x ", "https://a.example/y"]), ["#0:m[1]:duplicate"]);
  // without unique the same entries are green
  assert.deepEqual(await listReds({ kind: "text" }, {}, ["a", "a"]), []);
  assert.deepEqual(await listReds({ kind: "text" }, { unique: false }, ["a", "a"]), []);
  // an entry that could not be read is never a duplicate key; the second bad one is only wrong-type
  assert.deepEqual(await u({ kind: "number" }, ["x", "x"]), ["#0:m[0]:wrong-type", "#0:m[1]:wrong-type"]);
});

test("list: money unique keys on currency (or unit) AND amount", async () => {
  const u = (of, entries) => listReds(of, { unique: true }, entries);
  const cur = { kind: "money", currency: ["$", "€"] };
  assert.deepEqual(await u(cur, ["$5", "€5"]), []); // same amount, different currency
  assert.deepEqual(await u(cur, ["$5", "$5.00"]), ["#0:m[1]:duplicate"]);
  assert.deepEqual(await u(cur, ["$5", "$ 5"]), ["#0:m[1]:bad-money"]); // the reader takes no space after a symbol: red already, never a duplicate
  assert.deepEqual(await u(cur, ["$5", "€5", "€5.0", "$6"]), ["#0:m[2]:duplicate"]);
  const unit = { kind: "money", unit: ["USD", "EUR"] };
  assert.deepEqual(await u(unit, ["5 USD", "5 EUR"]), []);
  assert.deepEqual(await u(unit, ["5 USD", "5.00 USD"]), ["#0:m[1]:duplicate"]);
  const both = { kind: "money", currency: "$", unit: "USD" };
  assert.deepEqual(await u(both, ["$5", "5 USD"]), []); // a currency form and a unit form are different forms
  assert.deepEqual(await u(both, ["$5", "$5.0", "5 USD", "5.0 USD"]), ["#0:m[1]:duplicate", "#0:m[3]:duplicate"]);
});

test("createRubric refuses list minEntries/maxEntries above 10,000 and itemShape minItems/maxItems above 100,000, e.path at the option", () => {
  const L = (x) => ({ m: { kind: "list", of: { kind: "url" }, ...x } });
  assert.doesNotThrow(() => mk(mkCheck(L({ minEntries: 10000 }))));
  assert.doesNotThrow(() => mk(mkCheck(L({ maxEntries: 10000 }))));
  assert.equal(refused(mkCheck(L({ minEntries: 10001 }))).path, `${PATH}.fields.m.minEntries`);
  assert.equal(refused(mkCheck(L({ maxEntries: 10001 }))).path, `${PATH}.fields.m.maxEntries`);
  const url = { a: { kind: "url" } };
  assert.doesNotThrow(() => mk(mkCheck(url, { minItems: 100000 })));
  assert.doesNotThrow(() => mk(mkCheck(url, { maxItems: 100000 })));
  assert.equal(refused(mkCheck(url, { minItems: 100001 })).path, `${PATH}.minItems`);
  assert.equal(refused(mkCheck(url, { maxItems: 100001 })).path, `${PATH}.maxItems`);
});

test("list: unique is linear (a Set), 10,000 distinct and 10,000 equal entries are fast", async () => {
  const f = LIST({ kind: "text" }, { unique: true });
  const t = process.hrtime.bigint();
  assert.deepEqual(await reds(f, [{ m: Array.from({ length: 10_000 }, (_, i) => `entry ${i}`) }]), []);
  const r = await run(f, [{ m: new Array(10_000).fill("same") }]);
  assert.equal(r.gaps[0].itemsTotal, 9_999);
  assert.ok(Number(process.hrtime.bigint() - t) < 3_000_000_000);
});

test("list: hostile lists and entries never throw", async () => {
  const f = LIST({ kind: "text", maxChars: 3 }, { unique: true });
  const revoked = Proxy.revocable([], {});
  revoked.revoke();
  assert.deepEqual(await reds(f, [{ m: revoked.proxy }]), ["#0:m:unreadable"]); // Array.isArray throws: unreadable, not a non-list
  assert.deepEqual(await reds(f, [{ m: "abc" }]), ["#0:m:not-a-list"]);
  const lenThrows = new Proxy(["a"], { get: (t, k) => { if (k === "length") throw new Error("x"); return Reflect.get(t, k); } });
  assert.deepEqual(await reds(f, [{ m: lenThrows }]), ["#0:m:unreadable"]);
  const lie = (n) => new Proxy(["a"], { get: (t, k) => (k === "length" ? n : Reflect.get(t, k)) });
  assert.deepEqual(await reds(f, [{ m: lie(-1) }]), ["#0:m:unreadable"]);
  assert.deepEqual(await reds(f, [{ m: lie(1.5) }]), ["#0:m:unreadable"]);
  assert.deepEqual(await reds(f, [{ m: lie(Infinity) }]), ["#0:m:unreadable"]); // not an integer
  assert.deepEqual(await reds(f, [{ m: lie(2 ** 40) }]), ["#0:m:too-many:1099511627776>10000"]);
  assert.deepEqual(await reds(f, [{ m: lie(3) }]), ["#0:m[1]:wrong-type", "#0:m[2]:wrong-type"]); // a lying length reads undefined entries
  const idx = new Proxy(["a", "b", "c"], { get: (t, k) => { if (k === "1") throw new Error("x"); return Reflect.get(t, k); } });
  assert.deepEqual(await reds(f, [{ m: idx }]), ["#0:m[1]:unreadable"]);
  const revokedEl = Proxy.revocable({}, {});
  revokedEl.revoke();
  assert.deepEqual(await reds(f, [{ m: [revokedEl.proxy, "ok"] }]), ["#0:m[0]:wrong-type"]);
  // sparse arrays, cycles, getter on the list field itself
  assert.deepEqual(await reds(f, [{ m: ["a", , "c"] }]), ["#0:m[1]:wrong-type"]); // eslint-disable-line no-sparse-arrays
  const cyc = []; cyc.push(cyc);
  assert.deepEqual(await reds(f, [{ m: cyc }]), ["#0:m[0]:wrong-type"]);
  assert.deepEqual(await reds(f, [{ get m() { throw new Error("x"); } }]), ["#0:m:unreadable"]);
  assert.deepEqual(await reds(f, [{ m: ["a", "b"], extra: 1 }]), ["#0:unknown-field:extra"]);
});

test("list: every list red counts toward the shared 20-item cap and itemsTotal; never a worker value", async () => {
  const f = LIST({ kind: "text", maxChars: 1 });
  const secret = "SECRET-VALUE-XYZ";
  const entries = Array.from({ length: 15 }, () => secret);
  const r = await run(f, [{ m: entries }, { m: entries }, { m: 7 }]);
  const g = r.gaps[0];
  assert.equal(g.items.length, 20);
  assert.equal(g.itemsTotal, 31);
  assert.equal(g.items[15], "#1:m[0]:too-long:chars:16>1");
  assert.ok(!JSON.stringify(r.gaps).includes(secret));
  assert.ok(!renderGaps(r.gaps).includes(secret));
});

test("list: signed field names may not hold [ or ] (e.path at the name), at every level; . and : stay refused", () => {
  for (const n of ["a[0]", "[", "]", "a]b", "a[b"]) {
    assert.equal(refused(mkCheck({ [n]: { kind: "url" } })).path, `${PATH}.fields.${n}`, n);
    assert.equal(refused(mkCheck({ o: { kind: "object", fields: { [n]: { kind: "url" } } } })).path, `${PATH}.fields.o.fields.${n}`, n);
  }
  assert.equal(refused(mkCheck({ "a.b": { kind: "url" } })).path, `${PATH}.fields.a.b`);
  assert.equal(refused(mkCheck({ "a:b": { kind: "url" } })).path, `${PATH}.fields.a:b`);
});

test("list: refusals carry e.path (of, of.kind, options, bounds)", () => {
  const p = (fields) => refused(mkCheck(fields)).path;
  const L = (x) => ({ m: { kind: "list", ...x } });
  assert.equal(p(L({})), `${PATH}.fields.m.of`);
  assert.equal(p(L({ of: "text" })), `${PATH}.fields.m.of`);
  assert.equal(p(L({ of: [] })), `${PATH}.fields.m.of`);
  assert.equal(p(L({ of: {} })), `${PATH}.fields.m.of.kind`);
  assert.equal(p(L({ of: { kind: "object", fields: { a: { kind: "url" } } } })), `${PATH}.fields.m.of.kind`);
  assert.equal(p(L({ of: { kind: "list", of: { kind: "url" } } })), `${PATH}.fields.m.of.kind`);
  assert.equal(p(L({ of: { kind: "bogus" } })), `${PATH}.fields.m.of.kind`);
  assert.equal(p(L({ of: { kind: "url", required: true } })), `${PATH}.fields.m.of.required`);
  assert.equal(p(L({ of: { kind: "url", minChars: 1 } })), `${PATH}.fields.m.of.minChars`);
  assert.equal(p(L({ of: { kind: "text", minChars: 5, maxChars: 2 } })), `${PATH}.fields.m.of.maxChars`);
  assert.equal(p(L({ of: { kind: "oneOf" } })), `${PATH}.fields.m.of.values`);
  assert.equal(p(L({ of: { kind: "money" } })), `${PATH}.fields.m.of.currency`);
  assert.equal(p(L({ of: { kind: "money", currency: "$", min: "x" } })), `${PATH}.fields.m.of.min`);
  assert.equal(p(L({ of: { kind: "number", min: 1, gt: 0 } })), `${PATH}.fields.m.of.gt`);
  assert.equal(p(L({ of: { kind: "date", lang: "en", months: ["x"] } })), `${PATH}.fields.m.of.months`);
  assert.equal(p(L({ of: { kind: "url" }, minEntries: -1 })), `${PATH}.fields.m.minEntries`);
  assert.equal(p(L({ of: { kind: "url" }, minEntries: 1.5 })), `${PATH}.fields.m.minEntries`);
  assert.equal(p(L({ of: { kind: "url" }, maxEntries: 0 })), `${PATH}.fields.m.maxEntries`);
  assert.equal(p(L({ of: { kind: "url" }, minEntries: 3, maxEntries: 2 })), `${PATH}.fields.m.maxEntries`);
  assert.equal(p(L({ of: { kind: "url" }, unique: "yes" })), `${PATH}.fields.m.unique`);
  assert.equal(p(L({ of: { kind: "url" }, fields: {} })), `${PATH}.fields.m.fields`);
  assert.equal(p(L({ of: { kind: "url" }, values: ["a"] })), `${PATH}.fields.m.values`);
  assert.equal(p(L({ of: { kind: "url" }, required: "no" })), `${PATH}.fields.m.required`);
  assert.doesNotThrow(() => mk(mkCheck(L({ of: { kind: "url" }, minEntries: 2, maxEntries: 2, unique: true, required: true }))));
  // an element option validated exactly as the field's: the same accept
  assert.doesNotThrow(() => mk(mkCheck(L({ of: { kind: "money", currency: ["$", "€"], unit: "USD", decimal: ",", min: 1, lt: 9 } }))));
});

test("list: counts as one spec toward the 200 cap, its of as one more; a list inside an object is allowed, object in list is not", () => {
  const plain = (n, p) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`${p}${i}`, { kind: "url" }]));
  const l = { kind: "list", of: { kind: "url" } };
  // 4 holders + 3 objects of 49 plain specs = 151; the fourth object holds N plain specs + one list (1 + its `of` 1)
  const spec = (n) => ({ ...Object.fromEntries([0, 1, 2].map((i) => [`o${i}`, { kind: "object", fields: plain(49, `g${i}_`) }])), o3: { kind: "object", fields: { ...plain(n, "h"), lst: l } } });
  assert.doesNotThrow(() => mk(mkCheck(spec(47)))); // 4 + 147 + 47 + 2 = 200
  const e = refused(mkCheck(spec(48))); // 201: the `of` is the spec that tips it
  assert.equal(e.path, `${PATH}.fields.o3.fields.lst.of`);
  assert.match(e.message, /200 field specs/);
  assert.doesNotThrow(() => mk(mkCheck({ o: { kind: "object", fields: { tags: l } } })));
});

test("list: the rubricSha of an itemShape spec signed before the list kind is unchanged (pinned from the commit before it)", () => {
  const spec = { schema: 1, goal: "g", checkpoints: { a: { gating: true, checks: [{ id: "s", rule: "itemShape", field: "items", minItems: 1, fields: { t: { kind: "text", required: true, minChars: 1 }, u: { kind: "url" }, o: { kind: "object", fields: { n: { kind: "number", min: 0 } } } } }] } } };
  assert.equal(rubricSha(createRubric(spec)), "e87232eeada8e9289ebd5686496ad5ac2894aa066cf1c3b56ed1db778d61ee38");
});

test("vocabulary: reservedNames / nameForbiddenChars / nameMaxLength equal what createRubric refuses", () => {
  const d = rubricVocabulary.rules.itemShape.fields.fields;
  assert.ok(Object.isFrozen(d.reservedNames) && Object.isFrozen(d.nameForbiddenChars));
  assert.deepEqual(d.nameForbiddenChars, [".", ":", "[", "]"]);
  assert.equal(d.nameMaxLength, 128);
  assert.ok(d.reservedNames.length > 0);
  for (const w of d.reservedNames) assert.equal(refused(mkCheck({ [w]: { kind: "url" } })).path, `${PATH}.fields.${w}`, w);
  for (const ch of d.nameForbiddenChars) assert.equal(refused(mkCheck({ [`a${ch}b`]: { kind: "url" } })).path, `${PATH}.fields.a${ch}b`, ch);
  const ok = (n) => mk(mkCheck({ [n]: { kind: "url" } }));
  assert.doesNotThrow(() => ok("a".repeat(d.nameMaxLength)));
  assert.throws(() => ok("a".repeat(d.nameMaxLength + 1)));
  assert.doesNotThrow(() => ok("not-reserved"));
});

// ---- boolean kind (ruling #83 amendment 3) ----------------------------------------------------------------------------------------------

test("boolean: true/false green with and without equals; absent optional green", async () => {
  await green({ b: { kind: "boolean" } }, [{ b: true }, { b: false }, {}]);
  await green({ b: { kind: "boolean", equals: true } }, [{ b: true }, {}]);
  await green({ b: { kind: "boolean", equals: false } }, [{ b: false }]);
  assert.deepEqual(await reds({ b: { kind: "boolean", required: true } }, [{}]), ["#0:b:missing"]);
});

test("boolean: every non-boolean is wrong-type, nothing inferred", async () => {
  for (const v of ["true", "false", "yes", "no", "True", 1, 0, null, {}, [], "", NaN]) {
    assert.deepEqual(await reds({ b: { kind: "boolean" } }, [{ b: v }]), ["#0:b:wrong-type"], String(v));
    assert.deepEqual(await reds({ b: { kind: "boolean", equals: true } }, [{ b: v }]), ["#0:b:wrong-type"], `equals ${String(v)}`);
  }
});

test("boolean: equals mismatch is wrong-value, both ways", async () => {
  assert.deepEqual(await reds({ b: { kind: "boolean", equals: true } }, [{ b: false }]), ["#0:b:wrong-value"]);
  assert.deepEqual(await reds({ b: { kind: "boolean", equals: false } }, [{ b: true }]), ["#0:b:wrong-value"]);
});

test("boolean: a list of booleans, per-entry reds and unique on the value", async () => {
  const f = (of, extra = {}) => ({ l: { kind: "list", of, ...extra } });
  await green(f({ kind: "boolean" }), [{ l: [true, false, true] }]);
  assert.deepEqual(await reds(f({ kind: "boolean", equals: true }), [{ l: [true, false, "true", true] }]), ["#0:l[1]:wrong-value", "#0:l[2]:wrong-type"]);
  assert.deepEqual(await reds(f({ kind: "boolean" }, { unique: true }), [{ l: [true, true, false, false] }]), ["#0:l[1]:duplicate", "#0:l[3]:duplicate"]);
  await green(f({ kind: "boolean" }, { unique: true }), [{ l: [true, false] }]);
});

test("boolean: hostile reads are unreadable", async () => {
  assert.deepEqual(await reds({ b: { kind: "boolean" } }, [{ get b() { throw new Error("x"); } }]), ["#0:b:unreadable"]);
  const rv = Proxy.revocable([], {}); rv.revoke();
  assert.deepEqual(await reds({ l: { kind: "list", of: { kind: "boolean" } } }, [{ l: rv.proxy }]), ["#0:l:unreadable"]);
});

test("boolean: createRubric refusals carry their path", async () => {
  for (const [spec, path] of [
    [{ kind: "boolean", equals: "true" }, `${PATH}.fields.b.equals`],
    [{ kind: "boolean", equals: 1 }, `${PATH}.fields.b.equals`],
    [{ kind: "boolean", min: 1 }, `${PATH}.fields.b.min`],
    [{ kind: "boolean", maxChars: 1 }, `${PATH}.fields.b.maxChars`],
  ]) assert.equal(refused(mkCheck({ b: spec })).path, path);
  assert.equal(refused(mkCheck({ l: { kind: "list", of: { kind: "boolean", equals: "yes" } } })).path, `${PATH}.fields.l.of.equals`);
  assert.equal(refused(mkCheck({ "wrong-value": { kind: "boolean" } })).path, `${PATH}.fields.wrong-value`);
  assert.ok(rubricVocabulary.rules.itemShape.fields.fields.reservedNames.includes("wrong-value"));
  assert.match(rubricVocabulary.rules.itemShape.description, /boolean/);
});

// ---- RULED #91: one check walks at most 1,000,000 list entries in total ------------------------------------------------------------------
const shared = (n) => Array.from({ length: n }, (_, i) => `v${i % 7}`);
const countingReads = (arr, box) => new Proxy(arr, { get: (t, k) => { if (typeof k === "string" && /^\d+$/.test(k)) box.n++; return Reflect.get(t, k); } });

test("total entries: exactly 1,000,000 is read, 1,000,001 is whole-field too-many-entries", async () => {
  const f = LIST({ kind: "text" });
  const list = shared(10_000);
  const atCap = Array.from({ length: 100 }, () => ({ m: list }));
  assert.equal((await run(f, atCap)).gaps.length, 0);
  const over = [...atCap, { m: ["x"] }];
  const r = await run(f, over);
  assert.deepEqual(r.gaps[0], { ...r.gaps[0], kind: "too-many-entries", measured: 1_000_001, limit: 1_000_000 });
  assert.equal(r.gaps.length, 1);
});

test("total entries: a shared array counts once per place it appears", async () => {
  const f = LIST({ kind: "text" });
  const one = shared(1_001);
  const r = await run(f, Array.from({ length: 1_000 }, () => ({ m: one }))); // 1,001,000 by multiplicity, 1,001 distinct
  assert.equal(r.gaps[0].kind, "too-many-entries");
  assert.equal(r.gaps[0].measured, 1_001_000);
});

test("total entries: a list inside a nested object counts, and two list fields add up", async () => {
  const f = { o: { kind: "object", fields: { l: { kind: "list", of: { kind: "text" } } } }, m: { kind: "list", of: { kind: "text" } } };
  const list = shared(10_000);
  const items = Array.from({ length: 50 }, () => ({ o: { l: list }, m: list })); // 1,000,000: green
  assert.equal((await run(f, items)).gaps.length, 0);
  items.push({ o: { l: ["x"] } });
  const r = await run(f, items);
  assert.deepEqual([r.gaps[0].kind, r.gaps[0].measured], ["too-many-entries", 1_000_001]);
});

test("total entries: the walk stops at the first list past the cap, so at most the cap is read", async () => {
  const box = { n: 0 };
  const list = countingReads(shared(10_000), box);
  const f = LIST({ kind: "text" }, { unique: true });
  const r = await run(f, Array.from({ length: 100_000 }, () => ({ m: list })));
  assert.equal(r.gaps[0].kind, "too-many-entries");
  assert.equal(r.gaps[0].measured, 1_010_000); // 101 items x 10,000: the walk stopped at the first list past the cap
  assert.equal(box.n, 1_000_000); // 100 lists walked in full; the 101st was counted and never read
});

test("total entries: the walk stops at the first list past the cap even when one item holds many list fields", async () => {
  const box = { n: 0 };
  const list = countingReads(shared(10_000), box);
  const L = { kind: "list", of: { kind: "text" } };
  const keys = Array.from({ length: 10 }, (_, k) => `l${k}`);
  const f = Object.fromEntries(keys.map((k) => [k, L]));
  const item = () => Object.fromEntries(keys.map((k) => [k, list]));
  const r = await run(f, Array.from({ length: 12 }, item)); // 10 items = 1,000,000 exactly; the 11th item's FIRST list crosses
  assert.equal(r.gaps[0].kind, "too-many-entries");
  assert.equal(r.gaps[0].measured, 1_010_000); // not 1,100,000: the other nine lists of the crossing item add nothing
  assert.equal(box.n, 1_000_000);
});

test("total entries: nested object lists after the crossing list add nothing either", async () => {
  const box = { n: 0 };
  const list = countingReads(shared(10_000), box);
  const L = { kind: "list", of: { kind: "text" } };
  const f = { o: { kind: "object", fields: { a: L, b: L, c: L } }, m: L, n: L };
  const item = () => ({ o: { a: list, b: list, c: list }, m: list, n: list }); // 50,000 per item: 20 items = the cap
  const r = await run(f, Array.from({ length: 22 }, item));
  assert.equal(r.gaps[0].kind, "too-many-entries");
  assert.equal(r.gaps[0].measured, 1_010_000); // item 21's first list (o.a) crosses; o.b, o.c, m, n are never counted
  assert.equal(box.n, 1_000_000);
});

test("total entries: a lying length counts at most 10,001 and a throwing getter adds nothing and is reported as before", async () => {
  const f = LIST({ kind: "text" });
  const lie = new Proxy([], { get: (t, k) => (k === "length" ? 2 ** 40 : Reflect.get(t, k)) });
  const r = await run(f, Array.from({ length: 101 }, () => ({ m: lie })));
  assert.deepEqual([r.gaps[0].kind, r.gaps[0].measured], ["too-many-entries", 1_000_100]); // 100 x 10,001, stopped as soon as the total passed the cap
  const boom = { get m() { throw new Error("no"); } };
  const rv = Proxy.revocable([], {}); rv.revoke();
  assert.deepEqual(await reds(f, [boom, { m: rv.proxy }, { m: ["a"] }]), ["#0:m:unreadable", "#1:m:unreadable"]);
});

test("total entries: a small answer is unchanged, and the cap is signed nowhere (no rubricSha change)", async () => {
  assert.deepEqual(await reds(LIST({ kind: "text", maxChars: 1 }), [{ m: ["a", "bb"] }]), ["#0:m[1]:too-long:chars:2>1"]);
  assert.equal(JSON.stringify(rubricVocabulary).includes("too-many-entries"), false);
});

test("total entries: a getter that is empty on its first read and huge after cannot make the walk exceed the cap", async () => {
  // the walk reads each field once, so this answer is empty to it; a separate count that read the field first would see [] and let a second read walk 2e7 entries
  const f = LIST({ kind: "text" }, { unique: true });
  const box = { n: 0 };
  const big = countingReads(shared(10_000), box);
  const items = Array.from({ length: 2_000 }, () => {
    let reads = 0;
    return { get m() { return reads++ === 0 ? [] : big; } };
  });
  const r = await run(f, items);
  assert.ok(box.n <= 1_000_000, `entries read: ${box.n}`);
  // and a getter that always answers big is stopped at the cap
  const always = Array.from({ length: 2_000 }, () => ({ get m() { return big; } }));
  const r2 = await run(f, always);
  assert.deepEqual([r2.gaps.length, r2.gaps[0].kind, r2.gaps[0].measured], [1, "too-many-entries", 1_010_000]);
  assert.equal(box.n, 1_000_000); // the first run read none; this one walked 100 lists in full
  assert.equal(r.gaps.length, 0);
});
