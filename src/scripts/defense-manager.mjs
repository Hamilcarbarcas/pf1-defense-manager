/* ============================================================
 * PF1 Defense Manager
 *
 * Defense entries on items and through the API: stacking,
 * conditional, and limited DR and energy resistance, chosen
 * types, critical immunity, hardness, and overrides, on top of
 * PF1's own defense fields. Temporary HP lives in temp-hp.mjs.
 * ============================================================ */

import { registerActorSection } from "./actor-section.mjs";
import { extendDamageWindow } from "./damage-window.mjs";
import {
  OVERRIDE, OVERRIDE_MODES, applyConditionImmunities, applyTo, critImmunitySources, defenseSources, restoreOwn,
} from "./engine.mjs";
import { buildTypeOptions, entryLabel, registerItemSection } from "./item-section.mjs";
import { MIGRATED_SETTING, migrateDefenses, migrateWorldOnce } from "./migrate.mjs";
import { describeWhen, entryWhen, isConditional } from "./per-hit.mjs";
import { MODULE_ID, getApiDefenses, getItemDefenses, isEntryEnabled } from "./shared.mjs";
import { tempHpApi } from "./temp-hp.mjs";

/* ============================================================
 * Public API
 * ============================================================ */

const toActor = (doc) => (doc?.documentName === "Actor" ? doc : doc?.actor ?? null);

class DefenseManagerAPI {
  /**
   * Add a defense entry via API (stored on actor flags).
   * @param {Actor} actor
   * @param {object} options
   * @param {string} options.id - Unique identifier for this entry
   * @param {string} options.source - Display name of the source
   * @param {string} options.category - "dr" | "eres" | "di" | "dv" | "hardness" | "critimm" | "ci" | "override"
   * @param {string|number} [options.amount="0"] - Amount or formula (e.g. "5", "@cl", "10 + @abilities.con.mod")
   * @param {string[]} [options.types=["",""]] - Type identifiers. For "override", `types[0]` is the
   *   DR or energy type it targets, "*" for any, or "-" for DR/— only.
   * @param {string} [options.mode] - For "override": "drBypass" | "drReduce" | "erBypass" | "erReduce"
   *   | "hardnessBypass" | "hardnessReduce"
   * @param {string|number} [options.max=""] - For a bypass override: the highest defense it ignores.
   *   Blank is no limit.
   * @param {string[]} [options.conditions=[]] - Condition ids, for category "ci" (see pf1.config.conditionTypes).
   *   Unrecognised strings are kept as custom entries, as on the native trait.
   * @param {boolean} [options.operator=true] - true=or, false=and (for DR)
   * @param {boolean} [options.stacking=false] - Whether this stacks
   * @param {boolean} [options.enabled=true] - Set false to park the entry without removing it
   */
  async add(actor, { id, source, category, amount = 0, types = ["", ""], conditions = [], operator = true, stacking = false, enabled = true, mode, max = "" } = {}) {
    if (!actor || !id || !category) throw new Error("actor, id, and category are required");
    if (category === OVERRIDE && !OVERRIDE_MODES.includes(mode)) {
      throw new Error(`override mode must be one of: ${OVERRIDE_MODES.join(", ")}`);
    }
    const current = getApiDefenses(actor);
    const existing = current.findIndex(e => e.id === id);
    const entry = { id, source, category, amount, types: [...types], conditions: [...conditions], operator, stacking, enabled };
    if (category === OVERRIDE) Object.assign(entry, { mode, max });
    if (existing >= 0) {
      current[existing] = entry;
    } else {
      current.push(entry);
    }
    await actor.setFlag(MODULE_ID, "apiDefenses", current);
  }

  /**
   * Remove an API defense entry by id.
   * @param {Actor} actor
   * @param {string} id
   */
  async remove(actor, id) {
    if (!actor || !id) return;
    const current = getApiDefenses(actor).filter(e => e.id !== id);
    await actor.setFlag(MODULE_ID, "apiDefenses", current);
  }

  /**
   * List all API defense entries on an actor.
   * @param {Actor} actor
   * @returns {object[]}
   */
  list(actor) {
    return getApiDefenses(actor);
  }

  /**
   * Clear all API defense entries.
   * @param {Actor} actor
   */
  async clear(actor) {
    await actor.unsetFlag(MODULE_ID, "apiDefenses");
  }

  /**
   * Work an actor's defenses out again now. Every change to the actor or its items already does.
   * @param {Actor} actor
   */
  async recalc(actor) {
    actor.reset();
    actor.render(false);
  }

  /**
   * Add the actor's entries to its prepared traits. PF1's characters and NPCs get this on their
   * own; an actor type from another module calls it from its data preparation, once its own DR
   * and ER have their amounts.
   * @param {Actor} actor
   */
  applyTo(actor) {
    applyTo(actor);
  }

  /**
   * Whether this actor is immune to critical hits.
   *
   * Read live from the active items and API entries; PF1 has no field for it.
   *
   * @param {Actor|TokenDocument|Token} actor - An actor, or anything carrying one.
   * @returns {boolean}
   */
  isCritImmune(actor) {
    return this.critImmunitySources(actor).length > 0;
  }

  /**
   * The names of everything granting this actor critical immunity, for a tooltip or a readout.
   *
   * @param {Actor|TokenDocument|Token} actor - An actor, or anything carrying one.
   * @returns {string[]} Empty when the actor is not crit-immune.
   */
  critImmunitySources(actor) {
    return critImmunitySources(toActor(actor));
  }

  /**
   * Which items (or API entries, by `source`) supply each defense the actor has, for a damage
   * readout. PF1's own item fields are included.
   *
   * `dr` and `eres` match `system.traits.dr` / `.eres` by amount and types; an "and" DR is one
   * row per type. A non-stacking defense names only the one that won; stacking ones name every
   * contributor.
   *
   * @param {Actor|TokenDocument|Token} actor - An actor, or anything carrying one.
   * @returns {{
   *   dr: { amount: number, types: string[], operator: boolean, sources: string[] }[],
   *   eres: { amount: number, types: string[], operator: boolean, sources: string[] }[],
   *   hardness: { amount: number, sources: string[] },
   *   di: Record<string, string[]>,
   *   dv: Record<string, string[]>,
   * } | null} Null for a vehicle, or an actor type without defenses.
   */
  defenseSources(actor) {
    return defenseSources(toActor(actor));
  }

  /**
   * Convert what the Foundry v13 version stored. A world does this once by itself.
   * @param {object} [options]
   * @param {boolean} [options.dryRun=true] Only report what would change.
   * @param {boolean} [options.packs=false] Include every unlocked Item and Actor compendium.
   * @returns {Promise<object[]>} One row per document.
   */
  migrate(options) {
    return migrateDefenses(options);
  }
}

/* ============================================================
 * Item Hints
 * ============================================================ */

/** The Granted Defenses section's own header icon. */
const HINT_ICON = "fa-solid fa-shield-halved";

/**
 * One mkah-pf1-item-hints icon per enabled entry, worded as its tab label
 * ("DR 10/magic vs ranged weapon"). Skipped when item-hints isn't active.
 */
function registerItemHint() {
  const ih = game.modules.get("mkah-pf1-item-hints");
  if (!ih?.active) return;
  let options; // the registries are settled by ready; built once, on first use
  ih.api.addHandler((actor, item) => {
    const hints = [];
    getItemDefenses(item).forEach((entry, index) => {
      if (!isEntryEnabled(entry)) return;
      options ??= buildTypeOptions();
      const when = isConditional(entry)
        ? ` ${game.i18n.format("DM.When.Vs", { what: describeWhen(entryWhen(entry)) })}`
        : "";
      hints.push(ih.api.HintClass.create("", [], { hint: `${entryLabel(entry, index, options)}${when}`, icon: HINT_ICON }));
    });
    return hints;
  });
}

/* ============================================================
 * Init
 * ============================================================ */

/**
 * PF1 has no hook after an actor's DR and ER are worked out, nor between its items being ready
 * and its condition immunities being used. §5.1
 */
function extendActorData() {
  const proto = pf1.models.actor.abstract.BaseCharacterModel.prototype;

  const finalize = proto._finalizeResistances;
  proto._finalizeResistances = function (...args) {
    guarded(restoreOwn, this.parent);
    finalize.apply(this, args);
    guarded(applyTo, this.parent);
  };

  const prepareFlags = proto._prepareChangeFlags;
  proto._prepareChangeFlags = function (...args) {
    guarded(applyConditionImmunities, this.parent);
    return prepareFlags.apply(this, args);
  };
}

/** A bad entry must not stop an actor from loading. */
function guarded(fn, actor) {
  try {
    fn(actor);
  } catch (err) {
    console.error(`${MODULE_ID} | defenses of ${actor?.name} failed`, err);
  }
}

Hooks.once("init", () => {
  game.settings.register(MODULE_ID, MIGRATED_SETTING, { scope: "world", config: false, type: Boolean, default: false });

  extendActorData();
  extendDamageWindow();
  registerItemSection();
  registerActorSection();

  const api = new DefenseManagerAPI();
  api.tempHp = tempHpApi;
  game.modules.get(MODULE_ID).api = api;
  game.defenseManager = api;
});

Hooks.once("ready", () => {
  registerItemHint();
  migrateWorldOnce().catch((err) => console.error(`${MODULE_ID} | migration failed`, err));
});
