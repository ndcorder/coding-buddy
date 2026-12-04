import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  checkLocale,
  ENGLISH,
  interpolate,
  listLocales,
  LOCALES_DIR,
  MESSAGE_KEYS,
  readLocale,
  translate,
} from "./i18n.ts";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function localeDir(files: Record<string, unknown>): string {
  const dir = mkdtempSync(join(tmpdir(), "buddy-locales-"));
  roots.push(dir);
  for (const [name, data] of Object.entries(files)) {
    writeFileSync(join(dir, name), typeof data === "string" ? data : JSON.stringify(data));
  }
  return dir;
}

describe("shipped locales", () => {
  // Every locale a user can select must meet the contract with no problems;
  // a problem here means some strings would silently fall back to English.
  for (const file of readdirSync(LOCALES_DIR).filter((name) => name.endsWith(".json"))) {
    test(`${file} meets the locale contract`, () => {
      const code = file.slice(0, -".json".length);
      const result = checkLocale(code, JSON.parse(readFileSync(join(LOCALES_DIR, file), "utf8")));
      expect(result.problems).toEqual([]);
      expect(result.locale).not.toBeNull();
    });
  }

  test("English is the reviewed source and lists itself first", () => {
    expect(ENGLISH.verified).toBe(true);
    expect(listLocales()[0]).toEqual({ code: "en", name: "English", verified: true });
  });

  test("every English key is used by the code, so translators never translate dead strings", () => {
    const sources = ["core", "server", "cli", "adapters"].flatMap((dir) =>
      readdirSync(join(LOCALES_DIR, "..", dir), { recursive: true })
        .map(String)
        .filter((name) => /\.tsx?$/.test(name) && !name.includes(".test."))
        .map((name) => readFileSync(join(LOCALES_DIR, "..", dir, name), "utf8")),
    ).join("\n");
    const unused = MESSAGE_KEYS.filter((key) => !sources.includes(`t("${key}"`));
    expect(unused).toEqual([]);
  });
});

// Each migrated message, rendered in English, must equal the literal that was
// hard-coded before the migration. Keys whose output the command tests cannot
// reach (a failed pick, unlock notices) are only covered here.
describe("English parity with the pre-migration literals", () => {
  const cases: Array<[Parameters<typeof translate>[1], Record<string, string | number>, string]> = [
    ["achievement.unlocked", { icon: "🏆", name: "First Steps" }, "🏆 Achievement Unlocked: First Steps!"],
    ["menagerie.arrives", { name: "Rex" }, "*Rex arrives*"],
    ["menagerie.hatches", { name: "Rex" }, "*Rex hatches*"],
    ["menagerie.empty_summon", {}, "Your menagerie is empty. Use buddy_summon with a slot name to add one."],
    ["menagerie.empty_list", {}, "Your menagerie is empty. Use buddy_summon <slot> to add one."],
    ["menagerie.no_slot_summon", { slot: "rex" }, 'No buddy found in slot "rex". Use /buddy list to see saved buddies.'],
    ["menagerie.no_slot_dismiss", { slot: "rex" }, 'No buddy found in slot "rex". Use buddy_list to see saved buddies.'],
    ["menagerie.saved", { name: "Rex", slot: "rex" }, 'Rex saved to slot "rex".'],
    ["menagerie.list_active", {}, " ← active"],
    ["menagerie.cannot_dismiss_active", { slot: "rex" }, 'Cannot dismiss the active buddy. Use buddy_summon to switch first, then buddy_dismiss "rex".'],
    ["menagerie.dismissed", { name: "Rex", slot: "rex" }, "Rex [rex] dismissed."],
    ["menagerie.pick_no_match", { attempts: "5,000,000" }, "No match found after 5,000,000 attempts. Try broader criteria (e.g. drop the rarity filter, or pick a different species)."],
    ["menagerie.slot_exists", { slot: "rex" }, 'A buddy in slot "rex" already exists. Pick a different name.'],
  ];
  for (const [key, params, expected] of cases) {
    test(key, () => expect(translate(ENGLISH, key, params)).toBe(expected));
  }
});

describe("fallback to English", () => {
  test("a key missing from a locale falls back to English, never to the raw key", () => {
    const dir = localeDir({
      "xx.json": { _language: "Test", _verified: false, "menagerie.saved": "{name} -> {slot}" },
    });
    const locale = readLocale("xx", dir);
    expect(translate(locale, "menagerie.saved", { name: "Rex", slot: "rex" })).toBe("Rex -> rex");
    expect(translate(locale, "menagerie.empty_list")).toBe(
      "Your menagerie is empty. Use buddy_summon <slot> to add one.",
    );
  });

  test("broken entries fall back per key and are reported", () => {
    const result = checkLocale("xx", {
      _language: "Test",
      _verified: false,
      "menagerie.saved": "{name} saved",
      "menagerie.dismissed": 42,
      "menagerie.no_slot": "renamed key",
      "menagerie.slot_exists": "Slot {slot} is taken.",
    });
    expect(result.problems).toEqual([
      "menagerie.saved: placeholders {name} differ from English {name,slot}",
      "menagerie.dismissed: must be a non-empty string",
      "menagerie.no_slot: not in locales/en.json",
    ]);
    // The valid entry still applies; the dropped ones read as English.
    expect(translate(result.locale, "menagerie.slot_exists", { slot: "a" })).toBe("Slot a is taken.");
    expect(translate(result.locale, "menagerie.saved", { name: "Rex", slot: "rex" })).toBe(
      'Rex saved to slot "rex".',
    );
  });

  test("a missing, malformed, or metadata-less locale is not loadable", () => {
    const dir = localeDir({
      "bad.json": "{ not json",
      "nometa.json": { "menagerie.saved": "x {name} {slot}" },
    });
    expect(readLocale("bad", dir)).toBeNull();
    expect(readLocale("nometa", dir)).toBeNull();
    expect(readLocale("zz", dir)).toBeNull();
    expect(translate(null, "menagerie.list_active")).toBe(" ← active");
  });

  test("codes that are not language tags are rejected before touching the disk", () => {
    const dir = localeDir({ "xx.json": { _language: "Test", _verified: false } });
    expect(readLocale("../xx", dir)).toBeNull();
    expect(readLocale("xx/../xx", dir)).toBeNull();
    expect(readLocale("XX", dir)).toBeNull();
  });

  test("listLocales offers English plus only loadable locales", () => {
    const dir = localeDir({
      "es.json": { _language: "Español", _verified: false },
      "pt-BR.json": { _language: "Português", _verified: true },
      "bad.json": "{",
      "notes.txt": "ignored",
    });
    expect(listLocales(dir)).toEqual([
      { code: "en", name: "English", verified: true },
      { code: "es", name: "Español", verified: false },
      { code: "pt-BR", name: "Português", verified: true },
    ]);
  });
});

describe("interpolation", () => {
  test("values are inserted literally, so user text with braces is not expanded", () => {
    expect(interpolate("{name} saved to slot \"{slot}\".", { name: "{slot}", slot: "a" }))
      .toBe('{slot} saved to slot "a".');
  });

  test("unknown placeholders stay visible instead of becoming empty", () => {
    expect(interpolate("{name} [{slot}]", { name: "Rex" })).toBe("Rex [{slot}]");
  });
});
