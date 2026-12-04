/**
 * Locale contract.
 *
 * `locales/en.json` is the canonical catalog: every message key exists there,
 * and code can only ask for keys it defines (`MessageKey`). Other locales are
 * sparse overlays in `locales/<code>.json`. Any key a locale omits, or gets
 * wrong (unknown key, non-string value, different placeholders), falls back
 * to English for that key alone, so adding an English string never requires
 * touching the other locales and never shows a raw key to the user.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import en from "../locales/en.json";

type Catalog = typeof en;
export type MessageKey = Exclude<keyof Catalog, `_${string}`>;
export type MessageParams = Record<string, string | number>;

export const DEFAULT_LANGUAGE = "en";
export const LOCALES_DIR = join(import.meta.dir, "..", "locales");

export interface LocaleInfo {
  code: string;
  /** The language's own name, from `_language`. */
  name: string;
  /** True only after a native speaker reviewed the file (`_verified`). */
  verified: boolean;
}

export interface Locale extends LocaleInfo {
  messages: Partial<Record<MessageKey, string>>;
}

export interface LocaleCheck {
  locale: Locale | null;
  problems: string[];
}

const ENGLISH_MESSAGES = Object.fromEntries(
  Object.entries(en).filter(([key]) => !key.startsWith("_")),
) as Record<MessageKey, string>;

export const ENGLISH: Locale = {
  code: DEFAULT_LANGUAGE,
  name: en._language,
  verified: true,
  messages: ENGLISH_MESSAGES,
};

export const MESSAGE_KEYS = Object.keys(ENGLISH_MESSAGES) as MessageKey[];

// Language tags such as `es`, `pt-BR`, `zh-Hant`. Rejecting anything else also
// keeps a configured value from naming a path outside the locales directory.
const LANGUAGE_CODE = /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/;

export function isLanguageCode(code: string): boolean {
  return LANGUAGE_CODE.test(code);
}

function isMessageKey(key: string): key is MessageKey {
  return Object.hasOwn(ENGLISH_MESSAGES, key);
}

export function placeholders(template: string): string[] {
  return [...new Set([...template.matchAll(/\{(\w+)\}/g)].map((m) => m[1]))].sort();
}

/**
 * Check a parsed locale file against the contract. Valid messages are kept;
 * each problem names the key that will fall back to English.
 */
export function checkLocale(code: string, data: unknown): LocaleCheck {
  const problems: string[] = [];
  if (!isLanguageCode(code)) return { locale: null, problems: [`invalid language code "${code}"`] };
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    return { locale: null, problems: ["locale file is not a JSON object"] };
  }
  const record = data as Record<string, unknown>;
  if (typeof record._language !== "string" || record._language.trim() === "") {
    return { locale: null, problems: ["_language must be a non-empty string"] };
  }
  if (typeof record._verified !== "boolean") problems.push("_verified must be true or false");

  const messages: Partial<Record<MessageKey, string>> = {};
  for (const [key, value] of Object.entries(record)) {
    if (key.startsWith("_")) continue;
    if (!isMessageKey(key)) {
      problems.push(`${key}: not in locales/en.json`);
      continue;
    }
    if (typeof value !== "string" || value === "") {
      problems.push(`${key}: must be a non-empty string`);
      continue;
    }
    const expected = placeholders(ENGLISH_MESSAGES[key]).join(",");
    const actual = placeholders(value).join(",");
    if (expected !== actual) {
      problems.push(`${key}: placeholders {${actual}} differ from English {${expected}}`);
      continue;
    }
    messages[key] = value;
  }

  return {
    locale: { code, name: record._language, verified: record._verified === true, messages },
    problems,
  };
}

/** Load one locale. Returns null when the code, file, or metadata is invalid. */
export function readLocale(code: string, dir: string = LOCALES_DIR): Locale | null {
  if (code === DEFAULT_LANGUAGE) return ENGLISH;
  if (!isLanguageCode(code)) return null;
  try {
    return checkLocale(code, JSON.parse(readFileSync(join(dir, `${code}.json`), "utf8"))).locale;
  } catch {
    return null;
  }
}

/** English first, then every loadable locale in `dir`, sorted by code. */
export function listLocales(dir: string = LOCALES_DIR): LocaleInfo[] {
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

export function translate(locale: Locale | null, key: MessageKey, params?: MessageParams): string {
  return interpolate(locale?.messages[key] ?? ENGLISH_MESSAGES[key], params);
}
