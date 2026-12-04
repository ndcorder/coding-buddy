#!/usr/bin/env bun
/**
 * cli/settings.ts — View and update buddy settings
 *
 * Usage:
 *   bun run settings                Show current settings
 *   bun run settings cooldown 0     Set comment cooldown (0-300 seconds)
 *   bun run settings language es    Set the language for buddy messages
 */

import { loadConfig, saveConfig } from "../server/state.ts";
import { buddy_language } from "../server/commands/settings.ts";

const args = process.argv.slice(2);
const key = args[0];
const value = args[1];

if (!key) {
  const cfg = loadConfig();
  console.log(`
  coding-buddy settings
  ─────────────────────
  Comment cooldown:  ${cfg.commentCooldown}s    (0 = no throttling, default 30)
  Reaction TTL:      ${cfg.reactionTTL}s    (0 = permanent, default 900)
  Language:          ${cfg.language}

  Change:  bun run settings cooldown <seconds>
           bun run settings ttl <seconds>
           bun run settings language [code]
`);
  process.exit(0);
}

if (key === "cooldown") {
  if (value === undefined) {
    const cfg = loadConfig();
    console.log(`Comment cooldown: ${cfg.commentCooldown}s`);
    process.exit(0);
  }

  const n = parseInt(value, 10);
  if (isNaN(n) || n < 0 || n > 300) {
    console.error("Error: cooldown must be 0-300 (seconds)");
    process.exit(1);
  }

  const cfg = saveConfig({ commentCooldown: n });
  console.log(`Updated: comment cooldown → ${cfg.commentCooldown}s`);
  process.exit(0);
}

if (key === "ttl") {
  if (value === undefined) {
    const cfg = loadConfig();
    console.log(`Reaction TTL: ${cfg.reactionTTL}s`);
    process.exit(0);
  }

  const n = parseInt(value, 10);
  if (isNaN(n) || n < 0 || n > 300) {
    console.error("Error: ttl must be 0-300 (seconds, 0 = permanent)");
    process.exit(1);
  }

  const cfg = saveConfig({ reactionTTL: n });
  console.log(`Updated: reaction TTL → ${cfg.reactionTTL}s${n === 0 ? " (permanent)" : ""}`);
  process.exit(0);
}

if (key === "language") {
  // Same command as the MCP tool, so both accept exactly the same codes.
  const result = await buddy_language.execute({ language: value });
  const text = result.content.map((block) => (block.type === "text" ? block.text : "")).join("\n");
  if (result.isError) {
    console.error(`Error: ${text}`);
    process.exit(1);
  }
  console.log(text);
  process.exit(0);
}

console.error(`Unknown setting: ${key}`);
console.error("Available: cooldown, ttl, language");
process.exit(1);
