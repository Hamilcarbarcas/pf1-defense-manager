# Changelog

<!--
  Release process: before tagging v<x.y.z>, rename the "Unreleased" heading
  below to "## [<x.y.z>] - <YYYY-MM-DD>". The release workflow extracts the
  section whose heading matches the pushed tag and uses it as the GitHub
  release body. If no matching section exists, the release fails.
-->

## Unreleased

### Changed: nothing ends without a click
- **A spent absorb limit offers to turn the buff off** with a button on a card, instead of turning it off. Untested in Foundry.

### Added
- **Item hint icon.** With Item Hints active, an item with defenses shows a shield icon on the
  actor sheet for each enabled entry; hovering it gives the entry's tab label.
- **Conditional DR.** A DR entry can apply only against certain attacks: by attack type (melee,
  ranged weapon, spell, natural, …), weapon group, or weapon base type. Judged each time damage is
  applied; with no attack behind the damage, the entry shows unticked in the damage dialog.
- **Absorb limit.** On a buff, a DR or ER entry can block only so much damage in total, refilled
  when the buff turns on. A hit blocks no more than what's left (3 left on fire resistance 10 lets
  5 of 8 fire through). When it runs out, the entry is disabled or the buff turns off. A limited
  entry absorbs before an overlapping defense of the same kind, within the larger of the two.
- **Temporary HP.** Replaces PF1 Temp HP Manager (the two can't run together). A creature's
  temporary hit points are tracked as named pools that always add up to the sheet's value, spent
  Unsourced first, then other loose pools, then buff pools soonest to expire. A buff's new
  **Temporary HP** entry rolls an amount when it turns on and removes what's left when it ends
  (or keeps it, with **Until spent**). The same key doesn't stack: the higher of what's left and
  the new amount wins. A **Re-grant lock**, from the grant or from the buff's end, withholds temp
  HP from the same key for a time without blocking the buff. A **Temporary HP** condition is on
  while any remain; hovering it lists the pools (`Rage 9/16`) and running locks. Turning it on by
  hand asks for an amount; turning it off removes all temp HP. A GM can right-click it (sheet
  or token HUD) to remove re-grant locks early. API at `game.defenseManager.tempHp`.
- **Chosen Types.** An Energy Resist, Dmg Immunity, or Dmg Vulnerability entry can be marked as
  chosen, with a list of allowed types. When the item is added to an actor from a compendium or the
  world (dropped, a race's linked trait, a class feature on level-up), the person adding it picks
  the type, defaulting to the entry's own. The item is then stamped so copies on other actors keep
  the pick. **Choose again** on an actor's copy asks again. Item piles are skipped.
- **Defense Override.** A new entry type that weakens the creature's own defenses against every
  attack: DR, ER, or Hardness **Bypass** (ignore that defense, optionally only up to a maximum) and
  DR, ER, or Hardness **Reduction** (lower it by an amount). A DR Bypass treats attacks as having
  that type, so DR 10/magic and good becomes DR 10/magic, and DR 10/good or silver disappears. The
  actor sheet and damage dialog show the weakened values. Built for a paladin's Aura of Faith,
  shared to nearby enemies.
- **Defenses are authored on items, not on the actor.** A **Granted Defenses** section on the
  **Advanced** tab of any buff, feat, class feature, racial trait, equipment, weapon or attack holds
  as many entries as the item needs, one tab each. The module owns the actor's native trait fields
  outright and rebuilds them from every active item, so a defense arrives and leaves with the thing
  that grants it instead of being typed onto the sheet and remembered.
- **Seven categories**, six of which land in a native PF1 field:
  - **Damage Reduction** — two bypass selects and an and/or operator, so `DR 10/cold iron and
    silver` and `DR 15/cold iron or good` are both expressible.
  - **Energy Resistance** and **Hardness**, each with an amount.
  - **Damage Immunity** and **Damage Vulnerability**, no amount. The type list carries PF1's damage
    *modifiers* — precision, nonlethal, area of effect — beside the ordinary types, so a swarm's
    precision immunity or an undead's nonlethal immunity is granted directly.
  - **Condition Immunity** — a *list* per entry, picked through PF1's own condition selector (the
    same checkbox list, search filter and custom-entry box the actor sheet opens), reached from a
    pencil beside the entry's tags. Every entry on the actor is unioned into `system.traits.ci`.
  - **Critical Immunity** — see below.
- **Critical Immunity has no native home in PF1 v11**, so it is published through the API rather
  than written to a field. The precision half of the trait *is* native and goes onto Damage
  Immunity; the critical half is read live off the actor by `api.isCritImmune()` /
  `api.critImmunitySources()`. [pf1-critical-effects](https://github.com/Hamilcarbarcas/pf1-critical-effects)
  reads it and marks the **Critical Effect** button on attack cards — a warning, not a lock.
- **Formulas in amount fields.** Anything the actor's roll data knows: `@cl`,
  `@abilities.con.mod`, `10 + @cl`. Resolved with `RollPF.safeRollSync`. The inputs carry the
  `formula` class, so little-helper's `= #` preview appears on them without any work on this side.
- **Named entries and self-labelling tabs.** Name an entry to title its tab; leave it blank and the
  tab describes itself (`DR 5/magic`, `ER 10 fire`, `Immune: fire`) and keeps up as you edit.
- **Per-entry Enable toggle.** Untick to park an entry without deleting it — skipped at
  recalculation, rendered dimmed and italic.
- **Stacking is per entry.** Non-stacking entries of a kind take the highest; stacking entries add
  on top of that.
- **Automatic recalculation** on item create, update, delete and toggle, debounced so a burst of
  updates costs one rebuild.
- **A collapsible section that starts in the right state** — open on items that already have
  defenses, collapsed on the rest, with the entry count badged on the shield. Which tab is open and
  whether the section is expanded last as long as the sheet stays open and are never written to the
  item.
- **Scriptable API** at `game.defenseManager` (also `game.modules.get("pf1-defense-manager").api`):
  `add`, `remove`, `list`, `clear`, `recalc`, `isCritImmune`, `critImmunitySources`,
  `defenseSources`. API entries live on actor flags, separate from the item-authored ones. The
  read-only calls accept an actor, a token, or a token document.
- **`defenseSources()`** names the items behind each DR, ER, hardness, immunity and vulnerability
  the actor has, worked out live without writing anything. astora-mod's Health Log uses it to
  name the item behind each reduction in a hit's breakdown.
- **"Use Highest Applicable DR Only"** (world setting, default on). PF1's damage application will
  otherwise let several DR entries stack against one instance; with this on, only the highest
  applicable DR applies, and it absorbs at most its amount across the whole hit. Each entry still
  records what it absorbed, as PF1's own math does, so damage logs can name it. Patched at
  `ready`, so changing it needs a world reload — the setting says so when you change it.

### Changed
- A DR entry now shows **Amount** above **Bypassed By**, the order DR is written in (DR 10/magic).
- The **Granted Defenses** section is hidden on items with no defenses. Tick it under **Optional Sections** on the Advanced tab to show it (shared sheet kit 1.8.0).

### Fixed
- **Temporary HP no longer fails to clear when a buff ends on a token.** Every temp HP write
  shared one options object, and Foundry writes the target's parent and update list into the
  options it's given, so two writes at once (the pool update and the Temp HP condition) could
  swap targets: "The key … does not exist in the Collection" or "Actor is not a valid embedded
  Document within the ActorDelta Document", and the pool stayed. Each write now gets its own.
- **Item formulas now see the item's own roll data.** An Amount such as
  `5 + 5 * min(1, floor(@class.level / 5))` previewed correctly but granted as if `@class` were 0,
  because it was resolved against the actor. `@class`, `@cl`, and `@item` now work as the preview
  shows.
- **Adding or changing an entry in a sheet section no longer jumps the sheet back to the top of
  the tab.** Sections from the shared sheet kit now restore the scroll position once they have
  drawn.
