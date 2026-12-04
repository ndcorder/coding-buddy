/**
 * Active language for Claude Code processes (MCP server, hooks, CLI).
 *
 * The language is read from the buddy config the first time a message is
 * translated, so every process honors the saved choice without an explicit
 * setup call. CODING_BUDDY_LOCALES_DIR points at a draft locale directory,
 * for translators and tests.
 */
import {
  DEFAULT_LANGUAGE,
  ENGLISH,
  listLocales,
  LOCALES_DIR,
  readLocale,
  translate,
  type Locale,
  type LocaleInfo,
  type MessageKey,
  type MessageParams,
} from "../core/i18n.ts";
import { loadConfig } from "./state.ts";

let active: Locale | undefined;

function localesDir(): string {
  return process.env.CODING_BUDDY_LOCALES_DIR || LOCALES_DIR;
}

function current(): Locale {
  if (!active) active = readLocale(loadConfig().language, localesDir()) ?? ENGLISH;
  return active;
}

export function t(key: MessageKey, params?: MessageParams): string {
  return translate(current(), key, params);
}

export function activeLocale(): LocaleInfo {
  const { code, name, verified } = current();
  return { code, name, verified };
}

export function availableLanguages(): LocaleInfo[] {
  return listLocales(localesDir());
}

/**
 * Match user input to an available language, ignoring case and surrounding
 * space. The CLI and the MCP tool both validate through this.
 */
export function resolveLanguage(input: string): LocaleInfo | null {
  const wanted = input.trim().toLowerCase();
  return availableLanguages().find((locale) => locale.code.toLowerCase() === wanted) ?? null;
}

/** Switch this process to an available language. Returns false otherwise. */
export function setLanguage(code: string): boolean {
  const locale = code === DEFAULT_LANGUAGE ? ENGLISH : readLocale(code, localesDir());
  if (!locale) return false;
  active = locale;
  return true;
}
