/**
 * Profile (not in the Figma file). Shown once after the first sign-in, and
 * from Settings. Everything is optional; the district is what the agrovet list
 * and the request form use. Edits are saved on the phone and sent later.
 */

import { icons } from "../icons.js";
import { t } from "../i18n.js";
import { esc, backButton, bindBack } from "../ui.js";
import { back, replace } from "../router.js";
import { state } from "../state.js";
import { sync } from "../sync.js";

export const PROVINCES = [
  "Central",
  "Copperbelt",
  "Eastern",
  "Luapula",
  "Lusaka",
  "Muchinga",
  "North-Western",
  "Northern",
  "Southern",
  "Western",
];

function field(id, label, control) {
  return `
    <label class="ag-field" for="${id}">
      <span class="ag-field__label">${esc(label)}</span>
      ${control}
    </label>`;
}

export function render(params = {}) {
  const { display_name: name, province, district } = state.profile;
  const options = ["", ...PROVINCES].map(
    (value) =>
      `<option value="${esc(value)}" ${value === (province ?? "") ? "selected" : ""}>${esc(
        value || t("profile.provinceNone"),
      )}</option>`,
  );

  return `
    <section class="ag-screen ag-settings">
      ${params.welcome ? "" : backButton({ icon: icons.arrowLeftSettings, bare: true })}
      <h1 class="ag-settings__title">${esc(
        t(params.welcome ? "profile.welcome" : "profile.title"),
      )}</h1>
      <p class="ag-subtext">${esc(t("profile.explain"))}</p>

      ${field(
        "ag-name",
        t("profile.name"),
        `<input id="ag-name" class="ag-field__input" maxlength="80" autocomplete="name" value="${esc(
          name,
        )}" />`,
      )}
      ${field(
        "ag-province",
        t("profile.province"),
        `<select id="ag-province" class="ag-field__input">${options.join("")}</select>`,
      )}
      ${field(
        "ag-district",
        t("profile.district"),
        `<input id="ag-district" class="ag-field__input" maxlength="60" value="${esc(
          district,
        )}" />`,
      )}

      <div style="flex: 1 1 auto"></div>
      <button type="button" class="ag-btn" id="ag-save">${esc(t("profile.save"))}</button>
      ${
        params.welcome
          ? `<button type="button" class="ag-auth__resend ag-auth__link" id="ag-skip">${esc(
              t("profile.skip"),
            )}</button>`
          : ""
      }
    </section>
  `;
}

export function mount(root, params = {}) {
  const leave = () => (params.welcome ? replace("/capture") : back("/settings"));
  bindBack(root, () => back("/settings"));
  root.querySelector("#ag-skip")?.addEventListener("click", leave);

  root.querySelector("#ag-save").addEventListener("click", () => {
    const value = (id) => root.querySelector(id).value.trim() || null;
    sync
      .editProfile({
        display_name: value("#ag-name"),
        province: value("#ag-province"),
        district: value("#ag-district"),
      })
      .catch((error) => console.error("Profile not queued:", error));
    leave();
  });
  return null;
}
