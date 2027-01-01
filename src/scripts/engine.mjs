/* ============================================================
 * The defense calculation. DESIGN.md §1, §4, §5
 *
 * Reads the entries on the actor's items and API flag and adds
 * their result to the actor's prepared traits. Nothing is ever
 * written to the actor.
 * ============================================================ */

import { MODULE_ID, getApiDefenses, getItemDefenses, isEntryEnabled, resolveAmount } from "./shared.mjs";
import {
  PER_HIT_CATEGORIES, describeWhen, entryWhen, isConditional, isLimited, matchesAttack, poolLeft, poolTag,
} from "./per-hit.mjs";

/* ---- Flag Data Structure ----
 *
 * Item flag: flags.pf1-defense-manager.defenses = [
 *   { name: "",  enabled: true, category: "dr",   amount: "5",   types: ["magic", ""], operator: true,  stacking: false },
 *   { name: "",  enabled: true, category: "eres", amount: "@cl", types: ["fire", ""],  operator: true,  stacking: false },
 *   { name: "",  enabled: true, category: "di",   amount: "0",   types: ["fire", ""],  operator: true,  stacking: false },
 *   { name: "",  enabled: true, category: "dv",   amount: "0",   types: ["cold", ""],  operator: true,  stacking: false },
 *   { name: "",  enabled: true, category: "critimm", amount: "0", types: ["", ""],     operator: true,  stacking: false },
 *   { name: "",  enabled: true, category: "ci",   conditions: ["bleed", "sleep"] },
 *   { name: "",  enabled: true, category: "override", mode: "drBypass", types: ["good", ""], max: "", amount: "0", stacking: false },
 *   { id: "k3Fq…", name: "", enabled: true, category: "dr", amount: "10", types: ["magic", ""], operator: true, stacking: false,
 *     when: { actions: ["rangedWeapon"], groups: [], baseTypes: [] }, limit: { amount: "min(100, 10 * @cl)", spent: "disable" } },
 * ]
 *
 * `when` and `limit` are judged per hit (DESIGN.md §4); `limit` counts on buffs only, and needs `id`.
 *
 * `name` is an optional label for the entry's tab; blank falls back to a summary
 * derived from the entry itself. `enabled` is opt-out: an entry without the key is enabled.
 *
 * Amount supports formulas: item entries resolve against the item's roll data (@class, @cl, @item),
 * API entries against the actor's.
 *
 * Actor flag: flags.pf1-defense-manager.apiDefenses = [
 *   { id: "unique-id", source: "Resist Energy", category: "eres", amount: "10", types: ["fire",""], operator: true, stacking: false },
 * ]
 */

/* Critical immunity.
 *
 * PF1 has no field for it, so an entry does two things:
 *
 *  1. Immunity to precision damage, which PF1 does have, is added to `system.traits.di`. Every
 *     creature immune to criticals in core PF1 is immune to precision by the same clause.
 *  2. The designation itself is read live off the entries by `isCritImmune()`.
 */
export const CRIT_IMMUNITY = "critimm";

/** The damage modifier a Critical Immunity entry adds to `system.traits.di`. */
const CRIT_IMMUNITY_DI_TYPE = "precision";

/* Condition immunity: the one category whose entry holds a list, `conditions: []`, of condition
 * ids and free text. */
export const CONDITION_IMMUNITY = "ci";

/** An entry's condition list, tolerating entries written before the field existed. */
export function entryConditions(entry) {
  const list = entry?.conditions;
  return Array.isArray(list) ? list.filter(Boolean) : [];
}

/* Defense overrides. DESIGN.md §1
 *
 * Weakens this creature's own defenses against every attack: Aura of Faith making attacks on
 * nearby enemies count as good, a curse that lowers fire resistance. Applied to the finished
 * list, PF1's own rows included, so the sheet and the damage window show what actually applies.
 *
 * Bypasses run before reductions, and a bypass's ceiling is compared against the defense as
 * stacked, before any reduction.
 */
export const OVERRIDE = "override";
export const OVERRIDE_MODES = ["drBypass", "drReduce", "erBypass", "erReduce", "hardnessBypass", "hardnessReduce"];

/** Override type matching every DR or ER entry. */
export const ANY_TYPE = "*";
/** Override type matching only untyped DR (DR/—). */
export const GENERIC_DR = "-";

/** "dr" | "er" | "hardness" */
export const overrideKind = (mode) => String(mode ?? "").replace(/(Bypass|Reduce)$/, "");
export const isBypassMode = (mode) => String(mode ?? "").endsWith("Bypass");

/** Does an override type select this (stacked) DR entry? */
function drMatches(entry, type) {
  const { types } = entry;
  if (type === ANY_TYPE) return true;
  if (type === GENERIC_DR) return types.length === 0;
  return types.includes(type);
}

const erMatches = (entry, type) => type === ANY_TYPE || entry.types[0] === type;

/**
 * One DR entry after a bypass: unchanged, narrowed, or gone (null).
 *
 * "Ignore DR/good" means the attack counts as good, which is what PF1's dialog would decide if
 * it really were: an "or" entry or a single-type entry falls entirely, while an "and" entry
 * still needs its other type overcome. DR 10/magic and good becomes DR 10/magic, but
 * DR 10/good or silver is gone, not DR 10/silver.
 */
function bypassDr(entry, type, max) {
  if (entry.amount > max || !drMatches(entry, type)) return entry;
  const { types } = entry;
  if (type === ANY_TYPE || type === GENERIC_DR || types.length < 2 || entry.operator) return null;
  return { ...entry, types: types.filter((t) => t !== type), operator: true };
}

/** Entries a bypass narrowed, or an "and" split into rows, can duplicate others: keep the highest. */
function mergeDuplicates(entries) {
  const byKey = new Map();
  for (const entry of entries) {
    const types = [...entry.types].sort();
    // A single type reads the same under either operator.
    const key = types.length < 2 ? types.join() : `${types.join()}|${entry.operator}`;
    const prior = byKey.get(key);
    if (!prior || entry.amount > prior.amount) byKey.set(key, entry);
  }
  return [...byKey.values()];
}

/** Highest ceiling per override type. A blank ceiling is no limit. */
function ceilingsByType(overrides) {
  const out = new Map();
  for (const o of overrides) {
    const type = o.types?.[0] ?? "";
    out.set(type, Math.max(out.get(type) ?? -Infinity, o._max));
  }
  return out;
}

/** Reduction per override type: highest non-stacking plus every stacking one. */
function totalsByType(overrides) {
  const groups = new Map();
  for (const o of overrides) {
    const type = o.types?.[0] ?? "";
    let g = groups.get(type);
    if (!g) groups.set(type, (g = { best: 0, stacked: 0 }));
    if (o.stacking) g.stacked += o._resolved;
    else g.best = Math.max(g.best, o._resolved);
  }
  return new Map([...groups].map(([type, g]) => [type, g.best + g.stacked]));
}

/** Lower every matching entry by each matching reduction; entries reduced to nothing drop. */
function reduceEach(entries, totals, matches) {
  if (!totals.size) return entries;
  return entries
    .map((entry) => {
      let amount = entry.amount;
      for (const [type, by] of totals) if (matches(entry, type)) amount -= by;
      return { ...entry, amount: Math.max(0, amount) };
    })
    .filter((entry) => entry.amount > 0);
}

function overrideDr(entries, overrides) {
  const bypass = ceilingsByType(overrides.filter((o) => o.mode === "drBypass"));
  let out = entries;
  if (bypass.size) {
    for (const [type, max] of bypass) out = out.map((e) => bypassDr(e, type, max)).filter(Boolean);
    out = mergeDuplicates(out);
  }
  return reduceEach(out, totalsByType(overrides.filter((o) => o.mode === "drReduce")), drMatches);
}

function overrideEr(entries, overrides) {
  const bypass = ceilingsByType(overrides.filter((o) => o.mode === "erBypass"));
  let out = entries;
  for (const [type, max] of bypass) out = out.filter((e) => !(erMatches(e, type) && e.amount <= max));
  return reduceEach(out, totalsByType(overrides.filter((o) => o.mode === "erReduce")), erMatches);
}

function overrideHardness(value, overrides) {
  const ceilings = [...ceilingsByType(overrides.filter((o) => o.mode === "hardnessBypass")).values()];
  if (ceilings.length && value <= Math.max(...ceilings)) return 0;
  let reduce = 0;
  for (const by of totalsByType(overrides.filter((o) => o.mode === "hardnessReduce")).values()) reduce += by;
  return Math.max(0, value - reduce);
}

/** Groups entries that compete or stack: same category, types, and operator. */
const defenseKey = (entry) => `${entry.category}|${[...entry.types].sort().join(",")}|${entry.operator}`;

/** Categories PF1 has its own item fields for. */
const NATIVE_CATEGORIES = new Set(["dr", "eres", "di", "dv", CONDITION_IMMUNITY]);

/** Whether PF1's own item fields can hold everything this entry says. §5.4 */
export function isPlain(entry) {
  return isEntryEnabled(entry)
    && NATIVE_CATEGORIES.has(entry?.category)
    && !entry.stacking
    && !isConditional(entry)
    && !String(entry.limit?.amount ?? "").trim()
    && !Array.isArray(entry.choice);
}

/** Whether this item's type has PF1's own defense fields. */
export const hasNativeFields = (item) => "dr" in (item.system?.schema?.fields ?? {});

/* ============================================================
 * Collecting
 * ============================================================ */

/** An entry ready to judge: amounts resolved, blank types dropped. */
function prepared(entry, doc, source, item) {
  const types = (Array.isArray(entry.types) ? entry.types : []).filter(Boolean);
  const max = String(entry.max ?? "").trim();
  return {
    ...entry,
    types,
    // One type reads the same under either operator.
    operator: types.length < 2 || entry.operator !== false,
    _resolved: resolveAmount(entry.amount, doc),
    // A blank ceiling is no limit.
    _max: max ? resolveAmount(max, doc) : Infinity,
    _source: source,
    _item: item,
  };
}

/** Every enabled entry on the actor's active items and API flag. */
function collectEntries(actor) {
  const out = [];
  for (const item of actor.items) {
    const defs = getItemDefenses(item);
    if (!defs.length || !item.isActive) continue;
    // Item roll data carries @class, @cl, and @item, which actor roll data lacks.
    for (const d of defs) if (isEntryEnabled(d)) out.push(prepared(d, item, item.name, item));
  }
  for (const d of getApiDefenses(actor)) {
    if (isEntryEnabled(d)) out.push(prepared(d, actor, d.source || d.id, null));
  }
  return out;
}

/**
 * The actor's own DR, ER, and hardness from before `applyTo` changed them, and the traits object
 * they were on. §5.2
 * @type {WeakMap<Actor, { traits: object, dr: object[], eres: object[], hardness: number }>}
 */
const ownTraits = new WeakMap();

function readOwn(actor) {
  const traits = actor.system.traits ?? {};
  return ownTraits.get(actor)
    ?? { traits, dr: traits.dr ?? [], eres: traits.eres ?? [], hardness: Number(traits.hardness) || 0 };
}

/** Undo the last `applyTo`, for data prepared again without a reset: stacking would add twice. */
export function restoreOwn(actor) {
  const own = ownTraits.get(actor);
  if (!own) return;
  ownTraits.delete(actor);
  const traits = actor.system?.traits;
  if (traits !== own.traits) return;
  for (const key of ["dr", "eres", "hardness"]) if (traits[key] !== undefined) traits[key] = own[key];
}

/** PF1's DR or ER rows as entries. */
const ownEntries = (actor, kind) => readOwn(actor)[kind].map((row) => ({
  category: kind,
  types: [...(row.types ?? [])].filter(Boolean),
  operator: true,
  stacking: false,
  _resolved: Number(row.amount) || 0,
  _source: row.item?.name ?? "",
  _item: row.item ?? null,
}));

/** Judged per hit rather than added to the trait. DESIGN.md §4.1 */
const isPerHit = (e) => PER_HIT_CATEGORIES.has(e.category) && (isConditional(e) || isLimited(e._item, e));

/* ============================================================
 * Stacking
 * ============================================================ */

/**
 * One entry per group: the highest non-stacking amount plus every stacking one.
 * @returns {{ category: string, amount: number, types: string[], operator: boolean, sources: string[], item: Item|null }[]}
 */
function applyStackingRules(entries) {
  const groups = new Map();
  for (const entry of entries) {
    const key = defenseKey(entry);
    let group = groups.get(key);
    if (!group) groups.set(key, (group = { best: null, stacking: [] }));
    if (entry.stacking) group.stacking.push(entry);
    else if (!group.best || entry._resolved > group.best._resolved) group.best = entry;
  }

  return [...groups.values()].map(({ best, stacking }) => {
    const counted = best ? [best, ...stacking] : stacking;
    const { category, types, operator } = counted[0];
    const sources = counted.filter((e) => e._source && e._resolved > 0).map((e) => e._source);
    return {
      category,
      types: [...types],
      operator,
      amount: counted.reduce((sum, e) => sum + e._resolved, 0),
      sources: [...new Set(sources)],
      item: counted.find((e) => e._item)?._item ?? null,
    };
  });
}

const weaken = (entries, kind, overrides) => (kind === "dr" ? overrideDr : overrideEr)(entries, overrides);

/** "And" entries as one row per type, the way PF1 stores them. */
function splitAnd(entries) {
  const out = entries.flatMap((e) => (e.operator ? [e] : e.types.map((t) => ({ ...e, types: [t], operator: true }))));
  return mergeDuplicates(out);
}

/** An entry as one of PF1's own resistance rows. */
const toRow = (e) => ({
  types: new Set(e.types),
  formula: String(e.amount),
  amount: e.amount,
  ...(e.item ? { item: e.item } : {}),
});

/** Names granting an immunity or vulnerability, per damage type. */
function sourcesByType(actor, key, entries) {
  const out = {};
  const add = (type, name) => {
    if (!type || !name) return;
    const list = (out[type] ??= []);
    if (!list.includes(name)) list.push(name);
  };
  for (const item of actor.items) {
    if (item.system[key]?.total?.size && item.isActive) for (const type of item.system[key].total) add(type, item.name);
  }
  for (const e of entries) add(e.types[0], e._source);
  return out;
}

/* ============================================================
 * Applying
 * ============================================================ */

/** Everything the actor's traits end up as, and where each part came from. */
function computeDefenses(actor, entries) {
  const of = (category) => entries.filter((e) => e.category === category && !isPerHit(e));
  const overrides = of(OVERRIDE);
  const resistances = (kind) => weaken(applyStackingRules([...ownEntries(actor, kind), ...of(kind)]), kind, overrides);

  const dr = resistances("dr");
  const eres = resistances("eres");
  const crit = of(CRIT_IMMUNITY).map((e) => ({ ...e, types: [CRIT_IMMUNITY_DI_TYPE] }));
  const di = [...of("di"), ...crit];
  const dv = of("dv");

  const typed = { category: "hardness", types: [], operator: true, stacking: false, _resolved: readOwn(actor).hardness };
  const [hardness] = applyStackingRules([typed, ...of("hardness")]);

  return { dr, eres, di, dv, hardness: { amount: overrideHardness(hardness.amount, overrides), sources: hardness.sources } };
}

/** Add an id to one of PF1's Trait objects; unknown ids are custom text. */
function addToTrait(trait, id) {
  if (!trait?.standard || !id) return;
  (trait.labels?.[id] ? trait.standard : trait.custom).add(id);
}

/**
 * Add the actor's entries to its prepared DR, ER, immunities, vulnerabilities, and hardness. For
 * use during data preparation, after the actor's own DR and ER have their amounts. §5.1
 */
export function applyTo(actor) {
  if (!actor) return;
  restoreOwn(actor);
  const traits = actor.system?.traits;
  if (!traits || actor.type === "vehicle") return;
  // A row worth 0, such as DR a formula grants at a later level, isn't a defense.
  const granted = (rows) => rows.filter((row) => row.amount > 0);
  const entries = collectEntries(actor);
  if (!entries.length) {
    for (const key of ["dr", "eres"]) if (traits[key]?.some((row) => !(row.amount > 0))) traits[key] = granted(traits[key]);
    return;
  }

  ownTraits.set(actor, readOwn(actor));
  const built = computeDefenses(actor, entries);
  if (traits.dr) traits.dr = granted(splitAnd(built.dr).map(toRow));
  if (traits.eres) traits.eres = granted(built.eres.map(toRow));
  for (const e of built.di) addToTrait(traits.di, e.types[0]);
  for (const e of built.dv) addToTrait(traits.dv, e.types[0]);
  if (traits.hardness !== undefined) traits.hardness = built.hardness.amount;
}

/**
 * Add condition immunities from items to the actor, before PF1 drops the conditions it is immune
 * to. PF1 adds its own item immunities too late for that, so they are included. §5.3
 */
export function applyConditionImmunities(actor) {
  const ci = actor?.system?.traits?.ci;
  if (!ci?.standard) return;
  const addEntries = (list) => {
    for (const e of list) {
      if (e.category === CONDITION_IMMUNITY && isEntryEnabled(e)) for (const id of entryConditions(e)) addToTrait(ci, id);
    }
  };
  for (const item of actor.items) {
    const own = item.system.ci?.total;
    const entries = getItemDefenses(item);
    if (!(own?.size || entries.length) || !item.isActive) continue;
    if (own) for (const id of own) addToTrait(ci, id);
    addEntries(entries);
  }
  addEntries(getApiDefenses(actor));
}

/* ============================================================
 * Per hit. DESIGN.md §4
 * ============================================================ */

/** A per-hit entry on its own, after overrides; null when bypassed or reduced away. */
const soloEntry = (entry, kind, overrides) => weaken(applyStackingRules([entry]), kind, overrides)[0] ?? null;

const vs = (entry) => game.i18n.format("DM.When.Vs", { what: describeWhen(entryWhen(entry)) });

/**
 * The actor's DR or ER rows for one attack: matching conditional entries stack with the rest,
 * limited entries stay rows of their own. Null when the actor has no per-hit entry. §4.1
 *
 * @param {Actor} actor
 * @param {object|null} action The attacking action; null when unknown.
 * @param {"dr"|"eres"} kind
 * @returns {object[]|null} PF1 resistance rows, with `dmSources` and, where they apply, `dmOff`,
 *   `dmNote`, and `dmPool`.
 */
export function perHitDefenses(actor, action, kind) {
  if (!actor || actor.type === "vehicle") return null;
  const allEntries = collectEntries(actor);
  const mine = allEntries.filter((e) => e.category === kind);
  if (!mine.some(isPerHit)) return null;

  const overrides = allEntries.filter((e) => e.category === OVERRIDE);
  const stacked = ownEntries(actor, kind);
  const unknown = [];
  const limited = [];
  for (const e of mine) {
    const conditional = isConditional(e);
    // §4.2: an attack that is known and doesn't match leaves the entry out.
    if (conditional && action && !matchesAttack(entryWhen(e), action)) continue;
    const off = conditional && !action;
    if (isLimited(e._item, e)) limited.push({ e, off });
    else if (off) unknown.push(e);
    else stacked.push(e);
  }

  const rows = [];
  const push = (entries, tags = {}) => {
    for (const e of splitAnd(entries)) rows.push({ ...toRow(e), dmSources: e.sources ?? [], ...tags });
  };

  push(weaken(applyStackingRules(stacked), kind, overrides));
  for (const e of unknown) {
    const solo = soloEntry(e, kind, overrides);
    if (solo) push([solo], { dmOff: true, dmNote: vs(e) });
  }
  for (const { e, off } of limited) {
    const solo = soloEntry(e, kind, overrides);
    const left = poolLeft(e._item, e);
    if (!solo || left <= 0) continue;
    push([{ ...solo, amount: Math.min(solo.amount, left) }], {
      dmOff: off,
      dmNote: `${e._item.name}, ${game.i18n.format("DM.Pool.Left", { left })}`,
      dmPool: poolTag(e._item, e, solo.amount),
    });
  }
  return rows;
}

const typeName = (id) => {
  const type = pf1.registry.damageTypes.get(id) ?? pf1.registry.materials.get(id);
  return type?.shortName || type?.name || game.i18n.localize(pf1.config.damageResistances[id] ?? id);
};

/**
 * The per-hit entries as text for the actor sheet: "10/magic vs ranged weapon", "10/adamantine
 * (37 left)". A spent pool is left out. §4.1
 *
 * @param {Actor} actor
 * @param {"dr"|"eres"} kind
 * @returns {string[]}
 */
export function perHitLines(actor, kind) {
  const allEntries = collectEntries(actor);
  const overrides = allEntries.filter((e) => e.category === OVERRIDE);
  const lines = [];
  for (const e of allEntries) {
    if (e.category !== kind || !isPerHit(e)) continue;
    const solo = soloEntry(e, kind, overrides);
    if (!solo) continue;
    const names = solo.types.map(typeName);
    const and = ` ${game.i18n.localize("DM.Operator.And")} `;
    let line = pf1.utils.internal.formatResistanceEntry(solo.amount, solo.operator ? names : [names.join(and)], kind);
    if (isConditional(e)) line += ` ${vs(e)}`;
    if (isLimited(e._item, e)) {
      const left = poolLeft(e._item, e);
      if (left <= 0) continue;
      line += ` (${game.i18n.format("DM.Pool.Left", { left })})`;
    }
    lines.push(line);
  }
  return lines;
}

/* ============================================================
 * Reading
 * ============================================================ */

/** Which items supply each defense; the shape is documented on the API's `defenseSources`. */
export function defenseSources(actor) {
  if (!actor?.system?.traits || actor.type === "vehicle") return null;
  const built = computeDefenses(actor, collectEntries(actor));
  const resistance = ({ amount, types, operator, sources }) => ({ amount, types, operator, sources });
  return {
    dr: splitAnd(built.dr).map(resistance),
    eres: built.eres.map(resistance),
    hardness: built.hardness,
    di: sourcesByType(actor, "di", built.di),
    dv: sourcesByType(actor, "dv", built.dv),
  };
}

/** Names of everything granting this actor critical immunity. */
export function critImmunitySources(actor) {
  if (!actor) return [];
  const isCrit = (e) => e?.category === CRIT_IMMUNITY && isEntryEnabled(e);
  return [
    ...actor.items.filter((item) => getItemDefenses(item).some(isCrit) && item.isActive).map((item) => item.name),
    ...getApiDefenses(actor).filter(isCrit).map((e) => e.source || e.id),
  ];
}
