/**
 * Locale contract.
 *
 * Every translatable string has a stable key and an English value in code:
 * UI messages in `locales/en.json`, reaction pools and achievement text in
 * their existing tables. A locale file (`locales/<code>.json`) overlays any
 * subset of those keys. A key the locale omits, or gets wrong (non-string,
 * empty, different placeholders), reads as English for that key alone. A new
 * reaction or achievement therefore works in every language the moment it
 * lands, and no raw key ever reaches the user.
 *
 * Runs unchanged under Bun and Node: no Bun-only APIs, no JSON imports.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// Read rather than imported, so no loader (Bun, Node, tsx, jiti) needs JSON
// import support; the type import keeps message keys checked at compile time.
type Messages = typeof import("../locales/en.json");
export type MessageKey = Exclude<keyof Messages, `_${string}`>;
export type MessageParams = Record<string, string | number>;
/** English value of every key a locale may translate. */
export type Catalog = Readonly<Record<string, string | readonly string[]>>;

export const DEFAULT_LANGUAGE = "en";
export const LOCALES_DIR = fileURLToPath(new URL("../locales/", import.meta.url));
const en = JSON.parse(readFileSync(join(LOCALES_DIR, "en.json"), "utf8")) as Messages;

/** CODING_BUDDY_LOCALES_DIR points at a draft locale folder, for translators and tests. */
export function localesDir(): string {
  return process.env.CODING_BUDDY_LOCALES_DIR || LOCALES_DIR;
}

export interface LocaleInfo {
  code: string;
  /** The language's own name, from `_language`. */
  name: string;
  /** True only after a native speaker reviewed the file (`_verified`). */
  verified: boolean;
}

export interface Locale extends LocaleInfo {
  /** Raw overlay entries; each is checked against English when looked up. */
  entries: Readonly<Record<string, unknown>>;
}

export const MESSAGE_CATALOG = Object.fromEntries(
  Object.entries(en).filter(([key]) => !key.startsWith("_")),
) as Readonly<Record<MessageKey, string>>;

export const MESSAGE_KEYS = Object.keys(MESSAGE_CATALOG) as MessageKey[];

export const ENGLISH: Locale = { code: DEFAULT_LANGUAGE, name: en._language, verified: true, entries: {} };

// Language tags such as `es`, `pt-BR`, `zh-Hant`. Rejecting anything else also
// keeps a configured value from naming a path outside the locales directory.
const LANGUAGE_CODE = /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/;

export function isLanguageCode(code: string): boolean {
  return LANGUAGE_CODE.test(code);
}

export function placeholders(template: string): string[] {
  return [...new Set([...template.matchAll(/\{(\w+)\}/g)].map((m) => m[1]))].sort();
}

/** Why `value` cannot replace `english`, or null when it can. */
function entryProblem(value: unknown, english: string | readonly string[]): string | null {
  if (typeof english === "string") {
    if (typeof value !== "string" || value === "") return "must be a non-empty string";
    const expected = placeholders(english).join(",");
    const actual = placeholders(value).join(",");
    return expected === actual ? null : `placeholders {${actual}} differ from English {${expected}}`;
  }
  if (!Array.isArray(value) || value.length === 0 || value.some((line) => typeof line !== "string" || line === "")) {
    return "must be a non-empty list of non-empty strings";
  }
  // A pool line may use any placeholder some English line uses, and no other.
  const allowed = new Set(english.flatMap(placeholders));
  const unknown = [...new Set((value as string[]).flatMap(placeholders))].filter((name) => !allowed.has(name));
  return unknown.length === 0 ? null : `placeholders {${unknown.join(",")}} are not used in English`;
}

export function localizeText(locale: Locale | null | undefined, key: string, english: string): string {
  const value = locale?.entries[key];
  return value !== undefined && entryProblem(value, english) === null ? (value as string) : english;
}

export function localizePool(
  locale: Locale | null | undefined,
  key: string,
  english: readonly string[],
): readonly string[] {
  const value = locale?.entries[key];
  return value !== undefined && entryProblem(value, english) === null ? (value as string[]) : english;
}

/**
 * Replace `{name}` placeholders in one pass. Values are inserted literally, so
 * a buddy named "{slot}" is never expanded again. Unknown placeholders stay.
 */
export function interpolate(template: string, params?: MessageParams): string {
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (match, name: string) =>
    Object.hasOwn(params, name) ? String(params[name]) : match,
  );
}

export function translate(locale: Locale | null | undefined, key: MessageKey, params?: MessageParams): string {
  return interpolate(localizeText(locale, key, MESSAGE_CATALOG[key]), params);
}

function metadataProblem(data: unknown): string | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return "locale file is not a JSON object";
  const record = data as Record<string, unknown>;
  if (typeof record._language !== "string" || record._language.trim() === "") {
    return "_language must be a non-empty string";
  }
  return null;
}

function toLocale(code: string, data: Record<string, unknown>): Locale {
  return { code, name: data._language as string, verified: data._verified === true, entries: data };
}

export interface LocaleCheck {
  locale: Locale | null;
  /** Entries that will read as English although the file has them. */
  problems: string[];
  /** Catalog keys the file does not translate (per-key completeness). */
  missing: string[];
}

/** Check a parsed locale file against the full catalog of translatable keys. */
export function checkLocale(code: string, data: unknown, catalog: Catalog): LocaleCheck {
  if (!isLanguageCode(code)) return { locale: null, problems: [`invalid language code "${code}"`], missing: [] };
  const metadata = metadataProblem(data);
  if (metadata) return { locale: null, problems: [metadata], missing: [] };
  const record = data as Record<string, unknown>;

  const problems: string[] = [];
  if (typeof record._verified !== "boolean") problems.push("_verified must be true or false");
  for (const [key, value] of Object.entries(record)) {
    if (key.startsWith("_")) continue;
    if (!Object.hasOwn(catalog, key)) {
      problems.push(`${key}: not a translatable key`);
      continue;
    }
    const problem = entryProblem(value, catalog[key]);
    if (problem) problems.push(`${key}: ${problem}`);
  }
  const missing = Object.keys(catalog).filter(
    (key) => !Object.hasOwn(record, key) || entryProblem(record[key], catalog[key]) !== null,
  );
  return { locale: toLocale(code, record), problems, missing };
}

/** Load one locale. Returns null when the code, file, or metadata is invalid. */
export function readLocale(code: string, dir: string = localesDir()): Locale | null {
  if (code === DEFAULT_LANGUAGE) return ENGLISH;
  if (!isLanguageCode(code)) return null;
  try {
    const data = JSON.parse(readFileSync(join(dir, `${code}.json`), "utf8"));
    return metadataProblem(data) ? null : toLocale(code, data);
  } catch {
    return null;
  }
}

/** English first, then every loadable locale in `dir`, sorted by code. */
export function listLocales(dir: string = localesDir()): LocaleInfo[] {
  const found: LocaleInfo[] = [];
  if (existsSync(dir)) {
    for (const file of readdirSync(dir).sort()) {
      if (!file.endsWith(".json")) continue;
      const code = file.slice(0, -".json".length);
      if (code === DEFAULT_LANGUAGE) continue;
      const locale = readLocale(code, dir);
      if (locale) found.push({ code: locale.code, name: locale.name, verified: locale.verified });
    }
  }
  return [{ code: ENGLISH.code, name: ENGLISH.name, verified: true }, ...found];
}

/** Locale named by a config object's `language`, or English. */
export function localeFromConfig(config: unknown, dir: string = localesDir()): Locale {
  const language = (config as { language?: unknown } | null)?.language;
  return (typeof language === "string" && readLocale(language, dir)) || ENGLISH;
}
