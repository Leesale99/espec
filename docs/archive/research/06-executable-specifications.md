# Executable specifications — research notes

> **Archived — v1-era material.** This document describes the pre-v2 tree that was removed and no longer exists. It is superseded by [`AGENTS.md`](../../../AGENTS.md) (the architecture contract) and [`docs/DESIGN_RECORD.md`](../../DESIGN_RECORD.md) (the v2 design record). Keep it for history only; do not use it as a contract or as an API reference.

The harness does not own a project's business rules or test suite. It owns the **workflow that makes those checks authoritative**: RED authors them, GREEN implements against them, and an independent PROVE gate runs them against an immutable candidate.

This document is a menu of check types and tools for the project adapter, plus the evidence semantics the harness needs.

Sources:

- Cucumber: [BDD](https://cucumber.io/docs/bdd/), [better Gherkin](https://cucumber.io/docs/bdd/better-gherkin/), [Gherkin reference](https://cucumber.io/docs/gherkin/reference/), [Cucumber.js](https://cucumber.io/docs/tools/javascript/)
- Playwright: [getting started](https://playwright.dev/docs/intro), [writing tests](https://playwright.dev/docs/writing-tests); [playwright-bdd](https://github.com/vitalets/playwright-bdd)
- Vitest: <https://vitest.dev/>
- fast-check + Vitest: <https://fast-check.dev/docs/tutorials/setting-up-your-test-environment/property-based-testing-with-vitest/>
- StrykerJS: [Vitest runner](https://stryker-mutator.io/docs/stryker-js/vitest-runner/), [introduction](https://stryker-mutator.io/docs/stryker-js/introduction/)
- dependency-cruiser: [rules reference](https://github.com/sverweij/dependency-cruiser/blob/main/doc/rules-reference.md)
- ArchUnitTS: <https://www.archunit.net/typescript/>
- Fitness functions: [Building Evolutionary Architectures, ch. 2](https://www.oreilly.com/library/view/building-evolutionary-architectures/9781492097532/ch02.html), [Continuous Architecture](https://www.continuous-architecture.org/practices/fitness-functions/)
- Go: [`go test`](https://pkg.go.dev/cmd/go), [golangci-lint](https://golangci-lint.run/), [go-mutesting](https://github.com/zimmski/go-mutesting) / [v2 fork](https://jonbaldie.github.io/go-mutesting/quickstart/)
- Reproducibility: [reproducible-builds.org](https://reproducible-builds.org/docs/), [Bazel hermeticity](https://docs.bazel.build/versions/main/hermeticity.html)
- Attestations: [in-toto attestation](https://github.com/in-toto/attestation), [SLSA provenance](https://slsa.dev/spec/v1.2/provenance)

## 1. Check taxonomy

| Layer | Purpose | Examples | Typical runner |
|---|---|---|---|
| **Behavior / BDD** | Agreed, domain-readable behavior | Gherkin scenarios, specification-by-example | Cucumber.js, playwright-bdd |
| **Unit** | Fast, isolated logic | Functions, reducers, parsers | Vitest, `go test` |
| **Integration** | Real boundaries (DB, queue, HTTP) | Repository + DB, service + container | Vitest + Testcontainers, `go test` + testcontainers-go |
| **Contract** | Producer/consumer compatibility | OpenAPI/Schema validation, Pact | Schemathesis, Pact |
| **E2E** | User-visible flow through the real stack | Browser flows, CLI flows | Playwright, Cypress |
| **Architecture / fitness** | Structural and quality guardrails | Layering, dependency direction, bundle size, latency budget | dependency-cruiser, ArchUnitTS, custom scripts |
| **Static analysis** | Mechanical correctness/style/security | Types, lint, SAST, license checks | `tsc`, ESLint/Biome, golangci-lint, Semgrep |
| **Mutation / sabotage** | Test suite strength / failure detection | StrykerJS, go-mutesting, injected faults | Stryker, go-mutesting |
| **Property-based** | General invariants over generated inputs | Round-trip, invariants, state machines | fast-check, `testing/quick` |
| **Performance / reliability** | Budgets, load, chaos | p95 latency, memory, retry behavior | k6, autocannon, custom |
| **Security** | Known vulnerability classes | Dependency audit, secret scanning, authz tests | `npm audit`, Trivy, custom |

Not every project needs every layer. The harness needs a **manifest** that says which checks are authoritative for `claim_green` and `full_prove`.

## 2. RED evidence: what “red for the right reason” means

`author_red` should publish a spec package and evidence that the intended checks fail against the current implementation **for the expected reason**, not because of broken setup.

Minimum evidence per intended-failing check:

```json
{
  "checkId": "auth.rejects-expired-token",
  "command": "pnpm vitest run tests/auth.spec.ts -t 'rejects expired token'",
  "expected": "fail",
  "expectedFailure": {
    "kind": "assertion",
    "matcher": "status === 401",
    "actual": "status === 200"
  },
  "exitCode": 1,
  "durationMs": 842,
  "logArtifact": "red/check-auth-expired.log"
}
```

Rules:

- A test that fails because a module is missing, a fixture is broken, or the environment is wrong is **not** valid RED evidence.
- A test that passes before implementation is either a regression test for existing behavior or a bad spec; classify it explicitly.
- Run the baseline checks in the same environment/image as the eventual gate where possible.
- Capture the exact spec revision (commit/tree/package hash) the human approves.
- Include negative/sabotage checks: mutate the implementation or input to prove the spec detects the failure. Mutation testing is the systematic version; “sabotage” can also mean injecting a known fault into a fixture or disabling a guard and asserting the suite fails.

### Mutation/sabotage semantics

- **Mutation testing** changes the program (e.g. `>` → `>=`) and checks whether tests fail. A surviving mutant suggests a test gap (or an equivalent mutant).
- Do not treat a mutation score as a proof of correctness. It measures test sensitivity on the generated mutants.
- Equivalent mutants are undecidable in general; report them separately, document exclusions, and never inflate the score by silently removing them.
- For the harness, mutation/sabotage checks are **additional checks** in `full_prove`, not a replacement for behavior tests.

## 3. `author_red` contract

Suggested inputs:

```json
{
  "contractVersion": "1",
  "jobId": "...",
  "planId": "...",
  "baselineSha": "...",
  "implementationWorkspace": "/workspace/project",
  "specWorkspace": "/workspace/spec",
  "config": { "packageManager": "pnpm", "language": "typescript" }
}
```

Suggested output:

```json
{
  "status": "ok",
  "spec": { "commitSha": "...", "treeSha": "...", "packageHash": "sha256:..." },
  "checks": [
    { "id": "...", "kind": "bdd|unit|integration|e2e|architecture|static|mutation", "command": "...", "expected": "fail", "evidence": "..." }
  ],
  "baseline": { "allIntendedFailuresPresent": true, "unexpectedPasses": [], "environmentErrors": [] },
  "artifacts": [{ "path": "...", "sha256": "..." }]
}
```

The hook should fail (not just report) if an intended check fails for an infrastructure reason, or if a check that should be red is green.

## 4. `claim_green` contract

`claim_green` validates the implementation handoff before the gate:

- All required worker claims exist and are terminal.
- Claimed changed paths are within the stage's resource claims.
- Protected paths were not modified.
- The GREEN orchestrator's summary is consistent with the claims.
- Required fast checks (typecheck/lint/scoped tests) have results.
- The candidate commit(s)/tree(s) are recorded.

It must **not**:

- Run the full authoritative gate.
- Accept a worker's “tests pass” text as proof.
- Promote or merge.
- Read protected spec content into GREEN (the hook adapter can run host-side with access; its output to GREEN must be redacted).

A rejection returns a structured reason; the FeatureJob decides whether to rework GREEN or ask a human.

## 5. `full_prove` contract

Inputs:

```json
{
  "contractVersion": "1",
  "jobId": "...",
  "candidate": { "commitSha": "...", "treeSha": "...", "parents": ["..."] },
  "spec": { "commitSha": "...", "packageHash": "sha256:..." },
  "config": {
    "checks": [
      { "id": "...", "kind": "...", "command": ["pnpm", "vitest", "run"], "cwd": ".", "timeoutMs": 600000, "required": true, "artifacts": ["reports/junit.xml"] }
    ],
    "env": { "CI": "1" },
    "network": { "mode": "none" }
  }
}
```

Output:

```json
{
  "status": "proved|failed|inconclusive",
  "checks": [
    { "id": "...", "status": "passed|failed|error|timeout|skipped", "exitCode": 0, "durationMs": 1234, "firstFailure": "...", "artifacts": [] }
  ],
  "summary": "...",
  "artifacts": [{ "path": "...", "sha256": "..." }]
}
```

Rules:

- The gate runs every required check, even after a failure, unless the project explicitly defines fail-fast.
- A skipped or timed-out check is not `passed`.
- Infrastructure errors produce `inconclusive`/task failure, never `proved`.
- The gate runs against the exact candidate SHA/tree and spec SHA/package hash.
- The host validates the output schema, recomputes artifact hashes, and writes the proof record. The sandbox's report is evidence, not the proof itself.
- If the gate workspace is writable, verify tracked source was not modified; otherwise rerun from a fresh workspace.
- Record the image digest, `sbx` version, toolchain versions, and network policy in the proof.

## 6. Tooling recommendations by stack

### TypeScript / Node / Next.js / React Native

- **Unit/integration:** Vitest; `@testing-library/react` / React Native Testing Library for UI.
- **E2E:** Playwright; `playwright-bdd` if you want Gherkin without a separate Cucumber runner.
- **BDD:** Cucumber.js for domain-level scenarios; keep steps behavior-oriented, not UI-click scripts.
- **Property-based:** fast-check + `@fast-check/vitest`.
- **Mutation:** StrykerJS with the Vitest runner; configure `related: true` and incremental runs. Browser Mode is not supported by the Vitest runner.
- **Architecture:** dependency-cruiser rules; ArchUnitTS for layer/dependency tests.
- **Static:** `tsc --noEmit`, ESLint or Biome, `knip`/`depcheck` for unused code/deps, license/security scanners.
- **Performance:** Playwright traces + budgets, k6/autocannon for services.

### Go

- **Unit/integration:** `go test ./...`; Testcontainers for real dependencies.
- **Static:** `golangci-lint`, `go vet`, `staticcheck`.
- **Mutation:** `go-mutesting` (original or a maintained fork); start with one package and a coverage-guided run.
- **Architecture:** `arch-go` or custom import-graph tests.
- **E2E:** CLI/HTTP tests; browser tests via Playwright if needed.

### Cross-language

- **Contract:** OpenAPI/Schema validation (Schemathesis), Pact for consumer-driven contracts.
- **Security:** dependency audit, secret scanning, SAST (Semgrep/CodeQL).
- **Reproducibility:** pin toolchain and dependencies; build/test in the same image; avoid network at proof time.

## 7. Determinism and flakiness

- Pin the image digest, package manager version, lockfile, and tool versions.
- Avoid wall-clock/timezone/random seeds without control; inject a clock and seed randomness.
- Isolate tests: unique DB schemas, temp dirs, ports; clean up.
- Run checks in a fixed order only when order matters; otherwise parallelize with resource limits.
- Retries: an explicit policy, recorded in the proof. A retry that passes after a failure is **flaky**, not a first-pass proof; report both.
- Never treat `skipped`, `todo`, `only`, or a missing test file as a pass.
- Capture JUnit XML/JSON and logs; include them in artifacts.
- Watch for tests that pass because they didn't run (empty suite, wrong filter, config error).

## 8. Proof vs claim

| | Claim | Proof |
|---|---|---|
| Author | Worker/GREEN orchestrator | Independent PROVE gate/host |
| Content | “I ran these checks and they passed” | Exact candidate + spec + config + check results + artifacts |
| Authority | Evidence of progress | Authoritative verdict |
| Can transition to `PROVED`? | No | Yes, only on `proved` |
| Stored where | Claim entry/doc, task outcome | Proof doc + immutable entry + artifact hashes |

The harness should make it impossible for a worker claim to become a proof: separate task, separate sandbox, separate host code path, and a proof record type that only the gate service can write.

## 9. Anti-patterns

- BDD scenarios that encode UI clicks or implementation details; they become brittle and don't document behavior.
- Coverage percentage as proof of correctness.
- Mutation score gamed by excluding survivors without rationale.
- Tests that assert on logs/mocks instead of observable behavior.
- A “full prove” that only runs the fast subset.
- Reusing a proof after rebase/merge/promotion changes the SHA.
- Treating infrastructure failure as a red test or a green pass.
- Letting GREEN edit the spec or gate config to make checks pass.
- Hidden test selection or environment-specific skips.
- Running with network enabled and unpinned dependencies, then calling the result reproducible.

## 10. Fixture repository for the MVP

Smallest fixture that exercises the whole loop:

```text
fixture/
  project/                 # implementation repo (baseline + GREEN worktrees)
    src/...
    package.json
    .gitignore
  spec/                    # protected spec package (same repo in sparse mode, or separate)
    features/auth.feature
    steps/auth.steps.ts
    checks/
      unit.auth.spec.ts
      architecture.spec.ts
      mutation.config.json
    manifest.json           # check IDs, commands, timeouts, artifacts
  hooks/
    author-red.mjs
    claim-green.mjs
    full-prove.mjs
```

Fixture requirements:

- A deliberately missing behavior so RED can be red for the right reason.
- At least one passing baseline check to detect false RED.
- A failing check that fails for the wrong reason in a negative test (to validate classification).
- A protected spec marker that GREEN isolation tests search for.
- A deterministic unit test and a small mutation/sabotage check.
- A `full_prove` that produces a machine-readable report and an artifact.
- No network; local toolchain image with Node/pnpm.

Acceptance: RED red → human approval → GREEN implements → claims → integration candidate → PROVE proved → promotion; then a failed proof path and an infra-failure path.
