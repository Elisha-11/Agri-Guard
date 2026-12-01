/**
 * Screen 6 — Settings (Figma node 90:2).
 *
 * The API health line under the version is not in the design. It carries over
 * the /api/v1/health/ check that the previous single-screen build showed, so
 * the team keeps a way to see whether the PWA can reach Django.
 */

import { icons } from "../icons.js";
import { t, languageLabel } from "../i18n.js";
import { esc, backButton, bindBack, formatPhone } from "../ui.js";
import { go, back } from "../router.js";
import { apiUrl } from "../native.js";
import { clearAlerts } from "../alerts.js";
import { currentModelVersion, modelUpdateStatus } from "../inference/model.js";
import { state, signOut } from "../state.js";
import { AUTH_DEMO, clearTokens, hasTokens } from "../auth.js";
import { sync, SYNC_UPDATED } from "../sync.js";
import { stopSpeaking } from "../speech.js";
import pkg from "../../package.json";

function toggleRow(id, label, hint, on) {
  return `
    <div class="ag-row ag-row--toggle">
      <span class="ag-row__stack">
        <span class="ag-row__label" id="${id}-label">${esc(label)}</span>
        <span class="ag-row__hint">${esc(hint)}</span>
      </span>
      <button type="button" class="ag-switch" id="${id}" role="switch" aria-checked="${on}"
        aria-labelledby="${id}-label"></button>
    </div>`;
}

export function render() {
  const phone = state.phone ? formatPhone(state.phone) : t("settings.phoneUnset");

  return `
    <section class="ag-screen ag-settings">
      ${backButton({ icon: icons.arrowLeftSettings, bare: true })}

      <h1 class="ag-settings__title">${esc(t("settings.title"))}</h1>

      <div class="ag-settings__group">
        <button type="button" class="ag-row" id="ag-language-row">
          <span class="ag-row__icon"><img src="${
            icons.globe
          }" alt="" width="28" height="28" /></span>
          <span class="ag-row__label">${esc(t("settings.language"))}</span>
          <span class="ag-row__value">${esc(languageLabel())}</span>
          <img src="${icons.chevronRight20}" alt="" width="20" height="20" />
        </button>

        <div class="ag-row">
          <span class="ag-row__icon"><img src="${
            icons.voice
          }" alt="" width="28" height="28" /></span>
          <span class="ag-row__label" id="ag-voice-label">${esc(t("settings.voice"))}</span>
          <button
            type="button"
            class="ag-switch"
            id="ag-voice"
            role="switch"
            aria-checked="${state.voiceNarration}"
            aria-labelledby="ag-voice-label"
          ></button>
        </div>

        <div class="ag-row ag-row--stacked">
          <span class="ag-row__icon"><img src="${
            icons.phone
          }" alt="" width="28" height="28" /></span>
          <span class="ag-row__stack">
            <span class="ag-row__label">${esc(t("settings.phone"))}</span>
            <span class="ag-row__value" style="display: block">${esc(phone)}</span>
          </span>
        </div>
      </div>

      <div class="ag-settings__group">
        ${
          state.profile.is_agrovet_staff
            ? `<button type="button" class="ag-row ag-row--toggle" id="ag-inbox-row">
                <span class="ag-row__label">${esc(t("inbox.title"))}</span>
                <img src="${icons.chevronRight20}" alt="" width="20" height="20" />
              </button>`
            : AUTH_DEMO
              ? ""
              : `<button type="button" class="ag-row ag-row--toggle" id="ag-shop-row">
                  <span class="ag-row__label">${esc(t("shop.link.register"))}</span>
                  <img src="${icons.chevronRight20}" alt="" width="20" height="20" />
                </button>`
        }
        <button type="button" class="ag-row ag-row--toggle" id="ag-profile-row">
          <span class="ag-row__label">${esc(t("profile.title"))}</span>
          <img src="${icons.chevronRight20}" alt="" width="20" height="20" />
        </button>
        ${toggleRow(
          "ag-share-location",
          t("settings.shareLocation"),
          t("settings.shareLocationHint"),
          state.shareLocation,
        )}
        ${toggleRow(
          "ag-photo-consent",
          t("settings.photoConsent"),
          t("settings.photoConsentHint"),
          state.photoConsent,
        )}
        ${toggleRow(
          "ag-mobile-photos",
          t("settings.mobilePhotos"),
          t("settings.mobilePhotosHint"),
          state.photosOnMobileData,
        )}
      </div>

      <p class="ag-settings__sync" id="ag-sync" role="status"></p>
      ${
        hasTokens() || AUTH_DEMO
          ? ""
          : `<button type="button" class="ag-btn" id="ag-signin-again">${esc(
              t("settings.signInAgain"),
            )}</button>`
      }

      <div class="ag-settings__group">
        <button type="button" class="ag-row ag-row--signout" id="ag-signout">
          <span class="ag-row__icon"><img src="${
            icons.logout
          }" alt="" width="28" height="28" /></span>
          <span class="ag-row__label">${esc(t("settings.signOut"))}</span>
        </button>
      </div>

      <p class="ag-settings__version">
        ${esc(t("settings.version", { version: pkg.version }))}
      </p>
      <p class="ag-settings__api">${esc(t("settings.api"))} <span id="ag-api">…</span></p>
      <p class="ag-settings__api">${esc(t("settings.model"))} <span id="ag-model">…</span></p>
    </section>
  `;
}

export function mount(root) {
  bindBack(root, () => back("/capture"));

  root.querySelector("#ag-language-row").addEventListener("click", () => go("/language"));

  const voice = root.querySelector("#ag-voice");
  voice.addEventListener("click", () => {
    const next = voice.getAttribute("aria-checked") !== "true";
    voice.setAttribute("aria-checked", String(next));
    state.voiceNarration = next;
    if (!next) stopSpeaking();
  });

  root.querySelector("#ag-shop-row")?.addEventListener("click", () => go("/shop-register"));
  root.querySelector("#ag-inbox-row")?.addEventListener("click", () => go("/inbox"));
  root.querySelector("#ag-profile-row").addEventListener("click", () => go("/profile"));

  const bindSwitch = (id, apply) => {
    const button = root.querySelector(id);
    button.addEventListener("click", () => {
      const next = button.getAttribute("aria-checked") !== "true";
      button.setAttribute("aria-checked", String(next));
      apply(next);
    });
  };
  const edit = (changes) =>
    sync.editProfile(changes).catch((error) => console.error("Setting not queued:", error));
  bindSwitch("#ag-share-location", (next) => edit({ location_consent: next }));
  bindSwitch("#ag-photo-consent", (next) => edit({ photo_consent: next }));
  bindSwitch("#ag-mobile-photos", (next) => {
    state.photosOnMobileData = next;
    if (next) sync.flush();
  });

  const syncLine = root.querySelector("#ag-sync");
  const showPending = async () => {
    const { waiting, failed } = await sync.pending().catch(() => ({ waiting: 0, failed: 0 }));
    syncLine.textContent = [
      waiting ? t("settings.pending", { count: waiting }) : "",
      failed ? t("settings.notSynced", { count: failed }) : "",
    ]
      .filter(Boolean)
      .join(" · ");
  };
  showPending();
  window.addEventListener(SYNC_UPDATED, showPending);

  const leave = () => {
    signOut();
    clearTokens();
    clearAlerts();
    go("/sign-in");
  };
  root.querySelector("#ag-signout").addEventListener("click", leave);
  // Signing in again as the same farmer picks the queue up where it stopped.
  root.querySelector("#ag-signin-again")?.addEventListener("click", () => go("/sign-in"));

  const modelLine = root.querySelector("#ag-model");
  currentModelVersion().then((version) => {
    const status = modelUpdateStatus();
    const note =
      status?.result === "app-too-old"
        ? t("settings.modelAppTooOld", { version: status.version })
        : status?.result === "rejected"
          ? t("settings.modelRejected", { version: status.version })
          : "";
    modelLine.textContent = note ? `${version} · ${note}` : version;
  });

  const api = root.querySelector("#ag-api");
  let live = true;

  fetch(apiUrl("/api/v1/health/"))
    .then((response) => (response.ok ? response.json() : Promise.reject(response.status)))
    .then((health) => {
      if (live) api.textContent = `${health.status} (v${health.version})`;
    })
    .catch(() => {
      if (live) api.textContent = t("settings.apiUnreachable");
    });

  return () => {
    live = false;
    window.removeEventListener(SYNC_UPDATED, showPending);
  };
}
