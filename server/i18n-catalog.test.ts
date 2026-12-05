import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { checkLocale, LOCALES_DIR, MESSAGE_KEYS, type Locale } from "../core/i18n.ts";
import { ACHIEVEMENTS, localizeAchievement } from "./achievements.ts";
import { DEFAULT_REACTION_POOLS, HOOK_LINES, hookLine, REACTION_POOLS } from "./hooks/reaction-data.ts";
import { translationCatalog } from "./i18n-catalog.ts";

const REPO = join(import.meta.dir, "..");
const catalog = translationCatalog();

describe("translation catalog", () => {
  test("covers messages, MCP reactions, hook reactions, and achievements", () => {
    const keys = Object.keys(catalog);
    for (const prefix of ["menagerie.", "reactions.general.", "reactions.species.", "reactions.stat.",
      "reactions.flair.", "hooks.event.", "hooks.mood.", "hooks.file.", "hooks.name.", "hooks.streak.",
      "hooks.combo.", "hooks.seasonal.", "hooks.recovery.", "hooks.holiday.", "achievements."]) {
      expect(keys.some((key) => key.startsWith(prefix))).toBe(true);
    }
    expect(keys.filter((key) => key.startsWith("achievements.")).length).toBe(ACHIEVEMENTS.length * 2);
  });

  // English parity: a catalog entry is the very table the code reads, so the
  // English a translator sees is the English users get.
  test("English values are the code's own tables", () => {
    expect(catalog["hooks.event.dragon.error"]).toBe(REACTION_POOLS["dragon:error"]);
    expect(catalog["hooks.event.default.commit"]).toBe(DEFAULT_REACTION_POOLS.commit);
    expect(catalog["hooks.streak.default.3"]).toBe(HOOK_LINES.streak.default["3"]);
    expect(catalog["achievements.bug_squasher.name"]).toBe("Bug Squasher");
  });

  test("every message key is used by the code, so translators never translate dead strings", () => {
    const sources = ["core", "server", "cli", "adapters"].flatMap((dir) =>
      readdirSync(join(REPO, dir), { recursive: true })
        .map(String)
        .filter((name) => /\.tsx?$/.test(name) && !name.includes(".test."))
        .map((name) => readFileSync(join(REPO, dir, name), "utf8")),
    ).join("\n");
    expect(MESSAGE_KEYS.filter((key) => !sources.includes(`t("${key}"`))).toEqual([]);
  });

  // Every locale a user can select must meet the contract with no problems; a
  // problem means some strings would silently read as English.
  for (const file of readdirSync(LOCALES_DIR).filter((name) => name.endsWith(".json"))) {
    test(`locales/${file} meets the locale contract`, () => {
      const code = file.slice(0, -".json".length);
      const result = checkLocale(code, JSON.parse(readFileSync(join(LOCALES_DIR, file), "utf8")), catalog);
      expect(result.problems).toEqual([]);
    });
  }
});

describe("achievement fallback", () => {
  // The earlier i18n attempt lost main's newest achievement because locale
  // files were the only source of its text.
  test("an achievement a locale does not translate keeps its English text", () => {
    const locale: Locale = {
      code: "xx",
      name: "Test",
      verified: false,
      entries: { "achievements.first_steps.name": "Primeros pasos" },
    };
    const byId = (id: string) => ACHIEVEMENTS.find((ach) => ach.id === id)!;
    expect(localizeAchievement(byId("first_steps"), locale)).toMatchObject({
      name: "Primeros pasos",
      description: byId("first_steps").description,
    });
    expect(localizeAchievement(byId("bug_squasher"), locale)).toMatchObject({
      name: "Bug Squasher",
      description: "Resolve a remembered bug from memory",
    });
  });
});

// These lines moved from inline tables in server/hooks/react.ts into
// HOOK_LINES. One line per table and per owner kind, copied from main, pins
// both the text and the species-then-default lookup the hook relies on.
describe("hook lines moved out of react.ts keep their English text", () => {
  const cases: Array<[string, string, string, string]> = [
    ["holiday", "default", "halloween", "*spooky debugging intensifies* happy halloween!"],
    ["holiday", "default", "spooky-season", "spooky season. every bug is a ghost now."],
    ["seasonal", "robot", "pi-day", "PI: 3.14159265358979323846264338327950288..."],
    ["combo", "goose", "friday-push", "HONK! NO FRIDAY DEPLOYS! HONK! ABSOLUTELY NOT!"],
    ["combo", "default", "build-after-push", "pushed with confidence. build failed with conviction."],
    ["recovery", "capybara", "any", "*chill nod* nice recovery, friend."],
    ["recovery", "default", "recovery-from-merge-conflict", "conflict resolved! *peace gesture*"],
    ["streak", "chonk", "20", "*doesn't notice* still sleeping."],
    ["streak", "default", "10", "TEN. ERRORS. IN. A. ROW. *panics*"],
  ];
  for (const [table, owner, key, english] of cases) {
    test(`${table}.${owner}.${key}`, () => expect(hookLine(table, owner, key)).toBe(english));
  }

  test("a species without its own line has none, so the hook falls through to default", () => {
    expect(hookLine("streak", "chonk", "3")).toBeUndefined();
    expect(hookLine("seasonal", "blob", "halloween")).toBeUndefined();
  });
});
