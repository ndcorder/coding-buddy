#!/usr/bin/env bun

import { mkdirSync, readFileSync, rmSync, writeFileSync } from "fs";
import { join } from "path";
import { hookLine, reactionPool } from "./reaction-data.ts";
import { localeFromConfig, type Locale } from "../../core/i18n.ts";
import {
  defaultSpawnDetached,
  fileExists,
  hookClock,
  isOnCooldown,
  nonNegativeInteger,
  parseHookInput,
  pickRandom,
  readJsonFile,
  readStdin,
  resolveHookSessionId,
  resolveHookStateDir,
  type HookRuntime,
} from "./common.ts";

interface BuddyStatus {
  muted?: unknown;
  species?: unknown;
  name?: unknown;
}

interface ReactConfig {
  commentCooldown?: unknown;
  language?: unknown;
}

interface Events {
  [key: string]: unknown;
}

interface Classification {
  branch?: string;
  files?: string;
  lines?: string;
  reason: string;
}

export interface ReactResult {
  reaction?: string;
  reason?: string;
  updated: boolean;
}

const MATCHERS: ReadonlyArray<readonly [string, RegExp]> = [
  ["merge-conflict", /CONFLICT \(|Merge conflict in|both modified/i],
  ["commit", /[0-9]+ files? changed|\[[a-zA-Z_-]+ [a-f0-9]{7,}\]/i],
  ["push", /To .+:|[0-9a-f]+\.\.[0-9a-f]+\s+\w+ -> \w+|Everything up-to-date|remote: Resolving deltas/i],
  ["branch", /Switched to a new branch|Created branch|onto a new branch/i],
  ["rebase", /Successfully rebased|Rebasing|[0-9]+ done/i],
  ["stash", /Saved working directory|Dropped .+ stash|stash@/i],
  ["tag", /tagged|v[0-9]+\.[0-9]+|tag:.*->/i],
  ["security-warning", /vulnerabilit|CVE-[0-9]{4}-[0-9]+|npm audit|found [0-9]+ vulnerabilities|in [0-9]+ scanned package/i],
  ["build-fail", /Build failed|Failed to compile|ERROR in |compilation error|Command failed with exit code/i],
  ["type-error", /TS[0-9]{4}:|Type .+ is not assignable|Argument of type|Cannot find name|Property .+ does not exist/i],
  ["lint-fail", /✖|[0-9]+ problems? \([0-9]+ error|error:|warning:.+ ESLint|Ruff|flake8.*error|pylint.*error/i],
  ["deprecation", /deprecat|will be removed in|is deprecated|DEPRECATED/i],
  ["all-green", /all [0-9]+ tests passed|0 failures|100% passed|all [0-9]+ passed/i],
  ["deploy", /deployed to|Deployment complete|Published to|vercel.*ready|netlify.*deployed/i],
  ["release", /npm publish|gh release create|Published.*to.*registry/i],
  ["coverage", /Coverage:.*[0-9]+%|All files.*\|.*[0-9]+%/i],
  ["test-fail", /\b[1-9][0-9]* (failed|failing)\b|tests? failed|^FAIL(ED)?|✗|✘/im],
  ["error", /\berror:|\bexception\b|\btraceback\b|\bpanicked at\b|\bfatal:|exit code [1-9]/im],
  ["large-diff", /^\+.*[0-9]+ insertions|[0-9]+ files? changed/im],
  ["success", /\b(all )?[0-9]+ tests? (passed|ok)\b|✓|✔|PASS(ED)?|\bDone\b|\bSuccess\b|exit code 0|Build succeeded/im],
];

function randomInt(max: number, runtime: HookRuntime): number {
  return Math.floor((runtime.random?.() ?? Math.random()) * max);
}

function textValue(value: unknown): string {
  if (typeof value === "string") return value;
  if (value === null || value === undefined) return "";
  return typeof value === "object" ? JSON.stringify(value) : String(value);
}

export function classifyToolResponse(result: string): Classification | undefined {
  for (const [reason, matcher] of MATCHERS) {
    if (!matcher.test(result)) continue;
    if (reason === "merge-conflict") {
      return { files: String((result.match(/Merge conflict in .*/gi) ?? []).length), reason };
    }
    if (reason === "commit") {
      return { files: result.match(/[0-9]+ files? changed/i)?.[0]?.match(/[0-9]+/)?.[0], reason };
    }
    if (reason === "branch") {
      return { branch: result.match(/'([^']+)'/)?.[1], reason };
    }
    if (reason === "large-diff") {
      const lines = result.match(/[0-9]+ insertions/i)?.[0]?.match(/[0-9]+/)?.[0];
      return lines && Number(lines) > 80 ? { lines, reason } : { reason: "" };
    }
    return { reason };
  }
  return undefined;
}

function pickReaction(species: string, event: string, runtime: HookRuntime, locale: Locale): string | undefined {
  return pickRandom(reactionPool(species, event, locale), runtime);
}

function updateEvents(stateDir: string, reason: string): string | undefined {
  const eventMap: Readonly<Record<string, readonly [string, string?]>> = {
    "test-fail": ["tests_failed", "tests_failed"],
    error: ["errors_seen", "errors_spotted"],
    "large-diff": ["large_diffs", "large_diff"],
    commit: ["commits_made"],
    push: ["pushes_made"],
    "merge-conflict": ["conflicts_resolved"],
    branch: ["branches_created"],
    rebase: ["rebases_done"],
    "type-error": ["type_errors"],
    "lint-fail": ["lint_fails"],
    "build-fail": ["build_fails"],
    "security-warning": ["security_warnings"],
    deprecation: ["deprecations_seen"],
    "all-green": ["all_green"],
    deploy: ["deploys"],
    release: ["releases"],
    "late-night": ["late_night_sessions"],
    "early-morning": ["early_sessions"],
    marathon: ["marathon_sessions"],
    weekend: ["weekend_sessions"],
  };
  const event = eventMap[reason];
  if (!event) return undefined;
  const eventsFile = join(stateDir, "events.json");
  const parsedEvents = readJsonFile<Events>(eventsFile);
  if (parsedEvents || !fileExists(eventsFile)) {
    const events = parsedEvents ?? {};
    events[event[0]] = typeof events[event[0]] === "number" ? Number(events[event[0]]) + 1 : 1;
    writeFileSync(eventsFile, JSON.stringify(events, null, 2));
  }
  return event[1];
}

function writeErrorStreak(
  stateDir: string,
  sid: string,
  species: string,
  reason: string,
  locale: Locale,
): string | undefined {
  const streakFile = join(stateDir, `.error_streak.${sid}`);
  if (/error|test-fail|build-fail|type-error|lint-fail/i.test(reason)) {
    const previous = Number.parseInt(
      fileExists(streakFile) ? readFileSync(streakFile, "utf8").trim() : "0",
      10,
    );
    const streak = (Number.isFinite(previous) ? previous : 0) + 1;
    writeFileSync(streakFile, String(streak));
    const tier = streak >= 20 ? "20" : [3, 5, 10].includes(streak) ? String(streak) : undefined;
    if (tier) return hookLine("streak", species, tier, locale) ?? hookLine("streak", "default", tier, locale);
  } else if (reason) {
    rmSync(streakFile, { force: true });
  }
  return undefined;
}

export function handleReact(rawInput: string, runtime: HookRuntime = {}): ReactResult {
  const stateDir = resolveHookStateDir(runtime);
  const sid = resolveHookSessionId(runtime);
  const clock = hookClock(runtime);
  const sessionStartFile = join(stateDir, `.session_start.${sid}`);
  if (!fileExists(sessionStartFile) && fileExists(stateDir)) {
    writeFileSync(sessionStartFile, String(clock.nowSeconds));
  }
  const sessionStart = fileExists(sessionStartFile)
    ? Number.parseInt(readFileSync(sessionStartFile, "utf8").trim(), 10)
    : clock.nowSeconds;
  const sessionElapsed = clock.nowSeconds - (Number.isFinite(sessionStart) ? sessionStart : clock.nowSeconds);

  const statusFile = join(stateDir, "status.json");
  if (!fileExists(statusFile)) return { updated: false };

  const config = readJsonFile<ReactConfig>(join(stateDir, "config.json")) ?? {};
  const cooldown = nonNegativeInteger(config.commentCooldown, 30);
  const locale = localeFromConfig(config);
  const now = runtime.now?.() ?? Date.now();
  if (isOnCooldown(join(stateDir, `.last_reaction.${sid}`), cooldown, now)) {
    return { updated: false };
  }

  const input = parseHookInput(rawInput);
  if (!input) return { updated: false };
  const result = textValue(input.tool_response);
  if (!result) return { updated: false };

  const status = readJsonFile<BuddyStatus>(statusFile) ?? {};
  if (status.muted === true || status.muted === "true") return { updated: false };
  const species = typeof status.species === "string" ? status.species : "blob";

  const classification = classifyToolResponse(result);
  let reason = classification?.reason ?? "";
  let reaction = reason ? pickReaction(species, reason, runtime, locale) : undefined;
  let files = classification?.files;
  const branch = classification?.branch;

  if (!reason) {
    const holiday = `${String(clock.month).padStart(2, "0")}${String(clock.day).padStart(2, "0")}`;
    const holidayChecks: Readonly<Record<string, readonly [string, number]>> = {
      "0101": ["new-year", 5],
      "0214": ["valentines", 5],
      "0314": ["pi-day", 5],
      "0401": ["april-fools", 5],
      "1031": ["halloween", 5],
      "1225": ["christmas", 5],
      "1231": ["new-years-eve", 5],
    };
    const holidayCheck = holidayChecks[holiday];
    if (holidayCheck && randomInt(holidayCheck[1], runtime) === 0) {
      reason = holidayCheck[0];
      reaction = hookLine("holiday", "default", reason, locale);
    }
    if (!reason && clock.month === 10 && randomInt(20, runtime) === 0) {
      reason = "spooky-season";
      reaction = hookLine("holiday", "default", reason, locale);
    }
  }

  if (reason && /halloween|christmas|april-fools|new-year|valentines|pi-day/i.test(reason)) {
    reaction = hookLine("seasonal", species, reason, locale) ?? reaction;
  }

  if (!reason) {
    const random = randomInt(10, runtime);
    if (clock.hour >= 0 && clock.hour < 5 && random === 0) {
      reason = "late-night";
      reaction = pickReaction(species, reason, runtime, locale);
    } else if (clock.hour >= 5 && clock.hour < 8 && random === 0) {
      reason = "early-morning";
      reaction = pickReaction(species, reason, runtime, locale);
    } else if (clock.dayOfWeek === 5 && random === 0) {
      reason = "friday";
      reaction = pickReaction(species, reason, runtime, locale);
    } else if (clock.dayOfWeek >= 6 && random === 0) {
      reason = "weekend";
      reaction = pickReaction(species, reason, runtime, locale);
    } else if (clock.dayOfWeek === 1 && random === 0) {
      reason = "monday";
      reaction = pickReaction(species, reason, runtime, locale);
    }
    if (!reason && sessionElapsed > 10800 && randomInt(5, runtime) === 0) {
      reason = "marathon";
      reaction = pickReaction(species, reason, runtime, locale);
    } else if (!reason && sessionElapsed > 3600 && randomInt(10, runtime) === 0) {
      reason = "long-session";
      reaction = pickReaction(species, reason, runtime, locale);
    }
  }

  if (reason) {
    let combo = "";
    if (reason === "error" && clock.hour < 5 && randomInt(3, runtime) === 0) combo = "late-night-error";
    else if (reason === "commit" && clock.hour < 5 && randomInt(3, runtime) === 0) combo = "late-night-commit";
    else if (reason === "push" && clock.dayOfWeek === 5 && randomInt(2, runtime) === 0) combo = "friday-push";
    else if (reason === "error" && sessionElapsed > 10800 && randomInt(3, runtime) === 0) combo = "marathon-error";
    else if (reason === "merge-conflict" && clock.dayOfWeek >= 6 && randomInt(2, runtime) === 0) combo = "weekend-conflict";
    else if (reason === "test-fail" && sessionElapsed > 7200 && randomInt(4, runtime) === 0) combo = "marathon-test-fail";
    else if (reason === "build-fail" && randomInt(4, runtime) === 0) combo = "build-after-push";
    if (combo) {
      reaction = hookLine("combo", species, combo, locale) ??
        hookLine("combo", "default", combo, locale) ??
        pickReaction(species, combo, runtime, locale) ??
        reaction;
    }
  }

  const streakReaction = reason ? writeErrorStreak(stateDir, sid, species, reason, locale) : undefined;
  if (streakReaction) reaction = streakReaction;

  const lastBadFile = join(stateDir, `.last_bad.${sid}`);
  if (/error|test-fail|build-fail|merge-conflict/i.test(reason)) {
    writeFileSync(lastBadFile, `${reason}:${clock.nowSeconds}`);
  } else if (/all-green|success|deploy|release/i.test(reason) && fileExists(lastBadFile)) {
    const lastBad = readFileSync(lastBadFile, "utf8").trim().split(":");
    const elapsedRecovery = clock.nowSeconds - Number.parseInt(lastBad[1] ?? "0", 10);
    if (elapsedRecovery < 600) {
      const recovery = `recovery-from-${lastBad[0]}`;
      reaction = hookLine("recovery", species, "any", locale) ??
        hookLine("recovery", "default", recovery, locale) ??
        reaction;
    }
    rmSync(lastBadFile, { force: true });
  }

  if (files) reaction = reaction?.replace("{files}", files);
  if (branch) reaction = reaction?.replace("{branch}", branch);
  if (!reason || !reaction) return { updated: false };

  mkdirSync(stateDir, { recursive: true });
  writeFileSync(join(stateDir, `.last_reaction.${sid}`), String(clock.nowSeconds));
  writeFileSync(
    join(stateDir, `reaction.${sid}.json`),
    JSON.stringify({ reaction, timestamp: clock.nowSeconds * 1000, reason, source: "fallback" }),
  );

  const xpEvent = updateEvents(stateDir, reason);
  const spawnDetached = runtime.spawnDetached ?? defaultSpawnDetached(runtime);
  if (xpEvent) spawnDetached("server/award-xp.ts", [xpEvent]);
  const moodTrigger: Readonly<Record<string, string>> = {
    "test-fail": "tests_fail",
    error: "error",
    "large-diff": "large_diff",
    success: "tests_pass",
  };
  if (moodTrigger[reason]) spawnDetached("server/shift-mood.ts", [moodTrigger[reason]]);

  return { reaction, reason, updated: true };
}

if (import.meta.main) {
  try {
    handleReact(await readStdin());
  } catch {
    // Claude Code hooks must never fail the turn.
  }
  process.exit(0);
}
