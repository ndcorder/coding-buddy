import { afterEach, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateBones, type Companion } from "../core/engine.ts";
import { coreReactionCatalog } from "../core/reactions.ts";

const roots: string[] = [];
const commandsUrl = new URL("./commands/index.ts", import.meta.url).href;

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function sandbox(seed = false): string {
  const root = mkdtempSync(join(tmpdir(), "buddy-command-"));
  roots.push(root);
  writeFileSync(join(root, "settings.json"), "{}");
  if (seed) {
    const companion: Companion = {
      bones: generateBones("shared-handler-test"),
      name: "TestBuddy",
      personality: "curious",
      hatchedAt: 1,
      userId: "shared-handler-test",
    };
    mkdirSync(join(root, "buddy-state"));
    writeFileSync(join(root, "buddy-state", "menagerie.json"), JSON.stringify({
      active: "test-buddy", companions: { "test-buddy": companion },
    }));
  }
  return root;
}

function environment(root: string, extra: Record<string, string> = {}): Record<string, string> {
  return {
    ...Object.fromEntries(Object.entries(process.env).filter(
      (entry): entry is [string, string] => entry[1] !== undefined,
    )),
    CLAUDE_CONFIG_DIR: root,
    CODING_BUDDY_USER_ID: "",
    CODING_BUDDY_STATE_DIR: "",
    CLAUDE_CODE_SESSION_ID: "",
    TMUX_PANE: "",
    CODING_BUDDY_LOCALES_DIR: "",
    ...extra,
  };
}

// Each invocation imports path-capturing state modules in its own process.
// Neither the test runner's module cache nor the user's buddy state is shared.
function direct<T>(root: string, code: string, env: Record<string, string> = {}): T {
  const proc = Bun.spawnSync([process.execPath, "--eval", `
    const { buddyCommands } = await import(${JSON.stringify(commandsUrl)});
    const result = await (async () => { ${code} })();
    console.log(JSON.stringify(result));
  `], { env: environment(root, env), stdout: "pipe", stderr: "pipe" });
  if (proc.exitCode !== 0) throw new Error(proc.stderr.toString());
  return JSON.parse(proc.stdout.toString()) as T;
}

function state<T>(root: string, file: string): T {
  return JSON.parse(readFileSync(join(root, "buddy-state", file), "utf8")) as T;
}

async function mcp(root: string): Promise<Client> {
  const client = new Client({ name: "command-test", version: "1" });
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: [new URL("./index.ts", import.meta.url).pathname],
    env: environment(root),
    stderr: "pipe",
  }));
  return client;
}

test("shared show hatches a companion and returns markdown without ANSI", () => {
  const root = sandbox();
  const result = direct<{ content: Array<{ text: string }> }>(root,
    "return buddyCommands.buddy_show.execute({});");
  expect(result.content[0].text).toContain("```");
  expect(result.content[0].text).not.toContain("\x1b");
  const manifest = state<{ active: string; companions: Record<string, Companion> }>(root, "menagerie.json");
  expect(manifest.companions[manifest.active]).toBeDefined();
  expect(state<{ shows: number; commands_run: number }>(root, "events.json"))
    .toMatchObject({ shows: 1, commands_run: 1 });
});

test("shared pet keeps status, reaction provenance, XP, and achievement effects", () => {
  const root = sandbox(true);
  direct(root, `
    for (let i = 0; i < 10; i++) await buddyCommands.buddy_pet.execute({});
    return null;
  `);
  expect(state<{ pets: number }>(root, "events.test-buddy.json").pets).toBe(10);
  expect(state<{ totalXp: number }>(root, "xp.json").totalXp).toBeGreaterThan(0);
  expect(state<{ source: string; reason: string }>(root, "reaction.default.json"))
    .toMatchObject({ source: "fallback", reason: "pet" });
  expect(state<{ name: string }>(root, "status.json").name).toBe("TestBuddy");
  expect(readFileSync(join(root, "buddy-state", "unlocked.json"), "utf8"))
    .toContain("good_boy");
});

test("direct callers reject invalid arguments before creating or mutating state", () => {
  const root = sandbox();
  const result = direct<{ rejected: boolean }>(root, `
    try {
      await buddyCommands.buddy_rename.execute({ name: "x".repeat(15) });
      return { rejected: false };
    } catch { return { rejected: true }; }
  `);
  expect(result.rejected).toBe(true);
  expect(existsSync(join(root, "buddy-state", "menagerie.json"))).toBe(false);
});

test("MCP and direct show/stats preserve the same output and events", async () => {
  const directRoot = sandbox(true);
  const mcpRoot = sandbox(true);
  const expected = direct<Awaited<ReturnType<Client["callTool"]>>[]>(directRoot, `return [
    await buddyCommands.buddy_show.execute({}),
    await buddyCommands.buddy_stats.execute({}),
  ];`);
  const client = await mcp(mcpRoot);
  try {
    const actual = [
      await client.callTool({ name: "buddy_show", arguments: {} }),
      await client.callTool({ name: "buddy_stats", arguments: {} }),
    ];
    expect(actual).toEqual(expected);
    expect(state(mcpRoot, "events.json")).toEqual(state(directRoot, "events.json"));
  } finally {
    await client.close();
  }
});

test("MCP exposes every shared command and keeps argument constraints", async () => {
  const root = sandbox();
  const names = direct<string[]>(root, "return Object.keys(buddyCommands).sort();");
  const client = await mcp(root);
  try {
    const { tools } = await client.listTools();
    expect(tools.map(tool => tool.name).sort()).toEqual(names);
    expect(tools).toHaveLength(26);
    const invalid = await client.callTool({ name: "buddy_rename", arguments: { name: "x".repeat(15) } });
    expect(invalid.isError).toBe(true);
  } finally {
    await client.close();
  }
});

test("statusline fallback still points to the package root after extraction", () => {
  const root = sandbox();
  direct(root, "return buddyCommands.buddy_statusline.execute({ enabled: true });");
  const settings = JSON.parse(readFileSync(join(root, "settings.json"), "utf8"));
  expect(settings.statusLine.command).toContain(
    new URL("../statusline/buddy-status.sh", import.meta.url).pathname,
  );
});

type TextResult = { content: Array<{ text: string }>; isError?: boolean };

function texts(results: TextResult[]): string[] {
  return results.map((result) => result.content[0].text);
}

function writeConfig(root: string, config: Record<string, unknown>): void {
  mkdirSync(join(root, "buddy-state"), { recursive: true });
  writeFileSync(join(root, "buddy-state", "config.json"), JSON.stringify(config));
}

function testLocales(): string {
  const dir = mkdtempSync(join(tmpdir(), "buddy-locales-"));
  roots.push(dir);
  writeFileSync(join(dir, "xx.json"), JSON.stringify({
    _language: "Testish",
    _verified: false,
    "menagerie.no_slot_summon": "Kein Buddy in \"{slot}\".",
    // Every pool the MCP pet can draw from, and every line a robot's error
    // hook can end on, so the translated output does not depend on chance.
    ...Object.fromEntries(Object.keys(coreReactionCatalog())
      .filter((key) => /^reactions\.(general|species\.[^.]+)\.pet$/.test(key))
      .map((key) => [key, ["XX-PET"]])),
    "hooks.event.robot.error": ["XX-ERROR"],
    "hooks.combo.robot.late-night-error": "XX-ERROR",
  }));
  return dir;
}

const MENAGERIE_MESSAGES = `return [
  await buddyCommands.buddy_list.execute({}),
  await buddyCommands.buddy_summon.execute({}),
  await buddyCommands.buddy_summon.execute({ slot: "nobody" }),
  await buddyCommands.buddy_dismiss.execute({ slot: "nobody" }),
];`;

// The strings moved into locales/en.json must reach users byte-for-byte as
// they did when they were hard-coded, including the two different missing-slot
// hints (an earlier i18n attempt collapsed these into a key that did not exist).
test("English output of migrated menagerie messages is unchanged", () => {
  const root = sandbox();
  expect(texts(direct<TextResult[]>(root, MENAGERIE_MESSAGES))).toEqual([
    "Your menagerie is empty. Use buddy_summon <slot> to add one.",
    "Your menagerie is empty. Use buddy_summon with a slot name to add one.",
    'No buddy found in slot "nobody". Use /buddy list to see saved buddies.',
    'No buddy found in slot "nobody". Use buddy_list to see saved buddies.',
  ]);
});

test("English output of the active-slot and list messages is unchanged", () => {
  const root = sandbox(true);
  const [dismiss, list] = texts(direct<TextResult[]>(root, `return [
    await buddyCommands.buddy_dismiss.execute({ slot: "test-buddy" }),
    await buddyCommands.buddy_list.execute({}),
  ];`));
  expect(dismiss).toBe(
    'Cannot dismiss the active buddy. Use buddy_summon to switch first, then buddy_dismiss "test-buddy".',
  );
  expect(list).toStartWith("  TestBuddy [test-buddy] — ");
  expect(list).toEndWith(" ← active");
});

// A hook or CLI process starts cold; it must read the saved language itself
// rather than rely on the MCP server having set it.
test("a fresh process uses the saved language and falls back per key to English", () => {
  const root = sandbox();
  writeConfig(root, { language: "xx" });
  const [list, , summon] = texts(direct<TextResult[]>(root, MENAGERIE_MESSAGES, {
    CODING_BUDDY_LOCALES_DIR: testLocales(),
  }));
  expect(summon).toBe('Kein Buddy in "nobody".');
  expect(list).toBe("Your menagerie is empty. Use buddy_summon <slot> to add one.");
});

test("a saved language that no longer exists reads as English", () => {
  const root = sandbox();
  writeConfig(root, { language: "gone" });
  const [, , summon] = texts(direct<TextResult[]>(root, MENAGERIE_MESSAGES));
  expect(summon).toBe('No buddy found in slot "nobody". Use /buddy list to see saved buddies.');
});

test("MCP language tool rejects unknown codes and saves only available ones", async () => {
  const root = sandbox();
  const env = { CODING_BUDDY_LOCALES_DIR: testLocales() };
  const client = new Client({ name: "command-test", version: "1" });
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: [new URL("./index.ts", import.meta.url).pathname],
    env: environment(root, env),
    stderr: "pipe",
  }));
  try {
    const unknown = await client.callTool({ name: "buddy_language", arguments: { language: "qq" } });
    expect(unknown.isError).toBe(true);
    expect((unknown as TextResult).content[0].text).toBe('Unknown language "qq". Available: en, xx.');
    expect(existsSync(join(root, "buddy-state", "config.json"))).toBe(false);

    const listing = await client.callTool({ name: "buddy_language", arguments: {} });
    expect((listing as TextResult).content[0].text).toBe([
      "Language: English (en)",
      "Available languages:",
      "  en  English",
      "  xx  Testish (unreviewed translation)",
      "Use /buddy language <code> to change.",
    ].join("\n"));

    const set = await client.callTool({ name: "buddy_language", arguments: { language: "XX" } });
    expect(set.isError).toBeFalsy();
    expect(state<{ language: string }>(root, "config.json").language).toBe("xx");

    // The running server switches immediately, without a restart.
    const summon = await client.callTool({ name: "buddy_summon", arguments: { slot: "nobody" } });
    expect((summon as TextResult).content[0].text).toBe('Kein Buddy in "nobody".');

    // A change made from the CLI reaches the running server too.
    const cli = Bun.spawnSync([process.execPath, new URL("../cli/settings.ts", import.meta.url).pathname, "language", "en"], {
      env: environment(root, env), stdout: "pipe", stderr: "pipe",
    });
    expect(cli.exitCode).toBe(0);
    const english = await client.callTool({ name: "buddy_summon", arguments: { slot: "nobody" } });
    expect((english as TextResult).content[0].text).toBe('No buddy found in slot "nobody". Use /buddy list to see saved buddies.');
  } finally {
    await client.close();
  }
});

test("CLI language setting uses the same validation as the MCP tool", () => {
  const root = sandbox();
  const settings = new URL("../cli/settings.ts", import.meta.url).pathname;
  const env = environment(root, { CODING_BUDDY_LOCALES_DIR: testLocales() });

  const rejected = Bun.spawnSync([process.execPath, settings, "language", "qq"], { env, stdout: "pipe", stderr: "pipe" });
  expect(rejected.exitCode).toBe(1);
  expect(rejected.stderr.toString()).toContain('Unknown language "qq". Available: en, xx.');
  expect(existsSync(join(root, "buddy-state", "config.json"))).toBe(false);

  const accepted = Bun.spawnSync([process.execPath, settings, "language", "xx"], { env, stdout: "pipe", stderr: "pipe" });
  expect(accepted.exitCode).toBe(0);
  expect(state<{ language: string }>(root, "config.json").language).toBe("xx");
});

function runReactHook(root: string, env: Record<string, string>): { reaction: string } {
  mkdirSync(join(root, "buddy-state"), { recursive: true });
  writeFileSync(join(root, "buddy-state", "status.json"), JSON.stringify({ species: "robot", name: "Bolt" }));
  const proc = Bun.spawnSync([process.execPath, new URL("./hooks/react.ts", import.meta.url).pathname], {
    env: environment(root, env),
    stdin: new TextEncoder().encode(JSON.stringify({ tool_response: "exception: cannot compile" })),
    stdout: "pipe",
    stderr: "pipe",
  });
  expect(proc.exitCode).toBe(0);
  return state<{ reaction: string }>(root, "reaction.default.json");
}

// The reviewer's repro: a reaction hook is a fresh process started by Claude
// Code. With a language saved in config it must react in that language.
test("a fresh reaction hook process reacts in the saved language", () => {
  const root = sandbox();
  writeConfig(root, { language: "xx" });
  expect(runReactHook(root, { CODING_BUDDY_LOCALES_DIR: testLocales() }).reaction).toBe("XX-ERROR");
});

test("a reaction hook without a saved language reacts in English", () => {
  const root = sandbox();
  const reaction = runReactHook(root, { CODING_BUDDY_LOCALES_DIR: testLocales() }).reaction;
  expect(reaction).not.toContain("XX-");
  expect(reaction.length).toBeGreaterThan(0);
});

test("MCP pet reacts in the saved language", () => {
  const root = sandbox(true);
  writeConfig(root, { language: "xx" });
  const [pet] = texts(direct<TextResult[]>(root, "return [await buddyCommands.buddy_pet.execute({})];", {
    CODING_BUDDY_LOCALES_DIR: testLocales(),
  }));
  expect(pet).toContain("XX-PET");
});
