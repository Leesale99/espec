# R13 — lt-api spec system reference (owner's Feature / Rule / test formats)

## Summary

lt-api's `docs/spec/` is an executable-specification system with **five artifacts, each with one owner** [lt-api/docs/spec/README.md, read 2026-12-22]:

1. **The catalog** — authored Markdown rule files at `docs/spec/rules/<module>/<ID>.md`, one file per rule, strict YAML front matter + optional body with `## Notes`. The catalog is the canonical, hand-edited source of truth for business-rule content [lt-api/docs/spec/rules.schema.md, read 2026-12-22].
2. **The policies** — `docs/spec/policies.md`: 18 machine-checked invariants of the catalog and feature tree, one section per policy, implemented by `cmd/spec` [lt-api/docs/spec/policies.md, read 2026-12-22].
3. **The scenarios** — `docs/spec/features/<module>/<capability>.feature`: one capability per file, business-language Gherkin where every scenario/`Rule:` group carries exactly one `@rule:<ID>` tag [lt-api/docs/spec/gherkin-style.md, read 2026-12-22].
4. **The checker** — `cmd/spec`: validates rule front matter (strict decode), enforces all 18 policies, resolves every pointer in both directions (catalog ↔ feature tree ↔ Go tree), and generates the dashboard [lt-api/docs/spec/README.md, read 2026-12-22].
5. **The dashboard** — `docs/spec/coverage.md`, **generated** from rule files only; never hand-edited, freshness gated by `make spec/diff` [lt-api/docs/spec/coverage.md, read 2026-12-22].

**How the three primary artifacts bind together.** A rule file's front matter names: the one `authority` (decision owner), `enforcement[]` sites (each `path::Symbol` or migration path, with a `role`), the `refusal` chain, `verification.{unit,e2e,gherkin}` pointers, and the `expert-ref`/`knowledge-ref`. A `.feature` file expresses the rule from outside as a Gherkin scenario whose *name* is addressable as `<feature-file>::<scenario name>`; the rule's `verification.gherkin` pointer uses exactly that string, and the scenario carries `@rule:<ID>` resolving to the rule file whose stem is `<ID>` and whose directory is the module. **Policy 10** makes every `verification.gherkin` pointer resolve to a real scenario; **policy 12** makes feature tree and catalog agree in both directions; **policy 15** makes every Go enforcement site carry a `//rule:<ID>` annotation (and every annotation resolve to a catalog rule); **policy 13** binds step text to the glossary allowlist + denylist [lt-api/docs/spec/policies.md, read 2026-12-22].

**How execution binds.** `internal/spec/` is a Cucumber **godog** suite (`github.com/cucumber/godog v0.16.0` in `go.mod`) driving real Postgres (throwaway DB built from `migrations/`). Step definitions are regex-matched to Gherkin step phrasings; two step families exist: **facade steps** (drive the modules' real entry points — in this tree, the modules' own route tables called in-process over real Postgres) and **sabotage steps** (the `Owner` schema-owning DB pool writes directly, proving path-independent database refusals) [lt-api/internal/spec/doc.go, read 2026-12-22] [lt-api/internal/spec/steps_ride_test.go, read 2026-12-22] [lt-api/docs/spec/gherkin-style.md, read 2026-12-22].

**Mechanically enforced vs convention.** Enforced: strict front-matter decoding and layout/ID uniqueness; all 18 policies; `spec/gen --diff` freshness; `go test` assertions (godog scenarios); `spec prove` mutant/bypass verification. Convention (prose in `gherkin-style.md`, reviewed by humans): scenario readability, one-capability-per-file judgement, "a rule is proved in exactly one feature file", data-table style, background restraint [lt-api/docs/spec/gherkin-style.md, read 2026-12-22] [lt-api/docs/spec/policies.md, read 2026-12-22].

**Scale observed (2026-12-22):** 126 rules across 6 modules — 107 `implemented`, 19 `specified-only` (game 33, identity 22, kernel 17, ledger 7, platform 17, schedule 30) [lt-api/docs/spec/coverage.md, read 2026-12-22]; 10 feature files (game 4, identity 2, schedule 4) containing 148 `Scenario` blocks and 61 explicit `@rule:` tags (a tag on `Rule:` covers its grouped scenarios) [lt-api/docs/spec/features/game/ride_lifecycle.feature, read 2026-12-22] [lt-api/docs/spec/features/game/idempotency.feature, read 2026-12-22] [lt-api/docs/spec/features/game/players.feature, read 2026-12-22] [lt-api/docs/spec/features/game/settlement.feature, read 2026-12-22] [lt-api/docs/spec/features/identity/access.feature, read 2026-12-22] [lt-api/docs/spec/features/identity/account.feature, read 2026-12-22] [lt-api/docs/spec/features/schedule/deletion.feature, read 2026-12-22] [lt-api/docs/spec/features/schedule/fixtures.feature, read 2026-12-22] [lt-api/docs/spec/features/schedule/lifecycle.feature, read 2026-12-22] [lt-api/docs/spec/features/schedule/resolve.feature, read 2026-12-22]. Only game/identity/schedule have feature files; ledger/kernel/platform have rules proved by Go tests or `specified-only` with no scenario yet [lt-api/docs/spec/gherkin-style.md, read 2026-12-22].

---

## Facts with sources

### (0) Directory inventory (for context)

**`/Users/aleksrdvn/Projects/lt-api/docs/spec/` full tree** (`.DS_Store` omitted):

```
docs/spec/
├── README.md                 — executable-spec workflow, gate, policy registry, spec work/check/gen/prove
├── coverage.md               — GENERATED dashboard (126 rules: 107 implemented / 19 specified-only)
├── gherkin-style.md          — canonical Gherkin authoring style + mechanical tag/pointer/vocabulary rules
├── glossary.yaml             — seeded per-module step-vocabulary allowlist (common, game, identity, schedule; ledger/kernel/platform empty)
├── policies.md               — 18 machine-checked catalog policies, one section each
├── rules.schema.md           — format authority: frozen enums (§1), rule file (§2), policies pointer (§3), fixtures (§4), add-a-rule (§5), check (§6)
├── features/
│   ├── game/idempotency.feature
│   ├── game/players.feature
│   ├── game/ride_lifecycle.feature
│   ├── game/settlement.feature
│   ├── identity/access.feature
│   ├── identity/account.feature
│   ├── schedule/deletion.feature
│   ├── schedule/fixtures.feature
│   ├── schedule/lifecycle.feature
│   └── schedule/resolve.feature
├── prove/
│   ├── README.md             — registry schema (module yaml, R-XXX-NNN entry with scenarios/signoff/notes)
│   ├── game.yaml             — 11 mapped rules (R-GAME-001…035 subset)
│   ├── identity.yaml         — 5 mapped rules
│   ├── kernel.yaml           — 0 entries (comments-only = legal empty registry)
│   ├── ledger.yaml           — 0 entries
│   ├── platform.yaml         — 0 entries
│   └── schedule.yaml         — 18 mapped rules
└── rules/
    ├── README.md             — catalog directory map; retired-ids note (R-GAME-019, R-GAME-022 merged; ids never reused)
    ├── game/R-GAME-001…035.md  (33 files; gaps 019, 022 retired)
    ├── identity/R-IDENTITY-001…022.md (22 files)
    ├── kernel/R-KERNEL-001…017.md (17 files)
    ├── ledger/R-LEDGER-001…007.md (7 files)
    ├── platform/R-PLATFORM-001…017.md (17 files)
    └── schedule/R-SCHEDULE-001…030.md (30 files)
```

[lt-api/docs/spec/README.md, read 2026-12-22] [lt-api/docs/spec/coverage.md, read 2026-12-22] [lt-api/docs/spec/rules/README.md, read 2026-12-22] [lt-api/docs/spec/prove/README.md, read 2026-12-22] [lt-api/docs/spec/features/game/ride_lifecycle.feature, read 2026-12-22]

**`/Users/aleksrdvn/Projects/lt-api/internal/spec/` full tree**:

```
internal/spec/
├── doc.go                   — package doc: suite architecture (real Postgres, route tables, fixtures, assertions)
├── harness_test.go          — composition root mirroring cmd/api/main.go; bare and gated routers; specMailer; in-process call/callGated
├── sabotage_test.go         — §8 Owner-pool step family + SQLSTATE/constraint/RAISE-name assertions
├── steps_identity_test.go   — identity/access + account step definitions (1431 lines)
├── steps_players_test.go    — player registration / idempotency step definitions (1100 lines)
├── steps_ride_test.go       — ride lifecycle steps: world, clock, commands, assertions, refusals (649 lines)
├── steps_schedule_test.go   — calendar step definitions (1714 lines)
├── steps_settlement_test.go — settlement step definitions (443 lines)
├── suite_test.go            — godog InitializeScenario: Before hook newWorld + register all six step families
├── testmain_test.go         — TestMain: testdb.Setup over migrations, composeSpecApplication, godog run (SPEC_FEATURE_PATHS opt-in), then m.Run()
└── world_test.go            — fixture DSL/world state, TRUNCATE resetSQL, world builders, clock manipulation
```

[lt-api/internal/spec/doc.go, read 2026-12-22] [lt-api/internal/spec/suite_test.go, read 2026-12-22] [lt-api/internal/spec/testmain_test.go, read 2026-12-22] [lt-api/internal/spec/harness_test.go, read 2026-12-22] [lt-api/internal/spec/sabotage_test.go, read 2026-12-22] [lt-api/internal/spec/world_test.go, read 2026-12-22]

### (a) Feature file format

**Path and header.** Path is `docs/spec/features/<module>/<capability>.feature`; `<module>` is a directory under `docs/spec/rules/`; `<capability>` is lowercase with underscores, "a coherent slice of behaviour (`ride_lifecycle`)". Exactly one `Feature:` per file: the feature **is** the capability, tagged `@<module>` on its first line [lt-api/docs/spec/gherkin-style.md, read 2026-12-22]. The `Feature:` description states business intent in the expert's words — prose window onto the rules (`expert-ref` domain knowledge), not steps [lt-api/docs/spec/gherkin-style.md, read 2026-12-22].

**Module feature policy.** The tree holds capabilities for three modules: `game` (`ride_lifecycle`, `settlement`, `players`, `idempotency`), `identity` (`account`, `access`), `schedule` (`lifecycle`, `fixtures`, `resolve`, `deletion`). The other three (`ledger`, `kernel`, `platform`) have no capability: their implemented rules are proved by Go tests and their `specified-only` rules have no proof to write yet. "A module gets a feature file when a business-visible rule needs one, not for symmetry." [lt-api/docs/spec/gherkin-style.md, read 2026-12-22]

**Rule tags — one scenario, one rule.**
- Every scenario carries **exactly one** `@rule:R-XXX-nnn` tag, resolving to `docs/spec/rules/<module>/<ID>.md` (id is the file stem, module is its directory) [lt-api/docs/spec/gherkin-style.md, read 2026-12-22].
- **Preferred shape 1:1**: one scenario per rule, tag on the scenario. Alternatively a `Rule:` groups several scenarios; the `@rule` sits on the `Rule:` line and scenarios inherit it — those scenarios carry no `@rule` of their own and no scenario carries a second rule's tag. "A rule is proved in exactly one feature file; another file may mention it in prose but may not tag it. A scenario that proves no rule does not belong in these files." [lt-api/docs/spec/gherkin-style.md, read 2026-12-22].
- Tag ↔ rule file validated both ways by policy 10 (gherkin pointer → scenario) and policy 12 (feature tree ↔ catalog) [lt-api/docs/spec/gherkin-style.md, read 2026-12-22] [lt-api/docs/spec/policies.md, read 2026-12-22].

**Example structure (from `ride_lifecycle.feature`).** `@game` on line 1; `Feature: Ride lifecycle`; two prose paragraphs describing the state machine and database refusal; `Background:` with 6 steps building season, teams, player, and three match days; then `@rule:R-GAME-001` + `Rule: Rides are born locked` with a plain `Scenario:` and a `Scenario Outline:` + `Examples:` table, followed by `@rule:R-GAME-002`, `@rule:R-GAME-003`, `@rule:R-GAME-007`, `@rule:R-GAME-025` in the same pattern [lt-api/docs/spec/features/game/ride_lifecycle.feature, read 2026-12-22].

**Scenario names.** Unique within the file. The pair `<feature-file>::<scenario name>` (e.g. `docs/spec/features/game/ride_lifecycle.feature::A new ride is born locked`) is the catalog's `verification.gherkin` pointer and the prove registry's scenario pointer. Name is a human sentence in sentence case: no rule id, no "should", no code words; may reuse the rule's `title` verbatim but not required; must be falsifiable on its own. A name with a colon, trailing space, or `#` is not addressable. Renaming a scenario is an edit to the catalog too (and to the prove registry, which addresses the same way) [lt-api/docs/spec/gherkin-style.md, read 2026-12-22] [lt-api/docs/spec/README.md, read 2026-12-22].

**`Background:`.** Builds the world every scenario in the file shares (season, rounds, teams, players, fixture calendar) through **facade** steps (§7). It never asserts and never performs the behaviour under test. One-scenario preconditions (a locked ride, settled match, clock) belong in that scenario's `Given`. Half a dozen steps is the ceiling; if shared world keeps growing, the file is probably two files [lt-api/docs/spec/gherkin-style.md, read 2026-12-22].

**Data tables / `Scenario Outline`.** A table is for a rule that is a **list of cases** (legal/illegal transition pairs, money bounds, phase windows), not a scenario with many inputs: header row, one case per row, columns padded to align, each row independently meaningful, exact values never ranges (`"a stake of zero tokens"`, not `"a bad stake"`). Use `Scenario Outline` when every row runs the same steps; a table inside one scenario only when rows are assertions about one artefact [lt-api/docs/spec/gherkin-style.md, read 2026-12-22]. Example: `Scenario Outline: A ride cannot be born in any other state` iterates `state` values `won_pending/burned/unlocked/lost` under `When the Owner pool tries to insert a ride … in the state "<state>"` [lt-api/docs/spec/features/game/ride_lifecycle.feature, read 2026-12-22].

**Vocabulary policy (§6).** Readers must verify intent without Go/SQL/transport knowledge. Domain vocabulary: `ride, lock, unlock, burn, continue, arrive, settle, wait on a decision, round, match, season, team, player, match day, tokens, stake, bonus, streak, TB, committed result, open round, refused`.
- **Forbidden in step text and scenario names** (transport/how): `HTTP, HTTPS, JSON, request, response, header, headers, status code, endpoint, route, handler, DTO, payload`, numeric statuses (`200, 401, 409, 422, 500`), and SQL vocabulary in facade steps (`SELECT, INSERT, UPDATE, CHECK, WHERE`, table/column names) [lt-api/docs/spec/gherkin-style.md, read 2026-12-22].
- Say **"refused"** instead of "409"; "the player locks tokens" instead of "the POST /v1/rides route"; "the ride is locked" instead of "the body carries state=locked". Named refusals give the business cause: `"as an illegal transition"`, `"as the round not being open"`, `"as the wrong phase"`, `"as an unactivated account"`, `"as a permission she does not hold"` — the status is not the name [lt-api/docs/spec/gherkin-style.md, read 2026-12-22].
- Database object names are allowed **only** in sabotage assertions (§8). Concrete nouns, not abstractions (`"Spring 2026"`, `"Team A"`, `"Ana"`, `match day 1`). Numbers: tokens whole (`10 tokens`), money two decimals (`9.60`, `1.80`), scores as `2–1` (en dash) [lt-api/docs/spec/gherkin-style.md, read 2026-12-22].
- **Mechanical enforcement of vocabulary (policy 13):** transport half is an ERROR in every step; every remaining token must be declared in the module's section of `docs/spec/glossary.yaml` (or `common`). Exemptions: §8-shaped steps may use SQL words and underscore-joined database object names only when the name is REAL (a `refusal.constraint`/`refusal.sentinel` in a rule file, or literally in a `migrations/*.sql` file); SQL homographs (`check`, `unique`, `index`, `references`, `create`, `table`, `column`) fire only beside another SQL word or DB object noun (`key`, `database`, `schema`, `row`), with stopword skipping (`a`, `an`, `the`, `new`, `temporary`, `each`, `every`, `per`); hard SQL keywords fire alone. Denylist also reads tokens split on `_`; docstrings and data-table cells are scanned; glossary entries that merely respell denylisted words are rejected [lt-api/docs/spec/gherkin-style.md, read 2026-12-22] [lt-api/docs/spec/policies.md, read 2026-12-22].

**What does not belong in a feature (§10).** Mechanical field rules (format, length, rounding); concurrency interleavings needing two sessions and a forced pause (the *observable* half belongs here — "the same result arriving twice pays the bonus once" — the race itself lives in Go race tests); wire framing (permissions, pagination, headers); anything facades cannot do (rule provable only by package internals is recorded in the catalog instead of inventing a step) [lt-api/docs/spec/gherkin-style.md, read 2026-12-22].

**Review checklist (§12).** (1) Could a reader knowing no Go/SQL/HTTP state what breaks if the rule is removed? (2) Does every `Then` name a business fact (state, money, refusal), not a mechanism? (3) Exactly one `@rule` per scenario, id resolves to a file, names unique in file, matches catalog `verification.gherkin` pointers. (4) No forbidden word from §6. (5) Every sabotage `Then` names a real database object as the migration spells it (or default name the store gives it), and the sabotaged rule really has database authority [lt-api/docs/spec/gherkin-style.md, read 2026-12-22].

### (b) Rule document format

**Path & loading.** One authored Markdown file per rule at `docs/spec/rules/<module>/<ID>.md`; directory names module, file stem names id. `rules/README.md` at top level is the only non-directory exception; inside a module dir only regular non-dotfile `*.md` (dotfiles/non-md/subdirs are errors). Loader is **strict**: front matter must open `---` on line 1 and close on the next `---`, holds exactly one YAML document, and unknown/misspelled keys are hard errors (`scope:` and `notes:` are decoding errors). Front-matter `id` must equal the stem, `module` must equal directory; ids unique across catalog. Ordering deterministic: module enum order (`schedule`, `game`, `identity`, `ledger`, `kernel`, `platform`), then `id` ascending [lt-api/docs/spec/rules.schema.md, read 2026-12-22].

**Body.** Everything after the closing fence is authored Markdown prose; the loader reads exactly one thing: prose under the single `## Notes` heading (used by policies 5 and 8). Further `##` sections are docs and ignored; notes end at next level-2 heading. A **non-empty body with no `## Notes` heading is an error**; a rule with nothing to say has no body at all. `notes`, `stale_pointer`, `tie` are compared in canonical whitespace-collapsed form [lt-api/docs/spec/rules.schema.md, read 2026-12-22].

**Full front-matter field schema** [lt-api/docs/spec/rules.schema.md, read 2026-12-22]:

| field | type | required | allowed values / rules |
|---|---|---|---|
| `id` | string | yes | `^R-[A-Z]+-\d{3}$`; flat per module, stable once assigned, never renumbered, never reused; equals file stem. Retired rule's file deleted and recorded in `rules/README.md` |
| `title` | string | yes | Short imperative name (`"Rides are born locked"`) |
| `statement` | block string | yes | 1–3 sentences of business language; what the business demands; no code-speak; stays machine-readable front matter |
| `module` | enum | yes | `schedule` \| `game` \| `identity` \| `ledger` \| `kernel` \| `platform`; owner context of the rule; equals directory name |
| `entity` | string | yes | Table or aggregate (`ride`, `balance`, `journal_entry`); **descriptive only** — no policy reads it |
| `category` | enum | yes | `invariant` (default authority `database`), `policy` (`domain`), `orchestration` (`service`), `interface` (`handler`), `persistence-fact` (`repository`), `refusal-mapping` (per rule), `boundary` (`composition root`) |
| `status` | enum | yes | `implemented` \| `specified-only` \| `drifted` |
| `authority` | enum | yes | Exactly one: `database` \| `domain` \| `service` \| `repository` \| `composition-root` \| `handler`. Deviating from category default ⇒ `## Notes` required (policy 8) |
| `mechanism` | enum \| null | iff `authority: database` | `constraint` \| `trigger` \| `composite-fk`. Only when `authority: database`; any other authority ⇒ null (policy 6). Constraint preferred; triggers only for what constraints cannot express; no policy math in SQL; seeded reference data catalogued as `constraint` (no `seed` value) |
| `write_scope` | enum \| null | required for `authority: database`; optional elsewhere | `row-local` (only `NEW`, CHECK-expressible) \| `cross-row` (`OLD`, sibling row, group aggregate) \| `cross-table` (another table's facts; usually boundary smell). Key is `write_scope:`; `scope:` is a hard decoding error |
| `enforcement` | list | yes (may be `[]` only for `specified-only`) | Items below |
| `enforcement[].site` | string | yes | Go: `path::Symbol` (e.g. `internal/game/internal/core/domain/ride.go::Ride.Create`); SQL: migration id (`migrations/000012_add_rides_insert_state_gate.up.sql`). **Never line numbers.** |
| `enforcement[].layer` | enum | yes | `handler` \| `composition-root` \| `validator` \| `service` \| `domain` \| `repository` \| `db-constraint` \| `db-trigger` |
| `enforcement[].role` | enum | yes | `authoritative` (the decision for the one authority layer; repeated only for disjoint cases) \| `defense-in-depth` (data-carrying copy; needs `pinned_by` or rule's `tie`) \| `advisory-copy` (caller-facing pre-check only; exempt from tie) |
| `enforcement[].pinned_by` | string \| null | yes (explicit) | Fixture id; `null` allowed only under copy policy: `defense-in-depth` needs rule `pinned_by` OR a rule `tie` note; `advisory-copy` exempt (policy 7); every non-null must name a fixture some rule declares as `fixture` (policy 11) |
| `refusal` | map \| null | recommended; omitted for rules that cannot refuse and undesigned `specified-only` | Chain fields below |
| `refusal.code` | string | in refusal | 5-character SQLSTATE, or reserved word `synthetic` (Go-only refusal, no SQLSTATE). Illustrative set `P0001`, `23514`, `23503`, `23001`; any real SQLSTATE valid; outside illustrative set = WARN never ERROR (policy 17) |
| `refusal.constraint` | string \| list \| null | in refusal | Named refusal (constraint name or the name trigger `RAISE`s); list when several constraints |
| `refusal.sentinel` | string \| null | in refusal | Domain sentinel the repository/ACL maps to (`ErrInvalidTransition`, …); `null` = unmapped |
| `refusal.http` | int \| null | in refusal | Status the handler writes, must be 100–599; `null` = falls through to 500 |
| `fixture` | string \| null | no | Shared change-detector fixture id this rule's copies are pinned to |
| `verification.unit` | list of strings | yes for `implemented` (one of three) | `path::TestSymbol` (add `::Subtest` only if stable); "Must exist **today** — grep it" |
| `verification.e2e` | list of strings | no | `path::TestSymbol`; counts toward policy 3 like `unit` |
| `verification.gherkin` | list of strings | no | `<feature-file>::<scenario name>` under `docs/spec/features/**`; scenario carries an `@rule:R-...` tag; policy 10 resolves every pointer |
| `expert-ref` | string (path) | required for `specified-only` | Domain source path under `docs/league-tokens-learning-phases/` (`domain-knowledge.md` or `domain-knowledge-game-engine.md`; existing rules may point at a phase guide; checker accepts any existing file under that directory) |
| `knowledge-ref` | string (path) \| null | no | Auxiliary knowledge note under `docs/league-tokens-learning-phases/` (policy 16); **additional** to `expert-ref`, never replacement |
| `stale_pointer` | block string \| null | no | Rot note (dead file, deleted test, moved enforcement); legal **only** on `status: implemented` (policy 5); front-matter field, not a `notes:` prefix |
| `tie` | block string \| null | no | How a data-carrying copy is tied to authority (wrong copy ⇒ authority refuses; its own test fails first); policy 7 accepts non-null `tie` in place of a `pinned_by` fixture for `defense-in-depth` |

**Category ↔ authority defaults and deviation rule.** `category` names the default, `authority` records actual decision owner; a deviating authority MUST explain in `## Notes` (policy 8). `invariant`→`database`, `policy`→`domain`, `orchestration`→`service`, `interface`→`handler`, `persistence-fact`→`repository`, `refusal-mapping`→per rule, `boundary`→composition root [lt-api/docs/spec/rules.schema.md, read 2026-12-22].

**Database vs repository authority distinction** (schema §1): `database` is path-independent (constraint/trigger/unique/composite-FK fires from any path: app, psql, future service, backfill script); verification is a sabotage scenario attempting the forbidden write through the Owner pool bypassing application code. `repository` is path-dependent (predicate/CAS/FOR SHARE/guard call lives inside specific repository code paths); verification is call-set pinning fixtures proving every writing query includes the guard [lt-api/docs/spec/rules.schema.md, read 2026-12-22].

**Status values & preconditions** (schema §1, §2):
- `implemented`: rule holds in code today, every named site exists, ≥1 verification pointer exists (policy 3); at least one enforcement site + one verification pointer, all pointers resolve today [lt-api/docs/spec/policies.md, read 2026-12-22].
- `specified-only`: designed from domain sources, no code yet; requires `expert-ref`, no `enforcement`, no `verification`, no invented refusal (policy 4) [lt-api/docs/spec/policies.md, read 2026-12-22].
- `drifted`: rule content disagrees with domain sources or actual behavior, or data-carrying copy has no tie; `## Notes` names disagreement (policy 5). **Rot is not drift**: a rotted pointer stays `status: implemented` and is recorded in `stale_pointer` [lt-api/docs/spec/rules.schema.md, read 2026-12-22].
- When rule conflicts with domain sources, domain sources win: mark `drifted` and fix rule, never bend source to code; applied migrations are immutable history (fix catalog/prose, not migration) [lt-api/docs/spec/rules.schema.md, read 2026-12-22].

**Policy 14 category binds verification/refusal surface (implemented only).** `interface` ⇒ refusal present & `refusal.http` non-null, `verification.gherkin` forbidden. `refusal-mapping` ⇒ `verification.gherkin` forbidden. `persistence-fact` ⇒ `verification.gherkin` forbidden and ≥1 `verification.unit` required. `invariant`/`policy` ⇒ WARN (not ERROR) when no `verification.gherkin`. `orchestration`/`boundary` ⇒ unconstrained [lt-api/docs/spec/policies.md, read 2026-12-22].

**Refusal mapping house convention** (schema §2): `P0001` trigger → `domain.ErrInvalidTransition` → 409; `23514` on `rides_money_state_coupling` → `ErrInvalidTransition` mapped by constraint name (other rides CHECKs fall through) → 409; `23001` RESTRICT delete → `ErrRecordInUse` → 409; `23503` FK violation → `ErrNotFound` (game birth INSERT unknown parent) or `ErrRecordInUse` (RESTRICT delete) → 404/409; Go-only `ErrInvalidRoundPhase` → 409; `ErrRoundNotOpen` → 409; unmapped `23514` → 500 (gap; see R-GAME-004). "The table is the house convention's *illustrative* set, not a closed vocabulary: any 5-character SQLSTATE may be catalogued — the mapping is the rule, the code list is the frequency." [lt-api/docs/spec/rules.schema.md, read 2026-12-22].

**Front matter of R-GAME-001, verbatim** [lt-api/docs/spec/rules/game/R-GAME-001.md, read 2026-12-22]:

```yaml
---
id: R-GAME-001
title: Rides are born locked
statement: |
  A ride may only come into existence in the locked state. Every other state is
  reachable only through a transition the state gate checks, so no writer — the
  application, a migration script, a test shortcut — can plant a ride directly in
  won_pending, burned, unlocked or lost.
module: game
entity: ride
category: invariant
status: implemented
authority: database
mechanism: trigger
write_scope: row-local
enforcement:
  - site: migrations/000012_add_rides_insert_state_gate.up.sql
    layer: db-trigger
    role: authoritative
    pinned_by: null
  - site: internal/game/internal/core/domain/ride.go::Ride.Create
    layer: domain
    role: defense-in-depth
    pinned_by: null
refusal:
  code: P0001
  constraint:
    - ride_insert_requires_locked_state
  sentinel: ErrInvalidTransition
  http: 409
fixture: null
verification:
  unit:
    - internal/game/internal/core/domain/ride_test.go::TestRide_Create
    - internal/game/internal/adapter/outbound/postgres/ride_repo_test.go::TestRideRepository_InsertAndGet
  e2e:
    - internal/e2e/rides_test.go::TestCreateRideHandler
  gherkin:
    - docs/spec/features/game/ride_lifecycle.feature::A new ride is born locked
expert-ref: docs/league-tokens-learning-phases/phase-02-domain-model-and-state-machines.md
knowledge-ref: docs/league-tokens-learning-phases/domain-knowledge-game-engine.md
stale_pointer: null
tie: |-
  Ride.Create fails loudly — it never drifts silently, because a wrong copy makes 000012 refuse the INSERT (409) and TestRide_Create fails first.
---
```

Body note: the `## Notes` explains why the insert half is a trigger not a CHECK (predicate is INSERT-only; a CHECK would also refuse UPDATEs reaching the other four states), that `Ride.Create` constructs rather than rechecks, and that no shared fixture exists hence `pinned_by: null` [lt-api/docs/spec/rules/game/R-GAME-001.md, read 2026-12-22].

**Front matter of R-GAME-002, verbatim** [lt-api/docs/spec/rules/game/R-GAME-002.md, read 2026-12-22]:

```yaml
---
id: R-GAME-002
title: Ride state transitions follow the five-state graph
statement: |
  A ride moves only along the legal graph: locked → won_pending or lost;
  won_pending → locked (continuation), burned or unlocked. No other state change is
  possible for any writer.
module: game
entity: ride
category: invariant
status: implemented
authority: database
mechanism: trigger
write_scope: row-local
enforcement:
  - site: migrations/000017_app_level_result_agreement.up.sql
    layer: db-trigger
    role: authoritative
    pinned_by: null
  - site: internal/game/internal/core/domain/ride.go::transitions
    layer: domain
    role: defense-in-depth
    pinned_by: null
  - site: internal/game/internal/core/domain/ride.go::canTransition
    layer: domain
    role: defense-in-depth
    pinned_by: null
refusal:
  code: P0001
  constraint:
    - ride_state_transition_illegal
  sentinel: ErrInvalidTransition
  http: 409
fixture: null
verification:
  unit:
    - internal/game/internal/core/domain/ride_test.go::TestRide_InvalidTransitions
    - internal/game/internal/adapter/outbound/postgres/ride_repo_test.go::TestRideRepository_DecisionGuardedTx
  e2e:
    - internal/e2e/rides_test.go::TestRideCommandHandlers
  gherkin:
    - docs/spec/features/game/ride_lifecycle.feature::A won match leaves the ride waiting on a decision
expert-ref: docs/league-tokens-learning-phases/phase-02-domain-model-and-state-machines.md
knowledge-ref: docs/league-tokens-learning-phases/domain-knowledge-game-engine.md
stale_pointer: null
tie: |-
  both Go sites fail loudly — they never drift silently, because the trigger refuses the arrival and the refused ride's own test fails first.
---
```

Body note: the graph is OLD-vs-NEW so it must live in the trigger; domain `transitions` map is the same graph in Go (used by every command guard) and `canTransition` is the lookup listed separately; the store's two transactional production paths (`DecisionGuardedTx`, `ArriveTx`) are the only write doors [lt-api/docs/spec/rules/game/R-GAME-002.md, read 2026-12-22].

**Schema coverage — deviating authority example (R-GAME-010).** `category: invariant`, `status: implemented`, `authority: service` (deviates from invariant default `database`), `mechanism: null`, `write_scope: cross-table`, `fixture: scoreStateRule`, `refusal.code: synthetic`, `refusal.constraint: null`, `refusal.sentinel: ErrInvalidTransition`, `http: 409`; three enforcement sites: authoritative at `internal/game/internal/core/service/settlement.go::resultAgreement` (`layer: service`), defense-in-depth at `settlement.go::Service.settleRideFromResult` and `internal/schedule/internal/model/match.go::Match.Winner` both `pinned_by: scoreStateRule`; `verification.unit` 5 pointers, `e2e: null`, `gherkin` 2 pointers [lt-api/docs/spec/rules/game/R-GAME-010.md, read 2026-12-22]. Notes explain why the check left the trigger (cross-context read the boundary rule removes; `write_scope: cross-table` is exactly why 000017 moved it to Go) [lt-api/docs/spec/rules/game/R-GAME-010.md, read 2026-12-22].

**Adding a rule (§5, two paths)** [lt-api/docs/spec/rules.schema.md, read 2026-12-22]:
- **Path A — specify first (default)**: pick module + next free id; create file with `status: specified-only`, `expert-ref`, `enforcement: []`, no `verification`, `refusal` null unless expert doc names one; author `@rule:<ID>` scenario + glossary words same change; run `make audit` expecting the new scenario to fail red (no code yet); stop. Follow-up pass fills sites/refusal/verification and flips to `implemented`.
- **Path B — catalog existing behavior**: pick id; fill front matter from code, `status: implemented` (requires ≥1 site + pointer resolving today); author scenario + glossary; add `//rule:<ID>` annotation on each Go enforcement site. A scenario that fails here means code and rule disagree ⇒ `status: drifted` with disagreement in notes.
- Gate for both: `go run ./cmd/spec check --strict`, `make spec/gen`, `make audit/static` green, plus VERIFIED prove for rule-id batches; `make spec/gen` required because `make spec/diff` fails stale dashboard [lt-api/docs/spec/rules.schema.md, read 2026-12-22] [lt-api/docs/spec/README.md, read 2026-12-22].

### (c) Gherkin style guide rules

**Two step families** [lt-api/docs/spec/gherkin-style.md, read 2026-12-22]:

**A — Facade steps (default; drives module entry points over real Postgres; real migrations/roles, nothing stubbed, no hand-written SQL).** "A feature with no facade scenario is not proving business behaviour."

| step | shape |
|---|---|
| `Given` | `Given a|the <world noun> <fact or state>` — builds the world, may act |
| `When` | `When the <actor> <domain verb> <object> [<qualifier>]` — one action |
| `Then` | `Then the <subject> <is|reads|carries|keeps|has|waits|holds|lists> <observable>` — one fact |
| `Then` | `Then the <subject> is refused [as <named refusal>]` — refusal shape |
| `Then` | `Then the refusal names <the field or fact to change>` — refusal's detail |
| `Then` | `Then no <thing> exists|was recorded|arrives` — negative fact |

- **Actors** are business roles, singular, named only when a scenario needs a particular person: `player`, `organiser`, `member`, `visitor`, `administrator`, `settlement` (`owner` — schema-owning role — belongs to §8 sabotage alone; a `Then` may instead make calendar/page/answer/ride the subject) [lt-api/docs/spec/gherkin-style.md, read 2026-12-22].
- **Domain verbs**: locks tokens, burns, unlocks, continues the ride, arrives, settles, completes a round, opens/closes a round, declares a season open, adds/schedules/postpones/corrects/prices/resolves a match day, deletes a round/season/match day/team, registers a player, registers, activates, signs in, asks for a fresh activation mail, opens the list of seasons/players, records a team, renames a player [lt-api/docs/spec/gherkin-style.md, read 2026-12-22].
- **One action per `When`**; no "do X and Y" steps; `And` continues same family and tense. Assert only what a product owner can see — state, stake, bonus, streak, whether refusal happened and *which* refusal — never a row count, column, error string, or status code. Preconditions only a system path can build (a ride waiting on a decision, closed round) are still facade steps; harness builds them as the product would, never by writing rows. Money assertions give exact figure and which side moved [lt-api/docs/spec/gherkin-style.md, read 2026-12-22].
- Style-guide facade example (verbatim) [lt-api/docs/spec/gherkin-style.md, read 2026-12-22]:

```gherkin
    Given the season "Spring 2026" has 2 rounds
    Given it is 3 hours before round 1's first match
    When the player locks 10 tokens on "Team A" for match day 1
    Then the ride is locked
    When match day 1 ends "2–1" to "Team A"
    Then the ride waits on a decision with a bonus of 8.00
    When the player burns the ride
    Then the command is refused as the wrong phase
```

**B — Sabotage steps (a direct database write by the `Owner` pool, bypassing every facade/use-case/guard; proves the rule is path-independent because the database refuses the write itself).**

| step | shape |
|---|---|
| `When` | `When the Owner pool tries to <forbidden write, in domain words> <object>` |
| `Then` | `Then the write is refused by <database object>` |
| `Then` | `Then the write is refused for <the fact the store stamps>` (e.g. `the write is refused for the id the store stamps`, SQLSTATE `428C9`) |
| `Then` | `Then the refusal names <raised name>` — only when the gate's own name differs |
| `Then` | `Then the write is allowed` — carve-out case |

- One forbidden write per scenario. `<database object>` is the gate/raise name as the migration spells it (`rides_state_insert_gate`, `rides_state_gate`), or a declarative constraint by actual name (`rides_money_state_coupling`, `rides_tokens_locked_check`), including default Postgres names for unnamed UNIQUE/PKEY when that is the surfaced name (`user_tokens_pkey`, `permissions_code_key`, `roles_permissions_pkey`) [lt-api/docs/spec/gherkin-style.md, read 2026-12-22].
- Sabotage only for rules whose catalog `authority` is `database` (or where DB holds a load-bearing copy); for `domain`/`service` authority a bypassing writer is allowed by design, so a sabotage scenario would be a false promise — prove at facade and say why in a `#` comment above the `Rule:`. Build the row through facade first, then sabotage *that* row; still a business scenario; never assert a Go sentinel/error string/status here [lt-api/docs/spec/gherkin-style.md, read 2026-12-22].
- Carve-out deserves its own scenario: the state-preserving rewrite the trigger deliberately allows has its own step `When the Owner pool rewrites the frozen ride without changing its state or its match` paired with `Then the write is allowed` [lt-api/docs/spec/gherkin-style.md, read 2026-12-22].
- Style-guide sabotage example (verbatim) [lt-api/docs/spec/gherkin-style.md, read 2026-12-22]:

```gherkin
    When the Owner pool tries to move the ride straight to "burned"
    Then the write is refused by rides_state_gate
    And the refusal names ride_state_transition_illegal
```

**Vocabulary enforcement also appears in the style guide:** §6 denylist applies everywhere; §8 sabotage family is exempt from the SQL half (transport half still applies); real-name rule for database objects; glossary extension is part of the change that needs the word [lt-api/docs/spec/gherkin-style.md, read 2026-12-22].

**Step inventory rule (§11).** The standardized step vocabulary lives only in godog step definitions under `internal/spec/` (`steps_ride_test.go`, `steps_schedule_test.go`, `steps_settlement_test.go`, `steps_players_test.go`, `steps_identity_test.go`, plus sabotage family and shared world/harness). The style guide intentionally does not duplicate them; a hand-maintained inventory would drift. "A phrasing the tree has never used has no step behind it, so check the definitions before inventing one" [lt-api/docs/spec/gherkin-style.md, read 2026-12-22].

**Manual recipes (§9)** (cheap pre-check; `make spec/check` is the gate): grep rule file behind a tag; feature file tagging a rule; scenario behind a catalog pointer; capability skeleton (`Rule:`/`Scenario:` lines); tag-to-rule resolution loop; transport word and numeric status sweep; SQL word sweep (every hit must be Owner-pool §8 or an error); real database object check (`rg … docs/spec/rules migrations`); glossary section lookup [lt-api/docs/spec/gherkin-style.md, read 2026-12-22].

### (d) Go test mapping

**Framework.** `github.com/cucumber/godog v0.16.0` (go.mod) [lt-api/go.mod, read 2026-12-22]; imports `github.com/cucumber/godog` in step files and suite/testmain [lt-api/internal/spec/steps_ride_test.go, read 2026-12-22] [lt-api/internal/spec/suite_test.go, read 2026-12-22] [lt-api/internal/spec/testmain_test.go, read 2026-12-22]. The suite is run through Go's test harness: `TestMain` builds the throwaway Postgres DB with `testdb.Setup` over explicit migration list `migrations/000001…000022`, composes the application (`composeSpecApplication`, mirroring `cmd/api/main.go`), sets `godog.TestSuite{Name: "spec", ScenarioInitializer: InitializeScenario, Options: &godogOpts}.Run()`, then `m.Run()`; exit status is worse of godog and Go tests. `godogOpts.Paths` defaults to `../../docs/spec/features`; `SPEC_FEATURE_PATHS` (newline-separated `feature:line` paths) lets `spec prove` narrow the suite [lt-api/internal/spec/testmain_test.go, read 2026-12-22].

**Binding.** `suite_test.go` `InitializeScenario(sc *godog.ScenarioContext)` registers a `Before` hook per scenario that creates a fresh `world` via `newWorld(ctx)` (truncates tables with `RESTART IDENTITY`, empties held mail) and stores it under `worldKey{}` in `context.Context`; then calls `registerRideSteps`, `registerSettlementSteps`, `registerScheduleSteps`, `registerIdentitySteps`, `registerGamePlayerSteps`, `registerSabotageSteps` [lt-api/internal/spec/suite_test.go, read 2026-12-22] [lt-api/internal/spec/world_test.go, read 2026-12-22]. Each step definition is attached with `sc.Step(<regex>, fn)`; step functions have signature `func(ctx context.Context, args...) (context.Context, error)` and read/update world via `worldFrom(ctx)`. Helpers `stepOK(ctx)` and `stepFailed(ctx, err)` are the standard no-failure/failure returns [lt-api/internal/spec/steps_ride_test.go, read 2026-12-22] [lt-api/internal/spec/suite_test.go, read 2026-12-22].

**Example bound steps from `steps_ride_test.go`** [lt-api/internal/spec/steps_ride_test.go, read 2026-12-22]:

```go
func registerRideSteps(sc *godog.ScenarioContext) {
	// The world (Background).
	sc.Step(`^the season "([^"]+)" has ([0-9]+) rounds$`, seasonWithRounds)
	...
	// Riding: the lock and the decision commands.
	sc.Step(`^the player locks (-?[0-9]+) tokens on "([^"]+)" for match day ([0-9]+)$`, playerLocksTokens)
	sc.Step(`^the player (burns|unlocks|continues) the ride$`, playerDecides)
	...
	// Assertions.
	sc.Step(`^the ride is locked$`, rideIsLocked)
	sc.Step(`^the command is refused as an illegal transition$`, commandRefusedAsIllegalTransition)
	...
}
```

**World/fixture patterns.** `world` holds `app`, season/round/team/player/match-day maps, ride ids, identity members, held mail, idempotency keys, last response and `lastPgError` [lt-api/internal/spec/world_test.go, read 2026-12-22]. World rows (season, rounds, teams, match days, players) are planted with the `Owner` pool because neither module exposes create entry points for the calendar world; ride rows are always produced through the product (create → settle → decision), the sole exception being sabotage scenarios [lt-api/internal/spec/doc.go, read 2026-12-22] [lt-api/internal/spec/world_test.go, read 2026-12-22]. Clock is fixture state: `clockBeforeFirstMatch` / `clockAfterLastMatch` move the match rows' times, and the product derives phase from them (never stubbed clock) [lt-api/internal/spec/steps_ride_test.go, read 2026-12-22] [lt-api/internal/spec/doc.go, read 2026-12-22]. `rideInState` builds each of the five states "the way the product reaches it" (locked via lock, won_pending via a win, burned/unlocked via decision command after win, lost via losing score) and verifies the built row reads the requested state before returning [lt-api/internal/spec/steps_ride_test.go, read 2026-12-22].

**Harness composition (`harness_test.go`).** Mirrors `cmd/api/main.go`: bus → schedule module → ledger → identity module (capturing `specMailer`) → game module (with `UseIdentity` and calendar game-refs adapter). Two routers: bare `router` with module route tables and `allowAll` permission gate (ride/calendar steps), and `gated` handler carrying the real `httpx` authenticate + `RequirePermission` chain (identity steps). `call`/`callGated` marshal JSON bodies, use `httptest.NewRequest`/`httptest.NewRecorder`, and set/supply the credential; `wireResponse` parses envelope and refusal fields [lt-api/internal/spec/harness_test.go, read 2026-12-22].

**Representative step definitions (verbatim).** Refusal assertion with named message constants [lt-api/internal/spec/steps_ride_test.go, read 2026-12-22]:

```go
const (
	illegalTransitionMessage = "this action is not allowed for a ride in current state"
	wrongPhaseMessage        = "this ride command is not allowed while the round is in current phase"
	roundNotOpenMessage      = "ride commands require an open round"
)

func commandRefusedAs(ctx context.Context, message string) (context.Context, error) {
	w := worldFrom(ctx)
	if w.last == nil {
		return stepFailed(ctx, fmt.Errorf("no command was issued"))
	}
	if w.last.Status != 409 || w.last.message() != message {
		return stepFailed(ctx, fmt.Errorf("the command was answered %d %q, want the refusal %q",
			w.last.Status, w.last.message(), message))
	}
	return stepOK(ctx)
}
```

Value assertion shape [lt-api/internal/spec/steps_ride_test.go, read 2026-12-22]:

```go
func rideCarriesStakeOf(ctx context.Context, tokens string) (context.Context, error) {
	w := worldFrom(ctx)
	want, err := strconv.Atoi(tokens)
	if err != nil {
		return stepFailed(ctx, err)
	}
	ride, err := w.currentRide(ctx)
	if err != nil {
		return stepFailed(ctx, err)
	}
	if ride.Tokens != int64(want) {
		return stepFailed(ctx, fmt.Errorf("the ride carries %d tokens, want %d", ride.Tokens, want))
	}
	return stepOK(ctx)
}
```

Sabotage step shape [lt-api/internal/spec/sabotage_test.go, read 2026-12-22]:

```go
func ownerMovesRideToState(ctx context.Context, state string) (context.Context, error) {
	w := worldFrom(ctx)
	ride, err := w.currentRide(ctx)
	if err != nil {
		return stepFailed(ctx, err)
	}
	if err := w.ownerWrite(ctx, `UPDATE game.rides SET state = $2 WHERE id = $1`, ride.ID, state); err != nil {
		return stepFailed(ctx, err)
	}
	return stepOK(ctx)
}
```

Sabotage assertions read the driver's `*pgconn.PgError`: `writeRefusedBy` checks SQLSTATE plus either trigger RAISE name (message) or constraint name, with explicit maps `stateGateRaises`, `scheduleGateRaises`, `scheduleConstraintCodes`, `gameConstraintCodes`, `identityConstraintCodes`; `writeRefusedForStoreStampedID` checks SQLSTATE `428C9`; `refusalNames` checks P0001 message or constraint name; `writeIsAllowed` fails if `lastPgError != nil` [lt-api/internal/spec/sabotage_test.go, read 2026-12-22].

**How a failing test communicates "the right reason".** Every assertion failure returns a `fmt.Errorf` naming observed vs expected, e.g. `the ride reads %q, want %q`, `the ride carries %d tokens, want %d`, `the command was answered %d %q, want the refusal %q`, `the write was refused by %s (%s), want %s`, `no database object %q in the ride, calendar, game or identity surface` [lt-api/internal/spec/steps_ride_test.go, read 2026-12-22] [lt-api/internal/spec/sabotage_test.go, read 2026-12-22]. The named refusal vocabulary (illegal transition, wrong phase, round not open) maps the feature's business name to the exact wire message, so the scenario asserts *which* refusal happened rather than merely a non-2xx status [lt-api/internal/spec/steps_ride_test.go, read 2026-12-22]. At the policy level, **policy 18** forbids vacuous `Then` (e.g. "runs without throwing", "does not panic"), binds oracle assertions to category (`interface` needs a refusal-observable scenario; `invariant`/`policy` need a non-vacuous state/side-effect Then), and forbids expectations copied verbatim from implementation function-body literals [lt-api/docs/spec/policies.md, read 2026-12-22].

**Suite DSN discipline.** Suite fails loudly if `LT_API_TEST_DSN` is unset and `AUDIT_SKIP_DB` is unset; `AUDIT_SKIP_DB=1` prints a loud SKIP banner and exits 0 only if DB-free tests pass; unreachable DB hard-fails. `make test/spec` runs `go test -count=1 ./internal/spec/...` and needs `LT_API_TEST_DSN` (from `make db/up`) [lt-api/internal/spec/testmain_test.go, read 2026-12-22] [lt-api/Makefile, read 2026-12-22].

### (e) Mechanical enforcement observed

**Checker `cmd/spec` / 18 policies.** `go run ./cmd/spec check --strict` = `make spec/check`: validates catalog against 18 policies, traces every pointer into tree in both directions; `--strict` makes any ERROR fatal, WARN never fails [lt-api/docs/spec/policies.md, read 2026-12-22] [lt-api/Makefile, read 2026-12-22]. Policies 1–18 [lt-api/docs/spec/policies.md, read 2026-12-22] [lt-api/docs/spec/README.md, read 2026-12-22]:

| # | Invariant |
|---|---|
| 1 | `id` matches `^R-[A-Z]+-\d{3}$`, unique, flat per-module numbering |
| 2 | exactly one `category`, `status`, `authority` |
| 3 | `implemented` ⇒ ≥1 enforcement site and ≥1 verification pointer, all resolve today |
| 4 | `specified-only` ⇒ `expert-ref`, no enforcement, no verification, no invented refusal |
| 5 | `drifted` ⇒ notes naming disagreement; `stale_pointer` only on `implemented` |
| 6 | `database` authority ⇒ `mechanism` and `write_scope`; any other authority ⇒ no `mechanism` |
| 7 | non-authoritative site carries `pinned_by` or a rule `tie` (advisory-copy exempt) |
| 8 | authority deviating from category default carries notes |
| 9 | sites and pointers are `path::Symbol`, never line numbers |
| 10 | every `verification.gherkin` pointer resolves to a real scenario |
| 11 | every `pinned_by` names a declared fixture |
| 12 | feature tree and catalog agree both directions; one `@rule` tag per scenario |
| 13 | step text stays inside vocabulary (glossary allowlist + transport/SQL denylist) |
| 14 | category binds verification and refusal surface of implemented rules |
| 15 | every Go enforcement site carries its `//rule:` annotation; every annotation names a catalog rule |
| 16 | `knowledge-ref` exists under `docs/league-tokens-learning-phases/` |
| 17 | `refusal.code` is SQLSTATE or `synthetic`; `refusal.http` real status |
| 18 | scenario asserts something an observer can see (no vacuous Then, category-bound oracles, no re-derived implementation literals) |

**`//rule:<ID>` annotation (policy 15).** A comment line exactly `//rule:R-XXX-NNN` (no space after colon, no trailing prose; one id per line; `gofmt` may reflow to `// rule:`), either on the declaration line or in the contiguous comment block directly above it (blank/non-comment line breaks contiguity). Catalog→tree: every Go enforcement site of an implemented rule must have the id in its annotation window; SQL migration sites and test files exempt. Tree→catalog: every annotation in any non-vendor `*.go` resolves to a catalog rule; non-test annotation naming a `specified-only` rule is an ERROR [lt-api/docs/spec/policies.md, read 2026-12-22].

**Other mechanical gates** [lt-api/Makefile, read 2026-12-22] [lt-api/docs/spec/README.md, read 2026-12-22]:
- `make spec/gen` (`go run ./cmd/spec gen`) regenerates `docs/spec/coverage.md` from rule files; `make spec/diff` fails if stale (wired into `make audit` and `make audit/static`).
- `make spec/work` (`go run ./cmd/spec work`) prints queue (drifted → specified-only → broken pointer) and per-rule work order (`args='R-XXX-NNN'`), `--module <m>` scope; reading aid, not verdict.
- `make spec/prove-audit` (`go run ./cmd/spec prove --audit`) DB-free registry coverage report: every catalog rule vs prove registry; unmapped rules visible but exit 0; structural defects (empty entry, pointer to no scenario, vacuous mapping) fail. Wired into `make audit/static`.
- `make prove` (`go run ./cmd/spec prove`, default `--all`; `--rule <ID>`, `--base <ref>`) runs the mutant/bypass registry scenarios via `SPEC_FEATURE_PATHS` against intact code, needs `LT_API_TEST_DSN`, **not part of `make audit`**; merge-back gate for rule-id batches. Verdicts: `VERIFIED`, `VACUOUS`, `BROKEN-TEST`, `UNVALIDATABLE` (needs git-attributed signoff) [lt-api/docs/spec/README.md, read 2026-12-22] [lt-api/docs/spec/prove/README.md, read 2026-12-22].
- `make test/spec`: `go test -count=1 ./internal/spec/...` against real Postgres (needs `LT_API_TEST_DSN`; `make db/up` starts compose Postgres).
- `make audit/static`: `go mod tidy -diff` → `go mod verify` → gofmt → `go vet` → staticcheck → `spec/diff` → `spec/check` → `spec/prove-audit` (DB-free).
- `make audit`: `audit/static` + `go test -race -vet=off -count=1 ./...` (single merge gate).
- Prove registry shape: `docs/spec/prove/<module>.yaml`, entries `R-XXX-NNN:` with `scenarios` list of `<feature-file>::<scenario name>` and optional `notes`, or `signoff` for UNVALIDATABLE; module file stem must match id module; declared in README says 34 rules mapped today (observed: game 11, identity 5, schedule 18; kernel/ledger/platform 0) [lt-api/docs/spec/prove/game.yaml, read 2026-12-22] [lt-api/docs/spec/prove/README.md, read 2026-12-22].

**What the newest policy adds (18).** Vacuous `Then` families are ERRORs; category binding reuses policy 14 (interface needs refusal-observable scenario; invariant/policy need non-vacuous Then outcome; orchestration/boundary/refusal-mapping/persistence-fact exempt); quoted strings/decimals/integers above scenario-coordinate range 1–38 appearing verbatim in executable Go function bodies at a rule's annotated enforcement sites are ERRORs (literals from const/var/type and comments excluded; SQL and test files contribute none) [lt-api/docs/spec/policies.md, read 2026-12-22].

**Fixture concept (§4).** A fixture is a table of shared test vectors all copies of a rule run against, so drift in one copy fails a test. Today exactly one exists: `scoreStateRule` at `internal/game/internal/core/service/score_state_rule_test.go` (score pairings `3–1`, `1–3`, `2–2` × both sides, asserted against `Match.Winner`, settlement payload derivation, and enforcement check). It is the model for future fixtures; per-rule `fixture:` names it and non-authoritative sites use `pinned_by: scoreStateRule` [lt-api/docs/spec/rules.schema.md, read 2026-12-22].

---

## Fit assessment for espec

**Direct mapping to espec's planned layout.** lt-api's documents are the owner's seed for espec's PLAN artifacts (`./plan/[feature]/[feature].feature`, `./plan/[feature]/rules/[rule].md`) and RED artifacts under `./spec` [espec/docs/OVERVIEW.md, read 2026-12-22]:

| lt-api artifact | espec planned artifact | transfer verdict |
|---|---|---|
| `docs/spec/features/<module>/<capability>.feature` | `./plan/[feature]/[feature].feature` | **Transfers directly** in structure and authoring rules: one capability per file, `Feature:` prose for domain experts, `Background:` = world only, `Rule:` blocks grouping scenarios, `Scenario`/`Scenario Outline` + `Examples` tables, `@module`-equivalent feature tag, and one `@rule` pointer per scenario/rule group. |
| `docs/spec/rules/<module>/<ID>.md` | `./plan/[feature]/rules/[rule].md` | **Transfers directly** in format discipline: strict YAML front matter (hard error on unknown keys), `id`/`title`/`statement`/`module`/`entity`, body prose with single `## Notes`, path/id agreement, one authored rule file per rule, never generated. |
| `docs/spec/gherkin-style.md` | espec's Feature/Rule authoring style spec | **Transfers directly** as prose convention: business-only vocabulary, forbidden transport/SQL words in facade steps, named refusals, actor list, assertion shapes, data-table rules, background restraint, "what does not belong in a feature", and the readability checklist. The specific noun/verb lists and glossary seed are lt-api domain content and must be re-seeded per project. |
| `docs/spec/policies.md` + `cmd/spec check --strict` | espec mechanical policy checker (language-agnostic) | **Concept transfers, implementation must be rebuilt**; policy catalogue is a rare example of fully articulated spec invariants, but policy semantics reference Go/SQL specifics (annotations, SQLSTATE, migrations) that cannot be reused verbatim. |
| `docs/spec/coverage.md` + `spec gen --diff` | generated plan/coverage dashboard | **Transfers directly** as generated-artifact discipline: generator deterministic, freshness gate in static audit, never hand-edited. |
| `internal/spec/*_test.go` + `world_test.go` + `harness_test.go` | RED-phase executable specs under `./spec` per language runner | **Concept transfers; code is Go/Postgres-specific**. The harness pattern (one composition root, fixture reset per scenario, in-process calls, no network server), step-definition regex binding, assertion-message contract, and failure-reason policy transfer; the actual godog/Postgres/router code does not. |
| `docs/spec/prove/<module>.yaml` | espec `prove` command in `espec.json` (`checks.red`, `verify_green`, `prove`) | **Concept partially transfers**: per-rule proof registry mapping rule IDs to executable proof references, verdict model, and distinction "a claim from GREEN" vs "mechanical proof in PROVE". Espec must make proof command mapping configurable per repo instead of assuming Postgres mutant scenarios. |

**What espec must add / adapt.**

1. **Language-agnostic rule front matter.** lt-api's enums are Go/Postgres-strata: `authority` includes `database`, `repository`, `composition-root`, `handler`; `mechanism` is `constraint|trigger|composite-fk`; `write_scope` is `row-local|cross-row|cross-table`; `enforcement[].layer` is `handler|composition-root|validator|service|domain|repository|db-constraint|db-trigger`; `refusal.code` is SQLSTATE or `synthetic`, `refusal.http` is HTTP status [lt-api/docs/spec/rules.schema.md, read 2026-12-22]. These presuppose a PostgreSQL-backed HTTP service in Go. Espec's rule schema should either (a) keep the *shape* but supply kit-specific enum vocabularies, or (b) generalize to `module/entity/rule-kind/authority/scope/mechanism/enforcement/verification` with free/kit-defined values. Either way, `status` must reflect espec's PLAN→RED→GREEN→PROVE lifecycle (lt-api's `specified-only` ≈ pre-code PLAN/RED, `implemented` ≈ post-GREEN/catalogued, `drifted` ≈ rule/doc conflict; but lt-api assumes code may already exist, whereas espec rules are authored in PLAN before RED exists by design).
2. **`verification` mapping to checks.red / prove.** lt-api hardcodes `verification.unit`/`e2e`/`gherkin` as repository-path+symbol pointers and resolves them itself [lt-api/docs/spec/rules.schema.md, read 2026-12-22]. Espec plans checks as host-configured commands: `checks.red` (RED verification command) and `prove` (host-configured proof tool) in `espec.json`, with scoped `verify_green` for GREEN [espec/docs/OVERVIEW.md, read 2026-12-22]. Espec rule front matter therefore needs a verification field (or kind) that identifies which configured check/command proves the rule — e.g. a `verification` block naming `red`/`prove` check ids and scenario/test selectors — rather than only Go `path::Symbol` lists. Also decide whether espec keeps lt-api's rich pointer-resolution policy (policy 3/10/11/12) for non-Gherkin proofs or delegates existence checking to the configured command.
3. **Policy checker scope.** Policies dependent on Go internals (`//rule:` annotations, Go function-body literal scanning in policy 18, migration file names in sabotage real-name exemption) have no cross-language analogue. Espec can enforce language-agnostic subsets mechanically: strict front matter decode; ID format/uniqueness/module-directory match; tag ↔ rule-file cross-resolution; vocabulary/glossary policy for Gherkin steps; generated-dashboard freshness; non-vacuous assertion structure where the parser can see it; scenario name uniqueness; rule-per-feature-file uniqueness. The rest must be kit-level (per-language) checks or human review.
4. **Failure-reason contract at RED.** lt-api's godog steps embed observed-vs-want messages and named refusal constants, and policy 18 statically blocks vacuous assertions and re-derived implementation literals [lt-api/internal/spec/steps_ride_test.go, read 2026-12-22] [lt-api/docs/spec/policies.md, read 2026-12-22]. Espec's RED phase needs an equivalent failure-message contract (rule ID + expected vs observed, matching the declared verification type) per language kit, since `godog` catches it only in Go; this matters because RED is approved by a human reading test messages [espec/docs/OVERVIEW.md, read 2026-12-22].
5. **Feature file ↔ rule file location/naming.** lt-api uses `docs/spec/rules/<module>/<ID>.md` and `docs/spec/features/<module>/<capability>.feature`. Espec plans `./plan/[feature]/rules/[rule].md` and `./plan/[feature]/[feature].feature` [espec/docs/OVERVIEW.md, read 2026-12-22]. The proposal must fix how `@rule:<id>` resolves when rules are nested under a feature folder rather than a module folder (path prefix resolution, or a manifest), and whether rule IDs include feature/generated numbering; lt-api's ID regex `^R-[A-Z]+-\d{3}$` and module-directory agreement are directly reusable only if espec adopts a similar ID grammar or relaxes regex/module checks to its layout.
6. **Authoring workflow split.** lt-api's two-path add rule protocol (Path A specify-first red; Path B catalog-existing) and "the rule file and scenario land before code; batch shown red for the right reason; GREEN done only after prove" map cleanly onto espec's PLAN (co-author Feature+Rules+PlanDoc), RED (co-author executable specs and show red for right reason), GREEN (implementation only, claims done), PROVE (host proof). Espec should likely make Path A the default and treat `catalog existing behavior` as a kit/repo maintenance mode rather than a normal PLAN path [lt-api/docs/spec/rules.schema.md, read 2026-12-22] [espec/docs/OVERVIEW.md, read 2026-12-22].

**What is lt-api-specific and should not be ported as-is.**
- **Sabotage / Owner-pool steps and DB-centric proof.** The Owner-pool family, SQLSTATE (`P0001`, `23514`, `23003/23001`, `23505`, `428C9`), migration filenames, constraint/RAISE name maps, `pgconn.PgError` assertions, and the Postgres testdb harness are all database-specific [lt-api/docs/spec/gherkin-style.md, read 2026-12-22] [lt-api/internal/spec/sabotage_test.go, read 2026-12-22] [lt-api/internal/spec/testmain_test.go, read 2026-12-22]. They are a strong pattern for a Go/Postgres project kit, not a universal espec format. Espec can leave "direct lower-layer bypass" steps as an optional kit capability (e.g., DB constraint probes, internal package fuzz/fitness checks) with its own vocabulary rules; other stacks (frontend, UI, pure libraries) will have different proof mechanisms (fitness functions, arch tests, static checkers, unit tests, UI tests).
- **Go/`//rule:` annotations and godog step binding.** The `//rule:R-XXX-NNN` comment convention is a Go-specific traceability mechanism [lt-api/docs/spec/policies.md, read 2026-12-22]; other languages need annotation/import markers or manifest-based mapping.
- **Fixed fixture semantics (`scoreStateRule`) and migration-time clock trick** (`clockBeforeFirstMatch` moving match rows) assume the game/calendar domain and Postgres schema.
- **Domain vocabulary, glossary seed, actors, domain verb list, module set** (`game`, `schedule`, `identity`, `ledger`, `kernel`, `platform`) and `expert-ref` paths under `docs/league-tokens-learning-phases/` are lt-api content [lt-api/docs/spec/glossary.yaml, read 2026-12-22] [lt-api/docs/spec/rules.schema.md, read 2026-12-22].

---

## Open questions

- **Rule ID allocation.** Schema says only "pick the module and the next free id", "flat per module, stable once assigned, never renumbered", retired ids never reused and recorded in `rules/README.md` [lt-api/docs/spec/rules.schema.md, read 2026-12-22] [lt-api/docs/spec/rules/README.md, read 2026-12-22]. No allocator command or central reservation is described; parallel authors could pick the same "next free id". How are gaps/retirements allocated, and how does merge conflict resolution work? Observed gaps: `R-GAME-019` and `R-GAME-022` retired merged into kernel/rules [lt-api/docs/spec/rules/README.md, read 2026-12-22].
- **Coverage maintenance and scope.** `docs/spec/coverage.md` is generated by `spec/gen`, counts 126 rules / 107 implemented / 19 specified-only; `spec/gen --diff` gates freshness [lt-api/docs/spec/coverage.md, read 2026-12-22] [lt-api/Makefile, read 2026-12-22]. Unclear: how to treat coverage for modules with no feature files (kernel/ledger/platform), whether per-rule pointer coverage (rules with no proof, rules with no scenario) is reported beyond `spec/prove-audit`'s unmapped counts, and why `coverage.md` is a "thin dashboard" with no per-rule table.
- **Scenario ↔ rule pointer granularity.** A rule may have several scenarios grouped under `Rule:` (e.g. R-GAME-002 has 4 scenarios, only `"A won match leaves the ride waiting on a decision"` appears in `verification.gherkin`; R-GAME-001 has two scenarios but points at only `"A new ride is born locked"`) [lt-api/docs/spec/features/game/ride_lifecycle.feature, read 2026-12-22] [lt-api/docs/spec/rules/game/R-GAME-001.md, read 2026-12-22] [lt-api/docs/spec/rules/game/R-GAME-002.md, read 2026-12-22]. Policy 10/12 only resolve the pointers and tags; there is no stated rule that every scenario under a tagged `Rule:` must be listed in `verification.gherkin` or prove registry, nor a priority order among them. Is one pointer per rule sufficient evidence, or should the catalog list all scenarios?
- **"A rule is proved in exactly one feature file" enforcement.** The style guide states this as a hard rule [lt-api/docs/spec/gherkin-style.md, read 2026-12-22], but no policy number explicitly names single-feature-file-per-rule; only policy 10/12 bidirectional resolution is listed. It is unclear whether `spec check` enforces "one rule one feature file" or only the set of valid tags.
- **Fixture registry.** The `fixture` field and `pinned_by` are described in schema §2/§4, and policy 11 checks `pinned_by` names a fixture declared by some rule's `fixture` field [lt-api/docs/spec/policies.md, read 2026-12-22]. Only one fixture (`scoreStateRule`) exists today and there is no observed schema for how a fixture's shared vectors are declared or discovered by the checker. How fixtures are registered/tested remains unspecified.
- **`specified-only` red expectations vs static audit.** `spec check --strict` stays green for a well-formed `specified-only` rule because it claims no site; Path A therefore relies on `make audit` test red to show the rule is unimplemented [lt-api/docs/spec/rules.schema.md, read 2026-12-22]. It is unclear whether any tooling verifies that every `specified-only` rule actually has a failing/red scenario (as opposed to being silently unproved), and whether `specified-only` without verification is acceptable long-term debt.
- **Policy 14 warning behavior.** `invariant`/`policy` without `verification.gherkin` is only a WARN, never fails `--strict` [lt-api/docs/spec/policies.md, read 2026-12-22]; an invariant could therefore be `implemented` with only Go tests and no business-visible scenario while strict check passes. Whether that is intentional for non-business-visible invariants or a gap is not stated.
- **Stale-pointer detection.** `stale_pointer` is manual author prose and policy 5 only forbids it outside `implemented`; the schema says rot (dead file, deleted test, moved enforcement) is not drift but records it in this field [lt-api/docs/spec/rules.schema.md, read 2026-12-22]. There is no description of automated detection of rot beyond `spec check` resolving active pointers; unclear who/what flags a stale pointer when a referenced file is renamed.
- **Prove registry coverage gaps.** README prose says the registry maps "34 of the catalog's rules today" [lt-api/docs/spec/README.md, read 2026-12-22]; counts in the files show 34 entries total (game 11, identity 5, schedule 18) but 0 in kernel/ledger/platform and many game/schedule/identity rules unmapped [lt-api/docs/spec/prove/game.yaml, read 2026-12-22] [lt-api/docs/spec/prove/README.md, read 2026-12-22]. How legacy unmapped rules are scheduled/burned down and whether prove must be complete before release is not defined.
- **Signoff format for UNVALIDATABLE entries.** `prove/README.md` shows `signoff: "Name <email> <commit-sha>"` optional only for UNVALIDATABLE, and README §7 says signoff must carry git-attributed identity and commit reviewed; exact identity verification rules are not fully enumerated in the files read [lt-api/docs/spec/prove/README.md, read 2026-12-22] [lt-api/docs/spec/README.md, read 2026-12-22].
- **Espec mapping for language-agnostic verification.** The files define lt-api's proof taxonomy only in Go/Postgres terms (`unit`/`e2e`/`gherkin`, SQLSTATE, `//rule:`); how espec's `espec.json` checks (`checks.red`, `verify_green`, `prove`) should be referenced from rule front matter and how RED's "right reason" messages are validated in non-Go languages are not covered by the lt-api reference material and remain open design questions [lt-api/docs/spec/rules.schema.md, read 2026-12-22] [espec/docs/OVERVIEW.md, read 2026-12-22].
