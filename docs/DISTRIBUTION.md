# Distribution — how `espec` reaches a machine

> **Status:** decided. A record of the shipping decision, not a description of implemented behaviour. Nothing here is built; the install commands fail until the first Release exists. Terminology, error codes and milestone IDs follow [`MVP.md`](MVP.md) (§5, §17, §18, §20, §21).
>
> **Context:** the repo is public at `github.com/Leesale99/espec` (`git@github.com:Leesale99/espec.git`), so the owner is spelled out in the URLs below; `<version>` remains a placeholder. Package counts and sizes in §4 and §8 were measured on the 1.7.0 dependency tree this decision was taken against, not re-measured since the move to 1.8.0.

## 1. Decision

Ship the CLI from a public GitHub repo as an npm-shaped tarball built in CI and attached to a GitHub Release, installed with `npm i -g <release asset URL>`. Two assets per release, same commit: a **lean** tarball (primary) and an opt-in **bundled** tarball for airgapped installs and for bisecting dependency drift. Targets are macOS and Linux on Node ≥ 24.15.0. Nothing is published to an npm registry, and the repo is public, so there is no registry auth at install time.

Reason before rule: a registry adds an account, a token and a scope for no benefit on a public repo, while a tagged Release gives an immutable URL, a checksum, and a place to attach a second artifact. `npm i -g <file>.tgz` is the same install primitive either way.

## 2. Constraints

| # | Constraint | Why distribution must not break it |
|---|---|---|
| D1 | One writer owns `.espec/state.sqlite` (I6, I9). | Globally installed, still one process per project. Packaging must not add a wrapper, service or watcher that opens the store. |
| D2 | The store format is versioned. | An older CLI must refuse a newer store (`STORE_TOO_NEW`, §5) rather than migrate or half-read it. Installing two versions side by side is allowed; using them on one project is not. |
| D3 | The CLI is global; project state is per-project. | Binaries live in npm's global prefix; all state stays under the project's `.espec/` and `espec.json`. Upgrades never touch a project. |
| D4 | `.espec/` is evidence; SQLite is truth (I10, §11). | No install-time cache, config or prefs may be written into `.espec/`. Package assets are read-only files under the install prefix. |
| D5 | The app is a TUI on a real terminal (I9, §4). | No headless mode, no `--json`-only entry point, no daemon: the shipped entry point must detect a non-TTY and fail with a typed error instead of hanging. |

## 3. Artifact layout

| Asset | Contents | Dependencies |
|---|---|---|
| `espec-<version>.tgz` (lean, primary) | `package/dist/**`, `package/prompts/**`, `package/package.json`, `LICENSE`, `README.md` | Resolved from `registry.npmjs.org` at install time. |
| `espec-<version>-bundled.tgz` (opt-in) | The same, plus `package/node_modules/**` for the whole tree | None at install time. |

- `dist/` is built in CI on the tagged commit and never committed. The repo ships TypeScript sources; the tarball ships compiled output. `dist/cli.js` is the `bin` target.
- `prompts/` must ship: `red.md`, `green.md`, `main.md`, `plan.md` are runtime assets, not documentation (MVP §17).
- Must not ship: `src/`, `tests/`, `fixtures/`, `.espec/`, `docs/`, `tsconfig*.json`, lockfiles. `.espec/` is not merely excluded, it does not exist in a checkout.
- The bundled asset is platform-neutral: measured on the tree in this repo, zero packages with a `.node` addon and zero declaring `os` or `cpu` constraints, so a tree packed on macOS arm64 is valid on Linux. The single bundled asset is deliberate, not an oversight.

## 4. Release manifest

The release `package.json` differs from the working one (which has `main`, no `bin`, no `files`, and `^` ranges):

```json
{
  "name": "espec",
  "version": "<version>",
  "type": "module",
  "bin": { "espec": "./dist/cli.js" },
  "files": ["dist", "prompts"],
  "engines": { "node": ">=24.15.0" },
  "private": true,
  "dependencies": {
    "@earendil-works/chord": "1.8.0",
    "@earendil-works/pi-ai": "1.8.0",
    "@earendil-works/pi-durable": "1.8.0",
    "@earendil-works/pi-tui": "1.8.0"
  }
}
```

| Rule | Reason |
|---|---|
| Exact pins, no `^` or `~` | A release is a deliberate act; a re-install of the same tarball must resolve the same versions. |
| The four `@earendil-works` packages move on one version line | `pi-tui` is installable from the registry but is not yet in this repo's `package.json`; MVP §21 row 1 requires adding it at the same line. The values above are the current registry latest for all four, and are the 1.8.0 line this repo is installed on. |
| `main` is dropped | `bin` is the only entry point; a stale `main` invites `require("espec")`. |
| `private: true`, no `npm publish` step | Guard against an accidental publish; the Release asset is the channel. This does not preclude publishing later (§10). |
| `bundleDependencies` only in the bundled job | Set at pack time in the materialized tree (a pack-time `npm pkg set`, or a generated list of the resolved package names), immediately before `npm pack`. It is never a permanent field: a committed `bundleDependencies` would silently change what a local `npm pack` produces. |
| `bin` target needs `#!/usr/bin/env node` | npm creates the shim from the shebang; without it the shim execs the file and fails. The repo is `"type": "module"`, so `dist/cli.js` must be valid ESM on Node's loader — no `require`, no CJS-only dependency. |

## 5. Version enforcement

`engines` produces a warning at install time and is not enforcement (npm's default `engine-strict=false`). Enforcement is in the CLI:

| Surface | Behaviour |
|---|---|
| Node floor | On start, before opening config or store: if `process.versions.node` is below `24.15.0`, print `ESPEC_NODE_TOO_OLD`, the detected version and the required floor, exit non-zero. The floor is 24.15.0 because `node:sqlite` is warning-free from there; `pi-durable`'s own hard floor is 22.19.0, which would run but emit an `ExperimentalWarning`. |
| Store version | On `Harness.open`, compare the store's recorded `schemaVersion` with the CLI's supported value. Newer store → `STORE_TOO_NEW`, naming both versions and the CLI version that opened it; refuse, write nothing, exit non-zero. |
| `espec --version` | Prints espec version, Node version and the store `schemaVersion`; prints `store: not initialised` when run outside a project or before `espec init`. Works without a project. |
| `ESPEC_RUNNING` | Includes the owning process's version from `.espec/app.lock` `{ pid, startedAt, version }` (MVP §4.3). A refusal must say which version holds the lock. |

## 6. Install paths

**a. One-liner (recommended).** Resolves the latest Release, verifies the checksum, installs globally, then verifies:

```sh
curl -fsSL https://raw.githubusercontent.com/Leesale99/espec/main/install.sh | sh
```

The URL is the repo file on the default branch, not a Release asset: `releases/latest/download/<asset>` resolves only to assets attached to the latest Release, so it cannot serve `install.sh`.

`install.sh` is implementation, not this record. Its sketch: query the GitHub API for the latest release, resolve the `espec-<version>.tgz` asset URL and its `shasum -a 256`, download both, compare, `npm i -g` the local file (so npm 12's remote-URL policy does not apply), then run `espec --version` and exit non-zero if it fails.

The script is version-pinned internally: it resolves the newest `v*` Release through the GitHub API, and `releases/latest/download/espec-<version>.tgz` is the direct manual URL for a known version. `install.sh` itself is not attached to Releases and is therefore not covered by `SHA256SUMS`; pinning to `main` means the script can change between installs, which is why it only orchestrates a checksummed tarball download rather than embedding any build logic.

**b. Manual install.**

```sh
npm i -g --allow-remote=all \
  "https://github.com/Leesale99/espec/releases/download/v<version>/espec-<version>.tgz"
espec --version
```

npm 12 blocks remote tarball URLs and git installs by default, so `--allow-remote=all` is required. npm 12 also blocks dependency lifecycle scripts; the tree has exactly one (`protobufjs@7.6.6`, `postinstall`), which is optional at runtime, so the default blocked state is fine — add `--allow-scripts` only if a build of that dependency is wanted. Document this next to the install line in the README; it is friction, not a blocker.

**c. Dev convenience only, never the release channel.**

```sh
npx github:Leesale99/espec
pnpm dlx --package github:Leesale99/espec espec
```

Git installs run `prepare`, not `prepublishOnly`, so the repo must build on install. npm 12 blocks git installs (`--allow-git=all`); pnpm 10.26+/11+ blocks the git dependency's build unless approved (`pnpm approve-builds -g`, `allowBuilds`). These paths track `main` and are for contributors, not operators.

**d. Airgapped / hermetic.** Copy `espec-<version>-bundled.tgz` to the target and `npm i -g --allow-remote=all ./espec-<version>-bundled.tgz`. No registry access is required; the checksum from the Release covers the file.

**Uninstall / upgrade.** Uninstall is `npm uninstall -g espec`. Upgrade is the install command again with a newer version; npm replaces the global package. Upgrades never touch any project's `.espec/` or `espec.json`; a store written by a newer CLI is refused with `STORE_TOO_NEW`, not migrated (§5).

## 7. CI: release job

Sketch, one workflow, triggered by a `v*` tag. Implementation detail belongs in the workflow file.

```yaml
on: { push: { tags: ["v*"] } }
jobs:
  release:
    strategy: { matrix: { os: [macos-latest, ubuntu-latest] } }
    runs-on: ${{ matrix.os }}
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: "24.x" }
      - run: node -e '/* assert process.versions.node >= 24.15.0, else ESPEC_NODE_TOO_OLD */'
      - run: corepack enable && pnpm install --frozen-lockfile
      - run: pnpm build && pnpm test
      - run: npm pack                     # lean artifact
      - run: node .github/check-pins.mjs  # fail the release if any dependency specifier is a range
      - run: sh .github/smoke.sh ./espec-*.tgz
      - run: shasum -a 256 *.tgz > SHA256SUMS
```

The pin check asserts the packed `package.json` `dependencies` are exact versions, no `^` or `~`: a range silently reintroduces registry drift and defeats §4.

The smoke test is the gate, on both OSes, and is the only thing that proves the artifact runs:

1. Install into a throwaway prefix with a cold cache: `prefix=$(mktemp -d); npm i -g --prefix "$prefix" --cache "$(mktemp -d)" --allow-remote=all ./espec-<version>.tgz`.
2. `"$prefix/bin/espec" --version` exits 0 and prints espec, Node and store lines.
3. `espec init` in `fixtures/demo-repo` exits 0 and writes `espec.json` and `.espec/` (MVP §19 item 1).
4. `espec status --json` exits 0 and prints valid JSON (MVP §19 item 15).
5. A second `espec` on the same project exits non-zero with `ESPEC_RUNNING` where the terminal allows it; non-TTY paths are asserted separately.

The bundled asset needs one extra step before packing: materialize a real tree into a clean directory (`pnpm deploy` or `npm install --omit=dev`), because the pnpm store is symlinked and packing the workspace tree silently produces a tarball whose `node_modules` is broken links. Skipping this is the most likely release bug, so the same smoke test runs against the bundled asset on both OSes before it is attached. Only then is it uploaded.

## 8. Supply chain and reproducibility

| Fact | Consequence |
|---|---|
| Measured on the 1.7.0 tree in this repo: 92 packages, 132 MB unpacked; 190 non-exact ranges inside transitive `dependencies` (`gaxios ^7`, `node-fetch ^3`, `ws` optional peers). Not re-measured on 1.8.0, which adds `@earendil-works/pi-images`; the named examples still resolve as stated. | Exact top-level pins do not pin the tree. Lean installs can drift between two installs of the same tarball. |
| The three direct deps pin their own deps exactly, including `@anthropic-ai/sdk 0.129.0`, `openai 7.59.0`, AWS SDK `3.1127.0`. | Drift surface is HTTP and utility chains, not the LLM client. |
| Licences are Apache-2.0 and MIT; no copyleft. | Lean redistributes no third-party code. Bundling redistributes the tree, so the bundled tarball must carry `LICENSE`/`NOTICE` for it. |

Lean is the default because transitive drift is observable and cheap to fix; bundled is the escape hatch that proves or dismisses drift. `espec doctor` (M0.1) reports the resolved versions of `pi-ai`, `pi-durable`, `chord`, `pi-tui`, plus Node and git versions; bug reports should include its output. `npm audit` covers a lean install but says nothing about the bundled tree, and a security fix in a transitive dep needs either a re-install (lean, resolves the patched range) or a new release (bundled).

Host prerequisites, not bundled: `git` ≥ 2.30 (materialisation and capture, MVP §14) and the user's own argv check commands (MVP §14/§15). Commands are spawned as argv arrays with no shell.

## 9. Rejected options

| Option | Why not |
|---|---|
| Bundled-only | Bloats every install, hides drift, and creates licence/NOTICE obligations for a default nobody asked for. Keep it opt-in. |
| Single-file esbuild/tsup bundle | `pi-ai` loads providers through dynamic `import()` and `import.meta.url`, so flattening drops lazy provider chunks; runtime assets would need a second copy mechanism. |
| Node SEA | Node 24 SEA is CJS-only, assets come from `sea.getAsset()` behind an experimental flag; `node:sqlite` works but SEA is not production-grade for this surface. |
| `bun build --compile` | Different runtime: macOS uses system libsqlite3, `child_process` and TUI behaviour are unproven, and it needs a five-platform matrix for a two-OS target. |
| GitHub Packages registry | Auth at install time, pointless for a public repo, and scope conflicts; the Release URL has no such cost. |
| Homebrew tap | macOS only, so it cannot be the primary channel; adds a second release pipeline. Revisit on request (§10). |
| `npm publish` to npmjs | Not requested. Not precluded; out of scope for now (§10). |
| Windows artifact or PowerShell installer | No Windows target; the app shells out to `git` and runs a TUI whose Windows behaviour is unverified. |

## 10. Deferred / open

| Item | Returns when |
|---|---|
| Homebrew tap | A macOS operator asks for one, and the tarball smoke test is already green. |
| Standalone binaries (SEA, Bun) | Node SEA becomes CJS+ESM-stable and asset handling is non-experimental, or Windows becomes a target. |
| `npm publish` to the public registry | Someone needs plain `npm i -g espec`; the Release asset stays as the checksummed fallback. |
| Self-update (`espec upgrade`) | Operators ask for it; it needs its own failure tests before it touches an install prefix. |
| Telemetry | Never by default; only with an explicit opt-in and a documented payload. |
| Windows | A user needs it and the TUI and `git` shell-outs are tested there. |

Assumptions to verify during implementation, not to assume here:

1. That the bundled tarball actually installs and runs. Only the cold-cache smoke test on both OSes proves it; a tarball listing `node_modules/` proves nothing.
2. The gzipped size of the bundled asset. Measure it at the first release and record the number in this section; do not estimate.

## 11. Implementation checklist

| Work | Lands with | Acceptance |
|---|---|---|
| `bin`, `files`, `engines`, `type`, exact pins, drop `main`, `private` | M0.1 (§18) | `npm pack` from CI contains only `dist` and `prompts`. |
| `ESPEC_NODE_TOO_OLD` guard and `espec --version` lines | M0.1 | A simulated old Node exits non-zero with the typed code. |
| `schemaVersion` check and `STORE_TOO_NEW` | M0.1 | A newer store is refused with no writes. |
| `espec doctor` (resolved versions of the four packages, Node, git) | M0.1 | Output pasted into a bug report identifies the tree. |
| `install.sh`, CI release job, cold-cache artifact smoke test, `SHA256SUMS` | new, non-milestone: *release plumbing* | Both OSes green on lean and bundled before the first Release. |
| `protobufjs`/npm-12 install notes (`--allow-remote=all`, `--allow-scripts`, git-install approvals) | same change as the README install section | A newcomer installs from the README without asking. |

Release plumbing has no milestone ID on purpose: it blocks the first teammate install, not the proof loop. It must exist before anyone outside the machine installs the CLI, and it is not allowed to grow into a feature.
