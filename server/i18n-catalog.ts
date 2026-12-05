/**
 * Every key a locale file may translate, with its English value: UI messages,
 * MCP pet reactions, hook reactions, and achievement text. Used by the locale
 * contract test and `bun run i18n:check`; runtime lookups do not need it.
 */
import { MESSAGE_CATALOG, type Catalog } from "../core/i18n.ts";
import { coreReactionCatalog } from "../core/reactions.ts";
import { achievementCatalog } from "./achievements.ts";
import { hookReactionCatalog } from "./hooks/reaction-data.ts";

export function translationCatalog(): Catalog {
  const catalog: Record<string, string | readonly string[]> = {};
  for (const part of [MESSAGE_CATALOG, coreReactionCatalog(), hookReactionCatalog(), achievementCatalog()]) {
    for (const [key, english] of Object.entries(part)) {
      if (Object.hasOwn(catalog, key)) throw new Error(`Duplicate translation key: ${key}`);
      catalog[key] = english;
    }
  }
  return catalog;
}
