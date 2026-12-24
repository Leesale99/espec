# TOPIC R21 — 'espec' name-collision check (npm, GitHub, PyPI, trademarks, spec-tooling namespace)

*Evidence gathered **2026-12-23** (npm, GitHub, PyPI, Hex.pm, Google Play, vendor/trademark sources checked that day). Evidence only — no product decisions; this informs **Q13 (naming & surface)** of the Phase-2 interview.*

## Summary

- **Verdict: "espec" is free on npm but is a poor product name — MIXED→NEGATIVE (npm-usable, brand-weak).** As of 2026-12-23, no npm package named `espec` or any checked close variant exists (`registry.npmjs.org/espec` → 404; `name:espec` search → 0 results). However, **ESpec is already an established name in developer tooling** (Elixir BDD framework with **812 GitHub stars** and **~971k Hex downloads**, plus an older Erlang ESpec), and **ESPEC is a large, trademark-protected Japanese corporation** (live US registration renewed Dec 2025). Search results for "espec" are heavily diluted by ESPEC Corp, Spanish "especial/especificación", and 2025–2026 spec-driven-development tools.
- **Correction of premise:** there is **no Crystal testing framework named ESpec** — Crystal's built-in framework is `Spec` ([crystal-lang.org/api/1.22.3/Spec.html](https://crystal-lang.org/api/1.22.3/Spec.html), accessed 2026-12-23). ESpec is Elixir (and historically Erlang). The Elixir ESpec collision is real for a dev-tool audience.
- **Alternatives checked (npm, 2026-12-23):** `specascode`, `@pi/espec` / `@pi-durable/espec`, and `exec-spec` are free; `execspec`, `specd`, `specstep`, `speclane`, and a large set of adjacent names are taken or otherwise disqualified.

## Facts with sources

### 1. npm registry (checked 2026-12-23)

- `espec`, `espec-cli`, `especjs`, `e-spec`, `espec-js`, `@espec/cli`, `@espec/espec`, `@pi/espec` — **ALL 404/unregistered**. Search API `text=name:espec` → total 0.
- Fuzzy search → one spec-shaped hit: `easispec` 0.1.0-beta.0, MIT, "EasiSpec — Easipass 公司版规格驱动 CLI", published 2026-08-17, 10 weekly downloads (2026-12-16..22).
- **Squatting risk:** a short, pronounceable, unregistered 5-letter name in an active category (AI spec-driven CLIs) is exactly what gets claimed first. Publish/reserve early plus defensive variants.

### 2. Collision table

| Name | Platform | What it is | Dates | Popularity | URL | Risk for TS CLI |
|---|---|---|---|---|---|---|
| `espec` | npm | Nothing (free) | checked 2026-12-23 | 0 | `registry.npmjs.org/espec` (404) | None — opportunity + squatting risk |
| `espec` 1.10.0 (antonmi/espec) | GitHub + Hex.pm | ESpec: BDD testing framework for Elixir (RSpec-inspired), MIT; Sublime Text package also exists (74 installs) | repo created 2015-03-17, last push 2025-06-02; Hex first 2015-03-25, latest 1.10.0 on 2025-06-02; active (not archived) | 812★, 67 forks, 12 open issues; Hex 970,895 all-time / 1,656 weekly downloads | `github.com/antonmi/espec`, `hex.pm/api/packages/espec` | **HIGH** — identical word, spec-as-executable-behavior, developer audience |
| `espec` (lucaspiller/espec) | GitHub | ESpec: BDD framework for Erlang, MIT | created 2011-11-30, last push 2015-02-16; archived | 45★, 9 forks | `github.com/lucaspiller/espec` | LOW–MEDIUM — same name, dormant |
| `espec` 0.1.0.4 | PyPI | "Especial" — stub ML/DL package, MIT; description "pass" | 0.1.0.1 2020-02-24, 0.1.0.4 2020-08-23 | untracked; not yanked | `pypi.org/project/espec` | LOW — abandoned placeholder |
| ESPEC CORP. (ESPEC, eSpec) | Company / trademarks / web | Osaka-based maker of environmental test chambers & reliability test systems; TSE Prime, founded 1947-07-25, 1,951 employees (as of 2026-09-30). US trademark ESPEC ser. 73426169 / reg. 1358900 (filed 1983-05-16, reg. 1985-09-10, renewed 2025-12-11, classes 9/10/11, owner Espec Kabushiki Kaisha); also reg. 3117486 (2006-07-18, class 9); Canada TMA312908; HK 306990904 (2025) | active 2026; trademark renewed 2025-12-11 | major public company; owns `espec.com`, `espec.co.jp`, `espec.de` | `espec.co.jp/english/corporate/profile.html`, `furm.com/trademarks/espec-73426169`, `trademarks.justia.com/763/78/espec-76378322.html` | **HIGH** (brand/SEO/trademark) — dominates exact-word web search; class 9 includes "Computer & Software Products" though goods are test chambers; **NOT a legal clearance opinion** |
| eSpec Software | Company / web | Web-based inspection & compliance software (fuel-industry); US patent 10,740,696 B2 | first version early 2012; active | — | `especsoftware.com/about` | MEDIUM |
| e-SPECS (Deltek) | Product | BIM/construction spec-authoring for Revit | sunset 2026-06-30, replaced by Deltek Specpoint | legacy | `deltek.com` (migrate-to-deltek-specpoint article) | LOW — retired but hurts SEO |
| eSpec / eSpec™ Configurator (DNOW/DigitalNOW) | Android app | equipment package configurator | updated 2021-09-22 | 100+ downloads | `play.google.com` (com.dnow.espec) | LOW; no PCB CAD product named eSPEC found; Epec is a PCB manufacturer offering DFM (`epectec.com`) |
| E-Spec | App | vehicle pre-/post-trip inspection app | — | — | `e-spec.appstor.io` | LOW |
| ESPEC | abbreviation | MIL-STD-12D lists ESPEC = "electrical specification"; also semiconductor job titles (Micron "PI-MB ESPEC engineer") | MIL-STD-12D (2023 PDF mirror) | — | `expresscorp.com` MIL-STD-12D PDF p.107 | MEDIUM-LOW — generic abbreviation dilution |
| espec. / especif. | Spanish | abbreviates especial / especialmente; especificación → especif. | — | — | `definiciones-de.com` | MEDIUM-LOW — Spanish/Portuguese SEO noise |

### 3. 2025–2026 AI/agent spec tooling

No product literally named "espec"/"e-spec"/"ESpec" was found in this space, but the adjacent namespace is saturated: `easispec` (2026-08-17), `livespec` (npm 2025-12-16, "Living specification framework for AI-native development"), `specrun` (npm 2026-02-16, OpenAPI→MCP CLI), `specpact` (npm 2026-03-09, SDD CLI), `specproof` (npm 2026), `xspec` (npm 2026-03-06, "Watch spec files, run coding agents"), plus SpecD (getspecd.dev), SpecLane, SpecMint, SpecRune, SpecLoom, GitHub Spec Kit, OpenSpec. Concept crowding, not exact-name collision.

### 4. Trademark (free web sources only)

- Live US ESPEC registrations owned by Espec Kabushiki Kaisha: **reg. 1358900** (registered 1985-09-10, renewed 2025-12-11, classes 9/10/11); **reg. 3117486** (2006-07-18, class 9 incl. chamber-control software); Canada **TMA312908**; HK **306990904** (2025).
- Older class-42 application (76052572) abandoned 2001.
- Caveats: secondary aggregators only (USPTO TSDR blocked direct fetch, 403); **not a legal clearance opinion**; goods far removed from a TS CLI, but brand/domain collision is undeniable (`espec.com` asserts trademark rights broadly).

### 5. Alternative names (npm availability verified 2026-12-23)

- `specascode` — free (404); 0 exact-name GitHub repos; evokes "spec as code"; descriptive, not distinctive.
- `@pi/espec` (or `@pi-durable/espec`) — free (404); keeps espec identity + ecosystem fit, eliminates exact-name npm squatting; inherits web/trademark dilution; pair with a distinct display name.
- `exec-spec` — free (404); direct contraction of "Executable Specification"; caveat: JHU APL's ExecSpec spacecraft-autonomy tool (2024-09 PDF) and Gradle's ExecSpec interface are concept-adjacent.
- **Rejected candidates** (taken/used elsewhere): `execspec` (npm free but 3 zero-star GitHub repos incl. "Spec-driven development CLI for AI coding agents" created 2026-11-06 at `github.com/exec-cmd/execspec` + JHU APL/Gradle), `specd` (npm exact free but established SDD CLI `@specd/specd` at `getspecd.dev`), `specstep` (`specstep.com`), `speclane` (7 GitHub repos + Speclane Studio), plus `specoracle`, `speclive`, `specbound`, `specwit`, `specmint`, `specrune`, `specloom`, `specproof`, `specpact`, `xspec`, `specrun`, `livespec` (all taken/named elsewhere); `provespec`, `speccraft` (unpublished npm stubs — not cleanly re-registrable).
- **Researcher's provisional recommendation (not a decision):** if "espec" is a hard requirement, ship as scoped `@pi/espec` with bin `espec` (after checking `which espec` conflicts), brand docs around "Executable Specification for pi", and register `espec` defensively if budget allows. Otherwise pick `specascode` or `exec-spec`.

### 6. Confidence & gaps

- **Verified directly via official APIs:** npm registry/search/downloads, PyPI JSON, Hex.pm API, GitHub REST API, ESPEC CORP profile, Deltek sunset, Google Play, Package Control.
- **Secondary sources only:** trademark records (aggregators; USPTO TSDR blocked).
- **Not exhaustively verified:** GitHub exact-name repos ≤5 stars (search covered 48 repos with `stars:>5`; exactly 2 named `espec`), all `@scope/espec` combinations, non-English trademark databases, paid brand-clearance tools.

---

## Fit assessment for espec (evidence only — no product decisions)

**Q13 status:** Phase-2 interview protocol **reserved Q13 (naming & surface)** for the "espec" name-collision check, CLI verb set, `espec.json` schema, and directory layout. **The owner has NOT yet decided anything about the name.** This file is evidence input only; no name, scope, or surface is adopted here.

- **npm availability is genuine but not a brand clearance.** The exact name `espec` and checked variants were unregistered on npm on 2026-12-23, so registration friction is currently near zero. Because `espec` is short, pronounceable, and sits in the active AI spec-driven-CLI category, the same openness creates a **squatting risk** — the practical implication is to reserve/register the chosen exact package and defensive variants early rather than to treat availability as differentiation.
- **The strongest developer-audience collision is ESpec (Elixir).** It is not a dormant artifact: 812★, 67 forks, 12 open issues, active repository (last push 2025-06-02), latest Hex release 1.10.0 on 2025-06-02, and **970,895 all-time / 1,656 weekly Hex downloads**. It is a BDD testing framework for Elixir (RSpec-inspired) — semantically very close to "executable specification" — and the older Erlang ESpec (45★, archived 2015-02-16) reinforces the exact word in the same developer-tooling namespace. A developer hearing "espec" may reasonably infer the existing Elixir BDD framework first.
- **Brand/SEO/trademark risk is driven by ESPEC CORP.** ESPEC is a major TSE Prime public company (1,951 employees as of 2026-09-30) dominating exact-word web search; its US registration 1358900 was renewed 2025-12-11 and class 9 covers "Computer & Software Products" (though its actual goods are environmental test chambers), with additional US, Canadian, and Hong Kong filings. `espec.com` asserts trademark rights broadly. This is a **brand and SEO problem regardless of legal scope**, and the legal question is outside this research (not a clearance opinion). A scoped npm package (`@pi/espec`) mitigates exact npm squatting but does **not** remove the web/trademark dilution.
- **Dilution beyond the two main collisions.** eSpec Software (inspection/compliance, active since 2012), e-SPECS (Deltek, retired 2026-06-30), eSpec Configurator (Android, 100+ downloads), E-Spec (vehicle inspection app), MIL-STD-12D "ESPEC" = electrical specification, and Spanish `espec.`/`especif.` abbreviations all contribute noise. The PyPI `espec` 0.1.0.4 stub is low-risk (abandoned placeholder) but the wider namespace is crowded, not empty.
- **Fit against the product shape.** The existing Elixir ESpec is a testing-framework name in the same "spec executes as behavior" territory; ESPEC's exact-word occupancy plus the crowded 2025–2026 spec-tooling namespace (easispec, livespec, specrun, specpact, SpecD, SpecLane, SpecRune, SpecLoom, Spec Kit, OpenSpec) means "espec" is unlikely to be uniquely searchable or ownable without a distinct display brand. The practical options surfaced as evidence are: scoped `@pi/espec` + bin `espec` + distinct display tagline (with `which espec` PATH check and defensive registration), or a free alternate such as `specascode` / `exec-spec` with their own caveats (descriptive; JHU APL/Gradle ExecSpec adjacency). **None of these is a decision; Q13 adjudicates.**
- **One premise correction to carry forward.** Crystal has no ESpec framework (its built-in framework is `Spec`); any planning or docs that attributed ESpec to Crystal are wrong. The real collision to weigh is Elixir/Erlang ESpec.

---

## Open questions

1. **Trademark legal clearance (professional search not done).** Only secondary trademark aggregators were readable (USPTO TSDR returned 403). Class 9/10/11 scope, common-law rights, likelihood-of-confusion, and enforceability against a TS developer CLI need a professional clearance search/opinion before any name commitment. `espec.com`'s broad trademark assertion also needs reading.
2. **Non-English trademark databases unchecked.** Only US, Canada (TMA312908), and Hong Kong (306990904) records were surfaced; EU/UK/Japan and other registries were not searched.
3. **GitHub exact-name repos ≤5 stars not exhaustively checked.** The GitHub REST search covered 48 repos with `stars:>5` and found exactly 2 named `espec`; low-star repos (≤5★), all `@scope/espec` combinations, and other package registries (beyond npm/PyPI/Hex) were not exhaustively enumerated.
4. **`which espec` PATH-conflict check on user machines.** Before shipping a bin named `espec`, verify no existing user/system binary or shell alias named `espec` shadows it. This was explicitly recommended by the researcher and is still pending.
5. **Scope ownership for `@pi/espec` / `@pi-durable/espec`.** npm availability was checked (404), but control of and permission to publish under the `@pi` or `@pi-durable` npm scope was not verified.
6. **Domain/handle checks for candidates.** ESPEC owns `espec.com`, `espec.co.jp`, and `espec.de`; availability of domains, GitHub org/user handles, or other registries for `specascode`, `@pi/espec`, and `exec-spec` was not part of this pass.
7. **Squatting/registration budget.** Whether to register `espec` and defensive variants now (and which variants) depends on budget and the owner's Q13 decision; no registration was performed.
