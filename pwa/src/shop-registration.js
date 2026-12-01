/**
 * Registering a shop (ADR 0022, contract 0.8.0). The phone is proved by SMS;
 * nobody is signed in by it, and an admin decides.
 *
 * The form is kept on the phone until it is sent, because opening the SMS app
 * can make a low-memory phone close this one. The code is never kept.
 */

import { e164 } from "./auth.js";
import { apiUrl } from "./native.js";

const KEY = "agriguard.shopDraft.v1";
export const FIELDS = ["name", "province", "district", "town", "contact_name"];

/** The half-filled form: `{client_id, phone, ...}`, with local 9-digit numbers. */
export function loadDraft() {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "null") ?? {};
  } catch {
    return {};
  }
}

export function saveDraft(draft) {
  try {
    localStorage.setItem(KEY, JSON.stringify(draft));
  } catch {
    // storage blocked: the form is only lost on a restart
  }
}

export function clearDraft() {
  try {
    localStorage.removeItem(KEY);
  } catch {
    // nothing to clear
  }
}

/** The first thing missing from the form, as the suffix of `shop.missing.*`, or null. */
export function missing(draft) {
  for (const field of FIELDS) if (!draft[field]?.trim()) return field;
  return draft.phone ? null : "phone";
}

/** The request body. `client_id` stays the same on every try, so it can't register twice. */
export function buildRegistration(draft, code) {
  const body = { client_id: draft.client_id, phone: e164(draft.phone), code };
  for (const field of FIELDS) body[field] = draft[field].trim();
  if (draft.shop_phone) body.shop_phone = e164(draft.shop_phone);
  if (draft.whatsapp) body.whatsapp = e164(draft.whatsapp);
  return body;
}

/** @returns {Promise<string|null>} what went wrong, as in `shop.problem.*`, or null */
export async function sendRegistration(draft, code, { fetchImpl = fetch } = {}) {
  let response;
  try {
    response = await fetchImpl(apiUrl("/api/v1/agrovet-registrations/"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(buildRegistration(draft, code)),
    });
  } catch {
    return "offline";
  }
  if (response.ok) return null;
  const body = await response.json().catch(() => null);
  if (body?.code === "already_registered") return "already";
  if (response.status === 400) return "details";
  if (response.status === 401) return "code";
  if (response.status === 429) return "limited";
  return "server";
}
