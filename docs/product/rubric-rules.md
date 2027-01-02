---
type: product
title: "Rubric rules: what each one checks"
status: reference
---

# Rubric rules: what each one checks

One page, every rubric rule: what it checks, its key fields, a tiny example, and what makes it red or stopped. Short on purpose.

- Exact field shapes, bounds and defaults: `rubricVocabulary` (frozen export; generate from it, don't hand-copy).
- Full contract: [rubric-prd.md](rubric-prd.md) (laws, §4 check shapes, §7 gaps). The table rules: [cells-prd.md](cells-prd.md).
- Every check also has `id` (unique in its checkpoint) and optional `text` (the signer's note; never decides). Examples below omit `text`.
- **red** = the output failed the check (the worker gets the gap). **stopped** = the instrument failed (the runner gets a `fault`; the worker gets nothing; not counted as a red).
- Signed phrases, section names and `in`/`notIn` values are never clipped in a gap.

## Always on

### `happened`
The output exists: a non-empty string, or an object with at least one own key. Not listed in a spec; it always runs and cannot be switched off.
- Red (gap `kind`): `empty`, `wrong-type` (not a string or object), `unreadable`. It short-circuits: when it is red, no other check runs.

## Size

### `nonEmpty`
A named field has content (non-blank string, non-empty array, object with a key).
- Fields: `field`.
- Example: `{ id: "has-title", rule: "nonEmpty", field: "title" }`
- Red: `missing`, `unreadable`, `empty`, `wrong-type`.

### `maxWords` / `minWords`
The field's word count is at most / at least `value`. A leading `#` run is not a word unless `strict: true`.
- Fields: `field`, `value`, `strict?`.
- Example: `{ id: "short", rule: "maxWords", field: "text", value: 120 }`
- Red: `over` (max) / `under` (min), with `measured` and `limit`; also `missing`, `unreadable`, `wrong-type`.

### `maxLines`
Non-empty line count is at most `value`.
- Fields: `field`, `value`.
- Example: `{ id: "brief", rule: "maxLines", field: "text", value: 10 }`
- Red: `over`; also `missing`, `unreadable`, `wrong-type`.

### `listItems`
The field holds EXACTLY `value` outer list items (ruling #73; a fwdloop ask). No `strict`.
- Fields: `field`, `value`.
- Item line: the text is split into lines, each line trimmed at both ends. It is an item when it starts with `-`, `*`, `+` or `•`, then one or more spaces or tabs, then non-empty text; or with ASCII digits, then `.` or `)`, then one or more spaces or tabs, then non-empty text (the same ordered shape the forgiving heading match accepts). Not items: plain lines, `**bold**`, `---`, `***`, `-x`, a lone `-`, `1.5 x`, `1.Work`, `2024 results`, `1.`, `a) X`. Bullet and number marks count alike.
- Outer: indent is the number of leading characters JS `trimStart` removes (space, tab and NBSP each count 1; tabs are not expanded). The outer items are the item lines whose indent equals the smallest indent among all item lines; a line that is not an item never sets that indent. So `"\t- a\n  - b"` is 1 (indent 1 is smaller than 2), deterministic but mixed tab/space lists are best avoided. `1. Job\n   - detail` is 1.
- Limits: it reads lines, not markdown. A list-marker line inside a ``` fence counts as an item (`"- a\n- b\n- c\n```\n- d\n```"` with `value: 3` is red `over`, `measured: 4`); a block-quote line (`> - a`) is not an item. `value` is an integer >= 1, so "exactly 0 items" cannot be signed (`createRubric` throws). Only a space or tab may follow the mark: a no-break space (U+00A0) after it (common in lists pasted from Word or the web) makes the line not an item. Lines break on `\n` and `\r\n` only; a lone `\r` (also U+2028, U+000B) is not a line break, so `"- a\r- b\r- c"` is one line and `measured` is 1.
- Example: `{ id: "jobs", rule: "listItems", field: "text", value: 3 }`
- Red: `under` (`measured` < `limit`, `direction: "at-least"`) and `over` (`measured` > `limit`, `direction: "at-most"`); 0 items is `under` with `measured: 0`. A missing, unreadable or non-string field is `missing`, `unreadable`, `wrong-type` with `limit` only and NO `direction` (an exact count is neither bound).
- Cost: one pass over the lines; each line is trimmed once and examined by a fixed-length look at its start. No regex on the text and no rescan, so the work grows in proportion to the field length.

### `maxListItems`
The field holds AT MOST `value` outer list items (ruling #81; asked by bareloop and fwdloop). Inclusive. No `strict`.
- Fields: `field`, `value`.
- Counting is exactly `listItems`'s: the same item line and the OUTER reading only, so sub-bullets never count (3 outer items with 4 sub-bullets is 3).
- A field with no list at all is 0 items, which is green: 0 <= `value`. There is no "no list" red; to require a list, pair it with `minListItems` `value: 1`.
- `value` is an integer >= 0. `value: 0` is allowed here (and only here) and means "no bullets"; a negative or non-integer value makes `createRubric` throw.
- Example: `{ id: "bullets", rule: "maxListItems", field: "text", value: 5 }`
- Red: `over` (`measured` > `limit`, `direction: "at-most"`); also `missing`, `unreadable`, `wrong-type`, which carry `limit` and `direction`. Inclusive bounds only: the "more than" / "fewer than" conversion is the caller's.
- Cost: one linear pass, as `listItems`.

### `minListItems`
The field holds AT LEAST `value` outer list items (ruling #81). Inclusive. No `strict`.
- Fields: `field`, `value`.
- Counting is exactly `listItems`'s (outer items only; see `listItems` and `maxListItems`).
- `value` is an integer >= 1 (`value: 0` would always be green, so `createRubric` throws); a negative or non-integer value throws too. Zero items against `value: 1` is red `under` with `measured: 0`.
- Example: `{ id: "bullets", rule: "minListItems", field: "text", value: 3 }`
- Red: `under` (`measured` < `limit`, `direction: "at-least"`); also `missing`, `unreadable`, `wrong-type`, which carry `limit` and `direction`.
- Cost: one linear pass, as `listItems`.

### `maxParagraphs`
The field has at most `value` paragraphs (ruling #77; a bareloop ask). No `strict`.
- Fields: `field`, `value` (integer >= 1).
- A line is blank when `trim() === ""` (NBSP and other Unicode whitespace count as blank). A paragraph is a maximal run of non-blank lines, so a heading attached to text is one paragraph and a heading, a blank line, then text is two. Leading, trailing and repeated blank lines add nothing; an empty string is 0. Lines break on `\n` and `\r\n` only; a lone `\r` is not a line break, so `"a\r\rb"` is one paragraph.
- Example: `{ id: "short", rule: "maxParagraphs", field: "text", value: 3 }`
- Red: `over` (`measured`, `limit`, `direction: "at-most"`); also `missing`, `unreadable`, `wrong-type`.
- Cost: one pass over the lines.

### `maxLineWords`
No non-blank line holds more than `value` words (ruling #78; a bareloop ask). No `strict`.
- Fields: `field`, `value` (integer >= 1).
- Words are counted per line as `maxWords` counts them by default (a leading `#` run is not a word), except that ONE leading list marker is not a word either: a bullet (`-`, `*`, `+`, `•` then a space or tab) or an ordered marker (`1.` or `1)` then a space or tab), the same item shape `listItems` uses. Only one marker is removed; `-x` is not a marker. The order is: strip one marker at the line start, then read the rest as a line start, so a `#` run after the marker is not a word either (`- ## a b` = 2, `1. # a` = 1, `## a b` = 2). A marker after a `#` run is not at the line start and stays a word (`## - a b` = 3). Lines break on `\n` and `\r\n` only; a lone `\r` joins lines (`"a b\r\rc d e"` is one line of 5 words).
- Example: `{ id: "tight", rule: "maxLineWords", field: "text", value: 20 }`
- Red: `over` (`measured` = the worst line's word count, `limit`, `direction: "at-most"`). The gap holds no line text. Also `missing`, `unreadable`, `wrong-type`.
- Cost: one pass over the lines.

## Shape

### `sections`
Every named heading is present (case-insensitive, trailing `:` and one list marker forgiven unless `strict`).
- Fields: `field`, `names`, `strict?`.
- Example: `{ id: "heads", rule: "sections", field: "text", names: ["Summary", "Risks"] }`
- Red: `missing` (items = the absent names); `no-headings` (strict only, no heading found).

### `sectionOrder`
Same headings, and they must appear in the listed order.
- Fields: `field`, `names`, `strict?`.
- Example: `{ id: "order", rule: "sectionOrder", field: "text", names: ["Summary", "Risks"] }`
- Red: `missing`, `out-of-order`, or both joined as `missing,out-of-order`; `no-headings` (strict only).

### `sectionWords`
Each listed section's own word count is within about +-20% of `wordsPerSection` (`ceil(N*0.8)` to `floor(N*1.2)`). A section not found is not measured: pair with `sectionOrder`.
- Fields: `field`, `names`, `wordsPerSection`.
- Example: `{ id: "balanced", rule: "sectionWords", field: "text", names: ["Summary", "Risks"], wordsPerSection: 50 }`
- Red: one `section-words` gap per bad section (`section`, `words`, `asked`, `lo`, `hi`; up to 20, `itemsTotal` has the true count).

### `allowedKeys`
An object output has no own key outside the signed list (a string output is the one key `text`).
- Fields: `keys`.
- Example: `{ id: "keys", rule: "allowedKeys", keys: ["text"] }`
- Red: `extra-keys` (`keys` = the extras, `allowed` = the signed list); `unreadable`.

### `itemShape`
Every item of a list in the output has the signed fields, of the signed kinds, inside the signed bounds (RULED #83). Like a Pydantic model, a Zod strict object, or a JSON Schema object with `properties`, `required` and `additionalProperties: false`, applied to each item of an array. It judges SHAPE only, never wording or truth: pair it with `cited` (same checkpoint) for truth, and with `jsonValid` when the list arrives as a JSON string (a string field is `not-a-list`, never parsed).
- Fields: `field` (the output field holding the array), `minItems?` (integer >= 0), `maxItems?` (integer >= 1, not below `minItems`; each at most 100,000, the `too-many` cap, and a larger one is refused at `createRubric` with `e.path` at the option), `fields` (field name -> spec; 1 to 50 names per `fields` object, at most 200 specs across the whole check).
- A spec is `{ kind, required?, ...options }`; `required` defaults to false. An option the kind does not list is refused at `createRubric` (`e.path` names it). A signed field name is a non-blank string of at most 128 characters holding none of `.`, `:`, `[`, `]` (they separate the path in a red item), and not equal to a reason word (`missing`, `unknown-field`, `wrong-type`, `too-short`, `too-long`, `under`, `over`, `not-one-of`, `bad-number`, `bad-money`, `bad-date`, `bad-time`, `bad-url`, `item-not-object`, `unreadable`, `not-a-list`, `count-under`, `count-over`, `too-many`, `duplicate`, `wrong-value`, `compare-failed`, `compare-unlike`, `missing-when`, `duplicate-of`), at any nesting level. The same lists are machine-readable: `rubricVocabulary.rules.itemShape.fields.fields` carries `reservedNames` (the reason words above), `nameForbiddenChars` (`[".", ":", "[", "]"]`) and `nameMaxLength` (128), the very values `createRubric` enforces.
- Example: `{ id: "jobs", rule: "itemShape", field: "items", fields: { title: { kind: "text", required: true, minChars: 1, maxChars: 120 }, status: { kind: "oneOf", required: true, values: ["in progress", "closed", "finished"] }, summary: { kind: "text", required: true, maxChars: 200 }, link: { kind: "url", required: true }, nonstop: { kind: "boolean", required: true, equals: true }, tags: { kind: "list", of: { kind: "text", minChars: 1, maxChars: 40 }, minEntries: 1, maxEntries: 5, unique: true } } }`
- Kinds (a closed menu):

| Kind | Options | Green when |
|---|---|---|
| `text` | `minChars?`, `maxChars?`, `minWords?`, `maxWords?` | a string; characters are Unicode code points, words are whitespace-separated runs (JS `\s`); each min <= its max |
| `number` | `min?`, `max?`, `gt?`, `lt?`, `fromText?`, `quantity?` | a finite JS number; with `fromText: true` a string is ALSO read with the `cells` number reader (`"166"`, `"1,234.50"`, `"$166"`; a string it rejects is `bad-number`); without `fromText` a string is `wrong-type`; `quantity: { unit?, decimal? }` (RULED #87, below; refused with `fromText: true`) reads ONE number out of a sentence-like string, and a JS number is accepted as is, except with a signed `unit` (RULED #90: then it is `bad-number`) |
| `oneOf` | `values` (1-50 distinct non-blank strings), `ignoreCase?` | a string equal to a value; `ignoreCase` folds both sides with `toLowerCase` and refuses values equal after folding, like `in` |
| `money` | `currency` and/or `unit`, `decimal?`, `min?`, `max?`, `gt?`, `lt?` | a string that reads, WHOLE, as exactly one money value, by the `cited` money reader (same signed forms and validation as a money decide) |
| `date` | `lang?` or `months?` (exclusive), `min?`, `max?`, `gt?`, `lt?` | a string that reads, whole, as exactly one date: ISO `YYYY-MM-DD` unless `lang` / `months` is signed, like a `cited` date decide; bounds are ISO date strings |
| `time` | `min?`, `max?`, `gt?`, `lt?` | a string that reads, whole, as exactly one time, like a `cited` time decide: 24-hour `H:MM` / `HH:MM` (`"14:30"`, `"9:05"`, `"0:00"`; `"24:00"` is red) or 12-hour `h:mm AM` / `h:mm PM`, hour 1-12 (`"2:30 PM"`, `"02:30 PM"`), with the meridiem in UPPER case; the reader is case-sensitive and strict, so `"2:30 pm"`, `"2:30PM"`, `"14:30:00"` and `"2 PM"` are `bad-time`; bounds are time strings |
| `url` | none | a string that is an absolute `http:` / `https:` URL (WHATWG `URL`) with a non-empty host and no whitespace inside; surrounding whitespace is trimmed |
| `boolean` | `equals?` (`true` or `false`) | a JS boolean, `true` or `false`, and nothing else: the strings `"true"` / `"false"` / `"yes"` / `"no"`, `0`, `1` and `null` are `wrong-type` (nothing is inferred, no word or language is guessed); with `equals` a boolean that is not that value is `wrong-value`; `equals` itself must be a boolean (refused at `createRubric`, `e.path` at `equals`) |
| `object` | `fields` (the same grammar, recursive) | a plain object (not null, not an array) whose own fields follow the nested spec; an object may hold an object, but more than 2 object levels below the item is refused at the offending `kind` |
| `list` | `of` (the spec of each entry), `minEntries?`, `maxEntries?`, `unique?` | an array whose every entry is the `of` kind: `of` is `{ kind, ...that kind's options }` for `text`, `number`, `oneOf`, `money`, `date`, `time`, `url` or `boolean` (never `object` or `list`, and no `required`); the entry count is within `minEntries` (>= 0) and `maxEntries` (>= 1, not below `minEntries`; each at most 10,000, the per-list cap, and a larger one is refused at `createRubric` with `e.path` at the option); with `unique: true` an entry equal to an EARLIER one on its read value is red (text exact, number by value so `1` and `"1"` are equal with `fromText`, money by currency (or unit) and amount (`$5` and `€5`, or `5 USD` and `5 EUR`, are different; `$5` and `$5.00` are one), date / time by their canonical value, `oneOf` after its `ignoreCase` fold, `url` by its trimmed string) |

- Bounds: `min` / `max` are INCLUSIVE for every kind (a time check `min "05:00"`, `max "21:59"` accepts both ends). `gt` (strictly greater) and `lt` (strictly less) are the exclusive forms, for `number`, `money`, `date`, `time`. The red is `under` / `over` for either form (the signed spec says which bound it was). `min` with `gt`, or `max` with `lt`, is refused, and so is an empty range (a lower bound at or above the upper one when either is exclusive, above it when both are inclusive).
- "Whole string" for money, date and time: whitespace is collapsed and the string trimmed (nothing else is stripped, so `**$43**` is red); the reader must find exactly one value and that value, with its currency symbol or unit, must cover the whole string. Surrounding words, a second value, an empty string, or a string over 200 characters is `bad-money` / `bad-date` / `bad-time`.
- Absent vs null: a field that is absent (or whose value is `undefined`) is `missing` when required and fine when optional; a present value of `null` is `wrong-type`, never absent. `required` means PRESENT only: a required OR optional `text` field accepts `""` and whitespace-only text unless `minChars` is signed (write `required: true, minChars: 1` for "each item has a title"). A present optional field is still checked.
- Gaps carry names, counts and bounds, NEVER the worker's values. Whole-field gaps: `missing`, `unreadable` (the read threw: a throwing getter, a revoked Proxy, `Array.isArray` or `length` throwing), `not-a-list` (a readable value that is not an array; `measured` = the type), `too-many` (more than 100,000 items; `measured`, `limit`), `count-under` / `count-over` (`measured`, `limit`, `direction`; the item shapes are not read then), `too-many-entries` (RULED #91: more than 1,000,000 list entries in total across every `list` field of every item, nested objects included, a shared array counted once per place it appears; `measured` is the total counted when counting stopped, `limit` 1,000,000; counted DURING the walk as each list's length is read, before its entries; the walk stops at the first list that passes the cap and only this gap is returned, so at most about 1,000,000 entries are ever read; checked after `too-many`, `count-under` and `count-over` of the item list). Otherwise one `item-shape` gap whose `items` are `#<i>:<path>:<reason>` (`<i>` is the 0-based item index, `<path>` the dotted field path, fields read in sorted name order, unknown keys after them; up to 20, `itemsTotal` has the true count when cut):
  - `missing` (required, absent), `wrong-type`, `not-one-of`, `bad-number`, `bad-money`, `bad-date`, `bad-time`, `bad-url`, `wrong-value` (a `boolean` with `equals` signed, not that value), `under`, `over`;
  - `too-short:chars:<n><<min>` / `too-short:words:<n><<min>` and `too-long:chars:<n>><max>` / `too-long:words:<n>><max>` (the count the worker's text has, and the signed bound);
  - `unknown-field:<key>`: a key the spec does not list; at the item that is `#<i>:unknown-field:<key>`, inside an object `#<i>:<path>:unknown-field:<key>`. The key is the worker's own and clipped to 120 characters; it is the last segment, so it may hold `.` or `:`;
  - a `list` field: `#<i>:<path>:not-a-list` (a readable value that is not an array), `:unreadable` (the read threw: a throwing getter on the field, a revoked Proxy, or a throwing `length`, reported like any item that throws), `:count-under:<n><<min>`, `:count-over:<n>><max>`, `:too-many:<n>>10000` (more than 10,000 entries: none is read), and per entry `#<i>:<path>[<j>]:<reason>` (`<j>` 0-based; the reason is the entry kind's own, e.g. `too-long:chars:52>40`, `bad-url`, `wrong-type`, `unreadable`) or `#<i>:<path>[<j>]:duplicate`. A count red means the entries are not read, as with `minItems` / `maxItems`. All of them share the 20-item cap and `itemsTotal`;
  - `#<i>:item-not-object` (the item is null, not an object, or an array; no field part); `#<i>:unreadable` (the item itself could not be read) and `#<i>:<path>:unreadable` (a throwing getter or a revoked Proxy at that field).
- `number` `quantity` (RULED #87), opt-in: `quantity: { unit?, decimal? }` reads ONE number out of a sentence-like string such as `"828 m (2,717 ft)"` or `"5,840 ft)[157]"`, and never edits or returns the string. Refused with `fromText: true` (`e.path` at `fromText`); a spec that does not sign it keeps its `rubricSha`. A JS number is accepted as is, except when `unit` is signed (RULED #90): then a JS number is `bad-number`, because it carries no unit and "99" cannot be told from "99 per year". A string over 200 characters is `bad-number`; every red is `bad-number` (no new reason word); `min`/`max`/`gt`/`lt`, `compare` and `uniqueBy` run on the number read. `decimal` is `"."` (default; "1,234.5") or `","` ("," is the decimal mark and "." the thousands group: `"15,1"` is 15.1, `"93.500"` is 93500).
  - With `unit` (a non-blank string of at most 100 characters, or 1 to 10 unique ones; a space inside is an exact multi-piece phrase such as `"kWh/100 km"` or `"US dollar"`): the string is split on spaces and each piece is cleaned for matching (a trailing citation ref `[digits]` stripped, repeatable, then a leading `(` `[` and a trailing `)` `]` `,` `;` `.` stripped, until stable; so a piece that is only a bracketed number, `"[12]"`, is a citation ref and cleans to nothing: `"[12] cm"` and `"[[3]] cm"` are red, while `"(3) cm"` reads 3). An occurrence of a signed unit is a run of cleaned pieces equal to the unit's pieces, case-sensitive, WHOLE pieces only: `"m"` never matches `"mm"`, `"m2"`, `"km"` or a glued `"3.5mm"`. The cleaned piece just before an occurrence must be a clean number (the same grammar as above); none before it, or `"74-76"`, is red. No occurrence is red. Two occurrences with different values are red (`"97 g/km [ 96 g/km ]"`, `"93.500 kg LR: 97.000 kg"`); with the same value they are one (`"151 km/h [ 151 km/h ]"` is 151). Other text, other bracketed quantities included, is ignored. An EARLIER NUMBER guard (a range or a split number must never read as its last part): for each occurrence let N be the piece just before the unit; EVERY piece before N, back to the start of the string, that after cleaning holds a digit and no letter is an earlier number (wider than a clean number on purpose, so "9:09" and "1/2" count: a wrong red is fine, a wrong green is not), and the value is red if any earlier number is not cleared. The one exception: the number piece of ANOTHER matched unit occurrence is never an earlier number (the same-value rule judges it: "151 km/h [ 151 km/h ]" is 151, "151 km/h [ 152 km/h ]" is red). Cleared means BOTH: (a) a separator: N's raw piece starts with "(" or "[", or some raw piece from the earlier number up to just before N ends with "," ";" ")" or "]" (looking past a trailing [digits] citation ref); and (b) a piece strictly between the earlier number and N holds a letter. An earlier number directly before N can never be cleared. So "1 234 kg", "2 - 3 cm", "2 to 3 cm", "2 up to 3 cm", "2700 bis maximal 6000 km", "2, 3 cm", "(2) 3 cm", "1.9, 23 mm", "Released 2019 weight 5 kg" and "3 kg 2 to 3 kg" are red, while "94 ft (29 m)" (unit m: 29), "94 ft (29 m) 3 cm" (unit cm: 3), "6.2 inches, 94.4 cm" (94.4), "Released 2019, weight 5 kg" (5) and "828 m (2,717 ft)" (2717) are green. The check is linear: one pass over the pieces records the last earlier number, separator piece and letter piece at each position, so each occurrence is an O(1) lookup. The no-unit token rule is unchanged. With a list of units every occurrence of any unit follows the same rule. `createRubric` refuses a unit that could never match (leading or trailing space, two spaces, other whitespace, a piece that cleaning would change), `e.path` at `unit`.
  - Without `unit` (the token rule): trailing `.` `,` `;` are first stripped from each piece and nothing else (so `"The answer is 5."` is 5, while `"(5)"`, which means -5 in accounting, and a citation ref such as `"5 [1]"` stay red); then a piece with a Unicode letter is text and ignored; a piece with no digit is skipped; a piece with a digit and no letter must be a clean number, else red; exactly one number must be found, else red. `"56 n2m1"` is 56, `"A-102: 24.50"` is 24.5, `"CO2 4G 7"` is 7, `"$24.50"` is 24.5; `"30-40 cm"`, `"2 x 3 m"`, `"2x3"`, `"(24.50) 43"` and `"9:09 43"` are red.
  - Worked example: `rubricVocabulary.rules.itemShape.fields.fields.kinds.number.quantity.example`. Cost: linear in the string (at most 200 characters), at most 10 units.
- Three more options (RULED #85), each deny-only and linear, each only ever ADDING reds to the same `item-shape` gap (no new gap kind; a red never carries a worker value). A spec that signs none of them keeps its `rubricSha`. The four new reason words (`compare-failed`, `compare-unlike`, `missing-when`, `duplicate-of`) are reserved like the others.
  - `compare: [{ field, op, to }, ...]` (check level, 1 to 20 entries): one field of an item against another field of the SAME item, read "field op to". `op` is `=`, `!=`, `<`, `<=`, `>`, `>=`. Like a Pydantic `model_validator` or a Zod `.refine`; in SHACL terms `sh:lessThan`, `sh:lessThanOrEquals` and `sh:equals` between two properties (JSON Schema has no field-vs-field compare). A path is a signed name, or names joined by `.` into `object` fields (`values.price`; spaces in names are fine). Both sides are one of `number`, `money`, `date`, `time` and of the SAME kind; two money sides must sign identical `currency` / `unit` sets. The PARSED values are compared (`3 March 2026` signed with `lang` equals `2026-03-03`; `-0` equals `0`), never the raw text. An entry is skipped when either side did not parse in that item (missing, `wrong-type` including null, `bad-number`, `bad-money`, `bad-date`, `bad-time`, `unreadable`: the field's own red already says so); a side that parsed but is red only on a bound (`under` / `over`) is still compared, so both reds appear. Red: `#<i>:<field>:compare-failed:<op>:<to>`; two money sides read with different currency symbols or unit texts (only possible when a side signs several) are `#<i>:<field>:compare-unlike:<op>:<to>` whatever the op. Example: `{ id: "invoice-dates", rule: "itemShape", field: "items", fields: { "Invoice date": { kind: "date", required: true }, "Due date": { kind: "date", required: true } }, compare: [{ field: "Due date", op: ">=", to: "Invoice date" }] }`; due 2026-03-01 against invoiced 2026-03-10 is `#0:Due date:compare-failed:>=:Invoice date`, equal dates are green.
  - `requiredWhen: { field, in: [...], ignoreCase? }` (on a field spec, beside `required`): the field is required only when a SIBLING field (same `fields` object, kind `text` or `oneOf`, plain name) holds one of the `in` values (1 to 50 distinct non-blank strings; whole-value and case-sensitive, `ignoreCase: true` folds both sides with `toLowerCase` only). Like JSON Schema `dependentRequired` or `if` / `then`; in SHACL terms a `sh:or` / `sh:not` combination of two property shapes. Refused: together with `required: true`, as a trigger equal to the field, inside a list's `of`, and, for a `oneOf` trigger, an `in` value the trigger can never take. A trigger that is absent, null, the wrong type or unreadable does not match (and adds no red of its own); a present field is checked as ever. Red: `#<i>:<path>:missing-when:<trigger>` (the trigger NAME, never a value), emitted after the object's own field reds and before its `unknown-field` reds.
  - `uniqueBy: [{ fields: [path, ...], ignoreCase? }, ...]` (check level, 1 to 20 entries, 1 to 5 paths each): no two ITEMS of the list share the same key. Like JSON Schema `uniqueItems` but on chosen fields (`uniqueItems` compares the whole item only); SHACL has no direct equivalent, and Pydantic and Zod need a custom validator. A key is a compound tuple, compared like a list's `unique` (text exact, number by value, money by currency or unit AND amount, date and time by canonical value, `oneOf` after its own `ignoreCase`, url trimmed, boolean by value); the entry's `ignoreCase: true` also folds text and `oneOf` parts with `toLowerCase`. An item is left out of an entry when a key field did not parse (same rule as `compare`). Red: `#<j>:duplicate-of:<i>:<k>`, an item-level red (no field path): `i` is the FIRST item that held the key (the first holder is never red, a third repeat also names the first), `k` the entry's index. Example: `uniqueBy: [{ fields: ["airline", "flight"] }]` over three flights where item 2 repeats item 0 gives `#2:duplicate-of:0:0`.
  - Cost: each field is read once per item; a compare or key reuses the captured value; cost is the items times the signed fields plus at most 20 compares and 20 keys of at most 5 parts; no regex.
- Never throws on hostile output (throwing getters, revoked Proxy, a Proxy with a lying `length`, cycles, `__proto__` keys). Cost: linear in the output and in the signed spec: items x signed field specs (linear in each; a `list` adds its entries, at most 10,000 per list and 1,000,000 in total per check (RULED #91, a running count kept by the walk itself that stops it past the total), with `unique` a Set lookup per entry); no regex is built from the output.

## Words

### `mustCarry`
Every listed phrase appears in the field (case-insensitive substring; `strict` also requires exact case).
- Fields: `field`, `phrases`, `strict?`.
- Example: `{ id: "carry", rule: "mustCarry", field: "text", phrases: ["rollback plan"] }`
- Red: `missing` (items = the absent phrases).

### `carriesAny`
At least ONE listed phrase appears in the field on word edges (any-of; `mustCarry` is all-of).
- Fields: `field`, `phrases`, `strict?`.
- Match: the character before and after the match is the text edge or not a letter, mark or digit (no digit or hyphen glue, no stemming: `hang` misses "hanging" and "change", hits "hang-up", "(hang)", "HANG:"). Case-insensitive; `strict` also requires the exact case. A single space in a phrase matches any run of whitespace, newlines included; every other character is exact.
- Phrase and text are compared in Unicode NFC, so the same text written composed or decomposed matches (not look-alike letters); a base character followed by more than 30 combining marks stays as written. So a `carriesNone` that was green on a differently-composed spelling is now red. 14 rare symbols (U+2ADC, U+1D15E to U+1D164, U+1D1BB to U+1D1C0) can lose a match: NFC splits each into a symbol plus a mark, so a phrase right after one no longer starts on a word edge. `mustCarry`, `blockLines`, `cited` and formula `equals` compare characters as stored.
- Phrases: 1 to 50, each at most 200 UTF-16 units (an astral character such as 𝐀 counts as 2), starting and ending with a letter or digit, whitespace only as single ASCII spaces, no duplicates after the case fold. A combining mark is neither a letter nor a digit, so type an accented phrase composed (NFC): one ending in a decomposed accent is refused, though the composed one matches both spellings in the field. Else `createRubric` refuses with `e.path` at `phrases` or `phrases[i]`.
- Example: `{ id: "crash", rule: "carriesAny", field: "body", phrases: ["crash", "hang", "not responding"] }`
- Red: `none-found` (`phrases` = the signed list, up to 20, `itemsTotal` when cut; `renderGaps` says `none of these words appear in "body": "crash", "hang"`); a missing, non-string or unreadable field stays `missing`, `wrong-type`, `unreadable`.
- Green detail: `full.matched` on the step result, one `{ check, phrases, phrasesTotal? }` per green `carriesAny` check (phrases found, signed order, up to 20). Not in the gaps, the audit line or the humanChannel ask.
- Cost (ruling #69 amendment 3): no work cap and no `too-many` gap. The field is lowered, put in NFC and its whitespace runs collapsed once, then each phrase is searched by KMP (the text is never re-read), so the work is about (2 normalizations + 2 x phrases) x field length: linear, growing in proportion to field length x number of phrases, for any input, with no superlinear case. Strict re-scans the raw text for phrases the forgiving pass found, so it can take up to about twice as long when phrases are found. Each candidate match whose edge characters are non-ASCII (e.g. `İ`, accented letters) costs more to check than an ASCII edge. `full.matched` is always complete (every signed phrase found, signed order). Bounding the field (output) size is the harness's job, because `gate.checkStep` holds the gate's ordering lock while it runs.

### `carriesNone`
NO listed phrase appears in the field on word edges (the inverse of `carriesAny`; ruling #76, a bareloop ask).
- Fields: `field`, `phrases`, `strict?`.
- Match, phrase rules, case handling, NFC and cost are exactly `carriesAny`'s (same code): word edges, case-insensitive unless `strict`, single spaces match any whitespace run, 1 to 50 phrases, linear with no work cap.
- Example: `{ id: "no-crash", rule: "carriesNone", field: "body", phrases: ["crash", "hang"] }`
- Red: `present` (`measured` = phrases found, `limit: 0`, `items` = the found signed phrases in signed order, never clipped, up to 20, `itemsTotal` when cut); a missing, non-string or unreadable field stays `missing`, `wrong-type`, `unreadable`. No `full.matched` entry.

### `blockLines`
Non-empty lines are grouped in blocks of `size`; every listed phrase must appear in each block.
- Fields: `field`, `size`, `phrases`, `strict?`.
- Example: `{ id: "blocks", rule: "blockLines", field: "text", size: 3, phrases: ["From", "To"] }`
- Red: `zero-lines`, `not-multiple` (line count not divisible by `size`), `block-missing` (items like `block 2:To`); the last two can be joined.

### `in` / `notIn`
A string field equals one of / none of the signed `values` (exact `===`, case-sensitive). The optional boolean `ignoreCase: true` compares `toLowerCase()` of the field with `toLowerCase()` of each value instead: still a whole-value match (no trim, no Unicode normalisation, no punctuation stripping, so "Approved." never matches "approved"). `toLowerCase` is context-sensitive for Greek capital sigma: a field "ΟΔΥΣΣΕΥΣ" folds to a final "ς", so a signed "οδυσσευσ" with a medial "σ" does not match (red `not-in`, fail-closed); sign the final-sigma form. It is the same fold `mustCarry` and `carriesAny` use. With it, signed values equal after the fold make `createRubric` refuse; a non-boolean value is refused. Absent or `false` changes nothing, including the `rubricSha`. Gaps show the field and signed values as written.
- Fields: `field`, `values`, `ignoreCase?`.
- Example: `{ id: "status", rule: "in", field: "status", values: ["done", "blocked"] }`; case-insensitive: `{ id: "ok", rule: "in", field: "firstLine", values: ["approved."], ignoreCase: true }`
- Red: `not-in` (`in`) / `forbidden` (`notIn`); also `missing`, `unreadable`, `wrong-type`.

### `atMost`
A string field ranks at or below the signed `value` in the ordered list `order` (an ordered enum, e.g. severity).
- Fields: `field`, `value` (must be in `order`), `order` (no duplicates).
- Example: `{ id: "sev", rule: "atMost", field: "severity", value: "medium", order: ["low", "medium", "high"] }`
- Red: `over`, `unknown` (the field's value is not in `order`); also `missing`, `unreadable`, `wrong-type`.

## Format

### `jsonValid`
The string field is valid JSON (ruling #75; a bareloop ask). No `strict`. Like asking whether `JSON.parse` / `json.loads` accepts the string (it IS `JSON.parse`; no schema).
- Fields: `field`.
- Green when `JSON.parse` accepts the whole string: any JSON value, so `1`, `"x"`, `null`, arrays and objects all pass; surrounding whitespace is fine. It checks syntax only, not shape.
- Example: `{ id: "reply", rule: "jsonValid", field: "text" }`
- Red: `not-json` when `JSON.parse` throws (bad syntax, an empty string, trailing text, a leading BOM U+FEFF). There is no depth cap of its own: deeply nested valid JSON is green. The gap carries NO field text. A missing, unreadable or non-string field is `missing`, `unreadable`, `wrong-type`.
- Cost: one native `JSON.parse` pass.

## Numbers

### `max` / `min`
A number field is at most / at least `value` (finite numbers only).
- Fields: `field`, `value`.
- Example: `{ id: "cost", rule: "max", field: "cost", value: 5 }`
- Red: `over` (max) / `under` (min); `not-finite-number`; also `missing`, `unreadable`.

## Proof

### `cited`
Each claim `{ claim, quote, values? }` in the `claims` field has its `quote` found verbatim in a frozen input, and the claim's numbers appear in that quote. With `decides`, the quote must also satisfy each signed decide (number, money, date, time, text, or a phrase list) and the claim's typed `values.d<j>` must match what is extracted from the quote. Zero claims is red.
- Fields: `claims`, `source` (a signed input name), `decides?` (1-10).
- Example: `{ id: "grounded", rule: "cited", claims: "claims", source: "page" }`
- Red: `no-claims`, `unsupported` (items are per claim: `#0:malformed`, `#0:empty-quote`, `#0:quote-not-found`, `#0:quote-too-long`, `#0:numbers:<n>`, `#0:d<j>:<kind>`, kinds include `phrase-missing:<phrase>` and `none-found`), `too-many` (quote work cap), plus `missing`, `unreadable`, `wrong-type`.
- Stopped: `missing-measurement` (the input is absent or does not match its signed sha256).
- Presence decide `{ phrases, any?, edges? }`: by default every phrase must be in the quote (substring, case-insensitive; red `#<i>:d<j>:phrase-missing:<phrase>`). `any: true` = at least one (red `#<i>:d<j>:none-found`, no phrase in the item). `edges: true` = match each phrase on word edges like `carriesAny` (`Changed` is not in `unchanged`; a phrase then follows `carriesAny`'s phrase rules at `createRubric`). Both are booleans, optional, independent; a green any-of gives a `phrase` evidence span for each found phrase. A `cited` decide compares characters as stored, without NFC, `edges` or not.

### `complete`
Every item of a list is covered by a claim whose `item` equals it. The list is signed (`items`) or caller-supplied (`itemsFrom: "caller"`); exactly one.
- Fields: `claims`, `items?` or `itemsFrom?`.
- Example: `{ id: "all-legs", rule: "complete", claims: "claims", items: ["leg-1", "leg-2"] }`
- Red: `uncovered` (items = the missing ones); plus `missing`, `unreadable`, `wrong-type`.
- Stopped: `missing-measurement` (caller list missing or empty).

## Tables

You pass the table rows to `checkStep` (`opts.tables[name]`, shape `{ header, rows: [{ rowNumber, cells }] }`); bareguard never parses files. Each table name must be signed in the spec's `inputs` with its `tableSha`. Cell numbers and dates are read by a strict, closed grammar; dates need a signed `dateFormats` per column, and a number column in European style (`1.250,50`, `12,5`) needs a signed `decimals: [{ column, decimal: "," }]` (a column with no entry reads dot style; the style is signed, never detected; `12,500` is 12.5 and `1.250` is 1250). Full contract: [cells-prd.md](cells-prd.md).

Common fields: `table`, `column`, `range` (`{ from, to }`, row numbers), `where` (1-20 conditions, all must hold), `tolerance` (float ops; default 0.005), `dateFormats`, `decimals`, `allowEmpty`.

- Stopped, all three rules: `table-invalid` (table missing or malformed), `check-invalid` (unknown column or row, or a field that cannot apply), `missing-measurement` (a table named in the spec's `inputs` does not hash to its signed sha256; the fault's `inputs` lists the name of EVERY given table that does not, at most 20, `inputsTotal` past that), `exception`.
- Helpers (not rules): `checkTables`, `runTableChecks`, `checkSchema`, `claimSchema`, `groundedValues` and `groundedLiterals` let a caller check a drafted spec against the tables before running it; see [cells-prd.md](cells-prd.md) §11.
- Red when the table is the problem: `unreadable-cell`, `empty-operand`, `result-empty`, `div-zero`, `no-values`, `no-band`, `value-overflow`, `key-not-unique`, `lookup-not-unique`, `lookup-unreadable`, `fewer-than-n`, `formula-too-large`, `no-rows-checked`, `table-too-large`. Table gaps are listed first.
- Gaps never carry cell text (rows, `row:Column` cells and column names only).

### `cells`: the step claims a value, bareguard recomputes it
Fields: `table`, `claim` (the output field holding the claim object), `op`, plus the op's fields. Example: `{ id: "big", rule: "cells", table: "t", claim: "answer", op: "countIf", where: [{ column: "Amount", cmp: "gt", value: 100 }] }` with output `{ answer: { value: 2 } }`.

Red from the claim: `claim-missing`, `claim-malformed`, `claim-unreadable`, `claim-too-large`, then the op's mismatch kind below.

| Op | Checks (claim shape) | Mismatch gap |
|---|---|---|
| `count` | non-blank cells of a column (`{ value }`) | `value-mismatch` |
| `countEmpty` | blank cells of a column (`{ value }`) | `value-mismatch` |
| `rowCount` | every row handed over, blank cells and empty rows included, no column (`{ value }`) | `value-mismatch` |
| `countIf` | rows matching `where` (`{ value }`) | `value-mismatch` |
| `sum` | sum of a column, blanks skipped (`{ value }`) | `value-mismatch` |
| `sumIf` | sum over rows matching `where` (`{ value }`) | `value-mismatch` |
| `average` | mean of a column (`{ value }`) | `value-mismatch`, `no-values` |
| `averageIf` | mean over rows matching `where` (`{ value }`) | `value-mismatch`, `no-values` |
| `median` | median of a column (`{ value }`) | `value-mismatch`, `no-values` |
| `min` | smallest number in a column (`{ value }`) | `value-mismatch`, `no-values` |
| `max` | largest number in a column (`{ value }`) | `value-mismatch`, `no-values` |
| `found` | a needle is (or is not) a cell of a column (`{ value: boolean }`); with `valueKind: "number"` a non-blank cell that does not read as a number is red `unreadable-cell` (like `sum`), even when the needle is found elsewhere | `value-mismatch` |
| `lookup` | the cell on the one row whose key column equals `keyValue` (`{ value }`) | `value-mismatch`, `lookup-not-unique` |
| `rows` | the claimed rows (or keys) equal the matching rows (`{ rows }` or `{ keys }`, not both: a claim with both is `claim-malformed`) | `rows-missing`, `rows-extra`, `rows-duplicated`, `keys-extra` |
| `topN` | the n largest or smallest rows or values (`{ rows }` or `{ values }`, not both: a claim with both is `claim-malformed`) | `rows-missing`, `rows-extra`, `rows-duplicated`, `tied-rows-missing`, `topn-values-mismatch`, `fewer-than-n` |
| `uniqueCount` | distinct non-blank values of a column (`{ value }`) | `value-mismatch` |
| `duplicates` | values (and rows) that occur more than once (`{ values }` and/or `{ rows }`) | `values-missing`, `values-extra`, `values-duplicated`, `rows-missing`, `rows-extra`, `rows-duplicated` |
| `groupTotals` | sum of a column per group (`{ totals: [{ group, total }] }`) | `groups-missing`, `groups-extra`, `groups-duplicated`, `group-total-mismatch` |
| `percentOfTotal` | matching rows' sum as a percent of the column total (`{ value }`) | `value-mismatch`, `no-values` |
| `band` | each row's number (or days since a date) falls in a signed band (`{ bands: { "<row>": "<name>" } }`) | `band-mismatch`, `no-band` |
| `daysBetween` | whole days from one date cell to another (`{ value }`) | `value-mismatch` |
| `daysSince` | whole days from a date to the signed `asOf` (`{ value }` for a cell, `{ days: { "<row>": n } }` for a column) | `value-mismatch` (cell), `days-mismatch` (column) |
| `earliest` | the earliest date of a column (`{ value: "<date>" }`) | `value-mismatch`, `no-values` |
| `latest` | the latest date of a column (`{ value: "<date>" }`) | `value-mismatch`, `no-values` |
| `formula` | a signed formula tree (below): the matching rows (`{ rows }`), or one value over them with `aggregate` (`{ value }`) | `rows-missing`, `rows-extra`, `rows-duplicated`, `value-mismatch`, `no-values`, `unreadable-cell`, `div-zero` |

### The answer without a claim, and exact sums (ruling #96, unreleased)
- `cellsAnswer(check, tables, inputs?)` gives the whole computed answer of any `cells` check: `{ ok: true, answer, blank, tied?, unknown?, skipped? }`, `answer` being the claim shape with every form filled and nothing cut, and green as a claim (up to the 100,000 entries a claim may hold). No answer is `{ ok: false, kind, ... }` with no figure. Every shape and `kind`: `cells-prd.md` §16.
- `sum`, `sumIf`, `average`, `averageIf`, `groupTotals`, `percentOfTotal` and `median`'s middle two are exact decimal math, rounded once to a JS number. This changes the grade only for numbers floating point cannot hold (large cells that cancel, more than about 17 significant digits, a total too large for a number, a `percentOfTotal` total of 0, a `tolerance` near 0 on cells that cancel): `cells-prd.md` §16.2 lists each.
- `full.expected` of `topN` lists every row that certainly belongs; a list cut at 200 carries a `...Total`.

### Typed cells: bareoffice's `table()` shape (ruling #97, unreleased)
- A table may be `{ headerRow, header, rows }` with `{ text, kind }` cells (`text number date bool error empty none merged`). Every table function and check takes it; numbers and dates are written in the formats the check signs, and blank rows are put back.
- A `none` cell (formula with no stored result) or `merged` cell in a column the check reads is red `no-result` / `merged-cell`, never blank. Example: "North" merged over rows 2 to 4 would make a `sumIf` count one row of three; it is red instead.
- Limit: a merge in the header ("Sales" over A1:B1) leaves the second column with no name, so a `sum` of "Sales" adds column A only and is green; unmerge the header and name each column.
- Limit: a row whose only non-blank cell is `merged` is not an empty row, so `noEmptyRows` is green for it, while the same row with a plain blank cell is red `empty-rows`.
- `tableText(table, { dateFormats?, decimals? })` gives those strings, for reading and printing only: give the checks the original table.
- A stored number or date written another way in a text compare (`equals "1,250"` on 1250, `"04/03/2026"` on a date, text `"2.00"` beside 2 in `noDuplicates`) is red `written-differently`, never a silent miss and never a match by value (ruling #98). A signed `decimals` or `dateFormats` entry for the column settles how the text is read. Of `diff`, only the `where` of `newColumnRule`; never the claim. Write the stored way, or compare as a number or date (`eq`, `dateOn`) instead of as text. A text `found` needle that is exactly some cell in range is not red. A date shown as a month, a month with a year or a weekday ("June", "Jun-26", "Monday") is not recognised, so a claim of nothing can be green. Write a date check as a date, not as text, with `dateFormats`: `dateOn` for ONE day, `dateBetween` for a span. A month such as June is a `dateBetween` range WITH a year, so this is not a one-for-one swap. A length of time shown as "36:00" (`[h]:mm`) is a stored number of days (`1.5`), so `equals "36:00"` is not recognised either and a `sumIf` of 0 is green. Compare the stored days (36 hours is `1.5`), not the shown text.
- Shapes, hash, kinds and known limits: `cells-prd.md` §17.

### `table`: no claim, checks the table itself
Fields: `table`, `op`, plus the op's fields. Example: `{ id: "ids-unique", rule: "table", table: "t", op: "noDuplicates", column: "Id" }`

| Op | Checks | Red gap |
|---|---|---|
| `allNumbers` | every cell of a column reads as a number | `not-number` |
| `allDates` | every cell reads as a date in the signed format | `not-date` |
| `noEmpty` | no blank cell in a column | `empty-cells` |
| `noDuplicates` | no value twice in a column (blanks ignored) | `duplicate-values` |
| `rowCount` | exactly `n` rows | `row-count` |
| `noEmptyRows` | no row with every cell blank; one table per input, so split a multi-table file before handing it over | `empty-rows` |
| `rowMath` | on every matching row, `result` = `a` `fn` `b` (add, sub, mul, div, pct) | `row-math-mismatch` |
| `formulaAll` | a signed formula tree (below) is true on every row | `formula-failed`, `unreadable-cell`, `div-zero` |

### `formula` / `formulaAll`: a signed formula tree (ruling #93, released in 0.45.0)
For a rule the fixed ops cannot say: math between columns, percents, dates, and/or/not. `where` is one boolean tree of closed node shapes, signed and typed at `createRubric`; the math is exact fractions. Example: `{ id: "over", rule: "cells", table: "t", claim: "answer", op: "formula", where: { op: "gte", left: { col: "Spend" }, right: { op: "plus", args: [{ col: "Budget" }, { op: "percentOf", pct: { percent: 5 }, of: { col: "Budget" } }] } } }` with output `{ answer: { rows: [2, 7] } }`.
- Nodes: `col`, `num`, `percent`, `date`, `agg`; `plus` `minus` `times` `divide` `percentOf` `daysBetween`; `gt` `gte` `lt` `lte` `eq`; `equals` `containsPhrase` `isEmpty`; `and` `or` `not`. At most 64 nodes, depth 8.
- A blank or unreadable cell, or a divide by zero, is UNKNOWN (not true, not false). An unreadable cell or a divide by zero that decides a row is red `unreadable-cell` / `div-zero` in both ops; a blank is quiet in `formula` and red in `formulaAll` unless `allowEmpty: true`.
- `unreadable: "skip"` (ruling #95, released in 0.46.0; `formula` only, never with `aggregate` or an `{ agg }` leaf): a row undecided only because of unreadable cells with no digit (`#N/A`, `TBD`, `-`) or exactly `#DIV/0!`, in columns that read elsewhere in the range, is left out and named in `skipped` (`formulaRows`, `full.matches`) instead of red. A cell with any other digit and a divide by zero stay red; a claim naming a skipped row is `rows-extra`. Blank cells are not in `skipped`: an `unknown` row that neither `skipped` nor `bad` of `formulaRows` names was left undecided by blanks alone (`full.matches` has no `bad`, so use `formulaRows`). And an error text in a text test is decided, not skipped. Set by the caller with the person's consent; `checkSchema` never offers it. Show the skipped cells: "two thousand" or "-" for zero are skipped too.
- `containsPhrase` compares phrase and cell in Unicode NFC, as `carriesAny` does; `equals` stays exact. 14 rare symbols (U+2ADC, U+1D15E to U+1D164, U+1D1BB to U+1D1C0) can lose a match.
- Work limit: before any math the check is estimated from the rows in range, the tree and the cell lengths (digits, text, combining marks). Above 5,000,000 units it is red `formula-too-large` (`measured`, `limit`), and `formulaRows` returns `{ ok: false, kind: "formula-too-large" }`. Never green, never a partial answer; sign a smaller `range` or a smaller tree.
- `full.matches` lists the true and the unknown rows. `formulaRows(check, tables)` gives the same answer without a claim. `checkTables` does not apply the work limit, so run `formulaRows` on the real table before signing.
- `rubricVocabulary` always lists `formula` / `formulaAll`; `checkSchema` offers them only with `formula: true`. Read the ops a drafter may use from the schema's `op` enum.
- `containsPhrase` phrases follow the `carriesAny` phrase rule, so type an accented phrase composed.
- Full semantics: [cells-prd.md](cells-prd.md) §14.

### `diff`: before table vs after table
Fields: `before`, `after`, `keyColumn` (required: rows are aligned by it), `op`, plus the op's fields. Example: `{ id: "only-tax", rule: "diff", before: "t", after: "a", keyColumn: "Id", op: "onlyColumnsChanged", columns: ["Tax", "Total"] }`

| Op | Checks | Red gap |
|---|---|---|
| `onlyColumnsChanged` | only the listed columns differ (a removed column is always red) | `column-changed`, `column-added`, `column-removed` |
| `untouchedIdentical` | every aligned row is identical, except `exceptKeys` | `untouched-cell-changed`, `column-added`, `column-removed` |
| `rowsAdded` | exactly `n` keys are in after and not in before | `rows-added-count` |
| `rowsDeleted` | exactly `n` keys are in before and not in after | `rows-deleted-count` |
| `newColumnRule` | the after table's `result` column is new or changed and obeys the row math | `column-not-new-or-changed`, `row-math-mismatch` |

`onlyColumnsChanged` and `untouchedIdentical` compare aligned keys only and do not notice added or deleted rows: pair them with `rowsAdded` / `rowsDeleted`. A blank or repeated key in either table is red `key-not-unique`.

## Measured by your harness

bareguard runs no command and reads no git. You measure and pass `measurements[checkId]`. For `notWorse`, `patternAbsent` and `filesChanged` that includes `exit` and `matchedPreScope` (the match count before any scope filter); `commandExit` needs `exit` only.
- Stopped, all four: `missing-measurement` (a measurement or field absent or the wrong type). For the three with a scope, also `liveness` (non-zero `exit` with 0 `matchedPreScope`: a crashed tool is unknown, not zero). A tool whose "none found" is a non-zero exit signs `noneExit` on the check.

### `commandExit`
The measured `exit` equals `expectExit` (default 0). Takes no `noneExit`.
- Fields: `expectExit?`.
- Example: `{ id: "tests", rule: "commandExit" }`
- Red: `exit` (`measured`, `limit`, and the first output lines if you passed `outputLines`).

### `notWorse`
A measured `value` is not worse than the baseline in the signed `direction` (equal is green). `baseline` is a signed number, or `"seed"` (the runner's first measurement, recorded once).
- Fields: `direction`, `baseline`, `noneExit?`, `terms?`.
- Example: `{ id: "lint", rule: "notWorse", direction: "lower-is-better", baseline: 3, noneExit: 1 }`
- Red: `worse` (`measured`, `limit`, `direction`, and per-term `id=n` items if `terms`).
- Stopped also: `baseline-conflict` (a per-call baseline on a literal, or a seed that differs from the recorded one).

### `patternAbsent`
Zero hits: the caller's scan found none of the signed pattern ids. `patterns` are ids only; the regexes are yours.
- Fields: `patterns`, `noneExit?`.
- Example: `{ id: "no-todo", rule: "patternAbsent", patterns: ["todo", "fixme"], noneExit: 1 }`
- Red: `present` (items like `id@path:line`).
- Stopped also: `unknown-pattern` (a hit whose `id` is not in the signed list).

### `filesChanged`
The caller's changed-file `paths` are non-empty (if `requireNonEmpty`) and every path sits under a signed prefix, resolved physically like the fs scopes.
- Fields: `allowPrefixes`, `requireNonEmpty`, `noneExit?`.
- Example: `{ id: "scope", rule: "filesChanged", allowPrefixes: ["/work/repo/src"], requireNonEmpty: true }`
- Red: `empty`, `outside-prefixes` (items = the offending paths; a relative or non-string path is an offender).
- Stopped also: `exception` (a prefix is or sits under a symlink, or cannot be resolved).
