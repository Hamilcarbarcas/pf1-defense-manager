/* ============================================================
 * Conditional and limited defenses. DESIGN.md §4
 *
 * A condition depends on the attack and a pool on what its
 * entry absorbed, so both are judged per hit inside PF1's
 * ApplyDamage math instead of during data preparation. Pools
 * are spent only when damage is actually applied.
 * ============================================================ */

import { MODULE_ID, expiryOf, getItemDefenses, isEntryEnabled, resolveAmount } from "./shared.mjs";

const POOLS = "pools";

/** Categories judged per hit. */
export const PER_HIT_CATEGORIES = new Set(["dr", "eres"]);
/** Categories whose panel offers conditions, and a limit. §4.2, §4.3 */
export const WHEN_CATEGORIES = new Set(["dr"]);
export const LIMIT_CATEGORIES = new Set(["dr", "eres"]);

export const SPENT_MODES = ["disable", "end"];

const actionTypes = (...ids) => (_item, action) => ids.includes(action?.actionType);

/** §4.2 */
export const ACTION_FILTERS = {
  melee: actionTypes("mwak", "msak", "mcman"),
  ranged: actionTypes("rwak", "twak", "rsak", "rcman"),
  weapon: actionTypes("mwak", "rwak", "twak"),
  meleeWeapon: actionTypes("mwak"),
  rangedWeapon: actionTypes("rwak", "twak"),
  thrown: actionTypes("twak"),
  spell: (item) => item?.type === "spell",
  natural: (item) => item?.type === "attack" && item.subType === "natural",
  maneuver: actionTypes("mcman", "rcman"),
};

const cleanList = (value) => (Array.isArray(value) ? value.map((v) => String(v).trim()).filter(Boolean) : []);

/** An entry's conditions, every list present. */
export function entryWhen(entry) {
  const when = entry?.when ?? {};
  return {
    actions: cleanList(when.actions).filter((id) => id in ACTION_FILTERS),
    groups: cleanList(when.groups),
    baseTypes: cleanList(when.baseTypes),
  };
}

export function isConditional(entry) {
  const when = entryWhen(entry);
  return when.actions.length + when.groups.length + when.baseTypes.length > 0;
}

/** A limit counts only on a buff's DR or ER entry that has an id. */
export function isLimited(item, entry) {
  return item?.type === "buff"
    && LIMIT_CATEGORIES.has(entry?.category)
    && !!entry.id
    && !!String(entry.limit?.amount ?? "").trim();
}

export const spentMode = (entry) => (SPENT_MODES.includes(entry?.limit?.spent) ? entry.limit.spent : "disable");

/** Every non-empty list must match; any value in a list matches it. */
export function matchesAttack(when, action) {
  const item = action?.item ?? null;
  if (when.actions.length && !when.actions.some((id) => ACTION_FILTERS[id](item, action))) return false;
  if (when.groups.length) {
    const groups = item?.system?.weaponGroups?.total;
    if (!(groups instanceof Set) || !when.groups.some((g) => groups.has(g))) return false;
  }
  if (when.baseTypes.length) {
    const own = [...(item?.system?.baseTypes ?? [])].map((t) => String(t).trim().toLowerCase());
    if (!when.baseTypes.some((t) => own.includes(t.toLowerCase()))) return false;
  }
  return true;
}

/** "ranged weapons, Bows or Crossbows". */
export function describeWhen(when) {
  const or = ` ${game.i18n.localize("DM.Operator.Or")} `;
  return [
    when.actions.map((id) => game.i18n.localize(`DM.When.Action.${id}`).toLowerCase()),
    when.groups.map((g) => game.i18n.localize(pf1.config.weaponGroups?.[g] ?? g)),
    when.baseTypes,
  ]
    .filter((part) => part.length)
    .map((part) => part.join(or))
    .join(", ");
}

/* ============================================================
 * Pools. §4.3
 * ============================================================ */

/** Spends applied but not yet written, by `uuid|id`. §4.5 */
const pending = new Map();
const pendingKey = (uuid, id) => `${uuid}|${id}`;

function readPools(item) {
  const raw = item.getFlag(MODULE_ID, POOLS);
  return raw && typeof raw === "object" ? raw : {};
}

/** The pool's full size. */
export const poolSize = (item, entry) => Math.max(0, resolveAmount(entry.limit.amount, item));

/** Points left as stored; a pool never written is full. */
function storedLeft(item, entry) {
  const stored = readPools(item)[entry.id];
  return stored === undefined || stored === null ? poolSize(item, entry) : Math.max(0, Number(stored) || 0);
}

/** Points left, net of spends still being written. */
export function poolLeft(item, entry) {
  return Math.max(0, storedLeft(item, entry) - (pending.get(pendingKey(item.uuid, entry.id)) ?? 0));
}

function fullPools(item) {
  const out = {};
  for (const entry of getItemDefenses(item)) {
    if (isEntryEnabled(entry) && isLimited(item, entry)) out[entry.id] = poolSize(item, entry);
  }
  return out;
}

/** What a limited row carries through the damage math. */
export function poolTag(item, entry, nominal) {
  return { uuid: item.uuid, id: entry.id, nominal, stacking: !!entry.stacking, expiry: expiryOf(item) };
}

// A copy from another actor arrives with its pools fresh.
Hooks.on("preCreateItem", (item) => {
  if (item.type !== "buff" || !item.getFlag(MODULE_ID, POOLS)) return;
  item.updateSource({ [`flags.${MODULE_ID}.${POOLS}`]: _del });
});

// Refilled in the same write that turns the buff on.
Hooks.on("preUpdateItem", (item, changes) => {
  if (item.type !== "buff" || !item.actor || item.isActive) return;
  if (foundry.utils.getProperty(changes, "system.active") !== true) return;
  const pools = fullPools(item);
  if (foundry.utils.isEmpty(pools)) return;
  foundry.utils.setProperty(changes, `flags.${MODULE_ID}.${POOLS}`, pools);
});

/* ============================================================
 * In the damage math. §4.4
 * ============================================================ */

/** `_applyReduction` with at most `room` of the row's availability in play. */
function applyWithin(app, target, instance, row, dr, room) {
  const held = Math.max(0, row.available - room);
  row.available -= held;
  const got = app._applyReduction(target, instance, row, dr);
  row.available += held;
  return got;
}

/**
 * `_processReductions` for reductions holding a limited row: limited rows first (soonest-to-expire
 * buff first), then the rest, within one cap per hit. Only the highest unlimited DR counts.
 */
export function processWithPools(app, target, instances, reductions, dr) {
  const active = reductions.filter((r) => r?.active && (r.value ?? 0) > 0);
  for (const r of active) r.available = r.value;
  const limited = active.filter((r) => r.dmPool).sort((a, b) => a.dmPool.expiry - b.dmPool.expiry);
  const others = active.filter((r) => !r.dmPool);
  // Per limited row: everything absorbed alongside it this hit, against the cap.
  const used = new Map();
  // An "and" entry is two rows drawing on one pool.
  const poolKey = (r) => pendingKey(r.dmPool.uuid, r.dmPool.id);
  const left = new Map(limited.map((r) => [poolKey(r), r.value]));
  let total = 0;

  for (const instance of instances) {
    if (instance.total <= 0) continue;
    const matches = (r) => app._isReducedBy(target, instance, r, dr);
    const pools = limited.filter(matches);
    let rest = others.filter(matches);
    if (dr && rest.length) rest = [rest.reduce((best, r) => (r.value > best.value ? r : best))];

    if (!pools.length) {
      for (const r of rest) total += app._applyReduction(target, instance, r, dr);
      continue;
    }

    const cap = Math.max(
      0,
      ...pools.filter((r) => !r.dmPool.stacking).map((r) => r.dmPool.nominal),
      ...rest.map((r) => r.value),
    ) + pools.filter((r) => r.dmPool.stacking).reduce((sum, r) => sum + r.dmPool.nominal, 0);

    let room = Math.min(...pools.map((r) => cap - (used.get(r) ?? 0)));
    let absorbed = 0;
    for (const r of [...pools, ...rest]) {
      if (room <= 0) break;
      const got = applyWithin(app, target, instance, r, dr, r.dmPool ? Math.min(room, left.get(poolKey(r))) : room);
      if (r.dmPool) left.set(poolKey(r), left.get(poolKey(r)) - got);
      absorbed += got;
      room -= got;
    }
    for (const r of pools) used.set(r, (used.get(r) ?? 0) + absorbed);
    total += absorbed;
  }
  return total;
}

/* ============================================================
 * Spending. §4.5
 * ============================================================ */

Hooks.on("pf1.damage.target.configure", (_app, target, options) => {
  const spend = [];
  for (const row of [...(target.dr ?? []), ...(target.er ?? [])]) {
    if (!row?.dmPool || !row.active) continue;
    const amount = (row.value ?? 0) - (row.available ?? row.value ?? 0);
    if (amount > 0) spend.push({ uuid: row.dmPool.uuid, id: row.dmPool.id, amount });
  }
  if (spend.length) options[MODULE_ID] = { ...options[MODULE_ID], spend };
});

const committed = new WeakSet();

Hooks.on("pf1.damage.configure", (_actor, options) => {
  const spend = options?.[MODULE_ID]?.spend;
  if (!Array.isArray(spend) || !spend.length || committed.has(spend)) return;
  committed.add(spend);
  for (const s of spend) commitSpend(s);
});

const queues = new Map();

function enqueue(key, op) {
  const next = (queues.get(key) ?? Promise.resolve())
    .then(op)
    .catch((err) => console.error(`${MODULE_ID} | absorption pool write failed`, err));
  queues.set(key, next);
  next.then(() => { if (queues.get(key) === next) queues.delete(key); });
}

function commitSpend({ uuid, id, amount }) {
  const amt = Number(amount) || 0;
  if (!uuid || !id || amt <= 0) return;
  const key = pendingKey(uuid, id);
  pending.set(key, (pending.get(key) ?? 0) + amt);

  enqueue(uuid, async () => {
    try {
      const item = fromUuidSync(uuid);
      const entry = item ? getItemDefenses(item).find((e) => e.id === id) : null;
      if (!entry || !item.isOwner || !isLimited(item, entry)) return;
      const left = Math.max(0, storedLeft(item, entry) - amt);
      await item.update({ [`flags.${MODULE_ID}.${POOLS}.${id}`]: left });
      if (left <= 0) await poolSpent(item, entry);
    } finally {
      const rest = (pending.get(key) ?? 0) - amt;
      if (rest > 0) pending.set(key, rest);
      else pending.delete(key);
    }
  });
}

async function poolSpent(item, entry) {
  ui.notifications.info(game.i18n.format("DM.Pool.Spent", { item: item.name }));
  if (spentMode(entry) !== "end" || !item.isActive) return;

  // Offered, not done: the hit that spent it may still be taken back.
  const actor = item.actor;
  const esc = foundry.utils.escapeHTML;
  await ChatMessage.create({
    content: `<p>${game.i18n.format("DM.Pool.SpentCard", { item: esc(item.name), actor: esc(actor.name) })}</p>
      <button type="button" class="dm-end-buff" data-item-uuid="${item.uuid}"><i class="fa-solid fa-power-off"></i> ${game.i18n.format("DM.Pool.EndButton", { item: esc(item.name) })}</button>`,
    speaker: ChatMessage.getSpeaker({ actor }),
    whisper: game.users.filter((u) => actor.testUserPermission(u, "OWNER")).map((u) => u.id),
  });
}

Hooks.on("renderChatMessageHTML", (_message, html) => {
  const button = html.querySelector("button.dm-end-buff");
  if (!button) return;
  const spent = () => { button.disabled = !fromUuidSync(button.dataset.itemUuid)?.isActive; };
  spent();
  button.addEventListener("click", async (event) => {
    event.preventDefault();
    event.stopPropagation();
    const item = fromUuidSync(button.dataset.itemUuid);
    if (!item?.isOwner) return;
    button.disabled = true;
    try {
      await item.setActive(false);
    } catch (err) {
      console.error(`${MODULE_ID} | could not switch off ${item.name}`, err);
    }
    spent();
  });
});
