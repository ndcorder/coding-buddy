#!/usr/bin/env bun
/**
 * Per-key completeness report for locale files.
 *
 *   bun run i18n:check                 Every locale: coverage and problems
 *   bun run i18n:check es              One locale
 *   bun run i18n:check es --missing    JSON of untranslated keys with their English text
 *
 * Exits 1 when a locale has entries that will read as English because they
 * break the contract (unknown key, wrong type, different placeholders).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { checkLocale, DEFAULT_LANGUAGE, listLocales, localesDir } from "../core/i18n.ts";
import { translationCatalog } from "../server/i18n-catalog.ts";

const args = process.argv.slice(2);
const showMissing = args.includes("--missing");
const requested = args.filter((arg) => !arg.startsWith("--"));
const catalog = translationCatalog();
const total = Object.keys(catalog).length;
const codes = requested.length > 0
  ? requested
  : listLocales().map((locale) => locale.code).filter((code) => code !== DEFAULT_LANGUAGE);

if (codes.length === 0) console.log(`No locales besides English. ${total} translatable keys.`);

let failed = false;
for (const code of codes) {
  let data: unknown;
  try {
    data = JSON.parse(readFileSync(join(localesDir(), `${code}.json`), "utf8"));
  } catch (error) {
    console.error(`${code}: cannot read locales/${code}.json (${(error as Error).message})`);
    failed = true;
    continue;
  }
  const result = checkLocale(code, data, catalog);
  if (showMissing) {
    console.log(JSON.stringify(Object.fromEntries(result.missing.map((key) => [key, catalog[key]])), null, 2));
  } else {
    const status = result.locale?.verified ? "reviewed" : "unreviewed";
    console.log(`${code} (${result.locale?.name ?? "invalid"}, ${status}): ${total - result.missing.length}/${total} keys translated`);
  }
  for (const problem of result.problems) console.error(`  ${code}: ${problem}`);
  if (result.problems.length > 0) failed = true;
}
process.exit(failed ? 1 : 0);
