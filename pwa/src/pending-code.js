/**
 * The SMS code a farmer is waiting for, remembered across restarts.
 *
 * Opening the SMS app can make a low-memory phone close this one. Without this
 * the farmer came back to the phone number screen, and asking for another code
 * cancels the one just sent and uses up one of 3 per 15 minutes. Only the
 * number and the times are kept, never the code.
 */

const KEY = "agriguard.pendingCode.v1";
/** How long to wait before another code may be asked for. */
export const RESEND_COOLDOWN_SECONDS = 60;

/** `purpose` is "farmer" or "shop" (signing in) or "register" (a shop). */
export function rememberCode(phone, expiresIn, { now = Date.now(), purpose = "farmer" } = {}) {
  try {
    localStorage.setItem(KEY, JSON.stringify({ phone, sentAt: now, expiresIn, purpose }));
  } catch {
    // storage blocked: the code is only forgotten on a restart
  }
}

export function forgetCode() {
  try {
    localStorage.removeItem(KEY);
  } catch {
    // nothing to forget
  }
}

/**
 * The code sent to `phone` (or to anyone) for `purpose` that has not expired, or null.
 * @returns {{phone: string, secondsLeft: number, cooldownLeft: number}|null}
 */
export function pendingCode(phone = null, { now = Date.now(), purpose = "farmer" } = {}) {
  let saved;
  try {
    saved = JSON.parse(localStorage.getItem(KEY) ?? "null");
  } catch {
    return null;
  }
  if (!saved?.phone || (phone !== null && saved.phone !== phone)) return null;
  if ((saved.purpose ?? "farmer") !== purpose) return null;

  const age = Math.floor((now - saved.sentAt) / 1000);
  const secondsLeft = saved.expiresIn - age;
  // A negative age means the phone's clock was moved back: the times are no use.
  if (!(age >= 0) || !(secondsLeft > 0)) return null;
  return {
    phone: saved.phone,
    secondsLeft,
    cooldownLeft: Math.max(0, RESEND_COOLDOWN_SECONDS - age),
  };
}
