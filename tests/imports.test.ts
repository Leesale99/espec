/**
 * Dependency rule 1 (MVP.md §11): `domain` imports nothing effectful. Enforced
 * by reading the source and checking every import specifier stays inside
 * `src/domain/`.
 *
 * Phase 1 adds the storage-opener guard: `runtime/store.ts` is the only module
 * under `src/` that imports pi-durable's storage adapter or calls `Harness.open`.
 */
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const SRC_DIR = fileURLToPath(new URL("../src/", import.meta.url));
const DOMAIN_DIR = join(SRC_DIR, "domain");
const STORE_FILE = join("runtime", "store.ts");

function importSpecifiers(source: string): string[] {
  const patterns = [/\bfrom\s*["']([^"']+)["']/g, /\bimport\s*\(\s*["']([^"']+)["']/g, /^\s*import\s*["']([^"']+)["']/gm];
  const found = new Set<string>();
  for (const pattern of patterns) {
    for (const match of source.matchAll(pattern)) {
      const specifier = match[1];
      if (specifier !== undefined) found.add(specifier);
    }
  }
  return [...found];
}

function sourcesUnder(dir: string): { file: string; source: string }[] {
  const found: { file: string; source: string }[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      found.push(...sourcesUnder(full));
    } else if (entry.name.endsWith(".ts")) {
      found.push({ file: relative(SRC_DIR, full), source: readFileSync(full, "utf8") });
    }
  }
  return found;
}

test("domain imports nothing outside domain/", () => {
  const sources = sourcesUnder(DOMAIN_DIR);
  assert.ok(sources.length > 0, "expected domain sources");

  for (const { file, source } of sources) {
    for (const specifier of importSpecifiers(source)) {
      assert.ok(specifier.startsWith("."), `${file} must not import "${specifier}"`);
      const target = resolve(DOMAIN_DIR, specifier);
      const inside = relative(DOMAIN_DIR, target);
      assert.ok(
        inside.length > 0 && !inside.startsWith("..") && !isAbsolute(inside),
        `${file} must not import outside domain/: "${specifier}"`,
      );
    }
    assert.ok(!/\brequire\s*\(/.test(source), `${file} must not use require()`);
  }
});

test("runtime/store.ts is the only module that opens the harness storage", () => {
  const sources = sourcesUnder(SRC_DIR);
  assert.ok(sources.length > 0, "expected sources");

  for (const { file, source } of sources) {
    const specifiers = importSpecifiers(source);
    for (const specifier of specifiers) {
      if (specifier.startsWith("@earendil-works/pi-durable/storage")) {
        assert.equal(file, STORE_FILE, `${file} must not import "${specifier}"; use runtime/store.ts`);
      }
    }
    if (/\bHarness\s*\.\s*open\s*\(/.test(source)) {
      assert.equal(file, STORE_FILE, `${file} must not call Harness.open(); use runtime/store.ts`);
    }
  }
});

test("app and cli reach pi-durable through store.ts, not directly", () => {
  for (const file of [join("app", "app.ts"), join("app", "views", "dashboard.ts"), "cli.ts"]) {
    const source = readFileSync(join(SRC_DIR, file), "utf8");
    for (const specifier of importSpecifiers(source)) {
      assert.ok(
        !specifier.startsWith("@earendil-works/pi-durable"),
        `${file} must not import "${specifier}"; use runtime/store.ts`,
      );
    }
  }
});
