import { z } from "zod";
import { generateBones, generatePersonality, SPECIES, RARITIES, RARITY_STARS, type Companion } from "../../core/engine.ts";
import { resolveUserId, writeStatusState, loadActiveSlot, saveActiveSlot, slugify, unusedName, loadCompanionSlot, saveCompanionSlot, deleteCompanionSlot, listCompanionSlots } from "../state";
import { renderCompanionCardMarkdown } from "../art";
import { incrementEvent, checkAndAward } from "../achievements";
import { ensureCompanion, activeSlot } from "./session.ts";
import { defineCommand } from "./definition.ts";
import { t } from "../i18n.ts";

export const buddy_summon = defineCommand(
  "Summon a buddy by slot name. Loads a saved buddy if the slot exists; generates a new deterministic buddy for unknown slot names. Omit slot to pick randomly from all saved buddies. Your current buddy is NOT destroyed — they stay saved in their slot.",
  {
    slot: z
      .string()
      .min(1)
      .max(14)
      .optional()
      .describe(
        "Slot name to summon (e.g. 'fafnir', 'dragon-2'). Omit to pick a random saved buddy.",
      ),
  },
  async ({ slot }) => {
    const userId = resolveUserId();

    let targetSlot: string;

    if (!slot) {
      // Random pick from saved buddies
      const saved = listCompanionSlots();
      if (saved.length === 0) {
        return {
          content: [
            {
              type: "text",
              text: t("menagerie.empty_summon"),
            },
          ],
        };
      }
      targetSlot = saved[Math.floor(Math.random() * saved.length)].slot;
    } else {
      targetSlot = slugify(slot);
    }

    // Load existing — unknown slot names only load, never auto-create
    const companion = loadCompanionSlot(targetSlot);
    if (!companion) {
      return {
        content: [
          {
            type: "text",
            text: t("menagerie.no_slot_summon", { slot: targetSlot }),
          },
        ],
      };
    }

    saveActiveSlot(targetSlot);
    const arrival = t("menagerie.arrives", { name: companion.name });
    writeStatusState(companion, arrival);
    incrementEvent("summons", 1);

    const newAch = checkAndAward(activeSlot());
    const achNotice = newAch.length > 0
      ? `\n${newAch.map((a) => t("achievement.unlocked", { icon: a.icon, name: a.name })).join("\n")}`
      : "";

    // Uses markdown renderer so the card displays cleanly in Claude Code's UI.
    const card = renderCompanionCardMarkdown(
      companion.bones,
      companion.name,
      companion.personality,
      arrival,
    );
    return { content: [{ type: "text", text: `${card}${achNotice}` }] };
  },
);

export const buddy_save = defineCommand(
  "Save the current buddy to a named slot. Useful for bookmarking before trying a new buddy.",
  {
    slot: z
      .string()
      .min(1)
      .max(14)
      .optional()
      .describe(
        "Slot name (defaults to the buddy's current name, slugified). Overwrites existing slot with same name.",
      ),
  },
  async ({ slot }) => {
    const companion = ensureCompanion();
    const targetSlot = slot ? slugify(slot) : slugify(companion.name);
    saveCompanionSlot(companion, targetSlot);
    saveActiveSlot(targetSlot);
    incrementEvent("buddies_collected", 1);
    incrementEvent("saves", 1);

    const newAch = checkAndAward(activeSlot());
    const achNotice = newAch.length > 0
      ? `\n${newAch.map((a) => t("achievement.unlocked", { icon: a.icon, name: a.name })).join("\n")}`
      : "";

    return {
      content: [
        {
          type: "text",
          text: `${t("menagerie.saved", { name: companion.name, slot: targetSlot })}${achNotice}`,
        },
      ],
    };
  },
);

export const buddy_list = defineCommand(
  "List all saved buddies with their slot names, species, and rarity",
  {},
  async () => {
    const saved = listCompanionSlots();
    const activeSlot = loadActiveSlot();

    incrementEvent("lists", 1);

    if (saved.length === 0) {
      return {
        content: [
          {
            type: "text",
            text: t("menagerie.empty_list"),
          },
        ],
      };
    }

    const lines = saved.map(({ slot, companion }) => {
      const active = slot === activeSlot ? t("menagerie.list_active") : "";
      const stars = RARITY_STARS[companion.bones.rarity];
      const shiny = companion.bones.shiny ? " ✨" : "";
      return `  ${companion.name} [${slot}] — ${companion.bones.rarity} ${companion.bones.species} ${stars}${shiny}${active}`;
    });

    return { content: [{ type: "text", text: lines.join("\n") }] };
  },
);

export const buddy_dismiss = defineCommand(
  "Remove a saved buddy by slot name. Cannot dismiss the currently active buddy — switch first with buddy_summon.",
  {
    slot: z.string().min(1).max(14).describe("Slot name to remove"),
  },
  async ({ slot }) => {
    const targetSlot = slugify(slot);
    const activeSlot = loadActiveSlot();

    if (targetSlot === activeSlot) {
      return {
        content: [
          {
            type: "text",
            text: t("menagerie.cannot_dismiss_active", { slot: targetSlot }),
          },
        ],
      };
    }

    const companion = loadCompanionSlot(targetSlot);
    if (!companion) {
      return {
        content: [
          {
            type: "text",
            text: t("menagerie.no_slot_dismiss", { slot: targetSlot }),
          },
        ],
      };
    }

    deleteCompanionSlot(targetSlot);

    incrementEvent("dismissals", 1);
    const newAch = checkAndAward(loadActiveSlot());
    const achNotice = newAch.length > 0
      ? `\n${newAch.map((a) => t("achievement.unlocked", { icon: a.icon, name: a.name })).join("\n")}`
      : "";

    return {
      content: [
        { type: "text", text: `${t("menagerie.dismissed", { name: companion.name, slot: targetSlot })}${achNotice}` },
      ],
    };
  },
);

export const buddy_pick = defineCommand(
  "Generate a new random buddy and add it to the menagerie. Optionally filter by species and/or rarity. The new buddy becomes the active one.",
  {
    species: z.enum(SPECIES).optional().describe(
      "Desired species (e.g. 'turtle', 'cat', 'dragon'). If omitted, any species.",
    ),
    rarity: z.enum(RARITIES).optional().describe(
      "Desired rarity (e.g. 'legendary', 'epic', 'rare'). If omitted, any rarity. Higher rarities need more attempts and may take a moment.",
    ),
    name: z.string().min(1).max(14).optional().describe(
      "Name for the new buddy (1-14 chars). If omitted, a random name is chosen.",
    ),
  },
  async ({ species, rarity, name }) => {
    const { randomBytes } = await import("crypto");

    const maxAttempts =
      rarity === "legendary" ? 5_000_000 :
      rarity === "epic"      ? 2_000_000 :
      rarity === "rare"      ? 1_000_000 : 500_000;

    let bones = null;
    let userId = "";

    for (let i = 0; i < maxAttempts; i++) {
      userId = randomBytes(16).toString("hex");
      const candidate = generateBones(userId);
      if (species && candidate.species !== species) continue;
      if (rarity && candidate.rarity !== rarity) continue;
      bones = candidate;
      break;
    }

    if (!bones) {
      return {
        content: [{ type: "text", text: t("menagerie.pick_no_match", { attempts: maxAttempts.toLocaleString() }) }],
      };
    }

    const buddyName = name ?? unusedName();
    const slot = slugify(buddyName);

    if (loadCompanionSlot(slot)) {
      return {
        content: [{ type: "text", text: t("menagerie.slot_exists", { slot }) }],
      };
    }

    const companion: Companion = {
      bones,
      name: buddyName,
      personality: generatePersonality(bones, userId),
      hatchedAt: Date.now(),
      userId,
    };

    saveCompanionSlot(companion, slot);
    saveActiveSlot(slot);
    const hatching = t("menagerie.hatches", { name: buddyName });
    writeStatusState(companion, hatching);

    const card = renderCompanionCardMarkdown(
      companion.bones,
      companion.name,
      companion.personality,
      hatching,
    );

    return { content: [{ type: "text", text: card }] };
  },
);
