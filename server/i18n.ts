/**
 * Active language for Claude Code processes (MCP server, CLI, TUI).
 *
 * The language is read from the buddy config whenever it is needed, so every
 * process honors the saved choice without an explicit setup call. Hooks read
 * it from their own state directory with `localeFromConfig`.
 */
import {
  listLocales,
  localeFromConfig,
  translate,
  type Locale,
  type LocaleInfo,
  type MessageKey,
  type MessageParams,
} from "../core/i18n.ts";
import { loadConfig } from "./state.ts";

let cached: Locale | undefined;

/**
 * The locale named in the saved config. The config is read on every call, so
 * a long-running MCP server follows a change made from the CLI without a
 * restart; the parsed locale file is reused while the code stays the same.
 */
export function currentLocale(): Locale {
  const language = loadConfig().language;
  if (cached?.code !== language) cached = localeFromConfig({ language });
  return cached;
}

export function t(key: MessageKey, params?: MessageParams): string {
  return translate(currentLocale(), key, params);
}

export function activeLocale(): LocaleInfo {
  const { code, name, verified } = currentLocale();
  return { code, name, verified };
}

export function availableLanguages(): LocaleInfo[] {
  return listLocales();
}

/**
 * Match user input to an available language, ignoring case and surrounding
 * space. The CLI and the MCP tool both validate through this.
 */
export function resolveLanguage(input: string): LocaleInfo | null {
  const wanted = input.trim().toLowerCase();
  return availableLanguages().find((locale) => locale.code.toLowerCase() === wanted) ?? null;
}
