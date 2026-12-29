import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRubric, checkStep, renderGaps, rubricVocabulary, rubricSha } from "../src/index.js";

// ---------------------------------------------------------------------------
// checkStep — shape rules over the output (docs/product/rubric-prd.md §4.1)
// ---------------------------------------------------------------------------

const run = (checks, output, opts) =>
  checkStep(createRubric({ schema: 1, goal: "g", checkpoints: { cp: { gating: true, checks } } }), "cp", output, opts);
const one = (rule, extra, output) => run([{ id: "k", rule, field: "text", ...extra }], output);
const words = (n) => Array.from({ length: n }, (_, i) => `w${i}`).join(" ");
const gap = (r) => r.gaps[0];

test("maxWords: AT / UNDER / OVER the limit (600 / 599 / 601); gap carries measured, limit, direction, key", async () => {
  for (const [n, verdict] of [[599, "green"], [600, "green"], [601, "red"], [633, "red"]]) {
    const r = await one("maxWords", { value: 600 }, words(n));
    assert.equal(r.verdict, verdict, `${n} words`);
  }
  const r = await one("maxWords", { value: 600 }, words(633));
  assert.deepEqual(gap(r), {
    key: "cp:k", checkpoint: "cp", check: "maxWords", id: "k", field: "text",
    kind: "over", measured: 633, limit: 600, direction: "at-most",
  });
  assert.equal(r.fault, null);
});

test("minWords: AT / UNDER / OVER (600 / 599 / 601); direction at-least", async () => {
  for (const [n, verdict] of [[599, "red"], [600, "green"], [601, "green"]]) {
    assert.equal((await one("minWords", { value: 600 }, words(n))).verdict, verdict, `${n} words`);
  }
  const g = gap(await one("minWords", { value: 600 }, words(599)));
  assert.equal(g.kind, "under");
  assert.equal(g.direction, "at-least");
  assert.equal(g.measured, 599);
});

test("words: forgiving strips a leading '#' run per line ('## Summary' = 1); strict maxWords counts markers ('## Summary' = 2)", async () => {
  const text = "## Summary\n### Skills and more";
  // forgiving: Summary(1) + Skills and more(3) = 4;  strict: ##,Summary,###,Skills,and,more = 6
  assert.equal((await one("maxWords", { value: 4 }, text)).verdict, "green");
  assert.equal((await one("maxWords", { value: 3 }, text)).verdict, "red");
  assert.equal((await one("maxWords", { value: 5, strict: true }, text)).verdict, "red");
  assert.equal(gap(await one("maxWords", { value: 5, strict: true }, text)).measured, 6);
  assert.equal((await one("maxWords", { value: 6, strict: true }, text)).verdict, "green");
  assert.equal(gap(await one("maxWords", { value: 1 }, "## Summary two")).measured, 2);
  assert.equal(gap(await one("maxWords", { value: 1, strict: true }, "## Summary two")).measured, 3);
  assert.equal((await one("maxWords", { value: 1 }, "## Summary")).verdict, "green", "'## Summary' counts 1 forgiving");
  assert.equal((await one("minWords", { value: 2, strict: true }, "## Summary")).verdict, "red", "strict minWords does NOT count markers: still 1");
});

test("words: '#' run strip is per line and only leading; blank lines and CRLF count 0; '#' alone is 0 forgiving", async () => {
  assert.equal(gap(await one("maxWords", { value: 1 }, "a #tag b\r\n\r\n#\r\n# x y")).measured, 5); // a,#tag,b + x,y
  assert.equal(gap(await one("maxWords", { value: 1 }, "a\n#\nb c")).measured, 3);
  assert.equal(gap(await one("maxWords", { value: 1, strict: true }, "a\n#\nb c")).measured, 4);
});

test("minWords strict counts exactly like forgiving (markers are NOT counted), so strict can never make minWords easier", async () => {
  assert.equal((await one("minWords", { value: 2 }, "## Summary")).verdict, "red");
  assert.equal((await one("minWords", { value: 2, strict: true }, "## Summary")).verdict, "red");
  assert.equal(gap(await one("minWords", { value: 2, strict: true }, "## Summary")).measured, 1);
  assert.equal((await one("minWords", { value: 1, strict: true }, "## Summary")).verdict, "green");
});

test("maxLines: counts NON-EMPTY lines; AT / UNDER / OVER", async () => {
  const t = "a\n\n  \nb\nc\n";
  assert.equal((await one("maxLines", { value: 3 }, t)).verdict, "green");
  assert.equal((await one("maxLines", { value: 2 }, t)).verdict, "red");
  assert.equal((await one("maxLines", { value: 4 }, t)).verdict, "green");
  const g = gap(await one("maxLines", { value: 2 }, t));
  assert.deepEqual([g.measured, g.limit, g.direction], [3, 2, "at-most"]);
});

test("nonEmpty: string / array / object with >=1 own key green; empty or wrong type red", async () => {
  const ne = (v) => run([{ id: "k", rule: "nonEmpty", field: "f" }], { x: 1, f: v });
  for (const v of ["a", [0], { a: 1 }]) assert.equal((await ne(v)).verdict, "green", JSON.stringify(v));
  for (const [v, kind] of [["", "empty"], ["  \n", "empty"], [[], "empty"], [{}, "empty"], [5, "wrong-type"], [null, "wrong-type"], [true, "wrong-type"]]) {
    const r = await ne(v);
    assert.equal(r.verdict, "red", JSON.stringify(v));
    assert.equal(gap(r).kind, kind);
  }
  const miss = await run([{ id: "k", rule: "nonEmpty", field: "f" }], { x: 1 });
  assert.equal(gap(miss).kind, "missing");
});

// --- headings ----------------------------------------------------------------

test("sections (forgiving): '## Summary', '# summary', 'Summary:' and a bare 'Summary' line all match; names compared trimmed+lowercased", async () => {
  for (const text of ["## Summary\nx", "# summary\nx", "Summary:\nx", "x\nSummary\nx", "###   SUMMARY\nx", "Summary:  \nx"]) {
    assert.equal((await one("sections", { names: ["Summary"] }, text)).verdict, "green", JSON.stringify(text));
  }
  assert.equal((await one("sections", { names: ["  SUMMARY "] }, "## summary")).verdict, "green");
});

test("sections (forgiving): heading text is case-insensitive in BOTH directions", async () => {
  assert.equal((await one("sections", { names: ["Summary"] }, "## SUMMARY")).verdict, "green");
  assert.equal((await one("sections", { names: ["SKILLS"] }, "## skills")).verdict, "green");
});

test("sections: absent = red 'missing' with the missing names; a heading must equal the name (no substring); empty heading line never matches", async () => {
  const r = await one("sections", { names: ["Summary", "Skills"] }, "## Summary\ntext about skills here");
  assert.equal(r.verdict, "red");
  assert.deepEqual([gap(r).kind, gap(r).items, gap(r).measured, gap(r).limit], ["missing", ["Skills"], 1, 2]);
  assert.equal((await one("sections", { names: ["Sum"] }, "## Summary")).verdict, "red");
  assert.equal((await one("sections", { names: ["#"] }, "#\n## \n:\n## :")).verdict, "red");
});

test("sectionOrder: in order green; absent = 'missing'; present only earlier = 'out-of-order'", async () => {
  const names = ["Summary", "Skills", "Education"];
  assert.equal((await one("sectionOrder", { names }, "## Summary\n## Skills\n## Education")).verdict, "green");
  const miss = gap(await one("sectionOrder", { names }, "## Summary\n## Education"));
  assert.deepEqual([miss.kind, miss.items], ["missing", ["missing:Skills"]]);
  const ooo = gap(await one("sectionOrder", { names }, "## Skills\n## Summary\n## Education"));
  assert.deepEqual([ooo.kind, ooo.items], ["out-of-order", ["out-of-order:Skills"]]);
});

test("sectionOrder after a MISSING name keeps checking later names; the search position does NOT move past the missing one", async () => {
  const names = ["A", "B", "C"];
  // A at 0, B missing, C at 1: C is after the position (1) -> only B is reported
  const g1 = gap(await one("sectionOrder", { names }, "A\nC"));
  assert.deepEqual([g1.kind, g1.items], ["missing", ["missing:B"]]);
  // C before A, B missing: A matches at 1 (position 2), B missing (position stays 2), C only at 0 -> out of order
  const g2 = gap(await one("sectionOrder", { names }, "C\nA"));
  assert.deepEqual([g2.kind, g2.items], ["missing,out-of-order", ["missing:B", "out-of-order:C"]]);
  // first name missing: later names are still searched from position 0
  assert.equal((await one("sectionOrder", { names: ["X", "A", "C"] }, "A\nC")).gaps[0].items.join(), "missing:X");
  // repeated heading: the second use of a name needs a later occurrence
  assert.equal((await one("sectionOrder", { names: ["A", "A"] }, "A")).gaps[0].items.join(), "out-of-order:A");
  assert.equal((await one("sectionOrder", { names: ["A", "A"] }, "A\nx\nA")).verdict, "green");
});

test("sections AND sectionOrder on the same names: both fire, union of reds as two gaps in signed order", async () => {
  const r = await run(
    [{ id: "s", rule: "sections", field: "text", names: ["A", "B"] }, { id: "o", rule: "sectionOrder", field: "text", names: ["A", "B"] }],
    "A",
  );
  assert.deepEqual(r.gaps.map((g) => g.key), ["cp:s", "cp:o"]);
});

test("strict headings: ATX only, exact case, the REST of the line is the text (no closing-# strip); setext / bare line / HTML / bold are not headings", async () => {
  const s = (text, names = ["Summary"]) => one("sections", { names, strict: true }, text);
  assert.equal((await s("## Summary")).verdict, "green");
  assert.equal(gap(await s("# Summary ##")).kind, "missing", "closing '#' run is NOT stripped: the heading is 'Summary ##'");
  assert.equal((await s("# Summary ##", ["Summary ##"])).verdict, "green");
  assert.equal((await s("## C#", ["C#"])).verdict, "green", "'C#' is the heading text");
  assert.equal(gap(await s("# Summary  ")).kind, "missing", "trailing spaces are part of the text under strict");
  assert.equal((await s("#    Summary")).verdict, "green", "one or more spaces after the hashes");
  assert.equal((await s("###### Summary")).verdict, "green");
  assert.equal(gap(await s("## summary")).kind, "missing", "case differs = red");
  assert.equal(gap(await s("Summary\n=======")).kind, "no-headings", "setext is not a heading");
  assert.equal(gap(await s("Summary")).kind, "no-headings", "a bare line is not a heading");
  assert.equal(gap(await s("Summary:\n")).kind, "no-headings");
  assert.equal(gap(await s("<h2>Summary</h2>")).kind, "no-headings");
  assert.equal(gap(await s("**Summary**")).kind, "no-headings");
  assert.equal(gap(await s("#Summary")).kind, "no-headings", "no space after '#'");
  assert.equal(gap(await s("####### Summary")).kind, "no-headings", "7 hashes");
  assert.equal(gap(await s("## Other\nSummary")).kind, "missing", "an ATX heading exists, the name is not one");
  assert.equal(gap(await s("## Summary:")).kind, "missing", "strict keeps the trailing ':'");
});

test("strict is NEVER looser than forgiving: over many generated inputs, forgiving red => strict red, for every strict-capable rule", async () => {
  let seed = 987654;
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  const pick = (a) => a[rnd(a.length)];
  const names = ["Summary", "summary", "Skills", "C#", "C", "Summary:", "x", "Σ", "Owner", " Summary", "Summary "];
  const atoms = ["#", "##", "###", " ", "  ", "Summary", "summary", "Skills", "C#", "C", ":", "x", "\n", "\n", "\r\n", "Σ", "ΑΣ", "σ", "owner", "Owner", "İ", "\t", "="];
  const noise = () => Array.from({ length: rnd(14) }, () => pick(atoms)).join(pick(["", " ", ""]));
  // heading-shaped lines so the generator reaches strict-green cases (names with ':', '#', case, padding)
  const headingLine = () => "#".repeat(rnd(8)) + " ".repeat(rnd(3)) + pick(names) + pick(["", ":", " ", " ##", "#", "  "]);
  const gen = () => Array.from({ length: 1 + rnd(3) }, () => (rnd(2) ? headingLine() : noise())).join(pick(["\n", "\r\n"]));
  const counts = { checked: 0, bothRed: 0, forgivingGreenStrictRed: 0 };
  const check = async (rule, extra, text) => {
    // a section name ending in ":" is refused at createRubric (it could never match); pinned in rubric-create.test.js
    if ((rule === "sections" || rule === "sectionOrder") && extra.names.some((n) => n.trim().endsWith(":"))) return;
    const f = (await one(rule, extra, { text })).verdict;
    const st = (await one(rule, { ...extra, strict: true }, { text })).verdict;
    counts.checked++;
    if (f === "red") { assert.equal(st, "red", `${rule} ${JSON.stringify(extra)} on ${JSON.stringify(text)}: forgiving red but strict ${st}`); counts.bothRed++; }
    if (f === "green" && st === "red") counts.forgivingGreenStrictRed++;
  };
  for (let i = 0; i < 1500; i++) {
    const text = gen();
    const nm = rnd(3) ? [pick(names)] : [pick(names), pick(names)];
    await check("maxWords", { value: 1 + rnd(8) }, text);
    await check("minWords", { value: 1 + rnd(8) }, text);
    await check("sections", { names: nm }, text);
    await check("sectionOrder", { names: nm }, text);
    await check("mustCarry", { phrases: [pick(names)] }, text);
    await check("blockLines", { size: 1 + rnd(2), phrases: [pick(names)] }, text);
  }
  // exhaustive heading grid: every name x hash run x spacing x suffix, name asked for == name on the line
  for (const n of names) for (let h = 0; h < 8; h++) for (let sp = 0; sp < 3; sp++) for (const suf of ["", ":", " ", " ##", "#", "  "]) {
    const line = "#".repeat(h) + " ".repeat(sp) + n + suf;
    for (const rule of ["sections", "sectionOrder"]) await check(rule, { names: [n] }, line);
  }
  assert.ok(counts.bothRed > 1500, `forgiving-red cases exercised (${counts.bothRed})`);
  assert.ok(counts.forgivingGreenStrictRed > 100, `strict really is tighter somewhere (${counts.forgivingGreenStrictRed}): the test can see a difference`);
});

test("strict heading parse equals the reference ^#{1,6} +([^ ][^]*)$ (the rest of the line, exactly) on a differential corpus (hand-coded, linear)", async () => {
  const alphabet = ["#", " ", "a", "b", ":", "\t", "\r", "\u2028", "é"];
  let seed = 12345;
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  const cases = ["", "#", "# ", "#  ", "## a", "## a ##", "## a#", "## ###", "####### a", "#a", " # a", "## a  ", "##  a b  #  #", "# C#"];
  for (let i = 0; i < 4000; i++) {
    const body = Array.from({ length: rnd(11) }, () => alphabet[rnd(alphabet.length)]).join("");
    cases.push(i % 2 ? body : "#".repeat(1 + rnd(7)) + " ".repeat(rnd(3)) + body); // half start like a heading
  }
  let matched = 0;
  let exact = 0;
  for (const line of cases) {
    const m = /^#{1,6} +([^ ][^]*)$/.exec(line);
    const r = await run([{ id: "k", rule: "sections", field: "text", names: ["q"], strict: true }], { text: line });
    if (!m) { assert.equal(gap(r).kind, "no-headings", `no heading in ${JSON.stringify(line)}`); continue; }
    matched++;
    assert.equal(gap(r).kind, "missing", `heading exists in ${JSON.stringify(line)}`);
    if (m[1].trim() === "" || m[1].trim().endsWith(":")) continue; // a blank name, or one ending in ":", is refused at createRubric
    // the capture is the heading text EXACTLY: it matches itself under strict iff the forgiving form also does
    const hit = await run([{ id: "k", rule: "sections", field: "text", names: [m[1]], strict: true }], { text: line });
    const fgv = await run([{ id: "k", rule: "sections", field: "text", names: [m[1]] }], { text: line });
    if (hit.verdict === "green") assert.equal(fgv.verdict, "green");
    if (fgv.verdict === "green") { exact++; assert.equal(hit.verdict, "green", `capture ${JSON.stringify(m[1])} of ${JSON.stringify(line)}`); }
    const near = await run([{ id: "k", rule: "sections", field: "text", names: [m[1] + "x"], strict: true }], { text: line });
    assert.equal(near.verdict, "red");
  }
  assert.ok(matched > 200 && exact > 100, `corpus exercised ${matched} matching headings, ${exact} with a forgiving-equal capture`);
});

test("strict heading parse is linear: a 200k-char space/hash run does not stall", async () => {
  const t0 = Date.now();
  await one("sections", { names: ["a"], strict: true }, "# a" + " ".repeat(200000) + "x");
  await one("sections", { names: ["a"], strict: true }, "# " + "#".repeat(200000) + " x");
  assert.ok(Date.now() - t0 < 1500, `took ${Date.now() - t0}ms`);
});

// --- mustCarry / blockLines ---------------------------------------------------

test("mustCarry: case differs = green by default, red under strict; missing phrase named in the gap", async () => {
  assert.equal((await one("mustCarry", { phrases: ["Hello World"] }, "say hello world now")).verdict, "green");
  const strict = await one("mustCarry", { phrases: ["Hello World"], strict: true }, "say hello world now");
  assert.equal(strict.verdict, "red");
  assert.deepEqual([gap(strict).kind, gap(strict).items], ["missing", ["Hello World"]]);
  assert.equal((await one("mustCarry", { phrases: ["Hello World"], strict: true }, "say Hello World now")).verdict, "green");
  assert.equal((await one("mustCarry", { phrases: ["xyz"] }, "abc")).verdict, "red");
});

test("mustCarry phrases: ALL must be present; the gap names only the missing ones; `text` is just the explanation and never decides", async () => {
  const r = await one("mustCarry", { phrases: ["alpha", "BETA", "gamma"], text: "must mention three things" }, "alpha and gamma");
  assert.deepEqual([r.verdict, gap(r).kind, gap(r).items], ["red", "missing", ["BETA"]]);
  assert.equal((await one("mustCarry", { phrases: ["alpha", "BETA"], text: "irrelevant words zzz" }, "Alpha beta")).verdict, "green");
  // an explanation that is not in the output changes nothing, and the explanation is not the phrase
  assert.equal((await one("mustCarry", { phrases: ["alpha"], text: "NOT-IN-OUTPUT" }, "alpha")).verdict, "green");
  assert.equal((await one("mustCarry", { phrases: ["alpha"], text: "alpha" }, "nothing")).verdict, "red");
});

test("blockLines: groups of N non-empty lines; phrase must be in EACH block", async () => {
  const bl = (extra, text) => one("blockLines", { size: 2, phrases: ["Owner"], ...extra }, { text });
  assert.equal((await bl({}, "task 1\nOwner: a\ntask 2\nOwner: b")).verdict, "green");
  // phrase in the joined block, not necessarily on the first line
  assert.equal((await bl({}, "Owner a\nx\nOwner b\ny")).verdict, "green");
  const missing = gap(await bl({}, "task 1\nOwner: a\ntask 2\nnothing"));
  assert.deepEqual([missing.kind, missing.items], ["block-missing", ["block 2:Owner"]]);
  const notMult = gap(await bl({}, "Owner a\nx\nOwner b"));
  assert.deepEqual([notMult.kind, notMult.measured, notMult.limit], ["not-multiple", 3, 2]);
  const both = gap(await bl({}, "Owner a\nx\ny"));
  assert.equal(both.kind, "not-multiple,block-missing");
  assert.deepEqual(both.items, ["block 2:Owner"]);
  // blank lines are ignored when grouping
  assert.equal((await bl({}, "\n\nOwner a\n  \nx\n\n")).verdict, "green");
});

test("blockLines: zero non-empty lines = red 'zero-lines'", async () => {
  const r = await one("blockLines", { size: 2, phrases: ["x"] }, { text: " \n\n \t\n" });
  assert.equal(r.verdict, "red");
  assert.deepEqual([gap(r).kind, gap(r).measured, gap(r).limit], ["zero-lines", 0, 2]);
});

test("blockLines: case follows strict; several phrases must ALL be in each block", async () => {
  const text = "owner a\nDUE b";
  assert.equal((await one("blockLines", { size: 2, phrases: ["Owner", "due"] }, { text })).verdict, "green");
  const s = await one("blockLines", { size: 2, phrases: ["Owner", "due"], strict: true }, { text });
  assert.equal(s.verdict, "red");
  assert.deepEqual(gap(s).items, ["block 1:Owner", "block 1:due"]);
});

test("blockLines: size 1 and a size larger than the line count", async () => {
  assert.equal((await one("blockLines", { size: 1, phrases: ["a"] }, { text: "a\nab" })).verdict, "green");
  assert.equal(gap(await one("blockLines", { size: 5, phrases: ["a"] }, { text: "a\na" })).kind, "not-multiple");
});

// --- the output's shape ---------------------------------------------------------

test("a string output is the single field 'text'; any other field name is missing (red, loud) rather than silently bound", async () => {
  const r = await run([{ id: "k", rule: "maxWords", field: "body", value: 5 }], "a b c");
  assert.equal(gap(r).kind, "missing");
  assert.equal(gap(r).direction, "at-most");
  assert.equal(gap(r).limit, 5);
});

test("a text rule on a non-string field is red 'wrong-type' naming the type", async () => {
  const r = await run([{ id: "k", rule: "mustCarry", field: "f", phrases: ["x"] }], { f: 12 });
  assert.deepEqual([gap(r).kind, gap(r).measured], ["wrong-type", "type:number"]);
});

test("gaps are minted in signed check order, each with a stable key, across repeated runs", async () => {
  const checks = [
    { id: "z-last-alpha", rule: "maxWords", field: "text", value: 1 },
    { id: "a-first-alpha", rule: "mustCarry", field: "text", phrases: ["nope"] },
  ];
  const a = await run(checks, "two words here");
  const b = await run(checks, "other words entirely here too");
  assert.deepEqual(a.gaps.map((g) => g.key), ["cp:z-last-alpha", "cp:a-first-alpha"]);
  assert.deepEqual(a.gaps.map((g) => g.key), b.gaps.map((g) => g.key));
});

test("green verdict: no gaps, no fault, outputSha is sha256 of the UTF-8 bytes of the checked string", async () => {
  const out = "héllo wörld ✓";
  const r = await one("maxWords", { value: 10 }, out);
  assert.equal(r.verdict, "green");
  assert.deepEqual([r.gaps, r.fault], [[], null]);
  assert.equal(r.outputSha, createHash("sha256").update(Buffer.from(out, "utf8")).digest("hex"));
  assert.notEqual(r.outputSha, createHash("sha256").update(Buffer.from(out, "latin1")).digest("hex"));
});

test("an object output with no outputBytes has outputSha null (bareguard never serializes an object to hash it)", async () => {
  assert.equal((await one("nonEmpty", {}, { text: "x" })).outputSha, null);
});

test("opts.outputBytes: outputSha is sha256 of EXACTLY those bytes, for any output type; a string is hashed as UTF-8", async () => {
  const hex = (b) => createHash("sha256").update(b).digest("hex");
  const artifact = { title: "Résumé", skills: ["a", "b"], n: 3 };
  // fwdloop serialises its artifact as JSON.stringify(artifact, null, 2); the caller hands us those bytes
  const text = JSON.stringify(artifact, null, 2);
  const rubric = createRubric({ schema: 1, goal: "g", checkpoints: { cp: { gating: true, checks: [{ id: "k", rule: "nonEmpty", field: "title" }] } } });
  const hand = hex(Buffer.from(text, "utf8")); // hand-computed over the same string
  assert.equal((await checkStep(rubric, "cp", artifact, { outputBytes: text })).outputSha, hand);
  assert.equal((await checkStep(rubric, "cp", artifact, { outputBytes: Buffer.from(text, "utf8") })).outputSha, hand);
  assert.equal((await checkStep(rubric, "cp", artifact, { outputBytes: new Uint8Array(Buffer.from(text, "utf8")) })).outputSha, hand);
  assert.equal((await checkStep(rubric, "cp", artifact)).outputSha, null, "object, no outputBytes: unbound");
  // one byte of difference changes the sha: it hashes exactly what it is given
  assert.notEqual((await checkStep(rubric, "cp", artifact, { outputBytes: text + "\n" })).outputSha, hand);
  assert.notEqual((await checkStep(rubric, "cp", artifact, { outputBytes: JSON.stringify(artifact) })).outputSha, hand);
  // also for a string output: the explicit bytes win over the string
  const withBytes = await checkStep(rubric, "cp", { title: "t" }, { outputBytes: "other bytes" });
  assert.equal(withBytes.outputSha, hex("other bytes"));
  const str = createRubric({ schema: 1, goal: "g", checkpoints: { cp: { gating: true, checks: [] } } });
  assert.equal((await checkStep(str, "cp", "plain", { outputBytes: "OTHER" })).outputSha, hex("OTHER"));
  assert.equal((await checkStep(str, "cp", "plain")).outputSha, hex("plain"));
  // the checked output and the hashed bytes are independent: green/red follow the object
  assert.equal((await checkStep(rubric, "cp", artifact, { outputBytes: "x" })).verdict, "green");
  for (const bad of [5, null, {}, [1], true]) {
    await assert.rejects(() => checkStep(rubric, "cp", artifact, { outputBytes: bad }), TypeError, String(bad));
  }
});

test("the result is deep-frozen and carries the rubric sha and checkpoint", async () => {
  const r = await one("maxWords", { value: 1 }, "a b");
  assert.ok(Object.isFrozen(r) && Object.isFrozen(r.gaps) && Object.isFrozen(r.gaps[0]) && Object.isFrozen(r.full));
  assert.match(r.rubricSha, /^[0-9a-f]{64}$/);
  assert.equal(r.checkpoint, "cp");
  assert.deepEqual(r.full.gaps, r.gaps);
});

test("a checkpoint with no opt-in checks still runs the foundational 'happened'", async () => {
  assert.equal((await run([], "x")).verdict, "green");
  const r = await run([], "");
  assert.equal(r.verdict, "red");
  assert.deepEqual([gap(r).key, gap(r).check, gap(r).kind], ["cp:happened", "happened", "empty"]);
  assert.equal((await run([], "  \n ")).verdict, "red");
  assert.equal((await run([], {})).verdict, "red");
  assert.equal((await run([], { a: [] })).verdict, "green");
});

test("happened red short-circuits: no field checks pile on top of an empty output", async () => {
  const r = await run([{ id: "k", rule: "maxWords", field: "text", value: 1 }], "");
  assert.deepEqual(r.gaps.map((g) => g.check), ["happened"]);
});

// --- RULED (hamr, 2026-10-08): a signed name is NEVER clipped in a gap ----------

test("a long SIGNED name (159 chars, then 1000) rides every gap path whole: sections, sectionOrder, mustCarry, blockLines, in/notIn, atMost", async () => {
  for (const len of [159, 1000]) {
    const n = "Z".repeat(len);
    const r1 = await one("sections", { names: [n] }, "## other");
    assert.deepEqual(gap(r1).items, [n], `sections ${len}`);
    const r2 = await one("sectionOrder", { names: [n] }, "## other");
    assert.deepEqual(gap(r2).items, [`missing:${n}`], `sectionOrder ${len}`);
    const r3 = await one("mustCarry", { phrases: [n] }, "nope");
    assert.deepEqual(gap(r3).items, [n], `mustCarry ${len}`);
    const r4 = await one("blockLines", { size: 1, phrases: [n] }, "nope");
    assert.deepEqual(gap(r4).items, [`block 1:${n}`], `blockLines ${len}`);
    const r5 = await one("in", { values: [n] }, { text: "x" });
    assert.deepEqual(gap(r5).items, [n], `in ${len}`);
    const r6 = await one("atMost", { value: "lo", order: ["lo", n] }, { text: n });
    assert.deepEqual([gap(r6).measured, gap(r6).kind], [n, "over"], `atMost measured ${len}`);
    const r7 = await one("atMost", { value: n, order: [n, "hi"] }, { text: "nonsense" });
    assert.equal(gap(r7).limit, n, `atMost limit ${len}`);
  }
});

test("renderGaps does not clip a long signed item either", async () => {
  const { renderGaps } = await import("../src/index.js");
  const n = "Q".repeat(1000);
  const r = await one("sections", { names: [n] }, "## other");
  assert.ok(renderGaps(r.gaps).includes(n));
});

test("empty / whitespace-only output is red happened:empty BEFORE any check runs (blockLines never reaches zero-lines)", async () => {
  for (const out of ["", "   ", "\n \t\n"]) {
    const r = await run([{ id: "k", rule: "blockLines", field: "text", size: 2, phrases: ["x"] }], out);
    assert.deepEqual(r.gaps.map((g) => `${g.check}:${g.kind}`), ["happened:empty"], JSON.stringify(out));
  }
});

// --- listItems (ruling #73) --------------------------------------------------

test("listItems: the settled cases (outer items, exact count)", async () => {
  const n = async (t, v = 1) => {
    const r = await one("listItems", { value: v }, t);
    return r.verdict === "green" ? v : gap(r).measured;
  };
  const jobs = "Jobs this week:\n- Prune the apple tree\n  - before the frost\n- Turn the compost bin\n- Fix the tap";
  assert.equal((await one("listItems", { value: 3 }, jobs)).verdict, "green");
  assert.equal((await one("listItems", { value: 3 }, "Lead-in:\n- a\n- b\n- c")).verdict, "green");
  const under = gap(await one("listItems", { value: 3 }, "Lead-in:\n- a\n- b"));
  assert.deepEqual([under.kind, under.measured, under.limit, under.direction], ["under", 2, 3, "at-least"]);
  const noMarks = gap(await one("listItems", { value: 3 }, "Prune the tree, turn the compost bin and fix the tap."));
  assert.deepEqual([noMarks.measured, noMarks.limit, noMarks.direction], [0, 3, "at-least"]);
  const over = gap(await one("listItems", { value: 3 }, "- a\n- b\n- c\n- d"));
  assert.deepEqual([over.measured, over.limit, over.direction], [4, 3, "at-most"]);
  assert.equal(await n("1. Job\n   - detail", 1), 1);
  assert.equal(await n("  - a\n  - b\n  - c", 3), 3, "the whole list indented 2 counts");
  assert.equal(await n("  - a\n- b\n- c", 2), 2);
  assert.equal(await n("\t- a\n  - b", 1), 1, "mixed tab/space: tab indent 1 < space indent 2");
  for (const t of ["1.5 x", "1.Work", "2024 results", "1.", "a) X", "plain line", "**bold**", "---", "***", "-x", "-", "- ", "* ", "•x"]) {
    assert.equal(await n(t, 99), 0, JSON.stringify(t));
  }
  for (const t of ["• a", "+ a", "* a", "1) a", "- a", "12. a", "-\ta"]) assert.equal(await n(t, 1), 1, JSON.stringify(t));
  assert.equal(await n("- a\r\n- b\r\n- c\r\n", 3), 3, "CRLF");
  assert.equal(await n("- a\n- b\n\nThese tasks are all due soon.", 2), 2, "trailing prose is not counted");
  assert.equal(await n("prose\n    - deep\n- shallow", 1), 1, "non-items never set the smallest indent");
});

test("listItems: a missing or non-string field carries limit only (no direction), like the other count rules otherwise", async () => {
  const r = await run([{ id: "k", rule: "listItems", field: "nope", value: 3 }], { text: "x" });
  const g = r.gaps[0];
  assert.equal(g.kind, "missing");
  assert.equal(g.limit, 3);
  assert.equal(g.direction, undefined);
  const w = (await run([{ id: "k", rule: "listItems", field: "f", value: 3 }], { f: 5 })).gaps[0];
  assert.deepEqual([w.kind, w.measured, w.limit, w.direction], ["wrong-type", "type:number", 3, undefined]);
});

// --- maxListItems / minListItems (ruling #81) ---------------------------------

const bullets = (n, tag = "x") => Array.from({ length: n }, (_, i) => `- ${tag}${i}`).join("\n");

test("maxListItems: AT / UNDER / OVER (4 / 3 / 5); red over carries measured, limit, direction", async () => {
  for (const [n, verdict] of [[3, "green"], [4, "green"], [5, "red"], [9, "red"]]) {
    assert.equal((await one("maxListItems", { value: 4 }, bullets(n, "job"))).verdict, verdict, `${n} items`);
  }
  const g = gap(await one("maxListItems", { value: 4 }, `Intro line\n${bullets(7, "c")}`));
  assert.deepEqual(g, { key: "cp:k", checkpoint: "cp", check: "maxListItems", id: "k", field: "text", kind: "over", measured: 7, limit: 4, direction: "at-most" });
});

test("minListItems: AT / UNDER / OVER (3 / 2 / 4); red under carries measured, limit, direction", async () => {
  for (const [n, verdict] of [[2, "red"], [3, "green"], [4, "green"], [12, "green"]]) {
    assert.equal((await one("minListItems", { value: 3 }, bullets(n, "t"))).verdict, verdict, `${n} items`);
  }
  const g = gap(await one("minListItems", { value: 3 }, bullets(2, "q")));
  assert.deepEqual(g, { key: "cp:k", checkpoint: "cp", check: "minListItems", id: "k", field: "text", kind: "under", measured: 2, limit: 3, direction: "at-least" });
});

test("maxListItems: the vocabulary description says a text with no list is green and names minListItems", () => {
  const d = rubricVocabulary.rules.maxListItems.description;
  assert.match(d, /no list counts 0 and is green/);
  assert.match(d, /minListItems 1/);
});

test("maxListItems: value 0 = no bullets; zero items is green under any max; minListItems 1 with no list is red under measured 0", async () => {
  assert.equal((await one("maxListItems", { value: 0 }, "Just prose, no list here.")).verdict, "green");
  const g = gap(await one("maxListItems", { value: 0 }, "Prose\n- lone bullet"));
  assert.deepEqual([g.kind, g.measured, g.limit, g.direction], ["over", 1, 0, "at-most"]);
  assert.equal((await one("maxListItems", { value: 3 }, "Prose only, a paragraph.")).verdict, "green");
  const m = gap(await one("minListItems", { value: 1 }, "Prose only, a paragraph."));
  assert.deepEqual([m.kind, m.measured, m.limit, m.direction], ["under", 0, 1, "at-least"]);
});

test("max/minListItems count only OUTER items (same predicate as listItems)", async () => {
  const nested = "- a\n  - a1\n  - a2\n- b\n  - b1\n  - b2\n- c";
  assert.equal((await one("maxListItems", { value: 3 }, nested)).verdict, "green", "3 outer + 4 sub");
  assert.equal((await one("maxListItems", { value: 2 }, nested)).verdict, "red");
  assert.equal((await one("minListItems", { value: 3 }, nested)).verdict, "green");
  assert.equal((await one("minListItems", { value: 4 }, nested)).verdict, "red", "sub-bullets do not lift the count");
  assert.equal(gap(await one("minListItems", { value: 4 }, nested)).measured, 3);
  assert.equal((await one("maxListItems", { value: 2 }, "1. one\n2) two\n3. three\n1.5 x\n-x")).verdict, "red", "ordered items count, non-items do not");
  assert.equal(gap(await one("maxListItems", { value: 1 }, "1. one\n2) two\n3. three\n1.5 x\n-x")).measured, 3);
});

test("max/minListItems: a missing or wrong-type field carries limit AND direction", async () => {
  for (const [rule, dir] of [["maxListItems", "at-most"], ["minListItems", "at-least"]]) {
    const m = (await run([{ id: "k", rule, field: "nope", value: 2 }], { text: "x" })).gaps[0];
    assert.deepEqual([m.kind, m.limit, m.direction], ["missing", 2, dir], rule);
    const w = (await run([{ id: "k", rule, field: "f", value: 2 }], { f: 5 })).gaps[0];
    assert.deepEqual([w.kind, w.measured, w.limit, w.direction], ["wrong-type", "type:number", 2, dir], rule);
  }
});

test("max/minListItems: createRubric bounds (max accepts 0; min refuses 0; negative and non-integer refused for both)", () => {
  const make = (rule, value) => createRubric({ schema: 1, goal: "g", checkpoints: { cp: { gating: true, checks: [{ id: "k", rule, field: "text", value }] } } });
  assert.doesNotThrow(() => make("maxListItems", 0));
  assert.doesNotThrow(() => make("maxListItems", 7));
  assert.doesNotThrow(() => make("minListItems", 1));
  assert.throws(() => make("minListItems", 0), /integer >= 1/);
  for (const rule of ["maxListItems", "minListItems"]) for (const v of [-1, 1.5, "2", NaN, null, undefined]) assert.throws(() => make(rule, v), Error, `${rule} ${String(v)}`);
  assert.throws(() => make("maxListItems", -1), /integer >= 0/);
  assert.throws(() => make("listItems", 0), /integer >= 1/, "listItems keeps min 1");
  assert.throws(() => make("maxWords", 0), /integer >= 1/, "COUNT unchanged for the other rules");
});

test("max/minListItems: renderGaps sentences for each red", async () => {
  const over = await one("maxListItems", { value: 2 }, bullets(5, "r"));
  const under = await one("minListItems", { value: 4 }, bullets(1, "s"));
  assert.equal(renderGaps(over.gaps), '["cp:k","maxListItems","over","text",5,2,"at-most",null,null]');
  assert.equal(renderGaps(under.gaps), '["cp:k","minListItems","under","text",1,4,"at-least",null,null]');
});

test("max/minListItems: vocabulary lists both rules; maxListItems.value is min 0, minListItems.value min 1; worked examples run green", async () => {
  const v = rubricVocabulary.rules;
  assert.deepEqual(v.maxListItems.fields.value, { type: "integer", required: true, min: 0, max: null });
  assert.deepEqual(v.minListItems.fields.value, { type: "integer", required: true, min: 1, max: null });
  assert.deepEqual(v.listItems.fields.value, { type: "integer", required: true, min: 1, max: null });
  assert.match(v.maxListItems.description, /value: integer >= 0/);
  assert.match(v.minListItems.description, /value: integer >= 1/);
  for (const rule of ["maxListItems", "minListItems"]) {
    const ex = v[rule].example;
    assert.equal(ex.check.rule, rule);
    const r = await checkStep(createRubric({ schema: 1, goal: "g", checkpoints: { cp: { gating: true, checks: [ex.check] } } }), "cp", ex.output);
    assert.equal(r.verdict, "green", rule);
  }
});

test("max/minListItems: an existing spec's rubricSha is unchanged by the new rules", () => {
  const spec = { schema: 1, goal: "g", checkpoints: { cp: { gating: true, checks: [{ id: "k", rule: "listItems", field: "text", value: 3 }, { id: "w", rule: "maxWords", field: "text", value: 50 }] } } };
  assert.equal(rubricSha(createRubric(spec)), "41498d80e039a9fa5c3ee39c44e9b9d8a50c6b825eebf403433656814c093e06");
});

// --- jsonValid / carriesNone / maxParagraphs / maxLineWords (rulings #75-#78) ----------------

const kinds = (r) => r.gaps.map((g) => g.kind);

test("jsonValid: valid and invalid texts; the gap carries no field text", async () => {
  for (const t of ['{"a":1}', "[1,2]", "1", '"x"', "null", '  {"k":[true]}\n']) assert.equal((await one("jsonValid", {}, t)).verdict, "green", JSON.stringify(t));
  for (const t of ["{", '{"a":1} x', "{'a':1}", "[1,]", "undefined", "Sure! {\"a\":1}"]) {
    const r = await one("jsonValid", {}, t);
    assert.equal(r.verdict, "red", JSON.stringify(t));
    assert.deepEqual(r.gaps[0], { key: "cp:k", checkpoint: "cp", check: "jsonValid", id: "k", field: "text", kind: "not-json" });
  }
  assert.equal(JSON.stringify(gap(await one("jsonValid", {}, "SECRET {"))).includes("SECRET"), false);
});

test("jsonValid: empty string is red; CRLF ok; unbalanced 100k-deep '[' is red, balanced 100k-deep is green, no crash", async () => {
  const e = await run([{ id: "k", rule: "jsonValid", field: "text" }], { text: "" });
  assert.equal(e.verdict, "red");
  assert.equal(e.gaps[0].kind, "not-json", "an empty string field is not JSON");
  const inner = await run([{ id: "k", rule: "jsonValid", field: "f" }, { id: "z", rule: "nonEmpty", field: "g" }], { f: "", g: "x" });
  assert.deepEqual(inner.gaps.map((g) => `${g.check}:${g.kind}`), ["jsonValid:not-json"], "an empty field is not JSON");
  assert.equal((await one("jsonValid", {}, '{\r\n"a": 1\r\n}')).verdict, "green");
  const deep = "[".repeat(100_000);
  const r = await one("jsonValid", {}, deep);
  assert.equal(r.verdict, "red");
  assert.equal(gap(r).kind, "not-json");
  const closed = "[".repeat(100_000) + "]".repeat(100_000);
  const r2 = await one("jsonValid", {}, closed);
  assert.equal(r2.verdict, "green", "deep balanced JSON parses: no depth cap");
});

test("jsonValid: missing / wrong-type / non-string fields", async () => {
  assert.equal((await run([{ id: "k", rule: "jsonValid", field: "nope" }], { text: "x" })).gaps[0].kind, "missing");
  const w = (await run([{ id: "k", rule: "jsonValid", field: "f" }], { f: { a: 1 } })).gaps[0];
  assert.deepEqual([w.kind, w.measured], ["wrong-type", "type:object"]);
});

const none = (phrases, text, extra) => one("carriesNone", { phrases, ...extra }, text);

test("carriesNone: word edges, case, strict, multi-word, items", async () => {
  assert.equal((await none(["hang"], "unchanged and changing")).verdict, "green");
  const r = await none(["hang"], "Hang!");
  assert.equal(r.verdict, "red");
  assert.deepEqual([gap(r).kind, gap(r).measured, gap(r).limit, gap(r).items], ["present", 1, 0, ["hang"]]);
  assert.equal((await none(["hang"], "Hang!", { strict: true })).verdict, "green", "strict adds case");
  assert.equal((await none(["Hang"], "Hang!", { strict: true })).verdict, "red");
  assert.equal((await none(["out of memory"], "ran OUT   of\nmemory today")).verdict, "red", "multi-word across whitespace runs");
  assert.equal((await none(["out of memory"], "out of the memory")).verdict, "green");
  const many = await none(["crash", "Hang", "zzz", "ANR"], "a crash, a hang, an anr");
  assert.deepEqual(gap(many).items, ["crash", "Hang", "ANR"], "signed phrases, signed order");
  assert.equal(gap(many).measured, 3);
  assert.equal((await none(["hang"], "x\r\nhang-up\r\n")).verdict, "red", "CRLF");
});

test("carriesNone: items are bounded with itemsTotal; missing / wrong-type fields; NBSP flood", async () => {
  const ph = Array.from({ length: 50 }, (_, i) => `word${i}`);
  const g = gap(await none(ph, ph.join(" ")));
  assert.equal(g.measured, 50);
  assert.equal(g.itemsTotal, 50);
  assert.ok(g.items.length < 50 && g.items.length > 0);
  assert.equal((await run([{ id: "k", rule: "carriesNone", field: "nope", phrases: ["a"] }], { text: "x" })).gaps[0].kind, "missing");
  assert.equal((await run([{ id: "k", rule: "carriesNone", field: "f", phrases: ["a"] }], { f: 3 })).gaps[0].kind, "wrong-type");
  const flood = "a" + " ".repeat(300_000) + "b";
  assert.equal((await none(["a b", "x y"], flood)).verdict, "red", "NBSP is whitespace: 'a b' found across the flood");
  assert.equal((await none(["x y"], flood)).verdict, "green");
  assert.throws(() => createRubric({ schema: 1, goal: "g", checkpoints: { cp: { gating: true, checks: [{ id: "k", rule: "carriesNone", field: "text", phrases: ["a\tb"] }] } } }), /single ASCII spaces/);
  assert.throws(() => createRubric({ schema: 1, goal: "g", checkpoints: { cp: { gating: true, checks: [{ id: "k", rule: "carriesNone", field: "text", phrases: [] }] } } }));
});

test("maxParagraphs: AT / UNDER / OVER, blank handling, CRLF", async () => {
  const P = async (t, v) => {
    const r = await one("maxParagraphs", { value: v }, t);
    return r.verdict === "green" ? "ok" : gap(r);
  };
  assert.equal(await P("# Title\ntext line", 1), "ok", "a heading attached to text is one paragraph");
  const two = await P("# Title\n\ntext", 1);
  assert.deepEqual([two.kind, two.measured, two.limit, two.direction], ["over", 2, 1, "at-most"]);
  assert.equal(await P("# Title\n\ntext", 2), "ok");
  assert.equal(await P("a\n\nb\n\nc", 3), "ok");
  assert.equal((await P("a\n\nb\n\nc", 2)).measured, 3);
  assert.equal(await P("\n\n\na\nb\n\n\n", 1), "ok", "leading and trailing blanks");
  assert.equal(await P("a\n \t \nb", 1) === "ok", false, "whitespace-only line separates");
  assert.equal((await P("a\n \t \nb", 1)).measured, 2);
  assert.equal(await P("a\n\n\n\n\nb", 2), "ok", "a blank run is one separator");
  assert.equal(await P("a\r\nb\r\n\r\nc\r\n", 2), "ok", "CRLF");
  assert.equal((await P("a\r\n\r\nb\r\n\r\nc", 2)).measured, 3);
  assert.equal(await P("a\n \nb", 1) === "ok", false, "NBSP-only line is blank (trim strips NBSP)");
  assert.equal((await run([{ id: "k", rule: "maxParagraphs", field: "text", value: 1 }], { text: "x" })).verdict, "green");
});

test("maxParagraphs: empty string is 0 paragraphs; missing / wrong-type carry limit and direction", async () => {
  // an empty whole output is red happened:empty before checks; a field that is "" inside an object reaches the rule
  const r = await run([{ id: "k", rule: "maxParagraphs", field: "f", value: 1 }, { id: "z", rule: "nonEmpty", field: "g" }], { f: "", g: "x" });
  assert.equal(r.verdict, "green", "0 paragraphs is within the limit");
  const m = (await run([{ id: "k", rule: "maxParagraphs", field: "nope", value: 2 }], { text: "x" })).gaps[0];
  assert.deepEqual([m.kind, m.limit, m.direction], ["missing", 2, "at-most"]);
  const w = (await run([{ id: "k", rule: "maxParagraphs", field: "f", value: 2 }], { f: [1] })).gaps[0];
  assert.deepEqual([w.kind, w.measured], ["wrong-type", "type:array"]);
});

test("maxLineWords: AT / UNDER / OVER, markers are not words, worst line reported, no line text", async () => {
  const L = async (t, v) => {
    const r = await one("maxLineWords", { value: v }, t);
    return r.verdict === "green" ? "ok" : gap(r);
  };
  assert.equal(await L(words(5), 5), "ok");
  assert.equal(await L(words(4), 5), "ok");
  const over = await L(words(6), 5);
  assert.deepEqual([over.kind, over.measured, over.limit, over.direction], ["over", 6, 5, "at-most"]);
  assert.equal(await L("- a b c", 3), "ok", "bullet marker is not a word");
  assert.equal(await L("1. a b c", 3), "ok", "ordered marker is not a word");
  assert.equal(await L("2) a b c", 3), "ok");
  assert.equal(await L("  • a b c", 3), "ok");
  assert.equal(await L("* a b c", 3), "ok");
  assert.equal((await L("- a b c d", 3)).measured, 4);
  assert.equal((await L("- - a b", 2)).measured, 3, "second dash is a word");
  assert.equal(await L("- ## a b", 2), "ok", "a # run after the list marker is not a word");
  assert.equal(await L("1. # a", 1), "ok");
  assert.equal(await L("## a b", 2), "ok");
  assert.equal((await L("## - a b", 2)).measured, 3, "only a LINE-START marker is stripped: a marker after the # run is a word");
  assert.equal(await L("## a b c", 3), "ok", "# run is not a word");
  assert.equal((await L("## a b c d", 3)).measured, 4);
  assert.equal(await L("-x y", 2), "ok", "'-x' is not a marker: it is a word");
  assert.equal((await L("-x y z", 2)).measured, 3);
  const worst = await L("a b\r\n\r\nc d e f g\r\n- h i j", 3);
  assert.deepEqual([worst.measured, worst.limit], [5, 3], "the worst line");
  assert.equal(JSON.stringify(worst).includes(" g"), false, "no line text in the gap");
  assert.equal(await L("a b c\n\n\nd e f", 3), "ok", "words are per line, not per paragraph");
  const m = (await run([{ id: "k", rule: "maxLineWords", field: "nope", value: 2 }], { text: "x" })).gaps[0];
  assert.deepEqual([m.kind, m.limit, m.direction], ["missing", 2, "at-most"]);
  assert.equal((await run([{ id: "k", rule: "maxLineWords", field: "f", value: 2 }], { f: 4 })).gaps[0].kind, "wrong-type");
});

test("the four new rules are linear: doubling a large input does not quadruple the time (growth ratio)", async () => {
  const time = async (rule, extra, mk) => {
    const best = [];
    for (const n of [200_000, 400_000]) {
      const text = mk(n);
      const t0 = performance.now();
      await one(rule, extra, text);
      best.push(performance.now() - t0);
    }
    return best;
  };
  const cases = [
    ["jsonValid", {}, (n) => JSON.stringify({ a: Array.from({ length: n / 8 }, (_, i) => i) })],
    ["carriesNone", { phrases: ["zz yy", "qq"] }, (n) => "ab   ".repeat(n / 5)],
    ["maxParagraphs", { value: 1_000_000 }, (n) => "line\n\n \n".repeat(n / 8)],
    ["maxLineWords", { value: 1_000_000 }, (n) => "- w1 w2 w3\n".repeat(n / 12)],
  ];
  for (const [rule, extra, mk] of cases) {
    const [t1, t2] = await time(rule, extra, mk);
    assert.ok(t2 < Math.max(4 * t1, 50), `${rule}: 400K took ${t2.toFixed(0)}ms vs ${t1.toFixed(0)}ms for 200K`);
  }
});
