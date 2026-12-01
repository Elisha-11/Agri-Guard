/**
 * Register a shop (not in the Figma file): details, then the SMS code, then
 * "waiting for review". See src/shop-registration.js.
 */

import { icons } from "../icons.js";
import { t } from "../i18n.js";
import { esc, backButton, bindBack, formatPhone } from "../ui.js";
import { back, go } from "../router.js";
import { requestCode } from "../auth.js";
import { state } from "../state.js";
import { forgetCode, pendingCode, rememberCode } from "../pending-code.js";
import {
  clearDraft,
  loadDraft,
  missing,
  saveDraft,
  sendRegistration,
} from "../shop-registration.js";
import { localNumber } from "./sign-in.js";
import { PROVINCES } from "./profile.js";

const PHONES = ["phone", "shop_phone", "whatsapp"];

function field(name, control) {
  return `
    <label class="ag-field" for="ag-${name}">
      <span class="ag-field__label">${esc(t(`shop.field.${name}`))}</span>
      ${control}
    </label>`;
}

const text = (draft, name, max) =>
  field(
    name,
    `<input id="ag-${name}" class="ag-field__input" maxlength="${max}" value="${esc(
      draft[name],
    )}" />`,
  );

const phone = (draft, name) =>
  field(
    name,
    `<input id="ag-${name}" class="ag-field__input" type="tel" inputmode="numeric" maxlength="12"
      placeholder="${esc(t("signIn.placeholder"))}"
      value="${esc(draft[name] ? `0${draft[name]}` : "")}" />`,
  );

function frame(body) {
  return `
    <section class="ag-screen ag-settings">
      ${backButton({ icon: icons.arrowLeftSettings, bare: true })}
      ${body}
    </section>`;
}

/** @param {{done?: boolean, edit?: boolean}} [params] */
export function render(params = {}) {
  if (params.done) {
    return frame(`
      <h1 class="ag-settings__title">${esc(t("shop.doneTitle"))}</h1>
      <p class="ag-subtext">${esc(t("shop.doneText"))}</p>
      <div style="flex: 1 1 auto"></div>
      <button type="button" class="ag-btn" id="ag-done">${esc(t("shop.doneButton"))}</button>`);
  }

  const draft = loadDraft();
  const waiting = !params.edit && draft.phone && pendingCode(draft.phone, { purpose: "register" });
  if (waiting) {
    return frame(`
      <h1 class="ag-settings__title">${esc(t("code.heading"))}</h1>
      <p class="ag-subtext">${esc(t("code.sentTo", { phone: formatPhone(draft.phone) }))}</p>
      ${field(
        "code",
        `<input id="ag-code" class="ag-field__input" inputmode="numeric" maxlength="6"
          autocomplete="one-time-code" />`,
      )}
      <p class="ag-error" id="ag-error" role="alert"></p>
      <button type="button" class="ag-btn" id="ag-submit">${esc(t("shop.submit"))}</button>
      <button type="button" class="ag-auth__resend ag-auth__link" id="ag-edit">${esc(
        t("shop.edit"),
      )}</button>`);
  }

  const options = ["", ...PROVINCES].map(
    (value) =>
      `<option value="${esc(value)}" ${value === (draft.province ?? "") ? "selected" : ""}>${esc(
        value || t("profile.provinceNone"),
      )}</option>`,
  );
  return frame(`
    <h1 class="ag-settings__title">${esc(t("shop.title"))}</h1>
    <p class="ag-subtext">${esc(t("shop.explain"))}</p>
    ${text(draft, "name", 80)}
    ${field(
      "province",
      `<select id="ag-province" class="ag-field__input">${options.join("")}</select>`,
    )}
    ${text(draft, "district", 60)}
    ${text(draft, "town", 60)}
    ${text(draft, "contact_name", 80)}
    ${phone(draft, "phone")}
    <p class="ag-subtext">${esc(t("shop.phoneHint"))}</p>
    ${phone(draft, "shop_phone")}
    ${phone(draft, "whatsapp")}
    <p class="ag-error" id="ag-error" role="alert"></p>
    <button type="button" class="ag-btn" id="ag-next">${esc(t("shop.next"))}</button>`);
}

export function mount(root, params = {}) {
  let live = true;
  const leave = () => {
    live = false;
  };
  const home = () => (state.signedIn ? go("/settings") : go("/shop-sign-in"));
  bindBack(root, () => (params.done ? home() : back("/sign-in")));

  root.querySelector("#ag-done")?.addEventListener("click", home);
  root
    .querySelector("#ag-edit")
    ?.addEventListener("click", () => go("/shop-register", { edit: true }));
  const error = root.querySelector("#ag-error");

  // ---- step 1: details
  const next = root.querySelector("#ag-next");
  const read = () => {
    const draft = { ...loadDraft() };
    draft.client_id ??= crypto.randomUUID();
    for (const name of ["name", "province", "district", "town", "contact_name"]) {
      draft[name] = root.querySelector(`#ag-${name}`).value;
    }
    for (const name of PHONES) draft[name] = localNumber(root.querySelector(`#ag-${name}`).value);
    return draft;
  };
  const badOptional = () =>
    ["shop_phone", "whatsapp"].some((name) => {
      const typed = root.querySelector(`#ag-${name}`).value.trim();
      return typed && !localNumber(typed);
    });

  next?.addEventListener("click", async () => {
    const draft = read();
    saveDraft(draft);
    const gap = missing(draft);
    if (gap || badOptional()) {
      error.textContent = gap ? t(`shop.missing.${gap}`) : t("shop.missing.phone");
      return;
    }
    // Sent a moment ago: another one would cancel it.
    if (!pendingCode(draft.phone, { purpose: "register" })?.cooldownLeft) {
      next.disabled = true;
      error.textContent = "";
      const result = await requestCode(draft.phone);
      if (!live) return;
      next.disabled = false;
      if (!result.ok) {
        error.textContent = t(`auth.error.${result.problem}`);
        return;
      }
      rememberCode(draft.phone, result.expiresIn, { purpose: "register" });
    }
    go("/shop-register");
  });

  // ---- step 2: the code
  const submit = root.querySelector("#ag-submit");
  submit?.addEventListener("click", async () => {
    const code = root.querySelector("#ag-code").value.replace(/\D/g, "");
    if (code.length !== 6) {
      error.textContent = t("code.incomplete");
      return;
    }
    submit.disabled = true;
    const problem = await sendRegistration(loadDraft(), code);
    if (!problem) {
      forgetCode();
      clearDraft();
    }
    if (!live) return;
    submit.disabled = false;
    if (problem) error.textContent = t(`shop.problem.${problem}`);
    else go("/shop-register", { done: true });
  });

  return leave;
}
