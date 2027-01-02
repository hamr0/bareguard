---
type: product
title: "cells — a signed rubric check computed over caller-given table rows (released in 0.26.0; §14 released in 0.45.0; §15 released in 0.46.0)"
status: released in 0.26.0 (CHANGELOG.md:290); §12 released in 0.43.0; §13 (ruling #92) released in 0.44.0; §14 (ruling #93) released in 0.45.0; §15 (ruling #95) released in 0.46.0
---

# cells — spec

Status: released in 0.26.0 (CHANGELOG.md:290); §12 released in 0.43.0; §13 (ruling #92) released in 0.44.0; §14 (ruling #93) released in 0.45.0; §15 (ruling #95) released in 0.46.0. POC done (2026-10-22), defaults ruled, build details settled in §10.
Parent spec: [rubric-prd.md](rubric-prd.md) (laws §2, vocabulary §4). Ruling: #67 in rubric-prd.md §12.

## 0. In one paragraph

`cells` is a small family of generic rubric checks (`rule: "cells" | "table" | "diff"`, like `cited`; see
§2) that recompute a declared operation over table rows the caller hands in and compare the result with a
value the step gives. The operation (`op`) comes from a closed list in `rubricVocabulary`. The signer picks the
op, the column and the condition; the step supplies values only. bareguard never authors the
formula from the step's words.

## 1. Origin (fwdloop ask, 2026-10-22, confirmed by hamr)

fwdloop asked for a rubric check computed over table cells.

- Evidence: deepseek-flash failed "list every expense over 500" in 4 of 4 tries, twice (fwdloop runs
  `m10-walk-csv-2` run-1 and `m10-walk-csv-3` run-1). A Sonnet run passed (`m10-walk-csv` run-1).
- Truth, checked by bareguard independently: 17 of 40 Amounts are > 500, sum 12719.59, average
  748.2112. The failing tries claimed 2, 3, 18, 53... rows.
- fwdloop grew its own cell grammar (`src/closers.js` in fwdloop: one cell, `#field`,
  sum/count/min/max/sub/daysBetween; no ranges, no condition, no average), and the step writes its own
  cite. That is the flaw: the step authors its own check.
- The source data may hold PII; this page deliberately carries no row contents, descriptions or amounts.

## 2. RULED (hamr, 2026-10-22; ruling #67)

- ONE generic check family with an `op` from a closed list, not one rubric shape per check. Whole op list
  on day 1, write-side ops included ("do all from day 1").
- THREE kinds, one menu in `rubricVocabulary` (the code selects a check by its `rule` field):
  - `cells`: read. The step claims a value over a table; bareguard recomputes and compares. The `band` op
    takes a claim, so it lives here.
  - `table`: no claim. Shape checks and row math on the table itself.
  - `diff`: before vs after table. Must sign a key column.
- The vocabulary is the pre-read menu: the drafter reads it BEFORE committing to a job. A need that maps
  to no op is red at drafting, so the agent cannot over-commit.
- Flow (like bareloop's page facts): at draft time the agent suggests checks from the vocabulary (for
  example `countIf(Amount, ">500")`), the person signs, the step gives VALUES only, `checkStep`
  recomputes and judges. The step never authors its own formula.
- Law 11 ALLOWED for these rules: bareguard may compute over caller-given typed rows, like `cited`
  verifies quotes against a frozen source. The caller still owns file parsing. Consequence: the parsing
  rules (number format, date formats, blank handling) become part of the SemVer surface; changing them
  later changes verdicts.
- Number reading: optional sign; optional currency symbol "$", "€" or "£"; "," only in proper thousands
  groups ("1,20" and "1,2,3" are red); optional decimals. Refused (red): `1e3`, `12%`, `.5`, `0x10`,
  `Infinity`, accounting "(500)". Symbol placement follows #65 (symbol glued directly before the digits,
  no space, a code before the number stays out). Sign-vs-symbol order is a build detail, not stated by
  #65.
- Surrounding whitespace is ignored when a cell (or a claimed date) is read as a number or a date (`" 5 "`, `"2026-10-01\n"` read); blank = whitespace-only. Aggregates (sum, average, median, min, max, groupTotals) skip blanks. A blank
  never satisfies a number or date condition. A non-empty, non-number cell in a number column is red
  `unreadable-cell`.
- Row math: a blank operand is red `empty-operand` unless the check signs `allowEmpty: true` (CHANGED
  from the POC's blank=0, at fwd's request; fits "nothing inferred"). A blank result cell is red
  `result-empty`. Divide by zero is red `div-zero`. Over zero numbers, average/median/min/max are red
  `no-values`.
- Tolerance: counts, row sets, days and uniqueCount are exact. Float ops (sum, average, median, min, max,
  numeric lookup, groupTotals, percentOfTotal, row math) default to absolute 0.005, so a claim rounded to
  cents is green, plus a 1e-9 relative float-noise slack. A signed per-check `tolerance` overrides; a
  negative or non-number tolerance makes the check `stopped`.
- `topN` ties: default `ties: "any"` (any valid pick is green); a signed `ties: "all"` requires every
  tied row.
- Text equals is exact: no trim, no case folding, no wildcards. `between` is inclusive; `before`/`after`
  are strict. AND only. `allNumbers`/`allDates` count blanks as violations unless the check signs
  `allowEmpty`.
- `rows`: claimed by row number (2-based, sheet-style) as the primary form; claiming by key values (a
  multiset, needs a signed `keyColumn`) is the fallback.
- Verdict split: a bad or missing claim is red; a broken check or table (unknown op/column/cmp, a
  non-string cell, a ragged row, a duplicate header, a bad tolerance or `asOf`) is `stopped`; any
  unexpected internal exception is `stopped`, never green. Gaps show row numbers, counts and values the
  agent itself claimed, NEVER table cell text; the expected answer stays in `full.expected`, not in gaps
  (hamr 2026-10-22: a gap reaches the worker and the audit file).
- DATES are FLEXIBLE: the signer picks a date format PER COLUMN from a closed list (fixed at build:
  `YYYY-MM-DD`, `DD/MM/YYYY`, `MM/DD/YYYY`, `D MMM YYYY`; details in §10). bareguard reads
  exactly that format with real-calendar validation and never guesses ("03/04" is never auto-read). fwd
  prefers this over caller-side ISO conversion: one implementation inside the checked code, and the
  signer sees the format. Every real fwd input is ISO today.
- Additions (fwd ask, hamr yes):
  - Per-row date mode: the claim is a map of row to days, e.g. `daysSince(Due date, asOf)` for every
    row, `asOf` a signed date. A single signed `{column,row}` cell stays for one-off facts.
  - `band` op: the row's number falls in one of a list of signed bands (e.g. Current = <=0, 1-30, 31-60,
    61-90, 90+ = >90). The claim is a map of row to band name. Real use: fwd's AR aging job
    (`fixtures/ar-aging.csv`: 8 invoices, ISO dates, Invoice # unique, the Days overdue and bucket
    columns blank waiting to be filled). Its guardrail "every invoice appears exactly once" is `rows`
    over the whole table plus `noDuplicates` on Invoice #.
- POC before build (done, §8).

## 3. Boundary

The caller owns file parsing (CSV/xlsx, quotes, "1,200.50", header names) and hands typed rows: each
cell a string, each row carrying `rowNumber` (2-based, sheet-style). bareguard gets typed rows plus the
signed check. No model, no user regex, no free formula language (except the signed formula tree of §14, ruling #93). Since bareguard now reads numbers and
dates out of those strings (Law 11, §2), that reading is SemVer surface.

## 4. Op list (closed; built as listed, §10)

1. **Read / aggregate over a signed range of one column** (`cells`). `count`, `countEmpty`, `countIf`,
   `sum`, `sumIf`, `average`, `averageIf`, `median`, `min`, `max`, `found`, `lookup` (the cell in column
   X on the row where K = Y; 0 or more than 1 match = red; needs a signed needle), `rows` (the claimed
   set of row numbers must EQUAL the matching set exactly: no missing, no extra), `topN`, `uniqueCount`,
   `duplicates`, `groupTotals` (sum per distinct group value; the closest it gets to a pivot table),
   `percentOfTotal`, `band`.
2. **Row math, fixed ops only** (`table`). add, sub, mul, div, pct of two columns, or of a column and a
   signed constant (for example Total = Amount + Tax on every row).
3. **Dates**, in the per-column signed format (§2). `daysBetween`, `daysSince(cell, asOf)` where `asOf`
   is a SIGNED fixed date, never the real clock; `earliest`, `latest`; conditions before / after /
   between. Out: business days (they need a holiday calendar).
4. **Conditions.** Number `>` `>=` `<` `<=` `=` and between; text equals exactly (no wildcards); empty /
   notEmpty; AND only, no OR (except the signed formula tree of §14, ruling #93, which has `and` / `or` / `not`).
5. **Shape checks** (`table`). `allNumbers`, `allDates`, `noEmpty`, `noDuplicates`, `rowCount`, `noEmptyRows` (§13).
6. **Write side, before table vs after table** (`diff`, signed key column). `onlyColumnsChanged`,
   `rowsAdded` / `rowsDeleted` exactly N, a column matches a row-math rule, untouched cells
   byte-identical. No live caller today (fwd: no use; loop: not yet).

About 30 ops in all, so `rubricVocabulary` must describe each op's signed fields and claim shape.

## 5. Tolerance

See §2: exact for counts, row sets, days and uniqueCount; absolute 0.005 default for float ops; a signed
per-check `tolerance` overrides. How sums are computed before that compare: §16.2 (unreleased).

## 6. OPEN (after the build)

SETTLED at build (details in §10):

- The exact closed date-format list: `YYYY-MM-DD`, `DD/MM/YYYY`, `MM/DD/YYYY`, `D MMM YYYY`.
- Table size cap and its value: 500,000 cells and 16 MiB of characters per table; over = red `table-too-large`.
- `groupTotals` claim shape: an array of `{ group, total }` pairs (no agent-chosen map keys).
- Law 5 fit: conditions are a closed operator set with typed signed values, no regex, no free text; built that way.

STILL OPEN:

- What bareloop's "doc checks" covers (likely tables inside documents, which the caller turns into rows, so the same rules).
- Not built, no caller asked: per-row `daysBetween` over two date columns (the per-row date mode exists for `daysSince`; `daysBetween` takes two single cells), business days, OR conditions.

## 7. Consumers

- **fwdloop**: the live caller. It reviewed every default and asked only for the row-math change
  (`allowEmpty`). It will quote the POC finding in its F74. Its inputs: the expenses CSV,
  `ar-aging.csv`, a `resume.csv`. `diff`: no fwd use today. Once `cells` lands it retires its own
  grammar.
- **bareloop** (updated by hamr via loop, 2026-10-22): it WILL use `cells` with rubric jobs, "all
  spreadsheets operations, doc checks", in the same shape with no variant, and builds nothing until
  bareguard's version lands. What "doc checks" means is OPEN (§6). No clash with `cited` / `decides` or
  its page facts (`MAP_SHAPES` in bareloop's `src/pagemap.js`), since `cells` takes typed rows, not page
  text.

## 8. POC

In `.scratch/cells-poc/` (gitignored; `cells.mjs`, about 474 lines). Run 2026-10-22. It replays fwd's
real tries in place and runs synthetic cases per op.

- Replay of fwd's real tries against a signed `rows` check (Amount > 500): 8 of the 9 tries that made a
  claim had the RIGHT values (the right 17 rows, the right count and sum). They failed on fwdloop's own
  cite grammar (e.g. "does not match the cell or formula grammar", "locked to column 'Amount'"), not on
  the answer. Only `m10-walk-csv-3` try 1 was wrong (18 rows, 1 extra); `cells` gives it red
  `rows-extra`. The passing Sonnet run is green.
- Synthetic: 226 pass, 0 fail (every op, condition, date op, shape check, write-side check, and hostile
  claims: a throwing getter, a Proxy, a `__proto__` key, 200k entries).
- NOT run: large-table timing/perf, `averageIf` against a real claim, Windows.
- Learnings: `diff` needs a signed key (renumbering after a delete makes every later row look changed);
  `found`/`lookup` need a signed needle; `groupTotals` as a map has agent-chosen keys; the vocabulary
  must describe about 30 ops.

## 9. Next

Self-review, branch review, hamr picks the version, then tell fwd and loop the version.

## 10. Build details (feat/cells, decided at build; each is SemVer surface once released)

How a table reaches `checkStep`: `opts.tables[name]` = `{ header: string[], rows: [{ rowNumber, cells: string[] }] }`, referenced by the
signed check's `table` (`before` / `after` for `diff`). RULED (hamr 2026-10-22): tables locked by signed sha256. A table a check reads (`table`,
or a `diff`'s `before`) must be a `spec.inputs` entry `{name, sha256}`, the sha256 being `tableSha(table)` (exported primitive: sha256 over a
canonical JSON form of the header and each row's `rowNumber` and `cells`; over the typed rows, not the raw file; `null`, never a throw, for a
malformed, hostile or over-cap table). `createRubric` refuses an unsigned table; a table that does not hash to its signed sha256 is `stopped`
(`missing-measurement`, like a `cited` input). A `diff`'s `after` table is the artifact being checked and is NOT signed (it comes via
`opts.tables` unlocked). A missing, ragged or non-string table is `stopped` (fault `table-invalid`); a signed column, row or field that cannot apply is `stopped` (`check-invalid`). Each table is copied once per
`checkStep`. The claim is read from the output field the check names in `claim` (a plain object; keys per op in `rubricVocabulary`).

Rule shape: `cells` takes `table`, `claim`, `op` + op fields; `table` takes `table`, `op` + op fields; `diff` takes `before`, `after`,
`keyColumn`, `op` + op fields. `createRubric` refuses a signed check the engine would stop on (unknown op/field/cmp/format, a missing
required field, an unused or missing `dateFormats` entry, a bad `asOf`, a negative `tolerance`, overlapping bands, a `tolerance` on an
exact op); the same validator runs again at check time, where it yields `stopped` `check-invalid`.

Readers: number = `[+-]?[$€£]?` + proper thousands groups + optional decimals (sign BEFORE symbol: `-$5` read, `$-5` refused), whitespace
around is ignored. Dates: `DD/MM/YYYY` and `MM/DD/YYYY` need two-digit day and month; `D MMM YYYY` takes a 1- or 2-digit day and the English
three-letter month in ANY letter case (`Sept` and full names are not read); all four check the real calendar, years 1-9999. `asOf`, condition
bounds and `between` dates are always signed as `YYYY-MM-DD`, whatever the column's format. `daysSince` = `asOf` minus the date.

Ops: `daysSince` with `cell` claims `{value}`; with `column` it is the per-row mode and claims `{days: {"<row>": n}}`. `band` takes signed
`bands: [{name, gt|gte, lt|lte}]` and claims `{bands: {"<row>": "<name>"}}`; with `asOf` the column is a date column and the banded number is the
days since. `diff.untouchedIdentical` takes `exceptKeys` (keys, not row numbers: a delete may renumber). `rowsAdded`/`rowsDeleted` require `n`.
`rows` by keys: `{keys: [...]}` compared as text (`valueKind: "number"` reads numbers); a `rows` claim carrying BOTH `rows` and `keys` is red `claim-malformed` (item `keys`), never graded as one and ignoring the other (a key set to `undefined` counts as absent); `topN` takes `{rows}` or `{values}`, and a claim carrying BOTH is likewise red `claim-malformed` (item `values`; `undefined` counts as absent); `lookup` requires `valueKind` (text, number, date).
`onlyColumnsChanged` and `untouchedIdentical` compare ALIGNED keys only and do NOT notice added or deleted rows; the signer pairs them with `rowsAdded` / `rowsDeleted`.
A removed column is always red in `diff`; a new column is red unless listed (`onlyColumnsChanged`) or unless the op is `newColumnRule`.

Claims strictly typed (hamr 2026-10-22: strict for spreadsheets): a claimed number is a finite JS number, never a numeric string (`{value:"17"}` is red
`claim-malformed`), for `value`, `topN` `values`, `totals[].total`, `days` values and numeric `keys`; text and date claims are strings, `rows` integers,
`days`/`bands` map keys digit strings. A table data problem sorts before a claim problem in `gaps`. Every op has a worked example in `rubricVocabulary`
(`ops.<op>.example`: the check plus, for `cells`, the full step `output`), run green in a test against `rubricVocabulary.cells.exampleTables`.

Gaps: own kinds (listed in `CELLS_GAP_KINDS`), `items` as strings (20 max, `itemsTotal` when cut), `measured`/`limit` for counts and the claimed
value; the expected answer is in `full.expected` only. `items` are row numbers (`values-missing`, `groups-missing` = the first row of each omitted group,
`rows-added-count` = rows of the after table, `rows-deleted-count` = rows of the before table), `row:Column` cells, column names, or what the agent
itself claimed (`values-extra`, `values-duplicated`, `keys-extra`, `groups-extra`, `groups-duplicated`, `group-total-mismatch`); never table cell text.
`duplicates` `values` is a list, so a value claimed twice is red `values-duplicated` (like `rows-duplicated` / `groups-duplicated`). `renderGaps` JSON-escapes
any item that is not a plain token (so a newline or quote in a claimed value never lands raw in a prompt). Overflow (fix after /branch-review): a computed value that is not a finite number (cells are finite, but a sum, a product or a quotient can pass the largest double) is never compared: red `value-overflow`, a table data gap listed first like `unreadable-cell` (items: row numbers for row math, the first row of the group for `groupTotals`, none for a scalar op). It is red and not stopped because the table, not the instrument, produced it, like an unreadable cell; `average` reports it when the SUM overflows even if the mean would fit (the median halves first, so it does not). The comparison helper also refuses a non-finite side as a backstop.

Faults: `table-invalid`, `check-invalid`, `exception`.

Size caps (measured 2026-10-22 on the dev machine, load < 1; ms, median of 3): at 500,000 cells (50,000 rows x 10) snapshot 34, sum 48,
median 51, countIf 48, rows 61, duplicates 60, groupTotals 67, topN 86, per-row daysSince 93, band with a 100k-key claim 75-160, rowMath 59,
diff of one changed cell 161 (two tables); worst adversarial (10 columns x 50,000 rows): diff with EVERY cell changed 330-430 ms. Wide and tall shapes at the cap, re-timed after the header-alignment fix (diff, every cell changed, reversed header): 500,000 columns x 1 row 0.8-1.1 s, 250,000 x 2 about 0.35-0.5 s, 1 column x 500,000 rows about 1.0 s; the other ops stay under about 0.9 s in every shape (topN on 1 column x 500,000 rows is the slowest, 0.33-0.86 s) (before the fix, 50,000 columns took 8.6 s and 500,000 would take minutes: the AFTER header is agent-controlled). Measured earlier under load, over the cap
(not kept): that every-cell diff at 1,000,000 cells took 739 ms and a one-cell diff at 2,000,000 cells 656 ms, so the cap is 500,000 cells and 16 MiB of characters (a single 32 MiB cell scans in about 170 ms). Over a table cap = red `table-too-large`
(like `cited`'s source-too-large, not stopped: the cap is deterministic and the verdict is a pure function of the inputs); claim lists and maps over
100,000 entries are red `claim-too-large`.


## 11. Check helpers for callers (RULED #82, 2026-11-13; amended 2026-11-13 with fwdloop and bareloop before the build; released in 0.36.0)

Ruling #82 (rubric-prd.md §12), hamr: every rubric check lives in bareguard and callers (fwdloop, bareloop) import it; a whole-input read or a guess stays the caller's; bareguard is bound to receive a specific thing to judge. Settled with fwdloop and bareloop. Source of the need: fwdloop's `src/sheetchecks.js`, `sheetrun.js`, `sheetoffer.js`, `sheetclaims.js` and `src/citedwords.js` (`numbersSaid`) each re-implement a piece of what follows; they were read for shape only, no data copied. All of it is deterministic, no LLM, and nothing is inferred (a literal, a column or a claim shape is said or it is a problem). `checkStep`'s contract does NOT change. Every new function is an export with JSDoc `@when`, so `primitives.json` gains entries (the adoption check is the generator: `git diff primitives.json` shows only additions); the new exports and the additive vocabulary / fault fields are SemVer surface once released (rubric-prd.md §9, "Planned"). Placement of the code (a new `src/primitives/` module next to `rubric-cells.js`, re-exported from `src/index.js`) is the build's call.

Amendments settled with both consumers before the build (each is written into the section it changes; no OPEN marker remains in §11): (a) the `groundedLiterals` reader stays strict as designed, the divergences from fwdloop's `numbersSaid` are decided (11.6), checked by fwdloop's parity POC (13 of 13 real signed jobs agree) and bareloop's (134 literals, 0 divergences); (b) a NEW lower-level export `groundedValues(values, text)` that `groundedLiterals` is built on (11.6); (c) time tokens are read (11.6); (d) the row-math `b.const` is in the grounded scope; (e) `checkSchema` is called once per table, `tables` inputs are one name = one sha (11.2, 11.4); (f) the open calls are accepted: `claimSchema` allows `rows` and `keys` together, `runTableChecks` throws only for programmer errors, `fault.inputs` is capped at 20 with `inputsTotal`, `refused` is every refused check (non-cells checks by remove-and-retry on the real spec, at most 20, then a `truncated` problem), a spec- or checkpoint-level refusal only when it is the first, on the untouched spec; (g) `claimSchema` is generated from a structured claim table, with the vocabulary's prose generated from the same table byte-identical to today's.

### 11.1 Column-bearing fields and the `where` comparison list in `rubricVocabulary`

Verified against `validateSigned` / `FIELD_DOCS` / `OPS` in `rubric-cells.js` (the complete set of fields whose string names a header of a table):

| Field | Where | Value shape |
|---|---|---|
| `column`, `keyColumn`, `groupColumn`, `result` | cells, table (and `keyColumn` / `result` on diff) | plain string |
| `a` | row math (`rowMath`, `newColumnRule`) | plain string (`checkOperand(.., false)`: a name only) |
| `b` | row math | string OR `{ const: finite number }` (the const is not a column) |
| `from`, `to`, `cell` | `daysBetween`, `daysSince` | `{ column, row }`: `.column` |
| `where` | every op that takes it | list of conditions: `[].column` |
| `dateFormats` | date ops | list of `{ column, format }`: `[].column` |
| `columns` | `diff` `onlyColumnsChanged` only | list of strings (headers allowed to change) |

Found beyond fwdloop's own four lists (`COLUMN_STRING_FIELDS`, `COLUMN_OPERAND_FIELDS`, `COLUMN_CELL_FIELDS`, `COLUMN_LIST_FIELDS`): only `columns`, a diff-only field fwdloop's cells/table rules never reach. NOT column-bearing, though they are strings next to columns: `needle`, `keyValue`, `exceptKeys` (cell VALUES, keys), `bands[].name`, `claim`, `table`, `before`, `after`, `id`, `text`. Not verified: that no future op adds a column field; the test below is the guard.

Vocabulary change (additive, on each `rubricVocabulary.rules.<rule>.fields.<name>`): a `columnAt` attribute on exactly the fields above, one of `"self"` (the field value is a header; `b` also admits `{const}`), `"self.column"` (`from`, `to`, `cell`), `"each.column"` (`where`, `dateFormats`), `"each"` (`columns`). Absent on every other field. Generated from one table beside `FIELD_DOCS`, so a field cannot be marked and undocumented. Also published: `rules.cells.fields.where.cmps` (and the same on `table`/`diff` where `where` appears), the ordered list `["gt","gte","lt","lte","eq","between","before","after","dateBetween","dateOn","equals","empty","notEmpty"]`, verified equal to `CMP_ALL` (`CMP_NUM` + `CMP_DATE` + `equals`, `empty`, `notEmpty`) and equal to fwdloop's hand copy `WHERE_CMPS`; plus `cmpKinds` `{ number: [gt gte lt lte eq between], date: [before after dateBetween dateOn], text: [equals], none: [empty notEmpty] }` so a schema builder knows which take `value`, which `lo`/`hi` (`between`, `dateBetween`) and which take nothing. Both come from the constants the validator uses (`CMP_NUM`, `CMP_DATE`, `CMP_ALL`), not a second list. The `where` description string stays generated.

Test plan: (a) every `columnAt` field is a `FIELD_DOCS` field and every `FIELD_DOCS` field of a column-ish type is marked or listed in a short explicit "not a column" allowlist (so a new field forces a decision); (b) for every op's worked example, replace each marked path's column with a sentinel absent from the header and assert the check is refused or `stopped` `check-invalid` naming a column (never green), and that replacing a NON-marked string field with the sentinel never produces a column error (completeness in both directions); (c) `cmps` deep-equals `CMP_ALL`, each `cmpKinds` member is accepted by `checkConds` in the stated shape; (d) the vocabulary stays deep-frozen and JSON-round-trippable.

### 11.2 `checkTables(spec, tables)`: "this spec will not run on these tables", at $0

Pure, NEVER throws (a hostile spec or table, a throwing getter, a Proxy, `__proto__` keys, a non-object argument all return a problems array; copy key-by-key with try/catch like `snapshotTable`). Returns a fresh array of fresh plain objects; empty = ok. `spec` is the raw (not yet `createRubric`-ed) spec an AI drafted; `tables` is `{ name: { header, rows } }`. One call returns ALL problems (fwdloop Q1), each typed, no rendered words beyond the `createRubric` message (callers write their own sentences). Each problem: `{ kind, checkpoint?, index?, id?, ... }` where `checkpoint`, `index` (position in `checks`) and `id` locate a check:

- `no-table`: a `cells` / `table` check names (`table`) or a `diff` names (`before`) a table that `tables` does not carry (the problem carries `table`; only tables a check reads are reported). A diff's `after` is the artifact checked at step time, not signed, and is not required here (settled: it is reported only when it is given AND unreadable, as `unreadable-table`; absent is silent).
- `unreadable-table`: `tableSha(t)` is `null` (malformed, hostile, over the caps; one kind, since `tableShaOf` cannot tell them apart). Carries `table`. Verified by a run: a header with a DUPLICATE name (`["a","a"]`, and two empty-string names), a ZERO-column header and a non-array header all give `null`, so they are `unreadable-table`; a single empty-string header name is a valid unique header and reads fine.
- `not-a-column`: a column-bearing field (11.1) names a string that is not in the header of the table the check reads. Carries `table`, `column` (clipped), `field` (the path inside the check, e.g. `where[1].column`, `dateFormats[0].column`, `b`, `cell.column`) plus the check locator. Compared by exact string, like `colIdx` (`header.indexOf`). Only when that table is present and readable (a missing table is already `no-table`). `diff`: `keyColumn` must be in BOTH `before` and a given `after`; `result` of `newColumnRule` is read in the AFTER header (`runDiff` does `colIdx(after, plan.result)`); `columns` may name a column that exists only in `after`. Verified against `runDiff` (settled): for `newColumnRule` the fields `a`, `b` (when a string), `result`, every `where[].column` and every `dateFormats[].column` are ALL read in the AFTER header (`rowMath(ctx, after, plan, after.rows)`), so each is checked against the after table when it is given; `onlyColumnsChanged`'s `columns` is checked against no header (it may name a column of either table or neither); a diff op that names no column field reports only `keyColumn`.
- `sha-mismatch`: a table named in `spec.inputs` whose given table is readable but does not hash to the signed `sha256` (the same comparison `makeEnv` makes). Carries `table`. A `null` hash is `unreadable-table`, not a mismatch. Only tables present in `tables` are compared (an absent one is `no-table` if a check reads it). One name = one sha: a file that is both a `cited` text source and a table is two `spec.inputs` entries with DISTINCT names (the caller's alias); there is no "skip the sha" mode, so a caller passes the real `tableSha` of the table it will hand to `checkStep`.
- `refused`: what `createRubric` would throw for this spec, with its `path` and `message`. `createRubric` throws at the FIRST problem, so "all" holds as follows: every `cells` / `table` / `diff` check is run through `signedProblem(rule, check)` (the very function `createRubric` calls) plus the "names a table not in `spec.inputs`" refusal, and EACH failing check yields its own `refused` (path as `createRubric` forms it, `spec.checkpoints.<id>.checks[<n>].<field>`); every other check (a non-cells rule, or an entry that is not an object) is found by REMOVE-AND-RETRY on the real spec: `createRubric` throws, the refusal is recorded with its path and message moved to the check's ORIGINAL index, that check is taken out of a copy (the input is never mutated), and `createRubric` is asked again; repeat. The real spec is used so a check is judged with its own `inputs`, checkpoint and neighbours (a minimal fake spec wrongly refused a sound `cited` check for lacking its input). It stops when `createRubric` passes, when the refusal is not inside a check, or at 20 recorded refusals; if a 21st check is still refused, ONE last problem `{ kind: "truncated", limit: 20 }` says more may exist (cells-family refusals are not counted: they are all reported). A refusal that belongs to the spec or a checkpoint (spec shape, checkpoint) is reported ONLY when it is the first one, on the untouched spec; one that appears only after removals is an artifact and is dropped. Known limit: findings stop at such an artifact. Odd checkpoint ids get one unplaced refusal: if ANY checkpoint id contains `.`, `[` or `]`, the path text is ambiguous (`spec.checkpoints.a.checks[0]` is check `a[0]` or checkpoint `a.checks[0]`), so remove-and-retry does not run and `createRubric`'s single refusal on the untouched spec is reported at the front with no checkpoint, index or id (cells-family refusals, found per check object, stay placed). a check that is `refused` gets no column / table problems (its fields cannot be trusted).

- `truncated`: `{ kind: "truncated", limit: 20 }`, at most once and always LAST: more than 20 check refusals were found by remove-and-retry, so more may exist (see `refused`).

Order (settled): problems with no check locator come first (a spec-level `refused`, then the table-level `unreadable-table` / `sha-mismatch` in the order the tables are first read by a check, then the remaining `spec.inputs` names); then problems of a check, by checkpoint (spec order), check index, then kind. `unreadable-table`, `sha-mismatch` and the spec-level `refused` carry no locator; `no-table`, `not-a-column` and a check's own `refused` carry one. The array is bounded by the spec's own size (at most one problem per field per check; no cap planned). Cost: one `tableShaOf` + one header copy per given table (shared with the sha check), linear in checks; no work beyond the table caps.

Test plan: each kind alone, and all five in one spec; `diff` aligned with 11.1; boundaries (header with 0 columns, a column name at `MAX_SIGNED` 1000 vs 1001 chars, 20 conditions vs 21, an `inputs` name equal to a `tables` name with a table whose sha differs by one cell); never-throws on hostile input (throwing getters on `spec`, `tables`, a row, a Proxy, `__proto__` / `constructor` keys, cyclic structures, a 500k-cell table at the cap and one over); null-proto: `tables` with an own `__proto__` key and a `toString` table name never match a prototype member; a fresh result object each call (mutate it, call again, same output; the input spec/tables are not mutated or frozen by the call); equivalence: for any spec `checkTables` calls `ok` on, `createRubric` + `checkStep` on those tables yields no `check-invalid` / `table-invalid` / `missing-measurement` fault from tables or columns (differential, fuzzed over the op examples).

### 11.3 `runTableChecks(rubric, checkpoint, tables)`: only the `table` checks, no step output

Runs ONLY the `rule: "table"` checks of one checkpoint over `tables`, with no step output (fwdloop fakes `{done:true}` today to get past `happened`). Same argument contract as `checkStep` for programmer errors: a rubric not from `createRubric()` or an unknown checkpoint throws `TypeError`; a non-object `tables` is `TypeError`; everything about the DATA (hostile, malformed, oversize tables) never throws and lands as a per-check result. Returns a frozen fresh array `[{ id, verdict, gaps, fault? }]` in check order, one entry per `table`-rule check (empty when the checkpoint has none: a table-only checkpoint is legal, and a checkpoint with only other rules returns `[]`, silently, not a problem). `verdict` is `green` / `red` / `stopped` per check; `gaps` are the minted gaps of that check (the same shape `checkStep` puts in `StepResult.gaps`, via `mintGap`); `fault` is the same `{ key, checkpoint, id, kind, detail }` (plus `inputs`, 11.7). The signed-table lock applies exactly as in `checkStep` (a table named in `spec.inputs` that does not hash to its sha256 is `stopped` `missing-measurement`), with ONE snapshot per table name per call (the same `makeEnv` cache). No `happened`, no foundational check, no audit line, no gate state: it is a pure export like `checkStep` itself (a `Gate` wrapper is NOT planned; a caller that wants the audit trail uses `gate.checkStep`). It shares the evaluation path with `checkStep` (`evaluate` through `runCellsFamily`), so a verdict here equals the verdict `checkStep` gives the same check on the same tables.

Test plan: parity: for every `table` op example, `runTableChecks` verdict/gaps equal the matching check inside `checkStep(.., { done: true }, { tables })`; unchanged `checkStep` outputs (golden: a snapshot of today's results over the example specs stays byte-identical); a mutation of the sha lock must go red; oversize and ragged tables become `stopped` / red `table-too-large` per check, never a throw; a throwing `tables` getter is a per-check `stopped`; `__proto__` table name; result frozen, fresh per call; a checkpoint with zero table checks returns `[]`; `TypeError` only for the two programmer errors.

### 11.4 `checkSchema({ rules, columns, tables })`: the JSON schema of ONE check (opt-in `formula: true`: §14.5)

It EMITS a JSON Schema for a structured-output provider (like Pydantic's `model_json_schema()` or `zod-to-json-schema`); it never validates anything against one.

Generated from `rubricVocabulary` (never hand-written), returns a fresh JSON-schema object for ONE check object over the given rules; the caller wraps it (array, `maxItems`, its own extra fields such as fwdloop's `covers`, and may drop properties). `rules` is a non-empty subset of `["cells", "table"]` (`diff` is not offered until a caller asks; anything else is a `TypeError`, as are a non-array `columns` / `tables` or a non-string element: programmer errors, not data); `columns` the exact header strings (de-duplicated, order kept); `tables` the input names. Returns `null` when `columns` or `tables` is empty (no enum can be built; fwdloop does the same today). The intended call is ONCE PER TABLE: `tables: [name]` and that table's own header as `columns` (no union of two tables' columns, no `oneOf`: a column of table A cannot then be offered for a check that reads table B). A caller that drops a property from the schema must also drop it from `required` (the schema is built with `required` listing `id`, `rule`, `table`, `op` and, for `cells`, `claim`; a dropped required property makes the schema unsatisfiable). ONE schema, no per-op `oneOf` (fwd Q2, live-proven on its drafter): `op` is an enum across the union of the given rules' ops, and `additionalProperties: false`.

Mapping from the vocabulary's field `type` (fwdloop's `fieldSchema` is the model; the vocabulary is the source, an unknown type THROWS at build, like fwdloop, so a new type cannot be silently dropped):

| Vocabulary field | Schema |
|---|---|
| `id` | `{ type: "string", minLength: 1, maxLength: 128 }`, required |
| `rule` | `{ type: "string", enum: <rules> }`, required |
| `table` | `{ type: "string", enum: <tables> }`, required |
| `claim` | `{ type: "string", minLength: 1, maxLength: 128 }`; required only when `rules` is exactly `["cells"]` |
| `op` | `{ type: "string", enum: <ops of the rules> }`, required |
| `columnAt: "self"` | `{ type: "string", enum: <columns> }`; `b` is `anyOf [that, { type: "object", properties: { const: { type: "number" } }, required: ["const"], additionalProperties: false }]` |
| `columnAt: "self.column"` (`from`/`to`/`cell`) | object `{ column: enum, row: integer minimum 2 }`, both required, no extras |
| `where` (`columnAt: "each.column"`) | array, `minItems` 1, `maxItems` 20; items `{ column: enum, cmp: enum <cmps>, value: anyOf [number, string], lo: same, hi: same }`, required `column`, `cmp`, no extras |
| `dateFormats` (`each.column`) | array, `minItems` 1, `maxItems` 50; items `{ column: enum, format: enum <cells.dateFormats> }`, both required |
| `bands` (`band-list`) | array `minItems` 1 `maxItems` 20 of `{ name, gt, gte, lt, lte }`, `name` required (string `maxLength` 128), bounds numbers |
| `range` | `{ from: integer minimum 2, to: integer minimum 2 }`, both required |
| `integer` / `number` / `boolean` | as typed (`n`: integer `minimum` 0 from the vocabulary) |
| `enum` (`valueKind`, `order`, `ties`, `fn`) | `{ type: "string", enum }` from the vocabulary |
| `name`, `string` (`needle`, `keyValue`) | `{ type: "string", maxLength }` from the vocabulary |
| `date` (`asOf`) | `{ type: "string" }` with the format in `description` only (no `pattern`: some strict-schema providers refuse it; `createRubric` checks the real date) |
| `string-list` (`columns`, `exceptKeys`) | not reached with `rules` cells/table (diff only); when `diff` is added `columns` is an array of the column enum |
| `explanation` (`text`) | `{ type: "string" }`, optional, included: the schema describes what `createRubric` accepts; the caller drops it if it must not be offered (fwdloop does) |

Every property carries the vocabulary `description`. Which fields an op REQUIRES is not expressible in one schema (that is the point); `createRubric` / `checkTables` refuse the rest, and the per-op `requires` / `allows` stay in the vocabulary for the prompt.

Test plan: every field of every given rule appears or is intentionally absent (explicit allowlist); a column field's `enum` equals `columns` exactly (so `"amount"` is invalid when the header is `"Amount"`); `table` enum equals `tables`; schema JSON-round-trips and is identical across calls (deterministic key order) and a fresh object each call (mutating it does not change the next); a draft produced from the schema for each op example validates under a plain JSON-schema validator AND is accepted by `createRubric` (differential on the vocabulary examples); hostile `columns` (`"__proto__"`, `""`, 1,000-char, 100,000 entries) either TypeError (non-string) or produce a plain-data enum, never a prototype effect; `null` for empty columns / tables.

### 11.5 `claimSchema(check)`: the JSON schema of that check's answer box

Like 11.4 it EMITS a JSON Schema for a structured-output provider and validates nothing against one.

One general rule in the generator: a box that offers exactly ONE key lists it in `required` (every single-form op, and `rows` without `keyColumn`); an op that offers two alternative keys (`rows` with `keyColumn`, `topN` with `rows` | `values`, `duplicates` with `values` | `rows`) gets `minProperties: 1` and an `anyOf` of one `required` per key. It returns `null` for a check carrying a field bareguard does not know (a caller's own `covers`): `validateSigned` refuses every unrecognised field (`onlyKeys`), so a caller passes the bareguard-shaped check and strips its own fields first. Returns a fresh JSON-schema object for the claim a `cells` check expects (the object under the check's `claim` name), or `null` for a check with no claim (a `table` rule, a non-cells check, an invalid or hostile check; never throws). Per-check only: NO refusal when two checks share a claim name (bareloop shares one claims box across `cited` checks by design, its L1 49 stages); a caller that merges boxes owns the merge.

Derivation (a conflict with today's code, below): there is no structured claim definition in the source, only the prose string `claim` on each op in `OPS` and `CLAIM_KEYS` (key to kind) in the claim reader. The build adds one structured `claim` table per op (key, type, integer-ness) next to `OPS`, derives BOTH the prose string and `claimSchema` from it, and a test pins them to the reader (see test plan). RULED (settled): the vocabulary's prose `claim` strings are GENERATED from the structured table and stay byte-identical to today's (a test compares each generated string to the current literal, so the build cannot reword them). Types are the strict ones of §10 (JS numbers only, never numeric strings), per op:

| Op | Schema (all `additionalProperties: false`) |
|---|---|
| `count`, `countEmpty`, `rowCount`, `countIf`, `uniqueCount`, `daysBetween`, `daysSince` with `cell` | `{ value: integer }` required |
| `sum`, `sumIf`, `average`, `averageIf`, `median`, `min`, `max`, `percentOfTotal` | `{ value: number }` required |
| `found` | `{ value: boolean }` |
| `lookup` | `{ value }` typed from the CHECK's signed `valueKind`: `number` is number, `text` and `date` are string (fwdloop's `string \| number` is looser than needed: the check says which) |
| `rows` | `{ rows: integer[] (minimum 2), keys: array }`, both optional with `minProperties: 1` when `keyColumn` is signed (without `keyColumn` only `rows` is offered and it is `required`); `keys` items string, or number when the check's signed `valueKind` is `number`, and `keys` is offered only when the check signs `keyColumn` (else the form is `claim-malformed`). With both offered the schema requires at least one of `rows` / `keys` via `anyOf` (an empty box is rejected) and ALLOWS both together (settled; no `oneOf`, fwd's drafter is live-proven without it): both present stays red `claim-malformed` at `checkStep` |
| `topN` | `{ rows: integer[] (min 2), values: number[] }`, both optional, `minProperties: 1` and an `anyOf` of one `required` per key |
| `duplicates` | `{ values: string[], rows: integer[] }`, both optional, `minProperties: 1` (BOTH allowed together: `duplicates` grades both) |
| `groupTotals` | `{ totals: [{ group: string, total: number }] }` (pairs, no agent-chosen keys) |
| `band` | `{ bands: { "<row>": string } }`: object with `propertyNames` pattern `^[1-9][0-9]*$` (`ROW_KEY`), `additionalProperties: { type: "string" }` |
| `daysSince` with `column` | `{ days: { "<row>": integer } }`, same `propertyNames`, values integer |
| `earliest`, `latest` | `{ value: string }` with the column's signed format in `description` (the format list is the check's `dateFormats` entry) |

JSON-schema keywords emitted (a caller with a strict structured-output provider reads this; the set is pinned by a test, and no reduced subset is generated). `claimSchema`: `type`, `properties`, `required`, `additionalProperties` (`false`, or a schema for the row-number maps of `band` and `daysSince`), `items`, `minimum`, `minProperties`, `anyOf`, `propertyNames` with a `pattern`, `description`. `checkSchema`: `type`, `properties`, `required`, `additionalProperties` (always `false`), `enum`, `items`, `minItems`, `maxItems`, `minLength`, `maxLength`, `minimum`, `anyOf`, `description`; it emits no `propertyNames`, `pattern`, `minProperties` or schema-valued `additionalProperties`. A provider that refuses `propertyNames`, a schema-valued `additionalProperties`, `minProperties` or a root `anyOf` will refuse the `band`, `daysSince`, `rows` (with `keyColumn`), `topN` and `duplicates` boxes. Measured: fwdloop F189 (2026-11-13, fwdloop `poc/f189-claims/`) sent one forced tool call per distinct `claimSchema` shape from its 22 real cells checks to deepseek-flash (thinking off): all 7 shapes were accepted (`rows` with and without `keyColumn`, plain `value` boxes, `daysSince` and `band` row maps with `propertyNames.pattern` and a schema-valued `additionalProperties`, `sumIf`, `groupTotals`) and every reply was valid. Strict-mode providers (for example OpenAI structured outputs) were NOT tested.

Integer-ness note (verified in code): the reader accepts any finite number for a count / days (`claimNumber`) and a non-integer is then red `value-mismatch`, never green, so the integer schema only forbids claims that could not be right; rows must be integers (`claimRowList`, else red `claim-malformed`). The `{ rows }` minimum 2 is the sheet-style row number (`claimRowList` refuses `< 2`).

Test plan: for every op example, the example's `output` claim validates under its `claimSchema`; for every op, a generated violation per field (a numeric string, a float where integer, a non-string group, a map key `"0"` / `"01"` / `"x"`) is rejected by the schema AND is red `claim-malformed` (or `value-mismatch` for the integer-vs-float case) in `checkStep`, so schema and reader cannot drift; `lookup` per `valueKind`; `null` for table rules, non-checks, unknown ops and hostile input; two checks sharing a claim name each return their own schema; fresh object per call; the prose `claim` string in the vocabulary is byte-identical to today's (empty `git diff` of the vocabulary prose).

### 11.6 `groundedValues(values, text)` and `groundedLiterals(check, text)`: every number and date an AI wrote must be in the person's words

Two exports, one reader. `groundedValues(values, text)` is the lower-level one: `values` is a list `[{ kind: "number" | "date" | "time", value }]`, and it returns `{ ok, missing: [{ index, kind, value }] }` (`index` = position in `values`). `groundedLiterals(check, text)` extracts the literals of a signed cells/table check (scope below), calls `groundedValues`, and returns `{ ok, missing: [{ path, kind, value }] }`, each missing entry carrying the check's field `path` (like `where[1].value`) instead of an `index`. `text` is ONE caller-given string (the job line plus its `~` rules; the caller assembles it, bareguard reads exactly the string it is handed). Both never throw. Bad input is reported, never skipped: an entry of `values` that is not a plain object, has a `kind` outside the three, or whose `value` is of the wrong type for its kind (a numeric string, a non-finite number, a date that is not a real ISO date, a time that is not exactly `"HH:MM"` 24-hour) is itself `missing` (its `kind` is carried as given when it is one of the three, else `"invalid"`; its `value` is carried clipped, as the number or string given, else a type name); a `values` that is not an array is `{ ok: false, missing: [], why: "not-an-array" }`; a `text` that is not a string grounds nothing: every entry is `missing` and the result carries `why: "not-a-string"`; a `check` that is not a plain object is `{ ok: false, missing: [{ path: "", kind: "check", value: <type name> }] }`; a literal of the wrong type inside a check (a string where a number goes, a missing `lo`) is `missing` with its `path`. A `where` entry that is not a plain object, throws when read, or has an unreadable or unknown `cmp` is `missing` with `path` `where[i]` and `kind` `"invalid"` (it fails closed: only `equals`, `empty` and `notEmpty` are known to carry no literal and are skipped). Reads own properties only, key by key with try/catch (a throwing getter or a Proxy yields `missing` entries, never a throw).

Scope, exactly: the NUMBER literals `where[i].value` for `gt gte lt lte eq`, and `where[i].lo` / `.hi` for `between` (path like `where[1].value`, `where[0].hi`); the DATE literals `where[i].value` for `before after dateOn`, `where[i].lo` / `.hi` for `dateBetween`, and `asOf` (path `asOf`). NOT read (not a literal the AI is inventing from the person's words, or the person states it elsewhere): `equals` text, `needle`, `keyValue`, band bounds, `n`, `tolerance`, `range`, `exceptKeys`. The row-math `b.const` (`rowMath` / `newColumnRule`, `b` as `{ const: n }`) IS in scope (settled): path `b.const`, kind `number`.

Reader semantics (the person's text, after `normalizeForQuote`, left to right, ONE linear scan, each match consumed whole as ONE token, tried in this order at each position): time, date, amount, bare number. A number inside a time, date or amount is NOT a bare number: `$150` does not say 15, `05:00` does not say 5, `2026-11-18` says no bare 2026. A number literal is grounded when its exact value equals a BARE number OR an AMOUNT token (`$150` and `150€` say 150, not 15); a date literal is grounded when the text holds that exact real ISO date; a time literal is grounded when the text holds that time (compared as minutes of the day). Values compare as exact decimals, never floats (`0.1 + 0.2` is `0.30000000000000004` and is grounded only by that text). Whitespace after `normalizeForQuote` is a single space, so a time suffix or an amount is read across ONE space only.

bareguard's OWN reader, a hand-coded scanner in a new module next to `rubric-locate.js`, reusing `normalizeForQuote` and the calendar check `isRealDay`; the `cited` readers are NOT called, because their grammar differs on exactly the points decided below (a time with a lower-case or unspaced `am`, a sign, a date glued to a letter), and `numbersInQuote` (`\d+(?:\.\d+)?`, no grouping, no sign, no currency) is a different, looser contract and stays unchanged. One linear pass, normalize once, NO work cap (the `carriesAny` precedent: go linear, do not cap); the docs state the cost shape only.

The rules (all SETTLED with fwdloop and bareloop; a token that breaks one is MALFORMED: consumed whole, grounds nothing):

1. Numbers. Digits, `,` only as proper thousands groups (1-3 digits, then groups of exactly 3: `1,000` says 1000; `1,00`, `1,0,0`, `1,0000` are malformed), an optional `.` and decimals. A trailing `.` or `,` after the digits is not part of the number (`500.` says 500); `%` after a number is ignored; leading zeros are read (`007` says 7).
2. Sign. A `-` or `+` directly before the digits is a SIGN only at the start of the text, after whitespace, or after `(`: `-5` says -5 (never 5), `+5` says 5, `(-5` says -5; any other `-` is a separator (`10-20` says 10 and 20). U+2212 (`−`) directly before a number is malformed. A sign on a date, a time or an amount (`-$5`, `-5€`, `-2026-11-18`) is malformed, as is `$-5`.
3. Glued letters. A letter (any script) directly before or after the digits makes the token malformed: `5k`, `8x`, `3rd`, `400USD`, `k5` ground nothing. A space-separated suffix (`400 USD`, `5 k`) is a bare number.
4. `.5`, `,5` and `(500)`. A `.` or `,` directly before the digits, or a `(` directly before a bare number or an amount, is malformed (`.5` and `(500)` ground nothing). A `(` before a date or a time is fine.
5. Amounts. `$`, `€` or `£` glued before the digits (`$150`), or one glued after them (`150€`, `29,99€`), is an amount token whose value is the number. A symbol on both sides (`$43$`) or a word character glued after a trailing symbol is malformed. `$ 150` (a space) is the bare number 150.
6. Times. A time value is `"HH:MM"` 24-hour. In the text a time token is `H:MM` or `HH:MM`, or `H` / `HH` ALONE only when directly followed by `am` or `pm`; `am` / `pm` in ANY case, glued or after ONE space (`5:00 am`, `9am`, `9 PM`, `17:00`); compared as minutes of the day (`12 am` = 00:00, `12 pm` = 12:00). A bare `5:00` grounds only 05:00 (no inference). An invalid time (`25:00`, `5:60`, `13pm`, `0 am`, `17:00 pm`, `5:00:30`), a dotted suffix (`9 a.m.`) or letters glued to a time (`5:00x`) is malformed, grounds nothing, and still consumes its digits. A word that merely starts like the suffix (`9 american`) is not a suffix: `9` is then a bare number. Time tokens are consumed whole, so their digits are never bare numbers.
7. Dates. Only a REAL ISO `YYYY-MM-DD` (calendar-checked, years 1-9999) grounds a date. A date glued to a letter or digit is malformed. A run of THREE OR MORE digit groups joined by single `-` `/` `.` separators that is not a real ISO date (`3/4/2026`, `18.11.2026`, `2026-02-30`, `1.2.3.4`, `2026-11-18-05`) is one OPAQUE token: it grounds nothing and consumes all its digits, so no part of it leaks out as a bare number. A group count of two (`10-20`, `3/4`, `1.5`) is not date-shaped.
8. Exact compare. A number literal is turned into a plain decimal string without an exponent before it is read (the shortest repr of the double, exactly: `1e-7` is `0.0000001`, `1e21` is `1000000000000000000000`), so it is grounded by that plain-decimal text; an exponent spelling in the person's text (`1e21`) says nothing. A non-finite number cannot be grounded.
9. Normalization. `normalizeForQuote` runs first (it removes `**` and `__` and collapses whitespace runs to one space; it does not touch digits or NFC-normalize). A non-breaking space is whitespace there.

Divergences from fwdloop's `numbersSaid` (`src/citedwords.js`), each chosen by bareguard's "nothing inferred", decided: commas (fwd strips them anywhere, bareguard reads proper groups only), minus (fwd ignores a sign, bareguard keeps it), letters glued to a number (fwd reads the number out of `5k`), a leading `.` or `(`, a space after the symbol (no effect on a number literal), time spelling (bareguard reads any-case `am`/`pm`, glued or spaced, no inference for a bare `5:00`), dates (only a real ISO date grounds, other digit-group shapes are opaque), exact decimals, and the normalizer. Evidence: fwdloop's parity POC, 13 of 13 real signed jobs agree; bareloop's, 134 literals and 0 divergences.

Not divergences (checked in the readers): leading zeros, a trailing `.` after a number, `%` after a number, decimals.

Test plan: boundaries per rule (`1,000` vs `1,00` vs `1,0,0` vs `1,0000`; `-5`, `a -5`, `10-20`, `(5`, `(-5`, `+5`, `5k`, `5 k`, `.5`, `$150` vs `150` vs `15`, `150€`, `$ 150`, `-$5`, `$-5`, `05:00`, `5:00 am`, `9am`, `9 PM`, `13pm`, `25:00`, `9 a.m.`, `2026-11-18`, `2026-11-18T10`, `2026-02-30`, `3/4/2026`, `18.11.2026`); each in-scope path (every `cmp` value / lo / hi, `asOf`, `b.const`) and each out-of-scope field proven NOT read (a literal in `n`, `tolerance`, band bound, `equals`, `needle` never appears in `missing`); the `ok` and `missing` shape (order = check order, paths exact); never-throws (hostile `check` and `values` with throwing getters, Proxy, `__proto__`, numeric strings, `NaN`, `Infinity`, `-0`, 1e21; hostile `text`: non-string, lone surrogates, a 5 MiB string of digits, of `1,`, of `-`, of `$`, of `:`); linearity as a fast default-suite shape test plus the heavy cases in the opt-in `bench:rubric` (not machine timings in docs); fresh-object return (mutating `missing` does not affect the next call; `check` and `values` are never mutated); `groundedLiterals` equals `groundedValues` on the extracted literals; and a differential against the existing readers: for any text, a value the `cited` `number` decide reads from a text equals the bare / amount set here when the combined pass consumes nothing else.

### 11.7 `fault.inputs` on a table sha mismatch

A `stopped` from a signed table that does not hash to its `sha256` (`missing-measurement`, today `makeEnv` in `rubric-cells.js` and the detail "table X does not match its signed sha256") gains a typed `fault.inputs: [names]`: ALL tables given in `opts.tables` that name a `spec.inputs` entry and do not hash to its signed sha256 (fwd G3), not only the first a check read. Today the name is only inside the `detail` prose, `makeEnv` checks one table at a time, and `StepResult.fault` is the first of `full.faults`. Additive: `fault` keeps `{ key, checkpoint, id, kind, detail }` and gains `inputs` only on this one fault; `detail`, `kind`, `key` are unchanged. Names are the signed `spec.inputs` names (each at most 128 chars), listed in `spec.inputs` order, de-duplicated, capped at 20 with `inputsTotal` when cut (the `itemsTotal` convention). Computed lazily, only when a mismatch fault is being made (a green path pays no extra hash), by hashing each given table once (cached per call); a given table that cannot be read (`tableShaOf` null) is a `table-invalid` fault, not a mismatch, and is not listed. The same list rides every table-sha fault of that call, whichever check minted it, and `runTableChecks` (11.3) carries it identically.

Notes verified in code: `stop(kind, detail)` has no extras slot today and the `Fault` typedef has no `inputs`; the audit's `fault` view is redacted then collapsed wholesale (`audit.js`), so an added array is bounded by the existing line bound and names are signed identifiers, not agent text; a name that is also a text `spec.inputs` entry (a `cited` source) is only compared when `opts.tables` carries a TABLE of that name.

Test plan: two mismatched tables of three given, one a table no check of the checkpoint reads, report both names, in `spec.inputs` order; one mismatch reports exactly it; a table with the right sha is absent; an unreadable table is `table-invalid` and absent; 21 mismatched names cap at 20 with `inputsTotal` 21; a green run adds no hash work (spy on `tableShaOf`); `detail` byte-identical to today (golden); `rubricSha` unchanged; the audit line of the fault stays within `MAX_LINE_BYTES`; fresh frozen object per result.

### 11.8 Refused (recorded in #82; do not re-litigate without new evidence)

- `findColumn`, fwdloop's: a guess over the whole sheet (reading the whole input and picking a column); bareguard judges a specific column it is handed, and `checkTables` only says whether a named column exists.
- `covers` validation: `covers` is fwdloop's own field (which `~` rules a check verifies); it is stripped before bareguard and bareguard never sees it.
- "A table-only step has nothing to answer" as a refusal: that is fwdloop's step design; a checkpoint holding only `table` checks is legal and `runTableChecks` serves it.
- Plain-words naming and sentences for problems: callers render their own from the typed problems and gaps (the `createRubric` message is the only prose).
- CSV parsing: reading, not judging; callers pass typed rows. Reopen only if two parsers hand one file different `tableSha`s.
- Refusing two checks that share a claim name: bareloop shares one claims box across `cited` checks by design (L1, 49 stages); `claimSchema` is per check.

### 11.9 Conflicts between this design and the current code (found while verifying)

1. No structured claim definition exists: `claim` is prose in `OPS` and `CLAIM_KEYS` maps key to kind only; `claimSchema` needs a new structured table (11.5), and the prose says `string[]` for `rows` `keys` while the code takes numbers when `valueKind` is `number`, and says `string|number` for `lookup` where the signed `valueKind` decides.
2. `createRubric` stops at its first refusal, so `checkTables` reports the rest by remove-and-retry on the real spec (11.2), at most 20, then a `truncated` problem.
3. Table-sha mismatch is checked per table, lazily, per check (`makeEnv`); `fault.inputs` needs a call-wide pass and a `stop()` extras slot (11.7). Today a mismatched table no check of the checkpoint reads is never hashed.
4. `rubricVocabulary` carries the `where` comparison list only in prose (the cmp list is a code constant); `columnAt` and `cmps` are new, additive fields.
5. The `diff` column fields are read in different headers (`keyColumn` in both; `result`, `a`, `b`, `where` and `dateFormats` of `newColumnRule` in the AFTER one, verified against `runDiff`); `checkTables` covers them (11.2), `checkSchema` does not offer `diff` (11.4).
6. bareguard has no combined time / date / amount / bare scanner and no date-shaped skip; 11.6 is new code (the settled rules differ from the `cited` readers, so those are not called).

Verified by a run before the build: `tableSha` is `null` for a duplicate, two-empty and zero-column header and valid for one empty-string header (11.2); `normalizeForQuote` does not NFC-normalize (it strips `**` / `__` and collapses whitespace), which 11.6 rule 9 states. Everything else in §11 is verified by the build's tests (see rubric-prd.md §12 #82 for the test list).

## 12. Decimal style per column (RULED #89, 2026-12-06; released in 0.43.0)

Ruling #89 (rubric-prd.md §12), hamr; shape confirmed by bareloop and fwdloop, who both asked for it. A European-style sheet (`Amount` = `1.250,00`, `12,50`, `640,00`, `3,20`) makes every number op red `unreadable-cell`, because the reader (`readCellNumber`) takes dot style only. The signed spec states the style; bareguard never detects it, never guesses from the cells, and never reads a column both ways.

### 12.1 The field

`decimals: [{ column, decimal }]`, optional, one entry per column, `decimal` is `"."` or `","`. It mirrors `dateFormats`: the same entry shape (`{ column, ... }`), the same strict keys, the same "one entry per column" and "every entry must be used" rules, the same cap value (a sibling constant, `SIGNED_LIMITS.decimals`, 50). A number column with no entry reads exactly as before; an entry `"."` reads exactly as before too. A check that does not sign `decimals` keeps its canonical spec bytes, its `rubricSha` and every verdict (a test pins an existing sha).

### 12.2 The reader

`","` style: optional sign, optional glued currency symbol `$ € £` (the same prefix rule as the dot reader), then `D+` or `D{1,3}(SEP D{3})+` where SEP is `.` or ONE single space (U+0020), one SEP kind per cell, then an optional `,D+`. The cell is trimmed first, as today. It reads `1.250,00` = 1250, `12,50` = 12.5, `12,500` = 12.5 (a comma is ALWAYS the decimal point in this style), `1.250` = 1250, `1 250,00` = 1250, `1.250.000` = 1250000, `640` = 640. It refuses (the cell is unreadable) `1,250.00`, `1.25`, `1.2500`, `12,`, `1.250.00`, `1.250 000`, `1  250` (two spaces), `,5`, `1e3`, `12%`. `"."` and no entry: the existing reader, unchanged. The `","` reader is the grammar of the `cited` money/number reader (ruling #68, `parseGrammar` in rubric-locate.js) and of `itemShape` `quantity` (ruling #87); it is not written a third time.

### 12.3 Where the style applies

Everywhere the check reads a column as a NUMBER, with that column's own entry:

| Site | Column read as a number |
|---|---|
| `where` number cmps (`gt gte lt lte eq between`), on every op that takes `where` | the condition's `column` |
| `sum sumIf average averageIf median min max topN groupTotals percentOfTotal` | `column` |
| `band` without `asOf` | `column` |
| `found` / `uniqueCount` with `valueKind: "number"`; `lookup` with `valueKind: "number"` | `column` (for `found`, the signed `needle` is read in this style too, also at `createRubric`) |
| `rows` with `keyColumn` and `valueKind: "number"` | `keyColumn` |
| `allNumbers` | `column` |
| `rowMath`, `newColumnRule` | `a`, `b` (when a column name) and `result` |

Not read as a number, so no style: `count`, `countEmpty`, `duplicates`, `groupTotals`' `groupColumn` (text), `lookup`'s `keyColumn` (text), date ops, and the diff ops `onlyColumnsChanged`, `untouchedIdentical`, `rowsAdded`, `rowsDeleted` (they compare bytes). The one diff op that reads numbers, `newColumnRule`, reads the AFTER table and uses the signed entries, the same name in either table. Signed values (`where` values, `between` bounds, band bounds, `b.const`) and every claim stay JS numbers; the claim `12.5` means 12.5 whatever the column's style.

### 12.4 Refused at `createRubric`

`decimals` that is not a list of 1 to 50 entries; an entry that is not `{ column, decimal }`; an unknown key; a `decimal` other than `"."` or `","`; a duplicate column; an entry for a column the check does not read as a number (per 12.3); a column that is also a `dateFormats` column (a column is read one way); `decimals` on an op that never reads a number (`count`, `countEmpty`, `rowCount` (cells and table), `duplicates`, `daysBetween`, `earliest`, `latest`, `allDates`, `noEmpty`, `noEmptyRows`, `noDuplicates`, `onlyColumnsChanged`, `untouchedIdentical`, `rowsAdded`, `rowsDeleted`: "is not a recognised field"). A runtime check that arrives without passing `createRubric` and reads a number column simply uses the entry it carries.

### 12.5 Surface

`rubricVocabulary`: the field `decimals` on every op that accepts it (type `decimal-list`), `columnAt: "each.column"`, and `cells.decimals` (the closed style list). `checkSchema` offers `decimals` as an array of `{ column (enum of the headers), decimal (enum) }`. `checkTables` finds the entry's column by `columnAt` like `dateFormats`. A worked example is tested green.

### 12.6 Amendment (2026-12-06): `found` with `valueKind: "number"` flags unreadable cells

A fix of a fake green, found by bareloop in testing (hamr, 2026-12-06). `found` treated a cell it could not read as "not that number", so on a comma column without `decimals` the needle `99.90` with claim `false` was green. Now `found` with `valueKind: "number"` follows the other number ops: a blank cell is skipped; a non-blank cell that does not read is `unreadable-cell` (items `<row>:<column>`), red even when the needle is found elsewhere (like `sum` and `uniqueCount`). Every row is scanned, so every unreadable cell is reported. `valueKind: "text"` is unchanged.

## 13. Row count claim and empty-row check (RULED #92, 2026-12-08; released in 0.44.0)

Ruling #92 (rubric-prd.md §12), hamr; shape confirmed by fwdloop. fwdloop's step answers "how many rows", but `cells` `count` needs a column and skips blank cells, so an honest row count goes red: table `Id,Name` / `,x` / `2,y`, `count` on `Id` with claim `{ value: 2 }` is red. Two new opt-in ops (a check that does not sign them keeps its `rubricSha` and every verdict).

### 13.1 `cells` `rowCount`

`{ rule: "cells", table, op: "rowCount", claim: "<id>" }`, optional `range`. The claim is `{ value: integer }`. bareguard counts EVERY data row it was handed within scope (blank cells and fully empty rows included) and compares with the scalar compare `count` uses (`value-mismatch`). No `column`. The `table` op `rowCount` (`n` signed in the spec) is unchanged: for `table` the spec signs n, for `cells` the worker claims N. The name is the same in both rules on purpose: one meaning, the number of rows.

### 13.2 `table` `noEmptyRows`

`{ rule: "table", table, op: "noEmptyRows" }`, optional `range`. Red `empty-rows` when any row in scope has every cell blank (a blank is empty or whitespace only, the same test as `noEmpty`). The gap carries row numbers only, never cell text. A separator-only line such as `,` that the reader hands over as a row of `""` cells is such a row. A table with no rows is green.

### 13.3 One table per input

An input is ONE table. A file holding several tables split by a blank line is garbage in, garbage out; splitting is the caller's job, before the table is handed over. `noEmptyRows` lets a spec catch a fully empty row early.

### 13.4 Refused at `createRubric`

Neither op reads a number, so `decimals` on either is "is not a recognised field" (12.4). `rowCount` under `cells` takes no `column`.

## 14. Signed formula tree (RULED #93, 2026-12-29; released in 0.45.0)

Ruling #93 (rubric-prd.md §12), hamr; requested by bareloop, shape settled with bareloop, their test 2 passed. A rule such as "Spend at least 5% over its Budget" or "Hinges or Washers under half the reorder level" cannot be signed with fixed ops and AND-only conditions. A closed, typed TREE can. This overrides §3 ("no free formula language") and §4 ("AND only, no OR") for these two ops only. It is not a language: there is no parser, no text, no user code, a closed list of node shapes, signed by the person, and bareguard stays a deterministic checker (it recomputes over caller-given typed rows and compares; it never runs a model and never guesses). Every other op, its `rubricSha` and every verdict are unchanged.

### 14.1 The two ops

`cells` `formula`: `{ id, rule: "cells", table, claim, op: "formula", where?, aggregate?, range?, dateFormats?, decimals?, percentColumns?, tolerance?, lang? }`

- `where` is one boolean node (14.2). It is required unless `aggregate` is present. With an aggregate and no `where`, every row in `range` counts.
- `aggregate` is `{ fn: "count" | "sum" | "average" | "min" | "max", column? }`. `column` is required except for `count`. `count` with no column counts matching ROWS (blank cells do not matter, as `rowCount`, ruling #92); with a column it counts that column's non-blank cells among the matching rows (today's `count`).
- Claim without `aggregate`: `{ rows: integer[] }`, the exact set (red `rows-missing`, `rows-extra`, `rows-duplicated`, as `op: "rows"`). With `aggregate`: `{ value: number }`. A claim carrying both `rows` and `value` is red `claim-malformed`.
- `tolerance` (default 0.005, the existing money tolerance, with today's 1e-9 float slack) applies to the value claim of sum / average / min / max. `count` is exact and row sets are exact: `tolerance` is refused without such an aggregate. Row conditions are always exact.

`table` `formulaAll`: `{ id, rule: "table", table, op: "formulaAll", where, range?, allowEmpty?, dateFormats?, decimals?, percentColumns?, lang? }`. The tree must be true on every row in range. Red `formula-failed` lists the failing row numbers (row numbers only, never cell text). A table with no rows in range is green.

### 14.2 Nodes (closed list)

- Leaves: `{ col: "Spend" }`; `{ num: 20 }` (finite JS number); `{ percent: 5 }`; `{ date: "2026-12-01" }` (ISO, a real calendar day); `{ agg: "count"|"sum"|"average"|"min"|"max", column? }` (the whole table, or the check's `range`; no `where` inside, no nesting; computed once; exact; blanks skipped; `column` follows the `aggregate` rule).
- Math, exactly 2 args: `{ op: "plus"|"minus"|"times"|"divide", args: [a, b] }`; `{ op: "percentOf", pct: { percent: N }, of: <number node> }`; `{ op: "daysBetween", from: <date node>, to: <date node> }` (whole days, `to` minus `from`).
- Compare: `{ op: "gt"|"gte"|"lt"|"lte"|"eq", left, right }`, both numbers or both dates.
- Text: `{ op: "equals", col, text }` (exact and case-sensitive, as today's `equals`); `{ op: "containsPhrase", col, phrase }` (1-100 characters, words joined by ONE space, matched at word edges ignoring case, in Unicode NFC (ruling #94), by the `carriesAny` matcher; the phrase starts and ends with a letter or digit, the `carriesAny` phrase rule, so a phrase ending in a decomposed accent is refused: type it composed); `{ op: "isEmpty", col }`.
- Logic: `{ op: "and"|"or", args: [2 to 16] }`; `{ op: "not", arg }`.

Types are checked at `createRubric`. The top node is boolean. A column is a DATE column when the check signs a `dateFormats` entry for it, else a number column; dates never mix with numbers. A `{ percent }` leaf is allowed only as `pct` of `percentOf`, or as one side of a compare whose other side is `{ col }` of a column listed in `percentColumns`.

`percentColumns: [{ column, as: "fraction" | "points" }]` says how a percent column is written (0.15 is `fraction`, 15 is `points`), one entry per column, at most 50 (as `decimals`). Every entry must be used by such a compare. `decimals` and `dateFormats` apply to the columns the tree reads as numbers and dates; every entry must be used.

Caps: at most 64 nodes and depth 8 (the root is depth 1; every object node counts, `pct` included), 2 to 16 args per `and` / `or`. A bad tree is refused with `e.path` like `where.args[1].left`. Every column named is checked against the header at run time (unknown = `stopped` `check-invalid`).

### 14.3 Evaluation

- EXACT math. Every number cell goes through the exact-decimal grammar (`rubric-decimal.js`, the `"."` and `","` styles of §2 and §12), and the math is exact fractions (BigInt numerator and denominator); compares are exact. A literal is the shortest decimal form of its JS number. A cell whose number has more than 400 digits is unreadable.
- THREE-VALUED. A blank or unreadable cell, or a divide by zero (a zero divisor, whatever the other side is), makes a comparison UNKNOWN. `not(unknown)` is unknown; `and` / `or` are Kleene (false AND unknown = false, true OR unknown = true). `isEmpty` is never unknown; `equals` and `containsPhrase` on a blank cell are unknown. A row matches only when the tree is TRUE.
- An `{ agg }` leaf over no values: `sum` and `count` are 0; `average`, `min`, `max` are UNKNOWN (a blank cause). An unreadable cell in the aggregate column makes the leaf UNKNOWN (an unreadable cause). `min` / `max` are numbers only.
- The top-level `aggregate`: `sum` and `count` over no rows are 0; `average`, `min`, `max` over no values are red `no-values`; an unreadable cell in the column, on a matching row, is red `unreadable-cell` (as `sum` today). Blank cells are skipped.
- BAD and deciding is RED; BLANK is quiet. An unreadable cell or a divide by zero is BAD. When it is behind a row's UNKNOWN result it makes the check red, as an unreadable cell in a `where` condition does (§2): `unreadable-cell` (items `row:column`; for an `{ agg }` leaf, the unreadable cells of the aggregated column) and `div-zero` (items = row numbers, the `rowMath` word). This holds for every claim, with or without `aggregate`, and for `formulaAll`. A BAD value in a branch the other side decides (`or(true, bad)`, `and(false, bad)`) is harmless. A blank is never listed. The one opt-in exception is §15.
- `formula`: an unknown row does not match; it is reported in the marks (14.4). A row unknown only because of blanks is not red.
- `formulaAll`: a FALSE row is red. An UNKNOWN row is red unless `allowEmpty: true` AND every cause of the unknown is a blank cell (or an aggregate with no values); an unreadable cell or a divide by zero among the causes is always red. A row that is TRUE is green. `formula-failed` lists every failing row; `unreadable-cell` / `div-zero` say why for the BAD ones.
- `stopped` as today: table missing or invalid, sha mismatch, a check invalid at run time.
- WORK LIMIT (ruling #93 amendment). Before any math the check is estimated, in units of about one simple node on one row, from the rows in range, the tree and the cell lengths; never a clock. Each row pays 1 per node plus 1 per 100 digits that node can hold; each column read as a number or date, and each distinct aggregate (`fn` + `column`), pays once over the rows (more per character inside an aggregate); `containsPhrase` pays for its column's text, and combining marks in it are charged extra. Above 5,000,000 units: red `formula-too-large` with `measured` and `limit`, no marks, nothing partial. `checkTables` does not estimate work; `formulaRows` and `runTableChecks` (for `formulaAll`) do. Each distinct aggregate is computed once and each cell read or folded once per row and column.

### 14.4 Marks

`StepResult.full.matches = [{ check, rows: [...], unknown: [...], rowsTotal?, unknownTotal? }]`, one entry per formula check that evaluated (`rows` = rows where the tree is TRUE, or every row in range with no `where`; `unknown` = rows where it is unknown), present on green and red, absent when there is none. At most 100,000 row numbers over the whole call; a cut list carries `rowsTotal` / `unknownTotal` (the `skipped` cells of 15.3 are counted apart). Never in `gaps`, the audit or the humanChannel; never cell text.

### 14.5 Helpers

- `formulaRows(check, tables, inputs?)`: pure, never throws, the SAME evaluator as the check. `{ ok: true, rows, unknown, bad, value? }` (plus `skipped` when the check signs `unreadable`, §15.3). `bad` is the typed form of the red items: `{ row, column, kind: "unreadable" }` and `{ row, kind: "divide-by-zero" }`. `value` only with an aggregate, omitted when `bad` is not empty or the check would be red `no-values`; `ok` stays true or `{ ok: false, kind: "table-invalid" | "sha-mismatch" | "check-invalid" | "formula-too-large" }`, and since ruling #97 (unreleased) `{ ok: false, kind: "no-result" | "merged-cell", bad }` (§17.4). `inputs` is the spec's `inputs` list: with it, a table that does not hash to its signed sha256 is `sha-mismatch`; without it the hash is not checked. A table over the size caps is `table-invalid`.
- `groundedLiterals(check, text, words?)` walks a formula tree. Every `{ num }`, `{ date }`, `{ percent }`, `text` and `phrase` must be in the person's words (text and phrase at word edges ignoring case; kind `"text"`; a phrase is looked for in Unicode NFC, `equals` text and number words as stored, ruling #94). Formula trees only: a number written with `%` grounds only a `{ percent }` leaf, and a `{ percent }` leaf is grounded only by a `%` form (or a word entry). `words` is the CALLER's number words, `[{ word: "half", percent: 50 }, { word: "twice", num: 2 }]`: an entry grounds only in its role (a percent entry only a `{ percent }` leaf, a num entry only a direct argument of `times`), and the word must be in the text at word edges; bareguard keeps no word table. Dates as written ("1 December 2026") ground only when the check signs `lang` (en de fr es it pt nl, the #68 month tables and date forms); a written date's digits are then not bare numbers. Absent `lang` = ISO only. The literals of other checks are read exactly as before. `equals` text GROUNDS ignoring case but MATCHES exactly, so a case mismatch gives `{ rows: [] }`: show the rows to the person.
- `checkSchema` offers the tree only with the opt-in arg `formula: true`: the ops `formula` / `formulaAll`, their fields, `where` as `anyOf` the condition list or one node, and `$defs` / `$ref` (it cannot express types, depth or node count; `createRubric` checks those). Absent or `false` the output is byte-identical to 0.44.0, so a caller whose provider rejects `$defs` or recursion is unaffected. `rubricVocabulary` lists the two ops either way, so a caller that builds a prompt or accepts ops from the vocabulary must take the op list from the schema's `op` enum.

### 14.6 SemVer surface (0.45.0)

The ops `cells.formula` and `table.formulaAll`; the check fields `where` (tree form), `aggregate`, `percentColumns`, `lang` and their keys; the node shapes and `op` names of 14.2; the caps (64, 8, 2-16, 400 digits, 50 `percentColumns`); the unknown rules of 14.3; the work limit of 5,000,000 units; the gap kinds `formula-failed` and `formula-too-large`; `full.matches` and its keys; `formulaRows` and its result shape; the third argument of `groundedLiterals` and the missing kinds `percent` and `text`; the `checkSchema` argument `formula` and the `$defs` form it emits.

## 15. Leaving out a row with an unreadable cell (RULED #95, 2026-12-31; released in 0.46.0)

Ruling #95 (rubric-prd.md §12), hamr; requested by bareloop as BG-7. One `#N/A` among 100 rows made a list check red `unreadable-cell`. A check may now sign that such a row is left out of the expected rows and named. The danger to keep out: an unreadable cell is also the only warning that the signed FORMAT is wrong (a DD/MM sheet signed MM/DD: `25/12/2026` is unreadable while `03/12/2026` reads wrong), so only cells that cannot be a number or a date in another format may be left out. A check without the field has the same verdict, gaps, `full`, `formulaRows` result and `rubricSha` as in 0.45.0.

### 15.1 The field

`unreadable: "skip"`, optional, on `cells` `formula` only. The person consents to it; the caller sets it, a drafter does not (`rubricVocabulary` lists it, `checkSchema` never offers it, with or without `formula: true`). `createRubric` refuses, with `e.path` at `unreadable`: any other value; the field beside `aggregate` (a left-out row would change the value); the field when an `{ agg }` leaf is anywhere in `where` (it reads the whole column). On every other op, `formulaAll` included, it is "is not a recognised field".

### 15.2 Which rows are left out

A row is SKIPPED when all of these hold:

1. the tree is undecided on it;
2. at least one deciding cause is an unreadable cell;
3. every deciding unreadable cell is skippable: it holds no digit of any script (`\p{N}`, so `½` and Arabic digits count), or is exactly `#DIV/0!` after trimming. There is no word list: `#N/A`, `n/a`, `TBD`, `-`, `#VALUE!` are skippable; `25/12/2026`, `1.250,50`, `USD 5`, `(500)`, `12%`, `2026-12-01 10:00` are not;
4. no divide by zero is among the deciding causes;
5. every column of those cells has at least one cell in the rows in `range` that reads as its number (in its `decimals` style) or date (in its `dateFormats`).

A blank among the causes does not stop a skip. A row that fails any of 2 to 5 is as before: ALL its deciding unreadable cells and divide-by-zero are listed, red `unreadable-cell` / `div-zero`.

### 15.3 Claim and results

A skipped row does not match: a claim naming it is red `rows-extra`, leaving it out is green. It stays in `unknown`.

Only when the check signs the field:

- `formulaRows` returns `skipped: [{ row, column, kind: "unreadable" }]`, the item shape of `bad` and in its order (row, then column as in the table), `[]` when none. A skipped cell is not in `bad`.
- that check's `full.matches` entry has the same `skipped` list, at most 100,000 cells over the call, counted apart from the 100,000 row numbers of 14.4, with `skippedTotal` when cut.

Never in `gaps`, the audit line or the humanChannel ask; never cell text. BLANK cells are not in `skipped`. With this field, a row in `unknown` that is named by neither `skipped` nor `bad` of `formulaRows` was left undecided by blank cells alone (no unreadable cell or divide by zero decided it). `full.matches` has no `bad`, so use `formulaRows` to tell these rows apart.

### 15.4 Known limits

- Only cells read as a number or a date count. An error text in a text test is DECIDED, as before: `not(containsPhrase(Status, "cancelled"))` matches a row holding `#N/A`, and `isEmpty` says it is not empty, so `skipped` does not name it.
- Words that mean a number ("two thousand"), or `-` used for zero, hold no digit: they are skipped and named. The caller must show the skipped cells to the person.
- Skipping can remove the only red on a sheet whose signed format is wrong but whose other cells all still read. `1.250` / `#N/A` / `1500`, rule `> 1000`, no `decimals`: `1.250` reads as 1.25, the `#N/A` row is skipped, and a claim of the `1500` row alone is green; without the field the `#N/A` row made it red. The same holds for a date column signed in the wrong day/month order when no day is above 12. The misread itself is not new (`1.250` / `1500` alone is green the same way), so the caller must sign the right `decimals` / `dateFormats`.

### 15.5 SemVer surface (0.46.0)

The check field `unreadable` and its value `"skip"`; the skippable rule of 15.2; `skipped` on `formulaRows` and `full.matches`; `skippedTotal`.

## 16. The answer without a claim, and exact sums (RULED #96, 2027-01-02; unreleased)

Ruling #96 (rubric-prd.md §12), hamr; requested by bareloop as BG-8. A harness that writes a report needs the figures themselves, not only a verdict on a worker's figures. Every `rubricSha` is unchanged and no check gains a field.

### 16.1 `cellsAnswer(check, tables, inputs?)`

Every `cells` op, no claim, never throws. It is the grading evaluator without the compare step: each op has one compute step, which grading follows with the compare and `cellsAnswer` does not. There is no second evaluator. `inputs` is as in `formulaRows` (§14.5).

Success is `{ ok: true, answer, blank, tied?, unknown?, skipped? }`. `answer` is the claim shape of the op with every form filled and nothing cut:

| Op | `answer` |
|---|---|
| count, countEmpty, countIf, rowCount, uniqueCount, sum, sumIf, average, averageIf, median, min, max, percentOfTotal, daysBetween, daysSince with `cell`, formula with `aggregate` | `{ value: number }` |
| found | `{ value: boolean }` |
| lookup | `{ value }`: a number for `valueKind` number, else the cell's own text |
| earliest, latest | `{ value }`: the cell's own text, from the first row that holds the date, so it is valid as a claim |
| rows | `{ rows }`, plus `keys` when `keyColumn` is signed (`keys[i]` belongs to `rows[i]`) |
| formula without `aggregate` | `{ rows }` |
| topN | `{ rows, values }` |
| duplicates | `{ values, rows }`: values first seen first, rows ascending; the two are not paired |
| groupTotals | `{ totals: [{ group, total }] }`, in the order of each group's first counted row |
| band, daysSince with `column` | `{ bands: { "<row>": name } }`, `{ days: { "<row>": n } }` |

topN: `values` always holds all n, best first. When the rows tied at the cut all fit, `rows` holds all n, best first, `rows[i]` matches `values[i]`, and there is no `tied`. When they do not fit, `rows` holds only the rows that certainly belong (it may be empty), `tied: { rows, take }` names the tied rows in sheet order (the certain rows plus any `take` of them is a complete answer), and the `values` from index `rows.length` on all equal the cut. With `ties: "all"` every tied row is in `rows`, which can then be longer than `values`, and there is no `tied`.

`blank`, always an array of ascending row numbers: the rows whose cell in the op's OWN column was blank and so was not counted, among the rows the op looks at (the matching rows when it has a `where`; every row in range for percentOfTotal; the aggregated column for formula). It is `[]` for the ops with no such column: countIf, countEmpty, rowCount, rows, found, lookup, daysBetween, daysSince with `cell`. A blank in a `where` column is never listed. A formula answer also has `unknown` and, when the check signs `unreadable`, `skipped`, as `formulaRows` gives them.

No answer is `{ ok: false, kind, ... }` with no figure and no partial list:

| `kind` | Fields | When |
|---|---|---|
| `check-invalid` | | not a `cells` check as `createRubric` would accept it (`id` is not validated), hostile or unclonable input, a column or row the table does not have, an unreadable `inputs` |
| `table-invalid` | | the table is missing or malformed |
| `sha-mismatch` | | `inputs` names the table with another sha256 (without `inputs` the hash is not checked) |
| `no-result` | `bad: [{ row, column }]` | a column the check reads holds a `none` cell (§17.4); nothing is computed |
| `merged-cell` | `bad: [{ row, column }]` | the same for a `merged` cell; when there are both, `no-result` is given |
| `written-differently` | `bad: [{ row, column }]` | a column the check reads as text holds a number or date written another way (§17.9); nothing is computed; `no-result` and `merged-cell` win |
| `table-too-large` | `measured`, `limit` | over the size caps (`formulaRows` calls this `table-invalid`) |
| `formula-too-large` | `measured`, `limit` | over the formula work limit (§14.3) |
| `unreadable-cell` | `bad: [{ row, column }]` | every unreadable cell the check reads, by row then column, with no cap; it wins over the kinds below. For `rows` with `valueKind: "number"` this includes an unreadable key cell |
| `div-zero` | `rows` | formula rows dividing by zero |
| `no-values` | | average, averageIf, median, min, max, earliest, latest, or a formula average, min or max over no values; percentOfTotal with a total of 0 |
| `value-overflow` | `rows` (groupTotals only: the first row of each such group) | the computed value is too large to be a number |
| `fewer-than-n` | `measured`, `limit` | topN with `measured` numbers and `n` = `limit` |
| `lookup-not-unique` | `measured` | the key matches `measured` rows |
| `lookup-unreadable` | `rows` | the found cell is not a number or a date |
| `empty-operand` | `rows` | band or daysSince rows with a blank cell and no `allowEmpty` |
| `no-band` | `rows` | rows in no band; when `empty-operand` also applies, that one is given |

Every form of an `ok` answer is green in `checkStep` on the same table (a topN tie: `rows` plus the first `take` tied rows), as long as no claimed list or map passes the 100,000 entries a claim may hold. That is ONE form at a time: for topN (`{ rows, values }`) and `rows` with `keyColumn` (`{ rows, keys }`), handing the whole `answer` object in as the claim is red `claim-malformed` (`duplicates` takes both its forms together). An answer can be longer than that.

### 16.2 Exact sums

`sum`, `sumIf`, `average`, `averageIf`, `groupTotals`, `percentOfTotal` and the mean of the two middle values of `median` are computed in exact decimal math on the cells' text and converted once, to the nearest JS number, at the end. Cells are put in `median` order by the double they read as; among cells that read as the same double, sheet order decides which is the middle one. The compare with the claim and its tolerance are unchanged. Which cells are readable is unchanged; a number cell of more than 400 digits enters a sum as the double it reads as. `min`, `max`, `topN`, `lookup`, conditions, `rowMath` and `diff` are as before, and so are the formula ops (already exact).

**Grades that change** compared with 0.46.0. All need numbers that floating point cannot hold or rounds, or a total too large for one:

- Large cells that cancel out: `1e16`, `1`, `-1e16` sums to 1 (was 0). So a claim of 0 that was green is now red.
- Cells with more digits than a double keeps (about 17 significant digits), where the difference shows: `10000000000000001` and `-10000000000000000` sum to 1 and have median 0.5 (both were 0).
- A running sum that overflowed although the true sum fits is now compared (was `value-overflow`).
- `average` and `averageIf` of cells whose total is too large to be a number now give the mean (was `value-overflow`). `sum` of the same cells is still `value-overflow`, and so is `percentOfTotal`.
- `percentOfTotal` with a true total of 0 (`0.1`, `0.2`, `-0.3`) is `no-values` (a percent of the leftover float noise was computed). The reverse also happens: a total that floating point read as 0 but is not (the two cancel cases above, or cells below the smallest double) now gives a percent (was `no-values`).
- With a signed `tolerance` near 0, cells that cancel to a small number: `100000000.01` and `-100000000` sum to 0.01, which is now green, and the float leftover `0.010000005...` is now red.

`full.expected` shows the exact figure too, so its `value` or `total` can differ from 0.46.0 in the last digits with no change of verdict.

### 16.3 `full.expected` lists

Verdicts and gaps are unchanged. topN's `rows` dropped the tied rows when they fitted exactly (cells 9, 5, 5, 1 with `n: 3` gave one row); it now holds all n, and with `ties: "all"` every tied row, with `tied: null`. Lists are still cut at 200, but a cut list now says so everywhere: `totalsTotal`, `valuesTotal`, and `rowsTotal` inside `tied` are new. `earliest` and `latest` stay ISO there.

### 16.4 SemVer surface (unreleased)

`cellsAnswer`, its result shape and its `kind` values; exact sums; the new `full.expected` keys and the topN `rows` rule.

## 17. Tables with typed cells (RULED #97 and #98, 2027-01-02; unreleased)

Ruling #97 (rubric-prd.md §12), hamr; asked by him after talks with bareoffice and bareloop. bareoffice reads an Excel sheet as a table whose cells know their kind. bareguard takes that table as it is. There is no dependency in either direction, no check gains a field, and every `rubricSha` and every result on a table of plain strings is unchanged.

### 17.1 Input

`opts.tables[name]`, `tableSha`, `cellsAnswer`, `formulaRows`, `checkTables`, `runTableChecks` and `tableText` also take bareoffice's `table()` shape:

```
{ headerRow, header: [cell], rows: [{ rowNumber, cells: [cell] }] }
cell = a string, or { text, kind, formula? }
```

A string counts as kind `text`. `formula` and any other field are not read. `text` is a string and `kind` one of:

| `kind` | `text` | Means |
|---|---|---|
| `text`, `bool`, `error` | any | read as that string, as today |
| `number` | not blank and finite under `Number()` | a stored number |
| `date` | any | a stored date or time |
| `empty` | `""` | a blank cell |
| `none` | `""` | a formula with no stored result |
| `merged` | `""` | a cell covered by a merged area |

Anything else is `table-invalid` (`tableSha` gives null). Each property is read once.

### 17.2 One step from cells to strings

Before a check runs, one step turns the table into strings in the formats that check signs, and every op then works as it always has. Grading, `cellsAnswer`, `formulaRows` and `tableText` use the same step. A table of plain strings passes through untouched.

- `number`: written out in full (`1e-7` reads `0.0000001`, `1e+21` has its 21 zeros). In a column signed `decimals` `","` the point is a comma, so 1.125 stays 1.125. Text written any other way (`" 5 "`) means the number `Number()` reads.
- `date` that is a plain real `YYYY-MM-DD` day: written in the column's signed `dateFormats`, so an answer comes in the signed format and is valid as a claim; as it is when the column has none. A date with a time, and a time alone, are never rewritten, so they are unreadable in a date column.
- The kind wins over the column: a `date` cell is unreadable in a number column and a `number` cell in a date column.
- `text`, `bool`, `error`: their text. Text `"1.250,50"` still follows the signed style; `#N/A` is unreadable as a number.
- `empty`: blank.

Writing numbers out counts toward the 16 MiB cap (`table-too-large`).

### 17.3 Headers, blank rows and size

`headerRow` is what marks the office shape. When it is given it must be an integer >= 1 (`null`, which bareoffice gives for an empty sheet, is `table-invalid`, as is an empty header list) and every row comes after it. Then:

- The rows missing between `headerRow` and the last row are put back as blank rows, so a sheet and its CSV give the same `rowCount`, `countEmpty` and `noEmptyRows`. They count toward the 500,000 cells, and the size is checked before any is built.
- Header names may be empty or repeated. A check that names a repeated column is `stopped` `check-invalid` (`checkTables`: `not-a-column`). A `diff` needs unique names in both tables (`stopped` `table-invalid`; `checkTables`: `unreadable-table`).
- A header cell is a name: its kind changes nothing and it is never rewritten. A `none` or `merged` header cell is an empty name.

Without `headerRow`, duplicate headers are refused and gaps in `rowNumber` are left as gaps, as before.

### 17.4 Cells with nothing to read: `no-result` and `merged-cell`

A `none` or `merged` cell is never read as blank. When a column the check reads holds one, nothing is computed and no claim is read:

| Cell kind | Gap and answer kind | The person's fix |
|---|---|---|
| `none` | `no-result` | open the file in Excel and save it |
| `merged` | `merged-cell` | unmerge the cells and fill in the value |

- What is read: the check's columns, in the rows in `range`; for `from`, `to` and `cell` only the addressed cell; for `diff` every column of both tables, and for `rowsAdded` / `rowsDeleted` only the key column. `rowCount` and `noEmptyRows` read no column, and a row holding such a cell is not an empty row.
- It does not matter that a `where` would have left the row out, and `unreadable: "skip"` never skips it.
- Grading: red with one gap per kind, `no-result` first, `items` as `"row:Column"` in table order (20 shown, `itemsTotal` past that). For a `diff` the item names its table, `"before:3:Column"` / `"after:3:Column"` (the prefix style of `key-not-unique`), the before table's cells first.
- `cellsAnswer` and `formulaRows`: `{ ok: false, kind, bad: [{ row, column }] }`, uncapped, table order. With both kinds they give `no-result` with only its own cells.

Example: "North" merged over rows 2 to 4 is in row 2 only. A `sumIf` of Sales where Region is "North" would take one row of three and look right. With `merged` cells it is red `merged-cell` for rows 3 and 4.

### 17.5 The hash

`tableSha` of a table of plain strings is unchanged. A `text`, `bool`, `error` or `empty` cell hashes as the same string. A `number`, `date`, `none` or `merged` cell goes in as a `[kind, text]` pair, which no string can spell, so `"5"` the text, 5 the number and `"5"` the date all differ. Blank rows put back are hashed like any row. `formula`, `headerRow` itself and header kinds are not in the hash. The same table gives the same hash after `JSON.stringify` and `JSON.parse`.

### 17.6 `tableText(table, { dateFormats?, decimals? })`

The step of 17.2, exported, to read or print a typed table.

`{ ok: true, header: string[], rows: [{ rowNumber, cells: string[] }], noResult: [{ row, column, index }], merged: [{ row, column, index }] }`. Blank rows are put back, numbers and dates are in the formats given (`YYYY-MM-DD` and `"."` where none is given), and `none` and `merged` cells are `""`. The two lists hold every such cell of EVERY column, by row then column; `column` is the header text, which may be empty or repeated, so `index` (from 0) says which column. A table of plain strings comes back with equal content and both lists empty.

The options are checked by `createRubric`'s own rules for `dateFormats` and `decimals`. It never throws:

| `kind` | Fields | When |
|---|---|---|
| `check-invalid` | | options that are not a plain object, another key, a list `createRubric` would refuse, a column in both lists, or a column the table lacks or has twice |
| `table-invalid` | | the table is missing or malformed |
| `table-too-large` | `measured`, `limit` | over 500,000 cells or 16 MiB of text, blank rows and written-out numbers included |

**For reading and printing only. Give the checks the ORIGINAL table: in this text a `none` or `merged` cell looks blank.** When both lists are empty, and header names are unique, a check gives the same result on `{ header, rows }` from `tableText` with its own formats as on the typed table (their `tableSha` differs, so sign the one you pass), except that only the typed table can be red `written-differently` (§17.9): in plain strings the kinds are gone.

### 17.7 Known limits

bareguard cannot see these:

- A group name written once with plain blank cells below it (not merged): the rows below are blank.
- A merge in the header ("Sales" over A1:B1) leaves the second column with no name, so a `sum` of "Sales" adds column A only and is green; unmerge the header and name each column.
- A row whose only non-blank cell is `merged` is not an empty row (§17.4), so `noEmptyRows` is green for it, while the same row with a plain blank cell is red `empty-rows`.
- A formula's stored result may be old; a save can change `TODAY`, `RAND` or a stale value.
- A number is the STORED value, not the rounded one Excel shows (`0.30000000000000004`).
- Total rows are rows like any other, and so are hidden and filtered rows.
- A currency or unit held only in the number format.
- Two tables on one sheet.
- Names that differ by a space or by case are different names.
- A title above the header, when `headerRow` is not passed to bareoffice.
- Numbers stored as text are counted, though Excel's `SUM` leaves them out.
- A date with a time is unreadable in a date column (common in exports).
- A column of only real dates reads under every signed format, so a format detector must look at `kind`.
- A `diff` compares the strings, so a number 5 that became the text "5" is not a change. Of a `diff`, `written-differently` (§17.9) covers only the `where` of `newColumnRule`: not its key alignment, `exceptKeys` or the cell compare.
- **A date shown as a month, a month with a year, or a weekday ("June", "Jun-26", "Monday") is not recognised** (hamr's decision). A text check for it can find nothing, and a claim of nothing is then green. Write a date check as a date, not as text, with `dateFormats`: `dateOn` for ONE day, `dateBetween` for a span. A month such as June is a `dateBetween` range WITH a year, so this is not a one-for-one swap.
- **A length of time is not recognised either** (hamr: handled later). A cell shown as "36:00" (`[h]:mm`) is a stored number of days (`1.5`), so a `sumIf` where it equals "36:00" is 0 and a claim of 0 is green. Compare the stored days (36 hours is `1.5`), not the shown text; `sum` of such a column adds days, not hours.
- A word that is a currency code, written before a number ("TRY 5"), reads as money, so it can be red against a stored 5.
- `written-differently` (§17.9) also does not read: unit words ("5 kg", "Week 12"), a year alone, a day and month without a year, ordinals ("4th"), "de" in a Spanish long date, a date inside longer text, a time after the date, scientific notation ("1.25E+11"), fractions ("1 1/4"), "-" for zero, currency marks that are not a symbol or an ISO code ("kr", "Rs"), or a number format that shows words. Two number cells that are both SHOWN as 0.30 but stored differently are still two values.
- `written-differently` can be red where the text was right: `15` is red against a stored 15.2 even when a 15 cell exists. Compare as a number or date (`eq`, `dateOn`) instead.

Not built: a count of formula cells (the harness holds the table and can count), a total-row guess, reading CSV, and any Word code. A Word file needs none: join its paragraphs with `"\n"` and use that text as a `cited` source.

### 17.8 SemVer surface (unreleased)

The typed cell form and its eight kinds; `headerRow` and what it turns on; the conversion of 17.2; the gap kinds `no-result` and `merged-cell`; the hash of typed cells; `tableText`, its result shape and its `kind` values; the gap and answer kind `written-differently` and what it reads (§17.9, may get narrower).

### 17.9 Written differently: `written-differently` (RULED #98, 2027-01-02; unreleased)

Ruling #98 (rubric-prd.md §12), hamr; agreed with bareloop and bareoffice. A `number` or `date` cell reaches a TEXT compare as its stored string (`1250`, `2026-03-04`). People write what the sheet shows (`1,250`, `04/03/2026`). That silently matched nothing: a `sumIf` of 0 was green where the true sum was 5, and `noDuplicates` was green on the number 2 beside the text `2.00`. Such a check is now red. Nothing is ever matched by value and nothing is guessed.

**The test.** A text "could be" a stored cell when the string the check sees for that cell (after §17.2, so signed `dateFormats` and `decimals` are already applied) is NOT the text, and under at least one reading the text is that cell's value as shown. A blank text never counts.

- Number readings: outer spaces; spaces (no-break and narrow no-break too) and apostrophes between digits; a leading or trailing minus or plus; brackets as negative; a currency symbol and an ISO 4217 currency code (upper case, from the runtime's own list), at most one of each, before or after; `%` (the value and the value / 100); either `.` or `,` as the decimal mark with the other as thousands mark (`1,250` is 1250 and 1.25; lakh grouping `12,34,567` too); leading zeros.
- A signed format settles the reading. When the check signs `decimals` for the column and the text reads under that decimal mark, only that mark is read (under `","` the text `1,250` is 1.25, not 1250, and `1.250` is 1250; under `"."` `1,250` is only 1250); a text that does not read under it at all (`12.5` under `","`) keeps both marks. When it signs `dateFormats` for the column and the text reads as a real day in that format, it means that day only, with no other day order; a text that does not read in the format keeps every reading. A column with no signed format keeps every reading. This holds for signed texts, phrases and text cells alike.
- Rounding: a text with d decimals is any number that rounds to it at d decimals, halves going either way (`33.33` is 33.333333333333336; `1250` is 1250.4; `15%` is 0.1512).
- Date readings: day, month and year in numbers, in both day orders and year first, separated by `/` `.` `-` or a space, 1 or 2 digit day and month, 2 or 4 digit year (a 2-digit year is any century); day, month name, year and month name, day, year, with the month names and short forms of every built-in language (`en de fr es it pt nl`). A date cell with a time counts as its day. A time alone has no day.

**Not recognised.** A date shown as a month, a month with a year, or a weekday ("June", "Jun-26", "Monday"): a text check for it can find nothing and a claim of nothing is green. Write a date check as a date, not as text, with `dateFormats`: `dateOn` for ONE day, `dateBetween` for a span. A month such as June is a `dateBetween` range WITH a year, so this is not a one-for-one swap. A length of time is not recognised either: "36:00" is stored as `1.5` days, so compare that number, not the shown text. The other forms not read are in §17.7.

**`found`.** A text `needle` is not red when some cell in the rows in `range` is exactly that string, as `found` itself compares it: "true" is right then, whatever else the column holds (text "€8" and the number 8, needle "€8").

**Where.** Only `number` and `date` cells count, only in the rows in `range`, and only in columns the check reads as text. A table with none of those cells is handled exactly as before.

| Read as text | What is tested | `bad` names |
|---|---|---|
| `where` `equals`, formula `equals`, `found` with a text needle that no cell is exactly, `lookup` `keyValue` | the signed text against each number or date cell of that column | those number or date cells |
| `duplicates`, table `noDuplicates`, `uniqueCount` as text, `groupTotals` `groupColumn`, `rows` `keyColumn` as text | each text cell of the column against its number and date cells | those text cells |
| formula `containsPhrase` | see below | every number and date cell of the column |
| `diff` `newColumnRule` `where` `equals` | the signed text against each number or date cell of that column of the `after` table | those cells |

`containsPhrase` compares in its own folded form (case, NFC, spaces), so a cell that folds to the phrase is the same spelling. It is red when the phrase could be a number or date cell of the column; or the column holds a number cell and the phrase reads as a number but is not plain digits (a currency, thousands marks, leading zeros; the point is a comma in a column signed `decimals` `","`); or the column holds a date cell and the phrase reads as a date that is not in the column's signed format (`YYYY-MM-DD` when none is signed).

It does not matter that another condition would have left the row out. Of a `diff`, only the `where` of `newColumnRule` is tested (§17.7).

**Results.** Found before any claim is read or anything is computed, after `no-result` and `merged-cell`, which win. Grading: red, one gap, `items` as `"row:Column"` (for a `diff`, `"after:row:Column"`) in table order, 20 shown with `itemsTotal` past that. `cellsAnswer` and `formulaRows`: `{ ok: false, kind: "written-differently", bad: [{ row, column }] }`, uncapped. The fix is to write the text the stored way, or, where the text is already that (a plain `15` beside a stored 15.2), to compare as a number or date (`eq`, `dateOn`) instead of as text.

**Cost.** Linear in the cells for signed texts (the number of signed texts is capped); a column compared with itself sorts its numbers once and searches them, so n log n. Texts over 64 characters are not read: every form above is shorter.

This gap may get NARROWER in a later release (a reading that turns out to be noise can be dropped).
