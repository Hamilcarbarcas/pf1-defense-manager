/* ============================================================
 * The Granted Defenses section on the item sheet, and the
 * prompt for chosen types.
 * ============================================================ */

import { makeCollapsible } from "../common/sheet/collapse.mjs";
import { registerSheetSection } from "../common/sheet/inject.mjs";
import {
  ANY_TYPE, CONDITION_IMMUNITY, CRIT_IMMUNITY, GENERIC_DR, OVERRIDE, OVERRIDE_MODES,
  entryConditions, hasNativeFields, isBypassMode, isPlain, overrideKind,
} from "./engine.mjs";
import {
  ACTION_FILTERS, LIMIT_CATEGORIES, SPENT_MODES, WHEN_CATEGORIES,
  entryWhen, isConditional, isLimited, poolLeft, poolSize, spentMode,
} from "./per-hit.mjs";
import { MODULE_ID, getItemDefenses, isEntryEnabled } from "./shared.mjs";
import { LOCK_UNITS, TEMP_HP, newTempHpFields, tempHpEntryKey, tempHpEntryLabel } from "./temp-hp.mjs";

const TEMPLATE_PATH = `modules/${MODULE_ID}/src/templates/defense-entries.hbs`;

/** Item types that can hold defenses. */
const ITEM_TYPES = new Set(["buff", "feat", "class", "race", "equipment", "weapon", "attack"]);

/**
 * Replace the defenses flag whole, as a JSON string, so Foundry never merges two lists.
 *
 * `render: false` saves without redrawing the sheet, for edits the section reflects itself.
 */
async function setItemDefenses(item, defenses, { render = true } = {}) {
  await item.update({ [`flags.${MODULE_ID}.defenses`]: JSON.stringify(defenses) }, { render });
}

/* Chosen types. DESIGN.md §2
 *
 * An Energy Resist, Damage Immunity, or Damage Vulnerability entry can carry `choice: [type, …]`,
 * the types it may take. Its own `types[0]` is the fallback. The item asks once, right after it is
 * created on an actor, then is stamped `choicesMade` so copies keep their pick.
 */
const CHOICE_CATEGORIES = new Set(["eres", "di", "dv"]);
const CHOICE_STAMP = "choicesMade";

/** An entry's allowed types, or [] when it is not a choice. */
function entryChoice(entry) {
  if (!CHOICE_CATEGORIES.has(entry?.category) || !Array.isArray(entry.choice)) return [];
  return entry.choice.filter(Boolean);
}

export function buildTypeOptions() {
  const damageTypes = [];
  const energyTypes = [];
  const drTypes = [];

  // DR bypass types from registry: physical damage types, damageResistances config, and materials
  const reg = pf1.registry.damageTypes;
  if (reg) {
    for (const dt of reg) {
      const id = dt.id ?? dt._id;
      const label = dt.name ?? id;
      const cat = dt.category?.toLowerCase?.() ?? "";

      // Modifiers (precision, nonlethal, areaOfEffect) carry no category, so they
      // fall out of the energy/physical lists below on their own. They belong in
      // damageTypes though: immunity to precision damage or nonlethal is real, and
      // core PF1 offers them in its own DI/DV selector.
      damageTypes.push({ id, label });

      if (cat === "energy") {
        energyTypes.push({ id, label });
      }

      // DR gets physical category types (bludgeoning, piercing, slashing, plus any custom physical)
      if (cat === "physical") {
        drTypes.push({ id, label });
      }
    }
  }

  // DR alignment/special types from config
  const drIds = new Set(drTypes.map(t => t.id));
  for (const [id, label] of Object.entries(pf1.config.damageResistances ?? {})) {
    if (!drIds.has(id)) {
      drTypes.push({ id, label: game.i18n.localize(label) });
      drIds.add(id);
    }
  }

  // DR materials from registry
  const matReg = pf1.registry.materials;
  if (matReg) {
    for (const mat of matReg) {
      const matId = mat.id ?? mat._id;
      if (mat.dr && !mat.treatedAs && !drIds.has(matId)) {
        drTypes.push({ id: matId, label: mat.shortName || mat.name });
        drIds.add(matId);
      }
    }
  }

  // Add epic/magic as special DR types if not already present
  if (!drIds.has("epic")) drTypes.push({ id: "epic", label: game.i18n.localize("DM.DrType.Epic") });
  if (!drIds.has("magic")) drTypes.push({ id: "magic", label: game.i18n.localize("DM.DrType.Magic") });

  const { compare } = pf1.utils.i18n.sortCollator;
  for (const list of [drTypes, damageTypes, energyTypes]) list.sort((a, b) => compare(a.label, b.label));

  return { damageTypes, energyTypes, drTypes, conditionChoices: buildConditionChoices() };
}

/**
 * The condition choices the selector offers, id → label, sorted by label the way the actor
 * sheet's own condition immunity selector presents them.
 *
 * `pf1.config.conditionTypes` is localized in place at startup; localize() is a no-op on an
 * already-translated string and covers the case where it is not.
 *
 * @returns {Record<string, string>}
 */
function buildConditionChoices() {
  const { compare } = pf1.utils.i18n.sortCollator;
  return Object.fromEntries(
    Object.entries(pf1.config.conditionTypes ?? {})
      .map(([id, label]) => [id, game.i18n.localize(label)])
      .sort(([, a], [, b]) => compare(a, b))
  );
}

/** Human label for a stored type id, searched across every option list. */
function typeLabel(id, options) {
  if (!id) return "";
  for (const list of [options.drTypes, options.energyTypes, options.damageTypes]) {
    const hit = list.find((t) => t.id === id);
    if (hit) return hit.label;
  }
  return id;
}

/**
 * Tab label for an entry: the user's own name if they gave one, otherwise a
 * summary read off the entry ("DR 5/magic", "Immune: fire", …). Recomputed
 * live as fields change.
 *
 * @param {object} entry
 * @param {number} index Position in the list, for the unconfigured fallback.
 * @param {object} options Output of buildTypeOptions().
 * @returns {string}
 */
export function entryLabel(entry, index, options) {
  const named = String(entry?.name ?? "").trim();
  if (named) return named;

  const amount = String(entry?.amount ?? "").trim();
  const t0 = typeLabel(entry?.types?.[0], options);
  const t1 = typeLabel(entry?.types?.[1], options);
  const fallback = game.i18n.format("DM.Tab.Unset", { n: index + 1 });

  switch (entry?.category) {
    case "dr": {
      const op = game.i18n.localize(entry.operator ? "DM.Operator.Or" : "DM.Operator.And");
      const bypass = [t0, t1].filter(Boolean).join(` ${op} `) || "—";
      return `${game.i18n.localize("DM.Tab.Dr")} ${amount || 0}/${bypass}`;
    }
    case "eres":
      return `${game.i18n.localize("DM.Tab.Eres")} ${amount || 0}${t0 ? ` ${t0}` : ""}`;
    case "di":
      return t0 ? `${game.i18n.localize("DM.Tab.Di")}: ${t0}` : fallback;
    case "dv":
      return t0 ? `${game.i18n.localize("DM.Tab.Dv")}: ${t0}` : fallback;
    case "hardness":
      return `${game.i18n.localize("DM.Tab.Hardness")} ${amount || 0}`;
    case CRIT_IMMUNITY:
      return game.i18n.localize("DM.Tab.CritImm");
    case CONDITION_IMMUNITY: {
      const head = game.i18n.localize("DM.Tab.Ci");
      const picked = entryConditions(entry).map((c) => options.conditionChoices?.[c] ?? c);
      // The tab strip ellipsizes, so the whole list can go in.
      return picked.length ? `${head}: ${picked.join(", ")}` : head;
    }
    case OVERRIDE:
      return overrideLabel(entry, options);
    case TEMP_HP:
      return tempHpEntryLabel(entry);
    default:
      return fallback;
  }
}

/** "Ignore DR/good", "Ignore hardness up to 19", "ER fire −10". */
function overrideLabel(entry, options) {
  const kind = overrideKind(entry.mode);
  const type = entry.types?.[0] ?? "";
  let what;
  if (kind === "dr") {
    what = type === ANY_TYPE ? game.i18n.localize("DM.Tab.Dr")
      : type === GENERIC_DR ? `${game.i18n.localize("DM.Tab.Dr")}/—`
      : `${game.i18n.localize("DM.Tab.Dr")}/${typeLabel(type, options)}`;
  } else if (kind === "er") {
    what = type === ANY_TYPE ? game.i18n.localize("DM.Tab.Eres")
      : `${game.i18n.localize("DM.Tab.Eres")} ${typeLabel(type, options)}`;
  } else {
    what = game.i18n.localize("DM.Tab.Hardness");
  }

  if (!isBypassMode(entry.mode)) {
    return game.i18n.format("DM.Tab.OverrideReduce", { what, amount: String(entry.amount ?? "").trim() || 0 });
  }
  const max = String(entry.max ?? "").trim();
  return max
    ? game.i18n.format("DM.Tab.OverrideBypassUpTo", { what, max })
    : game.i18n.format("DM.Tab.OverrideBypass", { what });
}

/** Type choices for an override's mode, with the current one marked. Hardness has none. */
function overrideTypeChoices(entry, options) {
  const kind = overrideKind(entry.mode);
  const current = entry.types?.[0] ?? "";
  let list;
  if (kind === "dr") {
    list = [
      { id: ANY_TYPE, label: game.i18n.localize("DM.Override.AnyType") },
      { id: GENERIC_DR, label: game.i18n.localize("DM.Override.GenericDr") },
      ...options.drTypes,
    ];
  } else if (kind === "er") {
    list = [{ id: ANY_TYPE, label: game.i18n.localize("DM.Override.AnyType") }, ...options.energyTypes];
  } else {
    return [];
  }
  return list.map((t) => ({ ...t, selected: t.id === current }));
}

/** Default type when an override switches to a mode. */
function defaultOverrideType(mode) {
  const kind = overrideKind(mode);
  return kind === "dr" ? "magic" : kind === "er" ? "fire" : "";
}

/**
 * Which controls a category's panel needs.
 *
 * @param {string} category
 * @param {string} [mode] Override mode, for category "override".
 */
function panelFields(category, mode) {
  const bare = category === CRIT_IMMUNITY || category === CONDITION_IMMUNITY;
  const override = category === OVERRIDE;
  // Temp HP has an amount and its own controls; nothing to type or stack.
  if (category === TEMP_HP) {
    return {
      showTypes: false, showAmount: true, amountBefore: false, amountAfter: true,
      showStacking: false, showMax: false, isOverride: false, isCritImmunity: false,
      isConditionImmunity: false, isTempHp: true,
    };
  }
  // A bypass has a ceiling instead of an amount, and nothing to stack.
  const bypass = override && isBypassMode(mode);
  // Immunity / vulnerability are all-or-nothing, so no amount to enter.
  const showAmount = category !== "di" && category !== "dv" && !bare && !bypass;
  return {
    showTypes: category !== "hardness" && !bare && !override,
    showAmount,
    // DR reads amount first, as it is written: DR 10/magic.
    amountBefore: showAmount && category === "dr",
    amountAfter: showAmount && category !== "dr",
    // Nothing to stack: the entry is a designation or a list, not a quantity.
    showStacking: !bare && !bypass,
    showMax: bypass,
    isOverride: override,
    isCritImmunity: category === CRIT_IMMUNITY,
    isConditionImmunity: category === CONDITION_IMMUNITY,
  };
}

/** The types a choosable category picks from: energy for resistance, any damage type otherwise. */
function choiceTypeList(category, options) {
  return category === "eres" ? options.energyTypes : options.damageTypes;
}

/**
 * Panel data for the chosen-type controls.
 *
 * @param {object} entry
 * @param {object} options Output of buildTypeOptions().
 * @param {boolean} owned Whether the item is on an actor, where a pick can be made again.
 */
function choiceFields(entry, options, owned) {
  const canChoose = CHOICE_CATEGORIES.has(entry.category);
  const chooseOn = canChoose && Array.isArray(entry.choice);
  const allowed = new Set(entryChoice(entry));
  return {
    canChoose,
    chooseOn,
    rechoose: chooseOn && owned && allowed.size > 0,
    choiceTypes: chooseOn
      ? choiceTypeList(entry.category, options).map((t) => ({ ...t, checked: allowed.has(t.id) }))
      : [],
  };
}

/** Panel data for a Temporary HP entry's controls. DESIGN.md §3.5 */
function tempHpFields(item, entry) {
  if (entry.category !== TEMP_HP) return {};
  const lock = entry.lock ?? {};
  const pick = (ids, current, prefix) => ids.map((id) => ({
    id, label: game.i18n.localize(`${prefix}.${id}`), selected: id === current,
  }));
  return {
    keyPlaceholder: tempHpEntryKey(item, { ...entry, key: "" }),
    lastsChoices: pick(["active", "spent"], entry.lasts ?? "active", "DM.TempHp.Lasts"),
    lockValue: Number(lock.value) || 0,
    lockUnits: pick(Object.keys(LOCK_UNITS), lock.unit ?? "minute", "DM.TempHp.Unit"),
    lockFroms: pick(["end", "grant"], lock.from ?? "end", "DM.TempHp.From"),
    lockOn: (Number(lock.value) || 0) > 0,
  };
}

/** Panel data for the conditions and absorption limit. DESIGN.md §4.6 */
function perHitFields(item, entry) {
  const fields = {};
  if (WHEN_CATEGORIES.has(entry.category)) {
    const when = entryWhen(entry);
    fields.showWhen = true;
    fields.whenOn = isConditional(entry);
    fields.whenActions = Object.keys(ACTION_FILTERS).map((id) => ({
      id, label: game.i18n.localize(`DM.When.Action.${id}`), checked: when.actions.includes(id),
    }));
    fields.whenGroups = Object.entries(pf1.config.weaponGroups ?? {}).map(([id, label]) => ({
      id, label: game.i18n.localize(label), checked: when.groups.includes(id),
    }));
    fields.whenBaseTypes = when.baseTypes.join(", ");
  }
  if (item.type === "buff" && LIMIT_CATEGORIES.has(entry.category)) {
    fields.showLimit = true;
    fields.limitAmount = entry.limit?.amount ?? "";
    fields.limitOn = isLimited(item, entry);
    fields.spentChoices = SPENT_MODES.map((id) => ({
      id, label: game.i18n.localize(`DM.Pool.When.${id}`), selected: id === spentMode(entry),
    }));
    if (fields.limitOn && item.actor) {
      fields.poolText = `${poolLeft(item, entry)} / ${poolSize(item, entry)}`;
    }
  }
  return fields;
}

/** A freshly added entry. */
function newEntry() {
  return { name: "", enabled: true, category: "dr", amount: "5", types: ["magic", ""], operator: true, stacking: false };
}


/* ============================================================
 * Condition picker
 * ============================================================ */

/**
 * PF1's trait selector pointed at one entry instead of a document field: `initial` fills it and
 * `onSave` gets the result. Built on first use, since `pf1` does not exist when this file loads.
 */
let ConditionSelector = null;

function getConditionSelector() {
  ConditionSelector ??= class DefenseConditionSelector extends pf1.applications.TraitSelector {
    static DEFAULT_OPTIONS = {
      form: { handler: DefenseConditionSelector._saveConditions },
    };

    /** @override The path given to the base class points at nothing. */
    _initialize() {
      super._initialize();
      const known = new Set(this.options.choices.map((c) => c.value));
      for (const id of this.options.initial ?? []) (known.has(id) ? this._trait.standard : this._trait.custom).add(id);
    }

    /** @this {DefenseConditionSelector} */
    static async _saveConditions(_event, _form, formData) {
      const { choices } = foundry.utils.expandObject(formData.object);
      const picked = new Set(Object.values(choices ?? {}).filter((c) => c?.length)).union(this._trait.custom);
      if (picked.equals(new Set(this.options.initial))) return;
      await this.options.onSave([...picked]);
    }
  };
  return ConditionSelector;
}

function openConditionPicker(item, index) {
  // One window per entry, so two entries on one item don't share it.
  const id = `dm-ci-${item.uuid.replaceAll(".", "-")}-${index}`;
  const open = foundry.applications.instances.get(id);
  if (open) return void open.bringToFront();

  new (getConditionSelector())({
    id,
    document: item,
    name: `flags.${MODULE_ID}.__conditions`,
    subject: "conditionTypes",
    title: game.i18n.localize("DM.Field.Conditions"),
    hasCustom: true,
    choices: Object.entries(buildConditionChoices()).map(([value, label]) => ({ value, label })),
    initial: entryConditions(getItemDefenses(item)[index]),
    onSave: async (conditions) => {
      const current = getItemDefenses(item);
      if (!current[index]) return;
      current[index].conditions = conditions;
      await setItemDefenses(item, current);
    },
  }).render({ force: true });
}

/* ============================================================
 * Section
 * ============================================================ */

/** Which entry's tab is open, per window. */
const activeTabs = new WeakMap();

function rememberTab(app, index) {
  if (!activeTabs.has(app)) app.addEventListener("close", () => activeTabs.delete(app), { once: true });
  activeTabs.set(app, index);
}

/** The open tab, kept in range as the list shrinks; -1 with no entries. */
function activeTab(app, count) {
  const index = activeTabs.get(app) ?? 0;
  return index >= 0 && index < count ? index : count ? 0 : -1;
}

async function renderSection(app) {
  const item = app.item;
  const typeOptions = buildTypeOptions();
  const native = hasNativeFields(item);
  return foundry.applications.handlebars.renderTemplate(TEMPLATE_PATH, {
    defenses: getItemDefenses(item).map((d, i) => ({
      ...d,
      enabled: isEntryEnabled(d),
      label: entryLabel(d, i, typeOptions),
      conditionTags: entryConditions(d).map((c) => ({ id: c, label: typeOptions.conditionChoices[c] ?? c })),
      overrideModes: OVERRIDE_MODES.map((id) => ({
        id,
        label: game.i18n.localize(`DM.Override.${id}`),
        selected: id === d.mode,
      })),
      overrideTypes: d.category === OVERRIDE ? overrideTypeChoices(d, typeOptions) : [],
      // PF1's own field covers a plain entry, and every condition immunity.
      showNative: native && isPlain(d),
      showCi: !native || d.category === CONDITION_IMMUNITY,
      ...panelFields(d.category, d.mode),
      ...choiceFields(d, typeOptions, !!item.actor),
      ...tempHpFields(item, d),
      ...perHitFields(item, d),
    })),
    // Temp HP is granted when a buff turns on; nothing else has that moment.
    isBuff: item.type === "buff",
    ...typeOptions,
  });
}

/** Reset an entry's fields when its category changes. */
function switchCategory(entry, category) {
  entry.category = category;
  // Allowed types belong to the old category's list.
  delete entry.choice;
  if (category !== OVERRIDE) {
    delete entry.mode;
    delete entry.max;
  }
  if (category !== TEMP_HP) {
    delete entry.key;
    delete entry.lasts;
    delete entry.lock;
  }
  if (!WHEN_CATEGORIES.has(category)) delete entry.when;
  if (!LIMIT_CATEGORIES.has(category)) delete entry.limit;

  switch (category) {
    case TEMP_HP:
      Object.assign(entry, { amount: "0", types: ["", ""], stacking: false }, newTempHpFields());
      break;
    case OVERRIDE:
      entry.mode = OVERRIDE_MODES[0];
      Object.assign(entry, { types: [defaultOverrideType(entry.mode), ""], amount: "0", max: "" });
      break;
    case "di":
    case "dv":
      Object.assign(entry, { amount: "0", types: ["fire", ""] });
      break;
    case CONDITION_IMMUNITY:
      Object.assign(entry, { amount: "0", types: ["", ""] });
      entry.conditions ??= [];
      break;
    case "hardness":
    case CRIT_IMMUNITY:
      Object.assign(entry, { amount: "0", types: ["", ""] });
      break;
    case "eres":
      Object.assign(entry, { types: ["fire", ""], operator: true });
      break;
    default:
      Object.assign(entry, { types: ["magic", ""], operator: true });
  }
}

/**
 * Put one field's new value on its entry.
 * @returns {boolean|null} Whether the section has to be drawn again; null for a field it doesn't know.
 */
function applyField(item, entry, el, typeOptions) {
  const lockWith = (part) => ({ ...newTempHpFields().lock, ...entry.lock, ...part });
  switch (el.dataset.dm) {
    case "type":
      switchCategory(entry, el.value);
      return true;
    case "mode":
      entry.mode = el.value;
      entry.types = [defaultOverrideType(el.value), ""];
      return true;
    case "max":
    case "amount":
    case "lasts":
      entry[el.dataset.dm] = el.value;
      return false;
    case "name":
    case "key":
      entry[el.dataset.dm] = String(el.value).trim();
      return false;
    case "enabled":
    case "stacking": {
      const was = isPlain(entry);
      entry[el.dataset.dm] = el.checked;
      return was !== isPlain(entry);
    }
    case "types0":
      entry.types[0] = el.value;
      return false;
    case "types1":
      entry.types[1] = el.value;
      return false;
    case "operator":
      entry.operator = el.value === "true";
      return false;
    case "choose":
      // On: every energy type, the usual "an energy type of your choice".
      if (el.checked) entry.choice = typeOptions.energyTypes.map((t) => t.id);
      else delete entry.choice;
      return true;
    case "choiceType": {
      const allowed = new Set(entryChoice(entry));
      if (el.checked) allowed.add(el.value);
      else allowed.delete(el.value);
      entry.choice = choiceTypeList(entry.category, typeOptions).map((t) => t.id).filter((id) => allowed.has(id));
      return false;
    }
    case "lockValue":
      entry.lock = lockWith({ value: Math.max(0, Number(el.value) || 0) });
      // Shows or hides the lock icon on the tab.
      return true;
    case "lockUnit":
      entry.lock = lockWith({ unit: el.value });
      return false;
    case "lockFrom":
      entry.lock = lockWith({ from: el.value });
      return false;
    case "whenAction":
    case "whenGroup":
    case "whenBaseTypes": {
      const was = isConditional(entry);
      const when = entryWhen(entry);
      if (el.dataset.dm === "whenBaseTypes") {
        when.baseTypes = String(el.value).split(",").map((t) => t.trim()).filter(Boolean);
      } else {
        const field = el.dataset.dm === "whenAction" ? "actions" : "groups";
        const picked = new Set(when[field]);
        if (el.checked) picked.add(el.value);
        else picked.delete(el.value);
        when[field] = [...picked];
      }
      entry.when = when;
      // Shows or hides the tab's filter icon.
      return was !== isConditional(entry);
    }
    case "limitAmount": {
      const was = isLimited(item, entry);
      entry.limit = { spent: spentMode(entry), ...entry.limit, amount: String(el.value).trim() };
      // Pools are keyed by entry id. §4.3
      entry.id ??= foundry.utils.randomID();
      return was !== isLimited(item, entry);
    }
    case "limitSpent":
      entry.limit = { amount: "", ...entry.limit, spent: el.value };
      return false;
    default:
      return null;
  }
}

async function deleteEntry(app, index, typeOptions) {
  const item = app.item;
  const entry = getItemDefenses(item)[index];
  if (!entry) return;
  const ok = await foundry.applications.api.DialogV2.confirm({
    window: { title: game.i18n.localize("DM.Dialog.Delete.Title") },
    content: game.i18n.format("DM.Dialog.Delete.Content", {
      name: foundry.utils.escapeHTML(entryLabel(entry, index, typeOptions)),
    }),
    rejectClose: false,
    modal: true,
  });
  if (!ok) return;
  const current = getItemDefenses(item);
  current.splice(index, 1);
  // Keep the neighbor open rather than jumping back to the first tab.
  rememberTab(app, Math.min(index, current.length - 1));
  await setItemDefenses(item, current);
}

function activateSection(app, section, { signal, editable }) {
  const item = app.item;
  const count = getItemDefenses(item).length;
  const typeOptions = buildTypeOptions();
  const listen = (type, fn) => section.addEventListener(type, fn, { signal });
  const tabOf = (index) => section.querySelector(`.dm-tab[data-index="${index}"]`);

  const show = (index) => {
    for (const el of section.querySelectorAll(".dm-tab, .dm-panel")) {
      el.classList.toggle("active", Number(el.dataset.index) === index);
    }
  };
  show(activeTab(app, count));

  listen("click", (event) => {
    const control = event.target.closest(".dm-tab-delete, .dm-tab-add, .dm-ci-edit, .dm-rechoose");
    const tab = event.target.closest(".dm-tab");
    if (!control && !tab) return;
    event.preventDefault();
    event.stopPropagation();
    if (!control) {
      const index = Number(tab.dataset.index);
      rememberTab(app, index);
      show(index);
      return;
    }
    if (!editable) return;
    const index = Number(control.dataset.index);
    if (control.matches(".dm-tab-delete")) deleteEntry(app, index, typeOptions);
    else if (control.matches(".dm-ci-edit")) openConditionPicker(item, index);
    else if (control.matches(".dm-rechoose")) queueChoices(item, { again: true });
    else {
      const current = [...getItemDefenses(item), newEntry()];
      rememberTab(app, current.length - 1);
      setItemDefenses(item, current);
    }
  });

  // Fields carry data-dm rather than a name, so the sheet's own submit skips them.
  listen("change", async (event) => {
    const el = event.target.closest?.("[data-dm]");
    if (!el || !editable) return;
    const index = Number(el.dataset.index);
    const current = getItemDefenses(item);
    const entry = current[index];
    if (!entry) return;
    const redraw = applyField(item, entry, el, typeOptions);
    if (redraw === null) return;
    await setItemDefenses(item, current, { render: redraw });
    if (redraw) return;
    // Without a redraw of this sheet, the actor's still has to show the new totals.
    item.actor?.render(false);
    const tab = tabOf(index);
    if (!tab) return;
    tab.querySelector(".dm-tab-label").textContent = entryLabel(entry, index, typeOptions);
    tab.classList.toggle("dm-tab-disabled", !isEntryEnabled(entry));
  });

  // Typing retitles the tab as you go; the value is saved on change, above.
  listen("input", (event) => {
    const el = event.target.closest?.('[data-dm="name"], [data-dm="amount"], [data-dm="max"]');
    if (!el) return;
    const index = Number(el.dataset.index);
    const entry = { ...getItemDefenses(item)[index], [el.dataset.dm]: el.value };
    const label = tabOf(index)?.querySelector(".dm-tab-label");
    if (label) label.textContent = entryLabel(entry, index, typeOptions);
  });

  makeCollapsible(app, section, {
    key: "dm",
    marker: "dm",
    configured: count > 0,
    // null rather than 0, so an unconfigured section gets no badge element at all.
    badge: count || null,
    title: game.i18n.localize("DM.Section.Toggle"),
    niche: true,
  });
}

/** Call once, at `init`. */
export function registerItemSection() {
  registerSheetSection({
    id: `${MODULE_ID}.defenses`,
    host: "item",
    part: "advanced",
    anchor: ".script-calls",
    when: (app) => ITEM_TYPES.has(app.item.type),
    render: renderSection,
    activate: activateSection,
  });
}

/* ============================================================
 * Chosen types: create-time prompt (DESIGN.md §2)
 * ============================================================ */

const CATEGORY_KEYS = { eres: "Eres", di: "Di", dv: "Dv" };

const isPile = (actor) => !!foundry.utils.getProperty(actor, "flags.item-piles.data.enabled");

/**
 * Ask for every chosen type on an actor's item, then stamp it.
 *
 * @param {Item} item
 * @param {object} [opts]
 * @param {boolean} [opts.again] Ask even though the item is already stamped.
 */
async function promptChoices(item, { again = false } = {}) {
  const actor = item.actor;
  if (!actor?.items.has(item.id)) return;
  if (!again && item.getFlag(MODULE_ID, CHOICE_STAMP)) return;

  const defenses = getItemDefenses(item);
  const asks = defenses.map((entry, index) => ({ entry, index, allowed: entryChoice(entry) })).filter((a) => a.allowed.length);
  if (!asks.length) return;

  const options = buildTypeOptions();
  const esc = foundry.utils.escapeHTML;
  const rows = asks.map(({ entry, index, allowed }) => {
    const head = game.i18n.localize(`DM.Category.${CATEGORY_KEYS[entry.category]}`);
    const amount = entry.category === "eres" ? ` ${String(entry.amount ?? "").trim() || 0}` : "";
    const label = String(entry.name ?? "").trim() || `${head}${amount}`;
    const preset = allowed.includes(entry.types?.[0]) ? entry.types[0] : allowed[0];
    const opts = allowed
      .map((id) => `<option value="${esc(id)}" ${id === preset ? "selected" : ""}>${esc(typeLabel(id, options))}</option>`)
      .join("");
    return `
      <div class="form-group">
        <label>${esc(label)}</label>
        <div class="form-fields"><select name="dm-choice-${index}">${opts}</select></div>
      </div>`;
  });

  const form = await foundry.applications.api.DialogV2.wait({
    window: {
      title: game.i18n.format("DM.Choice.Title", { item: item.name, actor: actor.name }),
      icon: "fa-solid fa-hand-pointer",
    },
    position: { width: 360 },
    content: rows.join(""),
    buttons: [
      {
        action: "ok",
        label: game.i18n.localize("DM.Choice.Confirm"),
        icon: "fa-solid fa-check",
        default: true,
        callback: (_event, button) => new FormData(button.form),
      },
    ],
    rejectClose: false,
  });

  // Closed: every entry keeps its fallback, and the item is stamped all the same.
  if (form) {
    for (const { entry, index, allowed } of asks) {
      const pick = form.get(`dm-choice-${index}`);
      if (allowed.includes(pick)) entry.types = [pick, entry.types?.[1] ?? ""];
    }
  }
  if (!actor.items.has(item.id)) return;
  await item.update({
    [`flags.${MODULE_ID}.defenses`]: JSON.stringify(defenses),
    [`flags.${MODULE_ID}.${CHOICE_STAMP}`]: true,
  });
}

// One dialog at a time: a race drop creates the race, then its linked traits.
let choiceQueue = Promise.resolve();

function queueChoices(item, opts) {
  choiceQueue = choiceQueue
    .then(() => promptChoices(item, opts))
    .catch((err) => console.error(`${MODULE_ID} | choosing defense types for ${item.name} failed`, err));
}

// Fresh from a compendium or the world: no stamp. A copy from another actor carries it.
Hooks.on("createItem", (item, _options, userId) => {
  if (game.user.id !== userId) return;
  const actor = item.actor;
  if (!actor || isPile(actor) || item.getFlag(MODULE_ID, CHOICE_STAMP)) return;
  if (!getItemDefenses(item).some((d) => entryChoice(d).length)) return;
  queueChoices(item);
});

// A world or compendium item made from an actor's copy asks again on its next use.
Hooks.on("preCreateItem", (item) => {
  if (item.parent || !item.getFlag(MODULE_ID, CHOICE_STAMP)) return;
  item.updateSource({ [`flags.${MODULE_ID}.${CHOICE_STAMP}`]: _del });
});
