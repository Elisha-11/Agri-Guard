/**
 * Screen 8 — Sign In (Figma node 94:4).
 *
 * Checked against the frame's design context on 2026-11-27: copy, colours,
 * the logo asset and the vertical offsets match it. The frame's placeholder
 * is "097 000 0000", so both 097… (10 digits) and 97… (9 digits) are
 * accepted; the 9 digits after +260 are what is stored.
 *
 * There is no auth endpoint in docs/api-contract.yaml yet, so no SMS is sent:
 * enter-code.js generates the code locally and shows it on screen.
 */

import { icons } from "../icons.js";
import { t } from "../i18n.js";
import { esc } from "../ui.js";
import { go } from "../router.js";
import { state } from "../state.js";

/** Zambian mobile numbers are 9 digits after the +260 country code. */
const LOCAL_DIGITS = 9;

/** "0971234567" or "971234567" -> "971234567"; anything else -> null. */
export function localNumber(value) {
  const digits = String(value).replace(/\D/g, "");
  if (digits.length === LOCAL_DIGITS + 1 && digits.startsWith("0")) return digits.slice(1);
  if (digits.length === LOCAL_DIGITS && !digits.startsWith("0")) return digits;
  return null;
}

export function render() {
  return `
    <section class="ag-screen ag-auth ag-auth--sign-in">
      <img src="${icons.signInLogo}" alt="" class="ag-auth__logo" width="64" height="64" />

      <h1 class="ag-auth__heading">${esc(t("signIn.heading"))}</h1>
      <p class="ag-auth__sub">${esc(t("signIn.explain"))}</p>

      <div class="ag-phone">
        <span class="ag-phone__prefix">+260</span>
        <span class="ag-phone__divider"></span>
        <input
          type="tel"
          id="ag-phone"
          class="ag-phone__input"
          inputmode="numeric"
          autocomplete="tel-national"
          maxlength="${LOCAL_DIGITS + 1}"
          placeholder="${esc(t("signIn.placeholder"))}"
          aria-label="${esc(t("signIn.phoneLabel"))}"
          value="${esc(state.phone ? `0${state.phone}` : "")}"
        />
      </div>

      <p class="ag-error" id="ag-error" role="alert"></p>

      <button type="button" class="ag-btn ag-auth__submit" id="ag-send">
        ${esc(t("signIn.send"))}
      </button>
    </section>
  `;
}

export function mount(root) {
  const input = root.querySelector("#ag-phone");
  const error = root.querySelector("#ag-error");
  const send = root.querySelector("#ag-send");

  input.addEventListener("input", () => {
    input.value = input.value.replace(/\D/g, "").slice(0, LOCAL_DIGITS + 1);
    error.textContent = "";
  });

  const submit = () => {
    const digits = localNumber(input.value);

    if (!digits) {
      error.textContent = t("signIn.error");
      input.focus();
      return;
    }

    state.phone = digits;
    go("/code");
  };

  send.addEventListener("click", submit);
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter") submit();
  });

  return null;
}
