## Summary

As of **late December 2026** (evidence gathered through 2026-12-23), executable-specification tooling is healthy and actively released across all four pillars, but no single tool is language-agnostic. The practical architecture for `espec` is therefore a **Gherkin + per-language runner + per-language arch checker + per-language mutation gate**, orchestrated by `espec.json` commands (`checks.red`, `verify_green`, `prove`) rather than a universal framework.

- **BDD/Gherkin is alive, not legacy.** Core Gherkin itself shipped **v43.1.2 on 2026-12-19** ([GitHub release](https://github.com/cucumber/gherkin/releases/tag/v43.1.2), 2026-12-19), and Cucumber.js, Cucumber-JVM, Cucumber-Ruby, and godog all had releases or commits in Oct–Dec 2026. SpecFlow is definitively dead (EOL 2024-12-31); **Reqnroll** is its maintained successor. Gauge still releases but warns that maintainers work only in spare time.
- **Architecture/fitness testing has a clear per-ecosystem winner.** ArchUnit 1.5.1 (Java), dependency-cruiser 18.9.1 (JS/TS), eslint-plugin-boundaries 7.4.5 (JS/TS), ArchUnitNET 0.13.5 (.NET), arch-go v2.1.2 (Go). `ts-arch` and smaller Go arch-test libraries are stale relative to these.
- **Mutation testing is now practical as a *diff-scoped* gate, not a full-suite gate.** StrykerJS 10.2.0, Stryker.NET 5.2.0, Stryker4s 1.1.2, Gremlins 0.10.1, and mutago 2.10.45 all shipped in Nov–Dec 2026 with incremental/cache, diff-scoping, baseline, and stable exit codes or machine-readable reports. Official guidance explicitly warns against chasing 100% scores.
- **Crucial constraint for `espec`:** mutation testing needs a *compiling, green baseline implementation to mutate* (Stryker dry run; Gremlins/mutago baseline pre-flight). In the **RED** phase `./src` is read-only and the feature is unimplemented, so mutation testing **cannot be the primary RED-phase "fails for the right reason" check**. Use it as a **PROVE/green-quality gate** and complement RED with structural vacuity guards plus controlled negative controls on a writable copy of source or a reference fixture.

## Facts with sources

### 1. BDD ecosystems (Cucumber family, Gherkin per language, Gauge, health in 2026)

**Core Gherkin / Cucumber org**
- `cucumber/gherkin` **v43.1.2**, published **2026-12-19** ("[Java] Reset comment between documents") — the shared parser/grammar layer is actively maintained ([GitHub release](https://github.com/cucumber/gherkin/releases/tag/v43.1.2), 2026-12-19).
- `cucumber/cucumber-js` repo last push **2026-12-21**, 5,421 stars, 50 open issues, not archived ([GitHub API](https://api.github.com/repos/cucumber/cucumber-js), retrieved 2026-12-23).
- `cucumber/cucumber-jvm` repo last push **2026-12-15**, 2,848 stars, not archived ([GitHub API](https://api.github.com/repos/cucumber/cucumber-jvm), retrieved 2026-12-23).
- `cucumber/cucumber-ruby` repo last push **2026-12-22**, 5,212 stars, not archived ([GitHub API](https://api.github.com/repos/cucumber/cucumber-ruby), retrieved 2026-12-23).

**Per-language runners**

| Tool | Latest version & release date | Maintenance evidence | One-line fit note |
|---|---|---|---|
| `@cucumber/cucumber` (JS/TS) | **13.3.0**, **2026-10-05** ([npm registry](https://registry.npmjs.org/@cucumber/cucumber), 2026-10-05; [GitHub release](https://github.com/cucumber/cucumber-js/releases/tag/v13.3.0), 2026-10-05) | Repo pushed 2026-12-21; 13.3.0 adds step with both data table + doc string, deprecates `willBeRetried` in `After` hook ([release](https://github.com/cucumber/cucumber-js/releases/tag/v13.3.0), 2026-10-05) | Default choice for TS/JS business-rule specs; integrates with Stryker's Cucumber runner. |
| `io.cucumber:cucumber-jvm` (Java/JVM) | **v8.1.0**, **2026-11-15** ([GitHub release](https://github.com/cucumber/cucumber-jvm/releases/tag/v8.1.0), 2026-11-15) | v8.1.0 added `--fail-if-no-tests` (exit status 2 when zero scenarios ran) and OSGi manifest entries ([release](https://github.com/cucumber/cucumber-jvm/releases/tag/v8.1.0), 2026-11-15) | Best "anti-vacuous-run" guard of the Cucumber family; pairs with ArchUnit. |
| `cucumber` gem (Ruby) | **v12.0.1**, **2026-10-27** ([GitHub release](https://github.com/cucumber/cucumber-ruby/releases/tag/v12.0.1), 2026-10-27) | Repo pushed 2026-12-22; v12.0.1 fixes `cucumber/rspec/doubles` for rspec-mocks 3 ([release](https://github.com/cucumber/cucumber-ruby/releases/tag/v12.0.1), 2026-10-27) | Maintained; lower priority unless repo is Ruby. |
| `github.com/cucumber/godog` (Go) | **v0.16.0**, **2026-07-31** (~5 months; still within 6-month window) ([GitHub release](https://github.com/cucumber/godog/releases/tag/v0.16.0), 2026-07-31) | Repo pushed 2026-12-17; 2,701 stars, 94 open issues ([GitHub API](https://api.github.com/repos/cucumber/godog), retrieved 2026-12-23); README warns "API is likely to change a few times before we reach 1.0.0" and says the **godog CLI is deprecated in favor of `go test`**, citing [discussion #478](https://github.com/cucumber/godog/discussions/478) ([README](https://github.com/cucumber/godog/blob/main/README.md), retrieved 2026-12-23) | Standard for Go `./spec` BDD; drive via `go test` + `godog.TestSuite` with `TestingT`. |
| `behave` (Python) | **1.3.3**, **2025-09-04** (**>6 months — potentially stale release**) ([PyPI JSON](https://pypi.org/pypi/behave/json), 2025-09-04; [GitHub release](https://github.com/behave/behave/releases/tag/v1.3.3), 2025-09-04) | Repo pushed 2026-12-19, 3,556 stars ([GitHub API](https://api.github.com/repos/behave/behave), retrieved 2026-12-23) — development continues without a new PyPI release for ~16 months | Viable but slower release cadence than `pytest-bdd`. |
| `pytest-bdd` (Python) | **9.0.1**, **2026-10-31** ([PyPI JSON](https://pypi.org/pypi/pytest-bdd/json), 2026-10-31) | Repo pushed 2026-12-22, 1,482 stars ([GitHub API](https://api.github.com/repos/pytest-dev/pytest-bdd), retrieved 2026-12-23); supports Gherkin `Rule`, datatables, docstrings, tags→pytest markers ([PyPI page](https://pypi.org/project/pytest-bdd/9.0.1/), retrieved 2026-12-23). **Yank status conflicted** — see Open questions | Best Python fit: reuses pytest fixtures and runs scenarios as ordinary pytest tests. |
| **Reqnroll** (.NET, SpecFlow successor) | **v3.3.4**, **2026-03-23** (~9 months — **potentially stale as "latest core release"**) ([GitHub release](https://github.com/reqnroll/Reqnroll/releases/tag/v3.3.4), 2026-03-23) | Active in Dec 2026: unified **Reqnroll IDE Support RC v2026.3.2090** announced in Dec 2026 for VS/VS Code/Rider, official 1.0 planned Jan 2027 ([Reqnroll news](https://reqnroll.net/news/2026/12/reqnroll-ide-support-release-candidate/), Dec 2026); 3.3.4 templates support .NET 10 and xUnit v3 ([release](https://github.com/reqnroll/Reqnroll/releases/tag/v3.3.4), 2026-03-23) | Only sane .NET BDD choice; migration guide from SpecFlow exists ([docs](https://docs.reqnroll.net/stable/guides/migrating-from-specflow.html), retrieved 2026-12-23). |
| **Gauge** (multi-language, Markdown-ish specs) | **v1.6.44**, **2026-11-25** (rebuild with Go 1.27.4) ([GitHub release](https://github.com/getgauge/gauge/releases/tag/v1.6.44), 2026-11-25) | Official sponsorship ended 2021; README states core team handles issues only "in our spare time", expects "significant delays in reviewing and merging", and advises adopting only if prepared to support it fully yourself ([README](https://github.com/getgauge/gauge/blob/master/README.md), retrieved 2026-12-23) | Functionally capable but higher maintenance risk than Cucumber; not recommended as default. |
| `gherkin-lint` (spec lint) | **4.2.4**, **2023-12-20** (**>6 months — likely dormant**) ([npm registry](https://registry.npmjs.org/gherkin-lint), 2023-12-20) | Repo last push **2024-08-19**, 79 open issues ([GitHub API](https://api.github.com/repos/gherkin-lint/gherkin-lint), retrieved 2026-12-23) | Don't standardize on it; implement spec hygiene checks in `./spec` itself. |

**SpecFlow status (confirmed)**
- Tricentis announced SpecFlow EOL; it reached **end-of-life on 2024-12-31**, GitHub projects deleted **2025-01-01**, specflow.org support disabled; packages remain on nuget.org but will not be updated for newer .NET platforms (works up to .NET 7) ([Reqnroll announcement](https://reqnroll.net/news/2025/01/specflow-end-of-life-has-been-announced/), Jan 2025 — **>6 months, historical fact**). Reqnroll was forked in early 2024 as a community successor; >5,000 projects used it by early 2025 and SpecFlow→Reqnroll migration is documented as "fairly straightforward, but not effortless" ([same](https://reqnroll.net/news/2025/01/specflow-end-of-life-has-been-announced/), Jan 2025).

**General health of Gherkin BDD in 2026**
- Cucumber's current framing is collaborative discovery with concrete examples, with Gherkin scenarios describing *what* rather than *how* ([Cucumber BDD docs](https://cucumber.io/docs/bdd/), retrieved 2026-12-23). Its 2026 blog archive covers Cucumber's 2025 year in review, open-source security, Cucumber-JVM v8, and Tidelift — active project, no state-of-BDD report ([blog archive](https://cucumber.io/blog/archive/), retrieved 2026-12-23).
- BDD is being repositioned for agentic workflows: Playwright-BDD's README opens with "BDD in the Era of AI", frames `.feature` files as readable + executable artifacts that agents can draft/refine, and states "The ultimate goal: review only feature files and let automated guards control the rest" ([README](https://github.com/vitalets/playwright-bdd), retrieved 2026-12-23). This aligns directly with `espec`'s PLAN→RED→GREEN separation.

**Code examples (BDD)**

Cucumber.js step definition — official Cucumber Expression style ([Step definitions docs](https://cucumber.io/docs/cucumber/step-definitions/?lang=javascript), retrieved 2026-12-23):
```js
// features/step_definitions/cukes.js
const assert = require('node:assert/strict')
const { Given } = require('@cucumber/cucumber')

Given('I have {int} cucumbers', function (count) {
  assert.equal(count, 48)
})
```
`cucumber-js` has `strict: true` by default ("Fail the test run if there are pending steps") and rejects unrecognized options — `--fail-if-no-tests` is **not** a cucumber-js option ([cucumber-js configuration docs](https://github.com/cucumber/cucumber-js/blob/main/docs/configuration.md), retrieved 2026-12-23). Undefined steps fail by default.

Godog step definitions via `go test` (official README; [README](https://github.com/cucumber/godog/blob/main/README.md), retrieved 2026-12-23):
```go
func thereAreGodogs(ctx context.Context, available int) (context.Context, error) {
	return context.WithValue(ctx, godogsCtxKey{}, available), nil
}

func thereShouldBeRemaining(ctx context.Context, remaining int) error {
	available, ok := ctx.Value(godogsCtxKey{}).(int)
	if !ok { return errors.New("there are no godogs available") }
	if available != remaining {
		return fmt.Errorf("expected %d godogs to be remaining, but there is %d", remaining, available)
	}
	return nil
}

func TestFeatures(t *testing.T) {
	suite := godog.TestSuite{
		ScenarioInitializer: InitializeScenario,
		Options: &godog.Options{Format: "pretty", Paths: []string{"features"}, TestingT: t},
	}
	if suite.Run() != 0 { t.Fatal("non-zero status returned, failed to run feature tests") }
}
```
Godog passes state via `context.Context` chained through steps/hooks (concurrency-safe) and supports `//go:embed features/*` via `Options.FS` to compile features into the test binary ([README](https://github.com/cucumber/godog/blob/main/README.md), retrieved 2026-12-23).

### 2. Architecture / fitness testing

| Tool | Latest version & release date | Maintenance evidence | One-line fit note |
|---|---|---|---|
| **ArchUnit** (Java) | **1.5.1**, **2026-09-25** ([GitHub release](https://github.com/TNG/ArchUnit/releases/tag/v1.5.1), 2026-09-25) | Bugfix release; README pins `com.tngtech.archunit:archunit:1.5.1` ([README](https://github.com/TNG/ArchUnit/blob/main/README.md), retrieved 2026-12-23) | Canonical bytecode-level rules (layers, slices, cycles); JUnit 5 integration. |
| **ArchUnitNET** (C#) | **0.13.5**, **2026-10-26** ([GitHub release](https://github.com/TNG/ArchUnitNET/releases/tag/v0.13.5), 2026-10-26) | Repo pushed 2026-12-19, 1,420 stars, 34 open issues ([GitHub API](https://api.github.com/repos/TNG/ArchUnitNET), retrieved 2026-12-23); 0.13.5 fixes missed dependencies in `async` methods and Release builds ([release](https://github.com/TNG/ArchUnitNET/releases/tag/v0.13.5), 2026-10-26) | .NET counterpart to ArchUnit. |
| **dependency-cruiser** (JS/TS) | **18.9.1**, **2026-12-08** ([GitHub release](https://github.com/sverweij/dependency-cruiser/releases/tag/v18.9.1), 2026-12-08; [npm registry](https://registry.npmjs.org/dependency-cruiser/18.9.1), 2026-12-08) | Release focused on graph/cycle/reachability performance; engines `^22 \|\| ^24 \|\| >=26`; CLI `depcruise`, `depcruise-baseline` ([npm](https://registry.npmjs.org/dependency-cruiser/18.9.1), 2026-12-08) | Best TS boundary + orphan + cycle fitness checker; supports `forbidden`, `allowed`, `required` rules. |
| **eslint-plugin-boundaries** (JS/TS) | **v7.4.5**, **2026-11-25** ([GitHub release](https://github.com/javierbrea/eslint-plugin-boundaries/releases/tag/v7.4.5), 2026-11-25) | Release adds `@boundaries/analysis` and upgrades `@boundaries/policies` to 1.1.0 ([release](https://github.com/javierbrea/eslint-plugin-boundaries/releases/tag/v7.4.5), 2026-11-25); rule is now `boundaries/dependencies` (formerly `element-types`) ([README](https://github.com/javierbrea/eslint-plugin-boundaries/blob/master/README.md), retrieved 2026-12-23) | Complements dependency-cruiser with IDE-inline ESLint errors at the offending import. |
| **ts-arch** (TS) | No tagged release found; repo last push **2026-03-26** (~9 months — **potentially stale**) ([GitHub API](https://api.github.com/repos/ts-arch/ts-arch), retrieved 2026-12-23) | 676 stars, 28 open issues, not archived; npm registry returned 404 for package `ts-arch` ([npm](https://registry.npmjs.org/ts-arch), retrieved 2026-12-23) | Prefer dependency-cruiser / eslint-plugin-boundaries. |
| **arch-go** (Go) | **v2.1.2**, **2026-02-03** (~10 months — **release potentially stale**) ([pkg.go.dev](https://pkg.go.dev/github.com/arch-go/arch-go/v2@v2.1.2), 2026-02-03; [GitHub release](https://github.com/arch-go/arch-go/releases/tag/v2.1.2), 2026-02-03) | Repo pushed **2026-12-14**, 289 stars, 25 open issues ([GitHub API](https://api.github.com/repos/arch-go/arch-go), retrieved 2026-12-23); 2.1.2 fixes generic struct names in naming rules ([release](https://github.com/arch-go/arch-go/releases/tag/v2.1.2), 2026-02-03) | Maintained Go option; declarative YAML + programmatic `archgo.CheckArchitecture` for `go test`. |
| Other Go arch libs | `solrac97gr/goarchtest` pushed **2025-06-15** (9 stars); `mstrYoda/go-arctest` pushed **2025-08-05** (101 stars); `kcmvp/archunit` pushed **2025-09-25** (45 stars) (**all >6 months — potentially stale**) ([GitHub API: goarchtest](https://api.github.com/repos/solrac97gr/goarchtest), [go-arctest](https://api.github.com/repos/mstrYoda/go-arctest), [kcmvp/archunit](https://api.github.com/repos/kcmvp/archunit), retrieved 2026-12-23) | Small/dormant relative to arch-go | Avoid for standardized kits. |

**Code examples (arch/fitness)**

ArchUnit Java rule ([ArchUnit Use Cases](https://www.archunit.org/use-cases), retrieved 2026-12-23):
```java
@ArchTest
static final ArchRule domain_must_not_depend_on_infrastructure =
    noClasses()
        .that().resideInAPackage("..domain..")
        .should().dependOnClassesThat()
        .resideInAPackage("..infrastructure..");
```

dependency-cruiser `.dependency-cruiser.js` — "features must not depend on sibling features" ([rules tutorial](https://github.com/sverweij/dependency-cruiser/blob/main/doc/rules-tutorial.md), retrieved 2026-12-23):
```js
forbidden: [
  {
    name: "features-not-to-features",
    comment: "One feature should not depend on another feature (in a separate folder)",
    severity: "error",
    from: { path: "(^features/)([^/]+)/" },
    to: { path: "^$1", pathNot: "$1$2" },
  },
]
```
`required` rules can also enforce "must use" (e.g., all `*-controller.ts` must depend on `base-controller.ts`), and `module.numberOfDependentsLessThan` detects dead utility modules ([rules tutorial](https://github.com/sverweij/dependency-cruiser/blob/main/doc/rules-tutorial.md), retrieved 2026-12-23).

eslint-plugin-boundaries v7 flat-config policy ([README](https://github.com/javierbrea/eslint-plugin-boundaries/blob/master/README.md), retrieved 2026-12-23):
```js
"boundaries/dependencies": [2, {
  default: "disallow",
  policies: [
    { from: { element: { type: "component" } },
      allow: { to: { element: { type: "helper" } } } },
    { disallow: { to: { file: { categories: "test" } } },
      message: "Never import test files from {{ from.element.types.[0] }}s" },
  ],
}]
```

arch-go YAML (`arch-go.yml`) — dependency + threshold fitness ([README](https://github.com/arch-go/arch-go/blob/main/README.md), retrieved 2026-12-23):
```yaml
version: 1
threshold:
  compliance: 100
  coverage: 100
dependenciesRules:
  - package: "**.impl.*"
    shouldOnlyDependsOn:
      internal: ["**.foo.*", "*.bar.*"]
    shouldNotDependsOn:
      internal: ["**.model.**"]
```
`arch-go -v --json` produces `.arch-go/report.json` for machine consumption ([README](https://github.com/arch-go/arch-go/blob/main/README.md), retrieved 2026-12-23).

### 3. Mutation testing as "fails for the right reason" validator

| Tool | Latest version & release date | Maintenance evidence | One-line fit note |
|---|---|---|---|
| **StrykerJS** (`@stryker-mutator/core`) | **10.2.0**, **2026-12-18** ([GitHub release](https://github.com/stryker-mutator/stryker-js/releases/tag/v10.2.0), 2026-12-18; [npm registry](https://registry.npmjs.org/@stryker-mutator/core), 2026-12-18) | 10.2.0 fixes TypeScript 7 tsconfig preprocessing; engines `>=22.0.0` ([release](https://github.com/stryker-mutator/stryker-js/releases/tag/v10.2.0), 2026-12-18; [npm](https://registry.npmjs.org/@stryker-mutator/core/10.2.0), 2026-12-18) | Primary TS/JS mutation gate; `@stryker-mutator/cucumber-runner` 10.2.0 (2026-12-18) runs Gherkin specs directly. |
| **@stryker-mutator/cucumber-runner** | **10.2.0**, **2026-12-18** ([npm registry](https://registry.npmjs.org/@stryker-mutator/cucumber-runner), 2026-12-18) | Supports coverage analysis, test filtering, and test location reporting (`coverageAnalysis: "perTest"`); non-standard feature paths since 6.1 ([docs](https://github.com/stryker-mutator/stryker-js/blob/master/docs/cucumber-runner.md), retrieved 2026-12-23) | **Direct bridge between `./spec` Gherkin and mutation validation in TS repos.** |
| **Stryker.NET** (`dotnet-stryker`) | **5.2.0**, **2026-11-29** ([GitHub release](https://github.com/stryker-mutator/stryker-net/releases/tag/dotnet-stryker@5.2.0), 2026-11-29) | 5.0.0 (2026-09-11) moved to .NET 10 runtime and added MTP `perTest` coverage analysis ([releases](https://github.com/stryker-mutator/stryker-net/releases), 2026-09-11); Microsoft's official .NET mutation guide updated **2026-12-02** ([Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/core/testing/mutation-testing), 2026-12-02) | Standard .NET mutation gate; documented `thresholds.break` CI behavior. |
| **Stryker4s** (Scala) | **v1.1.2**, **2026-12-11** ([GitHub release](https://github.com/stryker-mutator/stryker4s/releases/tag/v1.1.2), 2026-12-11) | 1.0 released **2026-07-15**: unified sbt/Maven/Mill implementation, sbt 2.x, Scala 3.9 syntax ([Stryker blog](https://stryker-mutator.io/blog/stryker4s-v1/), Jul 2026 — **~5 months**) | Scala coverage if needed; few repos in target scope. |
| **Gremlins** (Go) | **v0.10.1**, **2026-12-22** ([GitHub release](https://github.com/go-gremlins/gremlins/releases/tag/v0.10.1), 2026-12-22) | Repo pushed 2026-12-22, 534 stars, 51 open issues ([GitHub API](https://api.github.com/repos/go-gremlins/gremlins), retrieved 2026-12-23); 0.10.1 fixes `--schemata` results and verdict-cache reuse ([release](https://github.com/go-gremlins/gremlins/releases/tag/v0.10.1), 2026-12-22) | **Best Go mutation gate** for `espec`: stable exit codes, `--diff`, verdict cache, JSON report. |
| **mutago** (Go) | **v2.10.45**, **2026-11-23** ([GitHub release](https://github.com/quality-gates/mutago/releases/tag/v2.10.45), 2026-11-23) | Requires **Go 1.26+**; lineage `zimmski/go-mutesting` ← `avito-tech/mutago` ← `quality-gates/mutago`; repo pushed 2026-12-21 ([README](https://github.com/quality-gates/mutago), retrieved 2026-12-23; [GitHub API](https://api.github.com/repos/quality-gates/mutago), retrieved 2026-12-23) | Strong Go gate with `--baseline`, `--git-diff-lines`, and `--logger-agentic-json` (LLM-ready survivor report). |
| `jonbaldie/go-mutesting` (Go fork) | **v2.10.48**, **2026-12-08** ([GitHub release](https://github.com/jonbaldie/go-mutesting/releases/tag/v2.10.48), 2026-12-08) | [pkg.go.dev](https://pkg.go.dev/github.com/jonbaldie/go-mutesting/v2) states development is moving to `quality-gates/mutago` and recommends it for new projects (retrieved 2026-12-23); original `zimmski/go-mutesting` latest is **v1.2** (date undetermined — **potentially stale**) ([releases](https://github.com/zimmski/go-mutesting/releases), retrieved 2026-12-23) | Do not start new projects here; use mutago or Gremlins. |

**Mechanisms enabling a practical gate (primary docs)**
- **StrykerJS**: `incremental` (since 6.2) stores `reports/stryker-incremental.json` and reuses prior mutant verdicts, e.g. "3731 of 3965 mutant result(s)" reused; **dry run remains required**; limitations include not detecting changes outside mutated/test files (dependency updates, env vars, `.snap` files, static mutants) ([incremental docs](https://github.com/stryker-mutator/stryker-js/blob/master/docs/incremental.md), retrieved 2026-12-23). CucumberJS runner has **Full** test-location reporting for incremental diffing (Jest and Vitest also Full; command runner Nothing) ([same](https://github.com/stryker-mutator/stryker-js/blob/master/docs/incremental.md), retrieved 2026-12-23).
- **StrykerJS cost levers**: `coverageAnalysis: "perTest"` (default since v5) runs only tests covering each mutant; `checkers: ["typescript"]` rejects non-compiling mutants before test runs; `mutate` supports line ranges (`src/app.js:5:4-6:4`); `testFiles` limits executed tests; `ignoreStatic: true` avoids expensive static mutants; `concurrency` defaults to `n-1` CPUs (or `n` if ≤4); `thresholds` defaults `{ high: 80, low: 60, break: null }` — **`break` must be set explicitly to fail CI** ([configuration docs](https://github.com/stryker-mutator/stryker-js/blob/master/docs/configuration.md), retrieved 2026-12-23).
- **Gremlins**: `--diff origin/main` (git or jj) mutates only changed code; `--mutant <stable-ID>` checks a single mutant in seconds; `--cache-dir` content-addressed verdict cache; `--coverage-profile-out/in` avoids double coverage runs; `--confirm-kills` + `--fail-on=flaky` stops flaky kills from inflating scores; `--output -` writes JSON to stdout for scripts/agents; **stable exit codes** (10 efficacy below threshold, 11 mutant coverage below threshold, 12 `--fail-on` status, 13 LIVED for `--mutant`, 19 no mutant judged) ([unleash docs](https://gremlins.dev/latest/usage/commands/unleash/), retrieved 2026-12-23).
- **mutago**: `--git-diff-lines` + `--git-diff-base` + `--ignore-msi-with-no-mutations`; `--min-msi` / `--min-covered-msi` (exit 4), `--fail-on-escaped`; `--baseline` / `--update-baseline` to fail only on *new* escapes; `--logger-agentic-json` emits escaped-mutant IDs, diffs, nearby test paths, and a hint for writing a killing test; `--logger-github` for PR annotations; baseline pre-flight fails fast (exit 3) if the clean suite is already red ([mutago README](https://github.com/quality-gates/mutago), retrieved 2026-12-23).
- **Stryker.NET/Microsoft Learn**: `thresholds.break` fails CI when score is strictly below it; `0` never fails; official guidance: **"Don't chase a 100% mutation score. Instead, focus on high-risk or business-critical areas"** ([Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/core/testing/mutation-testing), updated 2026-12-02).
- **Cost/limits evidence**: a 2026-10-27 practitioner write-up reports a whole-repo nightly Go mutation run of **~40 minutes** vs **~3 minutes** for a diff-scoped PR gate with cache, and proposes zero *surviving mutants on scoped lines* rather than a percentage floor ([blog](https://chicong115.com/blog/mutation-testing-for-agent-written-tests-20261027), 2026-10-27 — **secondary source, not a benchmark**). Its central thesis: tests written by the same agent as the code are "mirrors" (92% line coverage, only 41% mutants killed in one example), and mutation testing catches weak assertions that coverage misses ([same](https://chicong115.com/blog/mutation-testing-for-agent-written-tests-20261027), 2026-10-27). An older empirical study found **19% of mutants killed by flaky tests** in 22 Java projects ([ICSE/FSE preprint](https://www.jonbell.net/preprint/mutation24-flaky.pdf), 2024 — **>6 months, potentially stale**). Google's industrial experience documents equivalent mutants and execution/review cost as core challenges ([Google Research](https://research.google/pubs/an-industrial-application-of-mutation-testing-lessons-challenges-and-research-directions/), older — **potentially stale**).

**Code examples (mutation)**

StrykerJS config wired to Gherkin specs (`./spec/features`) ([cucumber-runner docs](https://github.com/stryker-mutator/stryker-js/blob/master/docs/cucumber-runner.md), [configuration](https://github.com/stryker-mutator/stryker-js/blob/master/docs/configuration.md), [incremental](https://github.com/stryker-mutator/stryker-js/blob/master/docs/incremental.md), retrieved 2026-12-23):
```json
// spec/stryker.config.json
{
  "$schema": "../node_modules/@stryker-mutator/core/schema/stryker-schema.json",
  "testRunner": "cucumber",
  "cucumber": { "profile": "stryker", "features": ["spec/features"] },
  "mutate": ["src/**/*.ts", "!src/**/*.spec.ts"],
  "checkers": ["typescript"],
  "coverageAnalysis": "perTest",
  "incremental": true,
  "incrementalFile": ".espec/cache/stryker-incremental.json",
  "thresholds": { "high": 90, "low": 80, "break": 80 },
  "reporters": ["clear-text", "json", "html"]
}
```
Run `npx stryker run --incremental --mutate "<changed-file>:<start>-<end>"` on a PR, and `--force` occasionally to defeat cache blind spots ([incremental docs](https://github.com/stryker-mutator/stryker-js/blob/master/docs/incremental.md), retrieved 2026-12-23).

Go diff-scoped mutation gates:
```bash
# Gremlins v0.10.1 — diff-scoped, cache-backed, machine-readable
gremlins unleash --diff origin/main --cache-dir="$HOME/.cache/gremlins" \
  --confirm-kills=2 --fail-on=flaky,timed-out,errored \
  --threshold-efficacy 90 --output - > .espec/cache/gremlins.json
# mutago v2.10.45 — baseline tolerates accepted survivors; agentic JSON feeds GREEN
mutago --coverage --git-diff-lines --ignore-msi-with-no-mutations \
  --fail-on-escaped --baseline spec/go/mutago-baseline.json \
  --logger-agentic-json --logger-github ./...
```
([Gremlins unleash docs](https://gremlins.dev/latest/usage/commands/unleash/), retrieved 2026-12-23; [mutago README](https://github.com/quality-gates/mutago), retrieved 2026-12-23)

### 4. UI-level spec testing (Playwright + BDD, spec-driven UI testing)

- **Playwright v1.66.1**, released **2026-12-18** (bugfix release: Chromium rolled to 161.0.8219.4, Firefox r1589, WebKit `navigator.language` locale fix); v1.67.0 entries are alpha prereleases ([GitHub release](https://github.com/microsoft/playwright/releases/tag/v1.66.1), 2026-12-18).
- **playwright-bdd v10.0.0**, released **2026-12-18** ([GitHub release](https://github.com/vitalets/playwright-bdd/releases/tag/v10.0.0), 2026-12-18; [npm registry](https://registry.npmjs.org/playwright-bdd), 2026-12-18). Engines `node >=20.18`, peer `@playwright/test >=1.53`, supports latest stable Playwright plus 10 previous releases ([npm](https://registry.npmjs.org/playwright-bdd/10.0.0), 2026-12-18; [README](https://github.com/vitalets/playwright-bdd), retrieved 2026-12-23). Repo pushed 2026-12-18, 856 stars ([GitHub API](https://api.github.com/repos/vitalets/playwright-bdd), retrieved 2026-12-23).
- **v10 features relevant to `espec`**: `sourceMaps: true` connects generated Playwright tests back to `.feature` lines (VS Code extension v1.1.20+ gutter run/debug and Playwright HTML report step locations); native `bddgen --watch`; **`lockFile: true`** to coordinate generation when multiple coding agents run tests in parallel; BDD Expressions (inline choices, optional groups, type inference); step-level attachments/skip; step matching cache and opt-in `useStepIndex` for large step sets ([v10 release notes](https://github.com/vitalets/playwright-bdd/blob/main/docs/release-notes/v10.md), 2026-12-18; [GitHub release](https://github.com/vitalets/playwright-bdd/releases/tag/v10.0.0), 2026-12-18).
- **Architecture**: `bddgen` transforms `.feature` files into native Playwright `.spec` files in `.features-gen`, preserving Playwright auto-waiting, fixtures, screenshots/videos/traces, parallel/sharding, and HTML/Cucumber/Allure/JUnit reports ([README](https://github.com/vitalets/playwright-bdd), retrieved 2026-12-23; [docs](https://github.com/vitalets/playwright-bdd/blob/main/docs/getting-started/write-first-test.md), retrieved 2026-12-23). Ships an agent skill and `examples/ai` to support an agentic BDD workflow ([README](https://github.com/vitalets/playwright-bdd), retrieved 2026-12-23).
- **State of spec-driven UI testing**: the dominant current pattern is *compile Gherkin into the native runner* (Playwright-BDD for UI, pytest-bdd for pytest, godog for `go test`) rather than maintain a separate BDD runner; this lets UI specs use Playwright's trace/report/fixture machinery while `.feature` files remain the human-reviewable spec artifact ([playwright-bdd README](https://github.com/vitalets/playwright-bdd), [pytest-bdd PyPI page](https://pypi.org/project/pytest-bdd/9.0.1/), [godog README](https://github.com/cucumber/godog/blob/main/README.md), retrieved 2026-12-23).

**Code example (playwright-bdd)** — official getting-started guide ([docs](https://github.com/vitalets/playwright-bdd/blob/main/docs/getting-started/write-first-test.md), retrieved 2026-12-23):
```ts
// playwright.config.ts
import { defineConfig } from '@playwright/test';
import { defineBddConfig } from 'playwright-bdd';

const testDir = defineBddConfig({
  features: 'spec/features/**/*.feature',
  steps: 'spec/steps/**/*.ts',
  sourceMaps: true,
  lockFile: true,
});

export default defineConfig({ testDir, reporter: 'html' });
```
```ts
// spec/steps/ui.ts
import { expect } from '@playwright/test';
import { createBdd } from 'playwright-bdd';
const { Given, When, Then } = createBdd();

Given('I am on home page', async ({ page }) => { await page.goto('https://playwright.dev'); });
When('I click link {string}', async ({ page }, name) => {
  await page.getByRole('link', { name }).click();
});
Then('I see in title {string}', async ({ page }, keyword) => {
  await expect(page).toHaveTitle(new RegExp(keyword));
});
```
Run `npx bddgen && npx playwright test`; generated files in `.features-gen` must be gitignored ([docs](https://github.com/vitalets/playwright-bdd/blob/main/docs/getting-started/write-first-test.md), retrieved 2026-12-23).

## Fit assessment for espec

**Standardize on a thin, language-agnostic `./spec` contract, not a single tool.** Every repository's `./spec` should contain: `features/*.feature` (business-language Gherkin carrying `@RULE-xxx` tags matching `./plan/[feature]/rules/*.md`), `steps/` (step definitions + fixtures), `arch/` (fitness rules), `ui/` (optional Playwright-BDD config), and `checks.json` / `*.config.*` for the language's runner. `espec.json` maps `checks.red`, `verify_green`, and `prove` to commands that execute these; the harness itself stays pure.

**Recommended per-ecosystem kits (all versions verified Dec 2026):**

| Kit | BDD | Arch/fitness | Mutation gate | UI specs |
|---|---|---|---|---|
| **TypeScript/JS** | `@cucumber/cucumber` 13.3.0 (Node 22+) or `playwright-bdd` 10.0.0 for UI | `dependency-cruiser` 18.9.1 (layer/cycle/orphan) + `eslint-plugin-boundaries` 7.4.5 (import policies) | `@stryker-mutator/core` 10.2.0 + `@stryker-mutator/cucumber-runner` 10.2.0 | `playwright-bdd` 10.0.0 + `@playwright/test` 1.66.1 |
| **Go** | `godog` v0.16.0 via `godog.TestSuite` + `go test` (not the deprecated CLI) | `arch-go` v2.1.2 (YAML + programmatic API) | `gremlins` v0.10.1 (primary) or `mutago` 2.10.45 (Go 1.26+; agentic JSON) | Playwright-BDD against a running app, or godog HTTP/UI steps |
| **Java/JVM** | `cucumber-jvm` v8.1.0 (`--fail-if-no-tests`) | `ArchUnit` 1.5.1 | *(gap — see Open questions)* | Cucumber-JVM + Selenium/Playwright Java |
| **Python** | `pytest-bdd` 9.0.1 (verify yank first) | `import-linter` / custom pytest fitness checks *(unverified here)* | *(gap — see Open questions)* | pytest-bdd + Playwright Python |
| **.NET** | `Reqnroll` v3.3.4 (SpecFlow EOL) | `ArchUnitNET` 0.13.5 | `dotnet-stryker` 5.2.0 | Reqnroll + Playwright .NET |

**Why mutation testing is necessary but insufficient for "fails for the right reason":**
1. **It answers the right question at PROVE time.** A RED-authored spec can pass vacuously or via mirror assertions; mutation testing mechanically demonstrates that the spec detects small, deliberate behavior changes in production code. Specifically, `@stryker-mutator/cucumber-runner` provides **Full test-location reporting**, so RED's Gherkin scenarios participate directly in incremental mutation analysis; Gremlins' `--mutant <stable-ID>` and mutago's `--logger-agentic-json` turn survivors into precise, actionable prompts for GREEN.
2. **It cannot run in RED as defined today.** Stryker requires an initial dry run; Gremlins and mutago refuse to run when the baseline suite is red ([Stryker configuration](https://github.com/stryker-mutator/stryker-js/blob/master/docs/configuration.md), [mutago README](https://github.com/quality-gates/mutago), [Gremlins docs](https://gremlins.dev/latest/usage/commands/unleash/), retrieved 2026-12-23). RED has read-only, unimplemented `./src`, so there is no compiling green target to mutate.
3. **Recommended two-stage validator:**
   - **RED gate (cheap, mechanical):** (a) *vacuity guards* — `--fail-if-no-tests` on Cucumber-JVM, `strict: true` on cucumber-js, zero undefined/ambiguous/pending steps, every `@RULE-xxx` tag from the frozen PlanDoc bound to at least one executable scenario; (b) *failure-reason contract* — require every RED failure to emit a structured, rule-tagged message (rule ID + expected vs. observed) and assert the failure reason matches the rule's declared `verification` type, not merely a non-zero exit; (c) *negative controls on a writable target* — run the freshly authored `./spec` against a **sandbox copy** of `./src` (or a reference fixture implementation) with controlled seeded defects and assert each spec fails *specifically* on its rule. This is "mutation testing in the small" without touching production source.
   - **PROVE gate (scoped mutation testing):** run diff-scoped mutation on the code GREEN changed — Stryker `--incremental --mutate <ranges>` with an explicit `thresholds.break`, Gremlins `--diff origin/main` with `--cache-dir` and `--confirm-kills`, or mutago `--git-diff-lines --fail-on-escaped --baseline`. Gate on **zero unannotated survivors in changed lines** rather than a repo-wide percentage (the percentage is gameable; [Microsoft Learn](https://learn.microsoft.com/en-us/dotnet/core/testing/mutation-testing), 2026-12-02, and the 2026-10-27 practitioner report both argue for targeted/zero-survivor gating). Feed survivor lists back into GREEN as test-writing prompts and surface "equivalent mutant" claims at ProveGate as **spec-ambiguity questions for the human** — this is where mutation testing adds value beyond bug detection.
4. **Cost control is non-negotiable:** full-repo mutation runs are too slow for per-job gates; use incremental caches (`reports/stryker-incremental.json` restored across CI runs, Gremlins `--cache-dir`, mutago `--baseline`), diff-scoping, per-test coverage analysis (`coverageAnalysis: "perTest"`), TypeScript checker, and a periodic clean full run to catch cache blind spots (dependency/env/snapshot changes). Quarantine flaky tests first — flaky kills corrupt the signal ([Stryker incremental docs](https://github.com/stryker-mutator/stryker-js/blob/master/docs/incremental.md), [flaky-study preprint](https://www.jonbell.net/preprint/mutation24-flaky.pdf), 2024).
5. **Honest limit:** mutation kills pin down *current behavior*, not *correctness against the domain expert's intent*. If the expected value is copied from the implementation, a killing test can lock in a wrong spec. That is precisely why `espec`'s RED conversation authoring against frozen PLAN documents, with human RedGate approval of failure messages, remains essential.

## Open questions

- **pytest-bdd 9.0.1 yank status is conflicted.** Live PyPI JSON reports `yanked: false` for both wheels/sdist ([PyPI JSON](https://pypi.org/pypi/pytest-bdd/json), uploaded 2026-10-31), while indexed PyPI page text reportedly marks it yanked with reason "Bug in pytest version check" ([PyPI 9.0.1](https://pypi.org/project/pytest-bdd/9.0.1/), retrieved 2026-12-23). Verify with `pip index versions pytest-bdd` before pinning; no 9.0.2 was found.
- **Context7 MCP tools (`resolve-library-id`, `query-docs`) were not exposed** in this subagent's toolset despite the task mentioning them; all documentation claims above come from official docs, GitHub API/releases, npm registry, PyPI JSON, and official project READMEs retrieved directly.
- **Exact date of godog CLI deprecation** (README cites [discussion #478](https://github.com/cucumber/godog/discussions/478) without a date); also whether a 1.0 API stabilization is scheduled.
- **Does cucumber-js plan `--fail-if-no-tests`?** Confirmed absent from `main` config docs as of 2026-12-23; Cucumber-JVM v8.1.0 has it. Search summaries claiming cucumber-js supports it contradict the source docs.
- **Stryker.NET 5.x stability under MTP with concurrency > 1**: an open issue reports nondeterministic under-reporting of killed mutants ([issue #3832](https://github.com/stryker-mutator/stryker-net/issues/3832), retrieved 2026-12-23); status/fix unverified. Another issue flags `--since` re-testing too many mutants when test files change ([issue #3871](https://github.com/stryker-mutator/stryker-net/issues/3871)).
- **Mutation tooling gaps for Java, Python, and .NET-specific diff gates**: Stryker4s covers Scala only; mutations for Java (e.g., PIT) and Python (e.g., mutmut/Cosmic Ray) were not researched here and their Dec 2026 status is unverified.
- **Performance benchmarks** comparing Gremlins 0.10.1 vs mutago 2.10.45 on large Go monorepos, and StrykerJS+runners on large TS repos, could not be verified; the 40 min → 3 min figures come from a single practitioner blog ([2026-10-27](https://chicong115.com/blog/mutation-testing-for-agent-written-tests-20261027)), not a controlled benchmark.
- **Runtime floors** may exclude some target repos: Node 22+ for cucumber-js 13.3.0, dependency-cruiser 18.9.1, and StrykerJS 10.2.0; Go 1.26+ for mutago 2.10.45; .NET 10 for Stryker.NET 5.x. Playwright-BDD 10.0.0 was released only 4–5 days before the target date (2026-12-18) — check early-adopter issues before standardizing.
- **Language-agnostic mapping of Gherkin `Rule` IDs to structured failure messages** has no off-the-shelf standard; the RED "failure-reason contract" proposed above would be an `espec`-specific convention requiring per-language adapter work.
- **SpecFlow migration effort** for existing .NET repos (LivingDoc has no direct Reqnroll substitute; Allure Report is an alternative) is documented in the Jan 2025 Reqnroll announcement but not benchmarked for Dec 2026 tooling.
