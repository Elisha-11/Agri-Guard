/**
 * Agrovet inbox (not in the Figma file): open requests to the shop, oldest
 * first. Opened from Settings by accounts linked to a shop.
 */

import { t } from "../i18n.js";
import { esc, bindBack, formatCheckDate } from "../ui.js";
import { go, back, currentPath } from "../router.js";
import { inbox } from "../agrovet-inbox.js";
import { avBack, statusChip, diagnosisLabel } from "./agrovet-ui.js";

/** @param {object} [params] @param {{items?: object[]|null, problem?: string|null}} [view] */
export function render(params = {}, view = {}) {
  const items = view.items !== undefined ? view.items : inbox.items();
  const problem = view.problem !== undefined ? view.problem : params.problem ?? null;

  const list = items?.length
    ? `<ul class="ag-av-requests">${items
        .map(
          (item) => `
            <li>
              <button type="button" class="ag-av-request" data-request="${esc(item.client_id)}">
                <span class="ag-av-request__text">
                  <span class="ag-av-request__name">${esc(
                    diagnosisLabel(item.class_id, item.prediction_status) ||
                      item.description ||
                      t("inbox.question"),
                  )}</span>
                  <span class="ag-av-request__diagnosis">${esc(
                    [item.agrovet_name, item.district, formatCheckDate(item.created_at)]
                      .filter(Boolean)
                      .join(" · "),
                  )}</span>
                </span>
                ${statusChip(item.status)}
              </button>
            </li>`,
        )
        .join("")}</ul>`
    : problem
      ? ""
      : `<p class="ag-av__empty">${esc(t(items ? "inbox.none" : "inbox.loading"))}</p>`;

  return `
    <section class="ag-screen ag-av ag-av--requests">
      <div class="ag-av__header">
        ${avBack({ plain: true })}
        <h1 class="ag-av__title ag-av__title--lg">${esc(t("inbox.title"))}</h1>
      </div>
      ${
        problem
          ? `<p class="ag-av__note" role="alert">${esc(t(`inbox.problem.${problem}`))}</p>`
          : ""
      }
      ${list}
    </section>
  `;
}

export function mount(root, params = {}) {
  let live = true;
  bindBack(root, () => back("/settings"));
  root.querySelectorAll("[data-request]").forEach((button) => {
    button.addEventListener("click", () =>
      go("/inbox-request", { clientId: button.dataset.request }),
    );
  });

  if (!params.redraw) {
    inbox.refresh().then((problem) => {
      if (live && currentPath() === "/inbox") go("/inbox", { redraw: true, problem });
    });
  }
  return () => {
    live = false;
  };
}
