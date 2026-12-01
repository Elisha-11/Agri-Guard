/**
 * Screen 9 — Enter Code (Figma node 94:5).
 *
 * Checked against the frame's design context on 2026-11-27: copy, colours,
 * the bare green back arrow, the 10-minute expiry and 60-second resend wait
 * all come from the frame.
 *
 * The server checks the code (src/auth.js). Only a demo build makes up a code
 * in the browser and shows it behind a clearly marked note.
 */

import { t } from "../i18n.js";
import { icons } from "../icons.js";
import { esc, backButton, bindBack, formatPhone } from "../ui.js";
import { go, back } from "../router.js";
import { adoptProfile, state } from "../state.js";
import { AUTH_DEMO, requestCode, verifyCode } from "../auth.js";
import { forgetCode, pendingCode, rememberCode, RESEND_COOLDOWN_SECONDS } from "../pending-code.js";
import { sync } from "../sync.js";
import { agrovetRequests } from "../agrovet-requests.js";

const CODE_LENGTH = 6;
const EXPIRY_SECONDS = 600;

function generateCode() {
  const buffer = new Uint32Array(1);
  crypto.getRandomValues(buffer);
  return String(buffer[0] % 10 ** CODE_LENGTH).padStart(CODE_LENGTH, "0");
}

function formatClock(seconds) {
  const minutes = Math.floor(seconds / 60);
  return `${minutes}:${String(seconds % 60).padStart(2, "0")}`;
}

export function render() {
  const boxes = Array.from(
    { length: CODE_LENGTH },
    (_, index) => `
      <input
        type="text"
        class="ag-code__digit"
        inputmode="numeric"
        maxlength="1"
        autocomplete="${index === 0 ? "one-time-code" : "off"}"
        data-index="${index}"
        aria-label="${esc(t("code.digitLabel", { position: index + 1 }))}"
      />
    `,
  ).join("");

  return `
    <section class="ag-screen ag-auth ag-auth--code">
      ${backButton({ icon: icons.arrowLeftCode, bare: true })}

      <h1 class="ag-auth__heading">${esc(t("code.heading"))}</h1>
      <p class="ag-auth__sub">${esc(t("code.sentTo", { phone: formatPhone(state.phone) }))}</p>

      <div class="ag-code">${boxes}</div>

      <p class="ag-auth__meta" id="ag-expiry"></p>

      <button type="button" class="ag-auth__resend" id="ag-resend" disabled>
        ${esc(t("code.resend"))}
      </button>
      <p class="ag-auth__meta ag-auth__cooldown" id="ag-cooldown"></p>

      <p class="ag-error" id="ag-error" role="alert"></p>

      <p class="ag-auth__devnote" id="ag-devnote"></p>

      <div style="flex: 1 1 auto"></div>

      <button type="button" class="ag-btn ag-auth__signin" id="ag-signin">${esc(
        t("code.signIn"),
      )}</button>
    </section>
  `;
}

export function mount(root, params = {}) {
  if (!state.phone) {
    go("/sign-in");
    return null;
  }

  // Params do not survive a restart; what the code was asked for does.
  const shop = Boolean(params.shop || pendingCode(state.phone, { purpose: "shop" }));
  const purpose = shop ? "shop" : "farmer";
  bindBack(root, () => back(shop ? "/shop-sign-in" : "/sign-in"));

  const digits = [...root.querySelectorAll(".ag-code__digit")];
  const expiry = root.querySelector("#ag-expiry");
  const cooldown = root.querySelector("#ag-cooldown");
  const resend = root.querySelector("#ag-resend");
  const error = root.querySelector("#ag-error");
  const devnote = root.querySelector("#ag-devnote");
  const signIn = root.querySelector("#ag-signin");

  let code = AUTH_DEMO ? generateCode() : null;
  let busy = false;
  let live = true;
  // From the clock, not a countdown: timers stop while the SMS app is open.
  let endsAt = 0;
  let resendAt = 0;
  let secondsLeft = 0;
  const restartClock = () => {
    const pending = AUTH_DEMO ? null : pendingCode(state.phone, { purpose });
    const left = AUTH_DEMO ? EXPIRY_SECONDS : pending?.secondsLeft ?? 0;
    const wait = AUTH_DEMO ? RESEND_COOLDOWN_SECONDS : pending?.cooldownLeft ?? 0;
    endsAt = Date.now() + left * 1000;
    resendAt = Date.now() + wait * 1000;
  };

  const showCode = () => {
    devnote.textContent = AUTH_DEMO ? t("code.demoNote", { code }) : "";
  };

  const tick = () => {
    secondsLeft = Math.max(0, Math.ceil((endsAt - Date.now()) / 1000));
    const cooldownLeft = Math.max(0, Math.ceil((resendAt - Date.now()) / 1000));

    expiry.textContent =
      secondsLeft > 0 ? t("code.expires", { time: formatClock(secondsLeft) }) : t("code.expired");

    if (cooldownLeft > 0) {
      cooldown.textContent = t("code.cooldown", { seconds: cooldownLeft });
      resend.disabled = true;
    } else {
      cooldown.textContent = "";
      resend.disabled = false;
    }
  };

  const timer = setInterval(tick, 1000);
  restartClock();
  tick();
  showCode();

  digits.forEach((box, index) => {
    box.addEventListener("input", () => {
      box.value = box.value.replace(/\D/g, "").slice(0, 1);
      error.textContent = "";
      if (box.value && index < digits.length - 1) digits[index + 1].focus();
    });

    box.addEventListener("keydown", (event) => {
      if (event.key === "Backspace" && !box.value && index > 0) digits[index - 1].focus();
      if (event.key === "Enter") submit();
    });

    box.addEventListener("paste", (event) => {
      const pasted = (event.clipboardData?.getData("text") ?? "").replace(/\D/g, "");
      if (!pasted) return;

      event.preventDefault();
      pasted
        .slice(0, digits.length - index)
        .split("")
        .forEach((char, offset) => {
          digits[index + offset].value = char;
        });
      digits[Math.min(index + pasted.length, digits.length - 1)].focus();
    });
  });

  async function submit() {
    if (busy) return;
    const entered = digits.map((box) => box.value).join("");

    if (entered.length !== CODE_LENGTH) {
      error.textContent = t("code.incomplete");
      return;
    }

    if (secondsLeft === 0) {
      error.textContent = t("code.expired");
      return;
    }

    let isNew = false;
    if (AUTH_DEMO) {
      if (entered !== code) {
        error.textContent = t("code.wrong");
        return;
      }
    } else {
      busy = true;
      signIn.disabled = true;
      const result = await verifyCode(state.phone, entered, { shop });
      busy = false;
      signIn.disabled = false;
      if (!result.ok) {
        error.textContent = t(`auth.error.${result.problem}`, { reason: result.message });
        // The code was right and is used up; only the shop's status is the problem.
        if (result.problem.startsWith("shop")) forgetCode();
        return;
      }
      isNew = result.isNew;
      forgetCode();
    }

    state.signedIn = true;
    state.shopMode = shop;
    if (shop) adoptProfile({ is_agrovet_staff: true }, state.phone);
    sync.restore({ isNew });
    agrovetRequests.sync();
    if (!live) return;
    if (shop) go("/inbox");
    else if (isNew) go("/profile", { welcome: true });
    else go("/capture");
  }

  resend.addEventListener("click", async () => {
    if (AUTH_DEMO) {
      code = generateCode();
    } else {
      resend.disabled = true;
      const result = await requestCode(state.phone);
      if (!live) return;
      if (!result.ok) {
        resend.disabled = false;
        error.textContent = t(`auth.error.${result.problem}`);
        return;
      }
      rememberCode(state.phone, result.expiresIn, { purpose });
    }
    restartClock();
    digits.forEach((box) => {
      box.value = "";
    });
    error.textContent = "";
    digits[0].focus();
    showCode();
    tick();
  });

  signIn.addEventListener("click", submit);
  digits[0].focus();

  return () => {
    live = false;
    clearInterval(timer);
  };
}
