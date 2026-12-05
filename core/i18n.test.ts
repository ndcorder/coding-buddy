import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  checkLocale,
  ENGLISH,
  interpolate,
  listLocales,
  localeFromConfig,
  localizePool,
  localizeText,
  MESSAGE_CATALOG,
  readLocale,
  translate,
  type Locale,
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

function overlay(entries: Record<string, unknown>): Locale {
  return { code: "xx", name: "Test", verified: false, entries };
}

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
  test("a message key missing from a locale reads as English, never as the raw key", () => {
    const locale = overlay({ "menagerie.saved": "{name} -> {slot}" });
    expect(translate(locale, "menagerie.saved", { name: "Rex", slot: "rex" })).toBe("Rex -> rex");
    expect(translate(locale, "menagerie.empty_list")).toBe(MESSAGE_CATALOG["menagerie.empty_list"]);
  });

  // A reaction or achievement added to the code after a locale was written has
  // no entry in it. It must still show, in English.
  test("a data key no locale knows reads as the English value from code", () => {
    const locale = overlay({ "achievements.first_steps.name": "Primeros pasos" });
    expect(localizeText(locale, "achievements.first_steps.name", "First Steps")).toBe("Primeros pasos");
    expect(localizeText(locale, "achievements.bug_squasher.name", "Bug Squasher")).toBe("Bug Squasher");
    const pool = ["*new reaction*"];
    expect(localizePool(locale, "reactions.general.brand-new", pool)).toBe(pool);
  });

  test("an entry that breaks the contract reads as English at runtime", () => {
    const locale = overlay({
      "menagerie.saved": "{name} saved",
      "menagerie.dismissed": 42,
      "reactions.general.pet": [],
      "reactions.general.error": ["oops {name}"],
      "reactions.general.commit": ["fine {count}", ""],
    });
    expect(translate(locale, "menagerie.saved", { name: "Rex", slot: "rex" })).toBe('Rex saved to slot "rex".');
    expect(translate(locale, "menagerie.dismissed", { name: "Rex", slot: "rex" })).toBe("Rex [rex] dismissed.");
    expect(localizePool(locale, "reactions.general.pet", ["*purr*"])).toEqual(["*purr*"]);
    expect(localizePool(locale, "reactions.general.error", ["line {line}"])).toEqual(["line {line}"]);
    expect(localizePool(locale, "reactions.general.commit", ["#{count}"])).toEqual(["#{count}"]);
  });

  test("a translated pool may differ in length and use any English placeholder", () => {
    const locale = overlay({ "reactions.general.large-diff": ["{lines} líneas", "uf", "¡{lines}!"] });
    expect(localizePool(locale, "reactions.general.large-diff", ["{lines} lines changed"]))
      .toEqual(["{lines} líneas", "uf", "¡{lines}!"]);
  });
});

describe("locale contract check", () => {
  const catalog = {
    "menagerie.saved": '{name} saved to slot "{slot}".',
    "reactions.general.pet": ["*purr*", "*happy {name}*"],
    "achievements.first_steps.name": "First Steps",
  };

  test("reports broken entries and lists untranslated keys", () => {
    const result = checkLocale("xx", {
      _language: "Test",
      _verified: false,
      "menagerie.saved": "{name} saved",
      "reactions.general.pet": ["*ronronea*", "{mood}"],
      "menagerie.no_slot": "renamed key",
    }, catalog);
    expect(result.problems).toEqual([
      "menagerie.saved: placeholders {name} differ from English {name,slot}",
      "reactions.general.pet: placeholders {mood} are not used in English",
      "menagerie.no_slot: not a translatable key",
    ]);
    expect(result.missing).toEqual(Object.keys(catalog));
  });

  test("a complete, valid locale has no problems and nothing missing", () => {
    const result = checkLocale("xx", {
      _language: "Test",
      _verified: true,
      "menagerie.saved": "{name} → {slot}",
      "reactions.general.pet": ["*ronronea*"],
      "achievements.first_steps.name": "Primeros pasos",
    }, catalog);
    expect(result).toMatchObject({ problems: [], missing: [] });
    expect(result.locale?.verified).toBe(true);
  });

  test("metadata is required", () => {
    expect(checkLocale("xx", { "menagerie.saved": "x" }, catalog).problems)
      .toEqual(["_language must be a non-empty string"]);
    expect(checkLocale("xx", { _language: "Test" }, catalog).problems)
      .toEqual(["_verified must be true or false"]);
  });
});

describe("loading locales", () => {
  test("a missing, malformed, or metadata-less locale is not loadable", () => {
    const dir = localeDir({ "bad.json": "{ not json", "nometa.json": { "menagerie.saved": "x" } });
    expect(readLocale("bad", dir)).toBeNull();
    expect(readLocale("nometa", dir)).toBeNull();
    expect(readLocale("zz", dir)).toBeNull();
  });

  test("codes that are not language tags are rejected before touching the disk", () => {
    const dir = localeDir({ "xx.json": { _language: "Test", _verified: false } });
    expect(readLocale("../xx", dir)).toBeNull();
    expect(readLocale("xx/../xx", dir)).toBeNull();
    expect(readLocale("XX", dir)).toBeNull();
    expect(localeFromConfig({ language: "../xx" }, dir)).toBe(ENGLISH);
  });

  test("a config names its locale; anything unusable reads as English", () => {
    const dir = localeDir({ "xx.json": { _language: "Test", _verified: false } });
    expect(localeFromConfig({ language: "xx" }, dir).name).toBe("Test");
    expect(localeFromConfig({ language: "gone" }, dir)).toBe(ENGLISH);
    expect(localeFromConfig({ language: 7 }, dir)).toBe(ENGLISH);
    expect(localeFromConfig(null, dir)).toBe(ENGLISH);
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

// buddy-shell and the Pi / Oh My Pi extensions run on Node, so the contract
// module must not depend on Bun. Strip the types and run it with plain Node.
const node = Bun.which("node");
const nodeWorks = node !== null && Bun.spawnSync([node, "--version"]).exitCode === 0;
test.skipIf(!nodeWorks)("the locale module runs under Node", () => {
  const root = mkdtempSync(join(tmpdir(), "buddy-i18n-node-"));
  roots.push(root);
  mkdirSync(join(root, "core"));
  symlinkSync(join(import.meta.dir, "..", "locales"), join(root, "locales"));
  const source = readFileSync(join(import.meta.dir, "i18n.ts"), "utf8");
  writeFileSync(join(root, "core", "i18n.mjs"), new Bun.Transpiler({ loader: "ts" }).transformSync(source));
  const proc = Bun.spawnSync([node!, "--input-type=module", "-e", `
    const m = await import(${JSON.stringify(join(root, "core", "i18n.mjs"))});
    console.log(JSON.stringify([m.listLocales()[0].code, m.translate(null, "menagerie.list_active")]));
  `], { stdout: "pipe", stderr: "pipe" });
  expect(proc.stderr.toString()).toBe("");
  expect(JSON.parse(proc.stdout.toString())).toEqual(["en", " ← active"]);
});
