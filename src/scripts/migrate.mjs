/* ============================================================
 * Moves over what the Foundry v13 version stored. DESIGN.md §5.4
 *
 * That version wrote each actor's totals into its traits. They
 * are calculated now, so a stored copy would never go away.
 * Plain entries move into PF1's own item fields.
 * ============================================================ */

import { CONDITION_IMMUNITY, entryConditions, hasNativeFields, isPlain } from "./engine.mjs";
import { MODULE_ID, getApiDefenses, getItemDefenses } from "./shared.mjs";

export const MIGRATED_SETTING = "stored-defenses-migrated";

/** Keys this module writes on an entry. One with others belongs to another module, which looks for it. */
const OWN_KEYS = new Set([
  "id", "name", "enabled", "category", "amount", "types", "operator", "stacking",
  "conditions", "mode", "max", "when", "limit", "choice",
]);

const LISTS = ["di", "dv", "ci"];
const RESISTANCES = ["dr", "eres"];

function canMove(entry) {
  if (!isPlain(entry) || !Object.keys(entry).every((key) => OWN_KEYS.has(key))) return false;
  const types = (entry.types ?? []).filter(Boolean);
  if (entry.category === CONDITION_IMMUNITY) return entryConditions(entry).length > 0;
  if (entry.category === "dr") return String(entry.amount ?? "").trim() !== "";
  if (entry.category === "eres") return types.length === 1 && String(entry.amount ?? "").trim() !== "";
  return types.length > 0;
}

/** One item's update, or null with nothing to move. pathfinder-db's exporters use it too (tools/pf1_v12.mjs). */
export function itemUpdate(item) {
  const entries = getItemDefenses(item);
  if (!entries.length || !hasNativeFields(item)) return null;
  const moved = entries.filter(canMove);
  if (!moved.length) return null;

  const system = item._source.system;
  const update = { _id: item.id };
  const add = (key, values) => (update[`system.${key}`] ??= [...(system[key] ?? [])]).push(...values);
  for (const entry of moved) {
    const types = (entry.types ?? []).filter(Boolean);
    if (RESISTANCES.includes(entry.category)) {
      const formula = String(entry.amount).trim();
      // PF1 stores "10/magic and silver" as two rows.
      const rows = entry.operator === false && types.length > 1 ? types.map((t) => [t]) : [types];
      add(entry.category, rows.map((r) => ({ formula, types: r })));
    } else {
      add(entry.category, entry.category === CONDITION_IMMUNITY ? entryConditions(entry) : types.slice(0, 1));
    }
  }
  for (const key of LISTS) {
    if (update[`system.${key}`]) update[`system.${key}`] = [...new Set(update[`system.${key}`])];
  }
  const kept = entries.filter((e) => !moved.includes(e));
  update[`flags.${MODULE_ID}.defenses`] = kept.length ? JSON.stringify(kept) : _del;
  return update;
}

const rowText = (r) => `${r.formula ?? ""}/${[...(r.types ?? [])].join(" or ") || "-"}`;

/** What an actor has stored in its defense traits, as text; empty when nothing. */
function storedDefenses(traits) {
  const parts = [];
  for (const key of RESISTANCES) if (traits[key]?.length) parts.push(`${key}: ${traits[key].map(rowText).join(", ")}`);
  for (const key of LISTS) if (traits[key]?.length) parts.push(`${key}: ${[...traits[key]].join(", ")}`);
  if (traits.hardness) parts.push(`hardness: ${traits.hardness}`);
  return parts.join("; ");
}

/** The update that empties an actor's stored defense traits. */
function clearUpdate(traits) {
  const update = {};
  for (const key of [...RESISTANCES, ...LISTS]) if (traits[key]?.length) update[`system.traits.${key}`] = [];
  if (traits.hardness) update["system.traits.hardness"] = 0;
  return update;
}

/**
 * Clear old totals and move plain entries, in the world and optionally in unlocked compendiums.
 * The world part runs only until it has been done once, and compendiums should be done only once:
 * a second run would clear DR typed on an actor since.
 *
 * @param {object} [options]
 * @param {boolean} [options.dryRun=true] Only report what would change.
 * @param {boolean} [options.packs=false] Include every unlocked Item and Actor compendium.
 * @returns {Promise<object[]>} One row per document. `check` rows are left alone: the actor has
 *   stored DR or energy resistance and no entries, so it was typed by hand or left behind.
 */
export async function migrateDefenses({ dryRun = true, packs = false } = {}) {
  if (!game.user.isGM) return [];
  const rows = [];
  /** World actors that had entries of ours, whose tokens can hold stale totals of their own. */
  const managed = new Set();

  const runItems = async (label, items, commit) => {
    const updates = [...items].map(itemUpdate).filter(Boolean);
    if (!updates.length) return;
    if (!dryRun) await commit(updates);
    rows.push({ document: label, change: "moved entries to PF1's fields", detail: `${updates.length} items` });
  };

  const runActor = async (label, actor, items = actor.items, baseManaged = false) => {
    const traits = actor._source.system?.traits;
    if (traits && actor.type !== "vehicle") {
      const stored = storedDefenses(traits);
      const ours = baseManaged || getApiDefenses(actor).length > 0 || actor.items.some((i) => getItemDefenses(i).length > 0);
      if (ours) managed.add(actor.id);
      if (stored && ours) {
        if (!dryRun) await actor.update(clearUpdate(traits), { render: false });
        rows.push({ document: label, change: "cleared stored totals", detail: stored });
      } else if (traits.dr?.length || traits.eres?.length) {
        rows.push({ document: label, change: "check", detail: stored });
      }
    }
    await runItems(label, items, (updates) => actor.updateEmbeddedDocuments("Item", updates, { render: false }));
  };

  if (!game.settings.get(MODULE_ID, MIGRATED_SETTING)) {
    for (const actor of game.actors) await runActor(`Actor: ${actor.name}`, actor);
    for (const scene of game.scenes) {
      for (const token of scene.tokens) {
        if (token.actorLink || !token.actor || !token.delta) continue;
        // Only what the token stores itself; the rest is its world actor's, done above.
        const own = new Set((token.delta._source.items ?? []).map((i) => i._id));
        if (!token.delta._source.system?.traits && !own.size) continue;
        const items = token.actor.items.filter((i) => own.has(i.id));
        await runActor(`Token: ${token.name} (${scene.name})`, token.actor, items, managed.has(token.actorId));
      }
    }
    await runItems("World items", game.items, (updates) => Item.implementation.updateDocuments(updates));
  }

  if (packs) {
    for (const pack of game.packs) {
      if (pack.locked || !["Item", "Actor"].includes(pack.documentName)) continue;
      const docs = await pack.getDocuments();
      if (pack.documentName === "Item") {
        await runItems(`Compendium: ${pack.collection}`, docs, (updates) =>
          Item.implementation.updateDocuments(updates, { pack: pack.collection })
        );
      } else {
        for (const actor of docs) await runActor(`Compendium: ${pack.collection} / ${actor.name}`, actor);
      }
    }
  }

  if (rows.length) console.table(rows);
  return rows;
}

/** Migrate this world the first time the active GM loads it, after PF1's own migration. */
export async function migrateWorldOnce() {
  if (!game.users.activeGM?.isSelf || game.settings.get(MODULE_ID, MIGRATED_SETTING)) return;
  if (pf1.migrations.check().need) {
    await new Promise((resolve) => {
      const id = Hooks.on("pf1.migration.finished", ({ scope } = {}) => {
        if (scope !== "world") return;
        Hooks.off("pf1.migration.finished", id);
        resolve();
      });
    });
  }
  const rows = await migrateDefenses({ dryRun: false });
  await game.settings.set(MODULE_ID, MIGRATED_SETTING, true);
  if (rows.length) console.log(`${MODULE_ID} | Moved stored defenses over; the table above lists each document.`);
}
