# Distribution — how `espec` reaches a machine

> **Archived — v1-era material.** This document describes the pre-v2 tree that was removed and no longer exists. It is superseded by [`AGENTS.md`](../../AGENTS.md) (the architecture contract) and [`docs/DESIGN_RECORD.md`](../DESIGN_RECORD.md) (the v2 design record). Keep it for history only; do not use it as a contract or as an API reference.

> **Status:** decided. A record of the shipping decision, not a description of implemented behaviour. Nothing here is built; `npm i -g espec` fails until the first publish, and that registry publish is deferred out of the MVP — until it resumes the CLI is installed locally with `pnpm add -g .` (pnpm 12's replacement for the removed `link --global`; the `bin` field and shebang are already in the repo), so this document stays the plan for when distribution work restarts. Terminology, error codes, prompt assets and milestone IDs follow [`MVP.md`](MVP.md) (§4 configuration, §5 errors, §12 milestones).
>
> **Context:** the repo is public at `github.com/Leesale99/espec` (`git@github.com:Leesale99/espec.git`), so the owner is spelled out in the URLs below; `<version>` remains a placeholder. Registry and toolchain state at decision time: npm 12.2.3 (npm 12 GA 2026-07), pnpm 12.26.0, Node 24.22.2 current, `24.15.0` the app floor. Package counts and sizes in §7 were measured on the 1.7.0 dependency tree, not re-measured since the move to 1.8.0.

## 1. Decision

**Publish to the public npm registry. `npm i -g espec` is the channel.** The name `espec` is unscoped and currently unregistered. GitHub Release tarballs stay as a documented fallback, not the primary.

| # | Reason |
|---|---|
| 1 | Shortest install: one command, no flags, no `curl \| sh`, no trust prompt on a shell pipeline. |
| 2 | No release CI is required for v1: an interactive `npm publish` from a laptop with account 2FA is the whole pipeline. |
| 3 | An unbundled install keeps the tree as authored — `pi-ai` loads providers through lazily computed dynamic `import()`, so nothing may flatten it. A registry install never bundles. |
| 4 | The registry is a content-addressed channel of truth: a version, once published, resolves to the same tarball for everyone. |

Named trade, honestly: this gives up the Release-URL story — a stable-looking URL plus a checksum file. Release assets are **not** inherently immutable (immutable releases are opt-in, GA 2025-10-28), and a hand-built `SHA256SUMS` only substituted for a channel that already content-addresses. The fallback keeps the option: release assets now expose a required SHA-256 `digest` through the REST API, so no checksum file is authored by hand.

Trusted publishing from GitHub Actions (OIDC, automatic provenance) is optional and additive; it can be adopted later with zero consumer change (§6).

## 2. Constraints

| # | Constraint | Why distribution must not break it |
|---|---|---|
| D1 | One writer owns `.espec/state.sqlite` (I6, I9). | Globally installed, still one process per project. Packaging must not add a wrapper, service or watcher that opens the store. |
| D2 | The store format is versioned. | An older CLI must refuse a newer store (`STORE_TOO_NEW`, §4) rather than migrate or half-read it. Two global versions are possible via separate `--prefix` installs; using them on one project is not. |
| D3 | The CLI is global; project state is per-project. | The binary lives in npm's global prefix; all state stays under the project's `.espec/` and `espec.json`. Upgrades never touch a project. |
| D4 | `.espec/` is evidence; SQLite is truth (I10, `MVP.md` §3). | No install-time cache, config or prefs may be written into `.espec/`. Package assets are read-only files under the install prefix. |
| D5 | The app is a TUI on a real terminal (I9, `MVP.md` §9). | No headless mode, no `--json`-only entry point, no daemon: the shipped entry point must detect a non-TTY and fail with a typed error instead of hanging. |

## 3. Publish manifest

The release `package.json` differs from the working one (which already carries `bin` and the shebang, has no `main` and no `files`, and uses `^` ranges):

```json
{
  "name": "espec",
  "version": "<version>",
  "type": "module",
  "bin": { "espec": "./dist/cli.js" },
  "files": ["dist", "prompts"],
  "engines": { "node": ">=24.15.0" },
  "dependencies": {
    "@earendil-works/chord": "1.8.0",
    "@earendil-works/pi-ai": "1.8.0",
    "@earendil-works/pi-durable": "1.8.0",
    "@earendil-works/pi-schema": "1.8.0",
    "@earendil-works/pi-tui": "1.8.0",
    "proper-lockfile": "4.1.2"
  }
}
```

| Rule | Reason |
|---|---|
| Exact pins, no `^` or `~` | A release is a deliberate act; a re-install must resolve the same top-level versions. Transitive ranges still drift (§7). |
| `bin` is already in the working repo | The CLI was enabled locally ahead of distribution (shebang in `dist/cli.js`, `pnpm add -g .`); the release keeps that field and adds the rest of the manifest. |
| The five `@earendil-works` packages move on one version line | All five are public on npm at 1.8.0 and all five are already in this repo's `package.json` at `^1.8.0`; the release pins them exactly. `proper-lockfile` is a runtime dependency too (`runtime/lock.ts` imports it), at `^4.1.2` in the repo and pinned here — a manifest that dropped it would install but not run. |
| `main` is dropped | `bin` is the only entry point; a stale `main` invites `require("espec")`. |
| `private` is **not** set | npm refuses to publish a `private: true` package. The old accidental-publish guard is now pointless — publishing *is* the channel. It is dropped, not replaced: account 2FA plus the ritual in §6 is the guard, and a bad publish is fixed by the next version. |
| `files` is an allowlist | `dist/**`, `prompts/**`, `package.json`, plus npm's mandatory inclusions — `README.md` and `LICENSE` when present. Nothing else ships. |
| Must not ship | `src/`, `tests/`, `fixtures/`, `.espec/`, `docs/`, `tsconfig*.json`, lockfiles. `.espec/` is not merely excluded, it does not exist in a checkout. |
| `prompts/` must ship | `red.md`, `green.md`, `plan.md` are runtime assets referenced by `MVP.md` §4, not documentation. There is no `red-verify.md`: the RED verify child was removed from the MVP and is post-mvp alongside `checks.green`. |
| `bundleDependencies` only if a bundled asset is ever attached | Set at pack time in a materialized tree, immediately before `npm pack`, then reverted. Never committed — a committed field would silently change what a local `npm pack` produces. Not part of v1 (§5d). |
| `bin` target needs `#!/usr/bin/env node` | npm creates the shim from the shebang; without it the shim execs the file and fails. The package is `"type": "module"`, so `dist/cli.js` must be valid ESM on Node's loader — no `require`, no CJS-only dependency. |
| `engines` is advisory | npm's default `engine-strict=false` makes it a warning only. The runtime guard in §4 is the enforcement. |

## 4. Version enforcement

| Surface | Behaviour |
|---|---|
| Node floor | On start, before opening config or store: if `process.versions.node` is below `24.15.0`, print `ESPEC_NODE_TOO_OLD`, the detected version and the required floor, exit non-zero. The floor is 24.15.0 because `node:sqlite` is Release Candidate 1.2 — not experimental — from there and emits no `ExperimentalWarning`; `pi-durable`'s own floor is 22.19.0, which would run but warn. |
| Store version | On `Harness.open`, compare the store's recorded `schemaVersion` with the CLI's supported value. Newer store → `STORE_TOO_NEW`, naming both versions and the CLI version that opened it; refuse, write nothing, exit non-zero. |
| `espec --version` | Prints espec version, Node version and the store `schemaVersion`; prints `store: not initialised` when run outside a project or before `espec init`. Works without a project. |
| `ESPEC_RUNNING` | Includes the owning process's version from `.espec/app.lock` `{ pid, startedAt, version }` (MVP.md §9). A refusal must say which version holds the lock. |

None of these change with the channel: `engines` warns, the CLI enforces, the store refuses rather than migrates. `ESPEC_NODE_TOO_OLD` and `STORE_TOO_NEW` are install-time guards and are not in `MVP.md` §5's nine-code list — worth folding into that list the next time `MVP.md` is touched.

## 5. Install paths

**a. Primary — the registry.**

```sh
npm i -g espec
espec --version
```

Upgrade is `npm i -g espec@latest`, or `espec@<version>` to pin. Uninstall is `npm uninstall -g espec`. Upgrades never touch a project's `.espec/` or `espec.json`; a store written by a newer CLI is refused with `STORE_TOO_NEW`, not migrated (§4).

No flags. npm 12's remote-URL block applies only to user-supplied tarball URLs, not to registry tarballs, and dependency lifecycle scripts stay blocked by default (see the note below).

**b. Fallback — the Release tarball.** The same `npm pack` output, attached to a `v<version>` GitHub Release when someone needs a URL:

```sh
npm i -g --allow-remote=all \
  "https://github.com/Leesale99/espec/releases/download/v<version>/espec-<version>.tgz"
espec --version
```

`--allow-remote=all` is required because npm 12 blocks remote tarball URLs by default. `releases/latest/download/espec-<version>.tgz` serves a manually uploaded latest asset. Verify against the asset's SHA-256 `digest` from the REST API; that is meaningful only if immutable releases are enabled, since asset URLs are mutable by default.

**c. Dev convenience only, never the release channel.**

```sh
npx github:Leesale99/espec
pnpm dlx --package github:Leesale99/espec espec
```

Git installs run `prepare`, not `prepublishOnly`, so the repo must build on install. npm 12 defaults `allow-git=none` (so `--allow-git=all` is needed) and blocks the git spec's own `prepare` script by default. pnpm does not block direct git installs but requires build approval (`pnpm approve-builds -g`, `allowBuilds`). These paths track `main` and are for contributors, not operators.

npm 12 blocks dependency lifecycle scripts. The tree has one (`protobufjs@7.6.6`, `postinstall`), warning-only, so the blocked default is correct; the override is `--allow-scripts=protobufjs@7.6.6`.

**d. Airgapped / bundled — not built for v1.** When someone needs it, attach a bundled tarball (`bundleDependencies` set at pack time, §3) to a Release and install it locally: `npm i -g --allow-remote=all ./espec-<version>-bundled.tgz`. No registry access at install time. Platform-neutral in practice — no `.node` addons, no `os`/`cpu` constraints in this tree — so one asset would serve both targets.

## 6. Release process

v1 is a manual publish. No CI, no tag-triggered job, no artifact pipeline.

| # | Step | Check |
|---|---|---|
| 1 | Bump `version` in `package.json` | The version is the release; there is no other release identifier. |
| 2 | `pnpm build && pnpm test` | Green locally on the machine that publishes. |
| 3 | `npm pack --dry-run` | Listing is `dist/`, `prompts/`, `package.json`, and `README.md`/`LICENSE` if present — nothing else. Read it; this is the only artifact review. |
| 4 | `npm publish` | Interactive account 2FA. A granular token with 2FA bypass is the non-interactive alternative and is not needed for v1. |
| 5 | `npm i -g espec@<version> && espec --version` in a clean prefix | Proves the published tarball installs and the guards run. |

A `v<version>` tag on the same commit is worth pushing for provenance and for the fallback URL, but nothing depends on it.

**When CI arrives** — additive, deferred, no consumer change:

- Tag-triggered workflow, trusted publishing via GitHub Actions OIDC: no token in the repo, npm ≥ 11.5.1 and Node ≥ 22.14.0 on the runner, provenance auto-generated for a public package from a public repo. npm deprecates bypass-2FA granular tokens around January 2027, so this is the direction of travel — still not required for v1.
- Pin check (`check-pins.mjs`): fail the release if any packed `dependencies` specifier is a range.
- Cold-cache smoke on both targets, lean and bundled, before anything is published or uploaded: throwaway `--prefix` install, `espec --version`, `espec init` in `fixtures/demo-repo`, `status --json` valid JSON, second instance `ESPEC_RUNNING`.
- Matrix build (`macos-latest`, `ubuntu-latest`, Node 24.x) and the bundled-asset job, which must pack a materialized tree (`pnpm deploy` or `npm install --omit=dev`) rather than the symlinked workspace.
- Release attachment: upload the same tarball and let the API's `digest` stand in for `SHA256SUMS`. Enable immutable releases on the repo then if the immutability is wanted.

## 7. Supply chain and reproducibility

| Fact | Consequence |
|---|---|
| Measured on the 1.7.0 tree in this repo: 92 packages, 132 MB unpacked; 190 non-exact ranges inside transitive `dependencies` (`gaxios ^7`, `node-fetch ^3`, `ws` optional peers). Not re-measured on 1.8.0, which adds `@earendil-works/pi-images`; the named examples still resolve as stated. | Exact top-level pins do not pin the tree. Two lean installs of the same version can still differ in transitive versions. |
| The direct deps pin their own deps exactly, including `@anthropic-ai/sdk 0.129.0`, `openai 7.59.0`, AWS SDK `3.1127.0`. | Drift surface is HTTP and utility chains, not the LLM client. |
| Licences are Apache-2.0 and MIT; no copyleft. | Lean redistributes no third-party code. Bundling redistributes the tree, so a bundled asset must carry `LICENSE`/`NOTICE` for it. |

`espec doctor` reports the resolved versions of the five `@earendil-works` packages plus Node and git; bug reports should include its output. `npm audit` covers a registry install but not a bundled tree; a transitive security fix needs a re-install (patched range) or a new release.

Host prerequisites, not packaged: `git` (materialisation, capture, promotion — `MVP.md` §7) and the user's own argv check commands (`MVP.md` §4). Commands are spawned as argv arrays with no shell.

## 8. Rejected options

| Option | Why not |
|---|---|
| Release tarball as the primary channel | More moving parts for the operator: a URL, install flags, an unauthenticated manual download, and a checksum dance against an asset that is mutable unless immutability is enabled. Kept as the fallback (§5b). |
| Homebrew tap | A second release pipeline for one install command. The usual "macOS only" objection is false — Homebrew runs on Linux and WSL2, and the node-CLI formula is a known pattern (npm tarball, SHA-256, `depends_on "node"`, `std_npm_args`). The cost is the pipeline, not the platform. Revisit on request (§9). |
| Node SEA | Node 24 is still CJS-only; ESM entry points landed in Node 25.7 (`"mainFormat": "module"`) and SEA is still Stability 1.1. The lazy dynamic imports in `pi-ai` are the same problem as bundling. |
| `bun build --compile` | `node:sqlite` is now fully implemented and `child_process` largely compatible, so the functional objection is gone — it is still a runtime migration, dynamic imports with opaque paths are untraceable, and binaries are tens of MB. Revisit later (§9). |
| Deno compile | Plausible: it embeds npm trees without bundling, but permissions are fixed at compile time and it is a different runtime. A spike, not an MVP. |
| GitHub Packages registry | Auth at install time, pointless for a public package, and scope conflicts. |
| JSR | Served through jsr's npm-compat layer rather than `registry.npmjs.org`, with no documented global-CLI `bin` workflow. No benefit for this app. |
| Single-file esbuild/tsup bundle | `pi-ai` loads providers through computed dynamic imports (`import(new URL(runtimeSpecifier, import.meta.url).href)`, `import(__rewriteRelativeImportExtension(...))`), so flattening drops lazy provider chunks. Irrelevant to the registry path, which does not bundle. |
| Windows artifact or PowerShell installer | No Windows target; the app shells out to `git` and runs a TUI whose Windows behaviour is unverified. |

## 9. Deferred / open

| Item | Returns when |
|---|---|
| Homebrew tap | An operator asks for one and the fallback tarball is already published. |
| Standalone binaries (SEA, Bun, Deno) | A target cannot run Node 24, or Windows becomes one. Each is a runtime migration, not a packaging change. |
| Trusted-publisher CI workflow | The release ritual starts costing more than it saves, or bypass-2FA token deprecation (≈ Jan 2027) makes manual 2FA publishing annoying. Additive when it lands: OIDC, provenance, no token. |
| Immutable releases | A Release asset becomes a documented reference others rely on. Enable on the repo; nothing in the publish path changes. |
| Bundled Release asset | Someone needs an airgapped install. `bundleDependencies` at pack time, one platform-neutral asset, size measured then. |
| Self-update (`espec upgrade`) | Operators ask for it; it needs its own failure tests before it touches an install prefix. |
| Telemetry | Never by default; only with an explicit opt-in and a documented payload. |
| Windows | A user needs it and the TUI and `git` shell-outs are tested there. |

Assumptions to verify during implementation, not to assume here:

1. That the manifest publishes and the published tarball installs. Only the first real `npm publish` proves `bin`, `files`, the shebang and `engines`; `npm pack --dry-run` proves the listing, not the install.
2. The gzipped size of a bundled asset, if one is ever attached. Measure it then and record the number here; do not estimate.

## 10. Implementation checklist

Milestone column: these land in the plan's Phase 5, which deliberately has no milestone ID — they block the first external install, not the proof loop.

| Work | Lands with | Acceptance |
|---|---|---|
| `name`, `type`, `bin`, `files`, `engines`, exact pins, `main` dropped, no `private` | Phase 5 (no milestone) | `npm pack --dry-run` lists only `dist`, `prompts` and npm's mandatory files. |
| `ESPEC_NODE_TOO_OLD` guard and `espec --version` lines | Phase 5 | A simulated old Node exits non-zero with the typed code; `--version` works inside and outside a project. |
| `schemaVersion` check and `STORE_TOO_NEW` | Phase 5 | A newer store is refused with no writes. |
| `espec doctor` (resolved versions of the five `@earendil-works` packages, Node, git) | Phase 5 | Output pasted into a bug report identifies the tree. |
| `ESPEC_RUNNING` lock-owner metadata and the non-TTY guard | Phase 5 | The refusal names `{ pid, startedAt, version }`; a non-TTY start fails typed instead of hanging. |
| `prompts/` shipped as runtime assets (`MVP.md` §4 set) | Phase 5 | The packed tarball contains all three prompt files; `espec` runs from an installed prefix. |
| README install section: `npm i -g espec`, one line, plus the git-dev-path notes | same change | A newcomer installs from the README without asking. |
| Release plumbing: first `npm publish`, and optionally the same tarball attached to a GitHub Release | Phase 5 | `npm i -g espec@<version>` works in a clean prefix; the fallback URL works if attached. |

Release plumbing must exist before anyone outside the machine installs the CLI, and it is not allowed to grow into a feature — CI (§6) rides on it later.
