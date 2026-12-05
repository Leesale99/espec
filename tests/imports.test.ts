/**
 * Dependency rule 1 (MVP.md §11): `domain` imports nothing effectful. Enforced
 * by reading the source and checking every import specifier stays inside
 * `src/domain/`. Later phases extend this guard.
 */
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const DOMAIN_DIR = fileURLToPath(new URL("../src/domain/", import.meta.url));

function domainSources(): { file: string; source: string }[] {
  return readdirSync(DOMAIN_DIR)
    .filter((entry) => entry.endsWith(".ts"))
    .map((file) => ({ file, source: readFileSync(join(DOMAIN_DIR, file), "utf8") }));
}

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

test("domain imports nothing outside domain/", () => {
  const sources = domainSources();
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
