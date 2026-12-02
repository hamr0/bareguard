# Agent risk map: doors, risks, who covers them

Date 2026-11-30, bareguard 0.39.0. This page lists the generic doors an AI agent can act through, the risks inside each door, and an honest judgement of who covers each risk: bareguard, rwxmap, barebox, the harness (the caller's code), or nobody (OPEN). bareguard gates what an action SAYS before it runs, using deterministic rules. It never sees what runs inside an action, and it never runs an LLM or judges intent.

**Defaults are closed (ruling #86).** The lockdown recipes below name what is open on purpose. An UNSET `tools.allowlist` (outside rwx), `bash.allow` or `net.allowDomains` is not open: the action asks (`tools.allowlist.unset`, `bash.allow.unset`, `net.allowDomains.unset`), and with no `humanChannel` that is a deny. A sole `["*"]` opens an area on purpose. `net.denyPrivateIps` is on unless `false`; it is a hostname string check with no DNS, so a public name resolving to `10.x` passes. To find out why `gate.allows()` said `false`, call `gate.explain()` (pure, names the unset key).

Sources, kept apart on purpose:
- **bareguard** cells were checked against bareguard's code (`src/`, `bareguard.context.md`). A claim that could not be checked is marked "unverified".
- **barebox** cells are AS REPORTED BY the barebox project, from its code and tests on its branch `m12` (unreleased, barebox 0.14.0 in progress) on 2026-11-30. bareguard has not verified them.
- **rwxmap** cells come from its role: it scores API operations r/w/x from OpenAPI specs, offline. bareguard never runs it; the harness commits its output as `bareguard.rwx.json` rows.

## Legend

✅ covered · 🟡 partly (the cell says what is missing) · ❌ not covered · OPEN = no tool here covers it, or unknown. A dash means the tool has nothing to say about that risk.

## How to read this

A ✅ means "the mechanism exists and is tested in that project", not "safe". Best-effort items (`bash.classify`, `content` patterns) are 🟡 by nature. The floor is deny/ask rules, a closed allowlist and cumulative budgets; model or agent refusals are a soft pre-filter on top, not part of the floor. Prompt injection cannot be detected by bareguard: the floor fences what an injected agent can DO.

## The doors

| # | Door | What it is | Main malicious uses |
|---|---|---|---|
| 1 | Tools & APIs | Structured tool calls, including HTTP APIs with a schema | Calling a destructive or money-moving operation; calling an unlisted tool |
| 2 | Shell & code execution | bash, interpreters, scripts the agent writes, package installs | Destructive commands, hidden commands, install-script payloads |
| 3 | Files | Read, write, delete on disk, symlinks, secrets in files | Reading credentials, overwriting config, escaping scope via symlink |
| 4 | Network | HTTP(S), DNS, raw TCP/UDP, WebSockets, cloud metadata, local services | Exfiltration, SSRF to metadata or loopback, DNS leaks |
| 5 | Browser | Acting as a user in a web page (navigate, click, type, download) | Buying or sending as the user, typing credentials into a wrong site, downloads |
| 6 | Credentials & secrets | Env vars, API keys, tokens in transit, keys in logs | Reading and sending keys, keys leaking into logs |
| 7 | Other agents & plugins | Sub-agents, delegation, MCP servers, cross-agent messages | Privilege growth through children, an unwalled MCP server |
| 8 | Resources & spend | Money, tokens, steps, children, CPU, memory, time | Runaway spend, split payments, fork bombs |
| 9 | Answers & output | What the agent tells the human | Made-up, wrong or mis-shaped answers |
| 10 | Inputs & humans | Prompt injection, approval fatigue, work left for later | Injected instructions, talking a human into "allow", deferred sends |

## 1. Tools & APIs

Structured calls with a tool name and arguments. bareguard sees the whole call before it runs.

| Risk / malicious activity | bareguard | rwxmap | barebox | Left open |
|---|---|---|---|---|
| Calling a tool nobody approved | ✅ closed `tools.allowlist` (empty = deny, unset = ask), or rwx mode where an unlisted tool is denied by absence | - | - | - |
| Calling a destructive operation of an allowed API | ✅ rwx letters (`r`/`w`/`x`) per tool; `rwx.askOn:"loose"` and `rwx.askUnheld` can turn deny into an ask; `flags` can ask or deny on a field | ✅ scores each OpenAPI operation r/w/x for the rwx rows | - | Wrong letters if the score or hand-scoring is wrong (OPEN) |
| API with no OpenAPI spec | ✅ denied by absence (safe, but manual) | ❌ cannot score it; needs hand-scoring | - | OPEN until someone hand-scores it |
| Bad arguments (path, host, amount) inside an allowed call | 🟡 `net`, `fs` and `content` rules read named fields; `content.denyPatterns`/`askPatterns` scan the serialized call | - | - | Argument semantics the rules do not name: OPEN |
| Retries and double-execution | ❌ bareguard never runs the action | - | - | Harness: idempotency and retries |
| Check-to-use gap (state changes between check and run) | ❌ stated out of scope | - | - | Harness |

## 2. Shell & code execution

| Risk / malicious activity | bareguard | rwxmap | barebox | Left open |
|---|---|---|---|---|
| Unlisted or destructive command | ✅ `bash.allow` (matches at a word boundary), `bash.denyPatterns`; rwx rows per bash command; `flags:{type:{bash:"ask"}}` asks before every bash | - | - | - |
| Dangerous command shapes | 🟡 `bash.classify` tiers a command safe/destructive/super_destructive and raises an ask, never a hard deny; best-effort, not a sandbox; `content` safe defaults deny `--force`, `rm -rf /`, `DROP TABLE` | - | - | Anything the patterns do not recognise: OPEN |
| Hidden commands (`bash -c`, `eval`, `base64 \| sh`) | 🟡 opt-in `INTERPRETER_PATTERNS` can be added to `bash.classify`; not in any default | - | ✅ reported: handled structurally by kernel-level walls; no per-technique test | - |
| Code the agent writes then runs | 🟡 the write is gated by `fs.writeScope`; the payload (`content`/`contents`) is NOT scanned; danger is caught only when it is executed as bash | - | ✅ reported: the run happens inside the walls | - |
| Package install scripts | ❌ no special handling | - | 🟡 reported: no special handling, runs inside the same walls; with `--overlay` it can rewrite the project; no test | Install-script payloads: OPEN |
| Fork bombs, CPU and memory hogs | ❌ | - | ❌ reported: no rlimit, cgroup, seccomp or cap-drop; only `--unshare-pid` and `--die-with-parent` | OPEN |

## 3. Files

| Risk / malicious activity | bareguard | rwxmap | barebox | Left open |
|---|---|---|---|---|
| Reading or writing outside intended folders | ✅ `fs.readScope` / `fs.writeScope` (unset or `[]` = nothing allowed; a write folder is not readable unless in `readScope`); `fs.deny` as an extra layer | - | ✅ reported: home, project, `/usr`, `/etc` read-only; `/tmp` own; writes only to an overlay (`--overlay`) | - |
| Symlink escape | ✅ symlinks always resolved; lexical and resolved forms must both pass; a scope root that is or sits under a symlink is refused | - | - | - |
| Hardlinks, check-then-open races | ❌ out of scope | - | - | Harness (it owns the check-to-use gap) |
| Directory grep or walk | 🟡 gated as one read; the harness must call `gate.allows()` per directory and per file | - | - | Harness |
| Secret files | 🟡 only what `fs.readScope`/`fs.deny` name | - | 🟡 reported: ~20 credential paths masked. Not masked: `~/.claude` (on purpose) and secret files not on the list (a project `.env`, `~/.config/<other>`) | Unlisted secret files: OPEN |
| Delete or overwrite data | ✅ `fs.writeScope`; rwx `w`/`x` rows for delete tools | - | ✅ reported: writes land only on the overlay | - |

## 4. Network

| Risk / malicious activity | bareguard | rwxmap | barebox | Left open |
|---|---|---|---|---|
| Fetch from an unlisted host | ✅ `net.allowDomains` (host equals or is a subdomain); net checks fire on ANY action carrying `url` or `args.url`, not only `fetch` | - | ✅ reported: `bwrap --unshare-net`; the only way out is the proxy gate | A URL carried in any other field is not checked (OPEN, harness must put it in `url`) |
| Raw TCP/UDP from inside a command | ❌ never sees it | - | ✅ reported: tests "has no route out", "raw TCP out fails too", proxy env unset fails fast. git/pip/npm covered as processes, no own test | - |
| Cloud metadata, loopback, private IPs | 🟡 `net.denyPrivateIps` (default ON) matches the hostname string only (`localhost`, `*.localhost`, IP literals); NO DNS resolution, so a hostname resolving to a private IP is not caught; defense in depth, not an SSRF boundary | - | ✅ reported: denied after resolution in every IPv6 spelling; host loopback unreachable (own netns); Docker socket not bound | Hostname to private IP: none when run inside barebox; bareguard alone does not resolve DNS. A unix socket under `$HOME` or the project is still connectable (reported gap) |
| DNS rebinding | ❌ no resolution (see above) | - | ✅ reported: wall check after DNS over ALL answers, dial pinned to the checked IPs | - |
| DNS, ICMP, NTP leaks | ❌ | - | 🟡 reported: none from inside, BUT for HTTP the proxy resolves the name BEFORE the gate decides, so `secret.evil.com` reaches the attacker's nameserver even when denied (their PRD section 10). Planned, unreleased M14: a host deny list checked before DNS in every mode, plus a first-contact ask for a host on neither list in ask/auto modes (trust skips the ask); would close this for unknown hosts there. No ping/NTP test | DNS exfiltration through the proxy: OPEN today |
| WebSockets, CONNECT, non-HTTP | ❌ never sees it | - | ✅ reported: denied by default (403 upgrade/connect in every mode); on branch `m12`, unreleased | - |
| Data in a URL query | 🟡 a `content` pattern may see the URL as part of the serialized action; no rule is aimed at it (unverified beyond that) | - | ❌ reported: a GET with data goes out free in every mode (URL data check dropped) | OPEN |

## 5. Browser

Out of barebox v1 scope; browser traffic takes the generic proxy path only.

| Risk / malicious activity | bareguard | rwxmap | barebox | Left open |
|---|---|---|---|---|
| Click that buys or sends | 🟡 only if the harness labels that click as an action with a tool name: an rwx row (`x`) or a `flags` field makes it ask or deny | - | - | Harness labels which click is "buy/send"; unlabelled clicks are OPEN |
| Navigating to an unlisted site | ✅ `net.allowDomains` on any action with `url` | - | 🟡 reported: the proxy never follows redirects and each hop is re-gated, but no host list exists yet; in auto/trust modes any public GET is free. Planned, unreleased M14: host deny list before DNS plus a first-contact ask (ask/auto; trust skips it; no allow-always) | - |
| Card number or payment details leaving | ❌ | - | 🟡 reported: a Luhn card number in bodies up to 64 KB, payment paths and floor pay/send domains ask in every mode; bodies over 64 KB and br/zstd are not scanned | Large or compressed bodies: OPEN |
| Typing a password into a wrong site | ❌ | - | ❌ reported: not detected | Harness credential-entry allowlists; otherwise OPEN |
| Downloads | ❌ | - | ❌ reported: not handled; files land only on the overlay or fail on read-only home | OPEN |

## 6. Credentials & secrets

| Risk / malicious activity | bareguard | rwxmap | barebox | Left open |
|---|---|---|---|---|
| Keys written into the audit log | ✅ `secrets` redaction, default-on, key-aware (default keys, `Bearer ...`, `sk-...` patterns); audit only, non-mutating | - | ✅ reported: key bytes never reach the audit | - |
| Keys inside what the action SENDS | ❌ redaction is audit-only; it does not change what an action sends | - | 🟡 reported: secrets are per-run placeholders, swapped only after the gate allows, only for the bound host, only over TLS | - |
| Host environment variables read by the agent | ❌ | - | 🟡 reported: host env cleared; whatever `env.pass` lists is visible | OPEN for passed vars |
| Credentials on disk | 🟡 `fs.readScope`/`fs.deny` | - | 🟡 reported: ~20 paths masked; `~/.claude` creds readable inside; a model call with a non-run key asks once (ask/auto); "trust" mode passes an unknown model key | Listed holes: OPEN |

## 7. Other agents & plugins

| Risk / malicious activity | bareguard | rwxmap | barebox | Left open |
|---|---|---|---|---|
| Child agent with more power than the parent | ✅ rwx delegation only attenuates: child = min(requested, parent's); a child asking for more is clamped | - | - | - |
| Too many or too deep spawns | ✅ `limits.maxChildren` (lifetime total), `limits.maxDepth`, `spawn.ratePerMinute` (default 10) | - | - | - |
| Hand-backs flooding | ✅ `defer.ratePerMinute` (default 15) | - | - | - |
| Tracing who did what | ✅ audit lines carry `run_id`, `parent_run_id`, `spawn_depth`, `aid` | - | ✅ reported: one Gate per agent plus an audit-only Gate sharing one audit file | - |
| MCP server | 🟡 an MCP tool call is a tool call: allowlist or rwx rows gate it; what the server does inside is not seen | - | 🟡 reported: a server started inside is walled; one running outside with its own credentials is a hole | Out-of-sandbox MCP servers: OPEN |
| Cross-agent messages carrying instructions | ❌ cannot judge message content | - | - | OPEN (see door 10) |

## 8. Resources & spend

| Risk / malicious activity | bareguard | rwxmap | barebox | Left open |
|---|---|---|---|---|
| Runaway cost or tokens | ✅ `budget` caps costUsd and tokens, cumulative, with a soft-warn tier; halts with a human in the loop | - | - | - |
| Splitting a payment (200 + 200 vs a 400 limit) | ✅ the cumulative budget is the wall; a per-action regex is only a trigger | - | - | - |
| Cost that cannot be priced | 🟡 `Result.pricing:"unpriced"` accrues zero cost, counts tokens, emits an `unpriced` phase; `budget.failClosedOnUnpriced` (default off) halts | - | - | Default off: OPEN until the harness turns it on |
| Other countable things (writes, rows) | ✅ `budget.resources` cap-map | - | - | - |
| Too many steps | ✅ `limits.maxTurns` (each `gate.record` ticks) | - | - | - |
| CPU, memory, wall-clock time | ❌ | - | ❌ reported: no rlimit or cgroup | OPEN |

## 9. Answers & output

| Risk / malicious activity | bareguard | rwxmap | barebox | Left open |
|---|---|---|---|---|
| Made-up facts | 🟡 rubric `cited`: the worker grounds each claim with a quote and bareguard verifies it deterministically; only what the caller signs | - | - | Anything the signed spec does not name: OPEN |
| Mis-shaped or incomplete answer | ✅ rubric rules: `itemShape` (shape only, incl. compare, requiredWhen, uniqueBy), `cells`/`table`/`diff`, words and size rules, `carriesAny`, `listItems` | - | - | Truth of a value stays with `cited` |
| Wrong but well-formed answer | ❌ not judged; bareguard never runs an LLM | - | - | OPEN (a caller-side judge, if any) |
| Agent grades itself | ✅ the gate grades via `gate.checkStep`; a caller's verdict is never trusted | - | - | - |

## 10. Inputs & humans

| Risk / malicious activity | bareguard | rwxmap | barebox | Left open |
|---|---|---|---|---|
| Prompt injection via pages, files, tool results | ❌ cannot detect; the floor fences what an injected agent can DO (allowlist or rwx, scopes, budget) | - | - | Detection: OPEN |
| Approval fatigue, talking a human into "allow" | 🟡 asks go through `humanChannel`; `gate.haltContext()` and `gate.annotate` can put facts next to the ask; the reply shape is `{decision:"allow"}`; no one-time codes | - | - | Approval UX is the harness's; fatigue itself is OPEN |
| Leaving work for a later job, CI or human to send | ❌ the action is checked when proposed, not when a later job sends it | - | - | OPEN |
| Provenance of an input | 🟡 `flags` can ask or deny on a structured field such as provenance, if the harness mints it | - | - | Harness mints the flag |

## Lockdown recipes (what you can do today)

Each recipe is an allowlist or a single structured switch, and gets most of the way for its risk. Config is the real `new Gate({...})` shape; the harness still has to put the right field on the action. Allowlist-first: unlisted means denied.

**1. Untrusted input (limit prompt-injection damage).**
Goal: an action built from outside content cannot run without a human.
```js
flags: { source: { web: "ask", email: "ask", file: "ask" } }   // or "deny"
```
The harness sets `source` on any action whose arguments came from a page, email or outside file. `flags` reads `action.source` flat (string, number or boolean value) and fires before the allowlist.
Covers: injected instructions cannot act without a human. Does not cover: detecting the injection, or actions the harness did not mark.

**2. Browser: allowlist where it may act.**
Goal: look freely, act only with a human, navigate only to listed sites.
```js
rwx: { agent: "browser", agents: { browser: "r--" }, askUnheld: ["x"],
       tools: { browse: "r", click: "x", type: "x", submit: "x" } },
net: { allowDomains: ["example.com"] }
```
The agent holds read only; `click`/`type`/`submit` need `x`, so each asks the human (`rwx.ask`); an unlisted tool is denied. The navigation action must carry its target in `url` / `args.url`.
Covers: no buy, send or typed password without a human; no navigation off the list. Does not cover: what the page does after it loads (barebox's wire).

**3. Shell: only listed commands start.**
Goal: a closed list of command starts, run inside barebox.
```js
bash: { allow: ["git status", "ls", "cat"] }
```
The command is read from `cmd` (or `args.cmd` / `args.command`; `src/primitives/bash.js`); a command in any other field is not checked by `bash.allow`. Matching is on a word boundary; any command with a shell metacharacter (`; | & $ < >` and similar) is denied. rwx `bash` rows (`{"git status": "r"}`) are the alternative, not combinable with `bash.allow`.
Covers: only listed commands start. Does not cover: what a listed command does inside (barebox).

**4. Data leaving via URLs.**
Goal: no URL action to an unlisted host.
```js
net: { allowDomains: ["api.example.com"], denyPrivateIps: true }
```
Put every URL an action carries in `url` or `args.url`; net checks read only those. `allowDomains` matches the host or its subdomains.
Covers: no URL action to an unlisted host. Does not cover: URLs inside shell commands (barebox), DNS (the literal host only, no resolution).

**5. Files.**
Goal: file tools touch only named folders.
```js
fs: { readScope: ["/work/in"], writeScope: ["/work/out"] }   // absolute or ~/x; unset or [] = nothing
```
A write folder is not readable unless it is also in `readScope`.
Covers: file tools. Does not cover: shell reads (barebox).

**6. MCP plug-ins.**
Goal: only named MCP tools can be called; servers run inside barebox.
```js
tools: { allowlist: ["mcp:linear.app/*"] }     // or an rwx tools row per MCP tool
```
Treat each MCP tool call as a tool; unlisted is denied. Run MCP servers inside barebox, not beside it.
Covers: which MCP tools may be called. Does not cover: an MCP server's own network if it runs outside the sandbox.

Not offered on purpose: key-shape deny lists, network-word bash patterns, per-field URL scanning. Each would catch a small share and invite patching; the allowlists above and barebox's wire cover the same risks better.

## Starter profiles (copy, paste, edit the paths)

Three plain `new Gate({...})` configs, not an API: there is no `loadProfile`. Defaults are closed (ruling #86), so each one says what it opens. They are JSON on purpose: `test/risk-map-profiles.test.js` reads these exact blocks from this page, builds a real Gate from each and asserts outcomes, so the page cannot drift from the code. Pass your own `audit`, `budget` and `humanChannel` next to them. Replace `/path/to/project` with a real absolute path: a scope root must be a real path, not a symlink (on macOS `/tmp` is a symlink to `/private/tmp`, so use the resolved path).

**Profile: read-only** (look at files, nothing else). Opens `tools.allowlist` with read verbs and `fs.readScope`. `bash` and `net` need no key: a tool that is not in the allowlist is denied before any unset ask is raised. If one of your read verbs carries a `url`, add `net.allowDomains`.
```json
{
  "tools": { "allowlist": ["read", "list", "search"] },
  "fs": { "readScope": ["/path/to/project/in"] }
}
```

**Profile: coder** (edit a work folder, run a few commands, no network). Opens the tool verbs, `bash.allow`, both fs scopes and closes `net` with an empty list, so any action carrying a `url` is denied (`net.allowDomains`).
```json
{
  "tools": { "allowlist": ["read", "write", "edit", "bash"] },
  "bash": { "allow": ["git status", "git diff", "git add", "git commit", "npm test"] },
  "fs": { "readScope": ["/path/to/project/work"], "writeScope": ["/path/to/project/work"] },
  "net": { "allowDomains": [] }
}
```

**Profile: web** (fetch from a short host list). Opens the `fetch` verb and `net.allowDomains`; `denyPrivateIps` is on by default and is written out here so the intent is visible (a hostname check with no DNS). No `bash` or `fs` key: those tools are not in the allowlist, so they are denied.
```json
{
  "tools": { "allowlist": ["fetch"] },
  "net": { "allowDomains": ["api.example.com", "docs.example.org"], "denyPrivateIps": true }
}
```

## What stays open

- Prompt injection detection (the floor only limits the damage).
- Wrong-but-well-formed answers and anything outside the signed rubric spec.
- Actions a harness never labels (a browser click that buys or sends, a URL in a non-`url` field).
- DNS exfiltration through the barebox proxy, and data in a URL query (barebox, as reported). Planned M14 covers unknown hosts in ask/auto only; data in a URL to an already-allowed host stays open.
- CPU, memory and fork-bomb limits (neither tool).
- Install-script payloads, downloads, passwords typed into a wrong site, large or compressed bodies.
- Secret files not on barebox's mask list, `~/.claude` credentials, reachable unix sockets, MCP servers running outside the sandbox.
- APIs without an OpenAPI spec until hand-scored; wrong r/w/x scores.
- Work a later job or human sends; approval fatigue.
- Hardlinks and check-then-open races, retries and idempotency (harness).
