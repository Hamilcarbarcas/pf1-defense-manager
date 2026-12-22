/* ============================================================
 * Conditional and limited DR and energy resistance on the actor
 * sheet, beside PF1's own. DESIGN.md §4.1
 * ============================================================ */

import { registerSheetSection } from "../common/sheet/inject.mjs";
import { perHitLines } from "./engine.mjs";
import { MODULE_ID } from "./shared.mjs";

/** Kind of entry -> its row among the actor sheet's traits. */
const ROWS = { dr: "damage-reduction", eres: "energy-resistance" };

/** Call once, at `init`. */
export function registerActorSection() {
  for (const [kind, row] of Object.entries(ROWS)) {
    registerSheetSection({
      id: `${MODULE_ID}.per-hit-${kind}`,
      host: "actor",
      part: "attributes",
      anchor: `.trait.${row} .traits-list`,
      position: "beforeend",
      required: true,
      render: (app) => {
        const lines = perHitLines(app.actor, kind);
        return lines.length ? `<li class="tag">${foundry.utils.escapeHTML(lines.join("; "))}</li>` : null;
      },
      activate: (_app, el) => {
        el.parentElement.querySelector(".placeholder")?.remove();
        el.closest(".trait").classList.remove("inactive");
      },
    });
  }
}
