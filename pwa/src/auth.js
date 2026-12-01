/**
 * Phone sign-in and API tokens (docs/backend/auth.md, ADR 0006).
 *
 * - `requestCode` / `verifyCode` are the two sign-in screens' network calls.
 * - `authFetch` is `fetch` with the farmer's access token. An expired token is
 *   refreshed once and the call repeated. A refused refresh answers 401 and
 *   drops the tokens: the farmer keeps using the app offline, queued items
 *   stay on the phone, and AUTH_CHANGED lets screens ask them to sign in again.
 * - Refresh tokens work once, so refreshes never run in parallel: one at a
 *   time in this page, and across tabs where the Web Locks API exists.
 *
 * DEMO MODE (`vite build --mode demo`, or VITE_AUTH_DEMO=true in development)
 * keeps the on-screen code so the app can be shown without a server. A release
 * build never has it, so nobody can sign in without an SMS.
 */

import { apiUrl } from "./native.js";

const KEY = "agriguard.auth.v1";
/** Fired on window when the farmer signs in, signs out or must sign in again. */
export const AUTH_CHANGED = "agriguard:auth-changed";

export const AUTH_DEMO = import.meta.env.PROD
  ? import.meta.env.MODE === "demo"
  : import.meta.env.VITE_AUTH_DEMO === "true";

/** The phone's 9 digits as the API wants them: "+260971234567". */
export const e164 = (local) => `+260${local}`;

function tokens() {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "null");
  } catch {
    return null;
  }
}

function store(value) {
  try {
    if (value) localStorage.setItem(KEY, JSON.stringify(value));
    else localStorage.removeItem(KEY);
  } catch {
    // storage blocked: the farmer will have to sign in again next time
  }
  globalThis.window?.dispatchEvent?.(new Event(AUTH_CHANGED));
}

export const hasTokens = () => Boolean(tokens()?.refresh);
export const clearTokens = () => store(null);

async function post(path, body, fetchImpl) {
  try {
    const response = await fetchImpl(apiUrl(path), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await response.json().catch(() => null);
    return { ok: response.ok, status: response.status, data, headers: response.headers };
  } catch {
    return { ok: false, status: 0, data: null };
  }
}

/** Why a shop may not sign in (ADR 0022). */
const SHOP_REFUSALS = {
  registration_pending: "shopPending",
  registration_rejected: "shopRejected",
  shop_suspended: "shopSuspended",
  not_registered: "shopUnknown",
};

/** Why a sign-in call failed, as the suffix of an `auth.error.*` translation key. */
function problem({ status, data }) {
  if (status === 0) return "offline";
  if (data?.code === "invalid_phone") return "phone";
  if (status === 403 && SHOP_REFUSALS[data?.code]) return SHOP_REFUSALS[data.code];
  if (status === 401) return "code";
  if (status === 429) return "limited";
  if (data?.code === "sms_unavailable") return "sms";
  return "server";
}

/** @returns {Promise<{ok: true, expiresIn: number} | {ok: false, problem: string}>} */
export async function requestCode(local, { fetchImpl = fetch } = {}) {
  const result = await post("/api/v1/auth/otp/request/", { phone: e164(local) }, fetchImpl);
  return result.ok
    ? { ok: true, expiresIn: result.data?.expires_in ?? 600 }
    : { ok: false, problem: problem(result) };
}

/** @returns {Promise<{ok: true, isNew: boolean} | {ok: false, problem: string}>} */
export async function verifyCode(local, code, { fetchImpl = fetch, shop = false } = {}) {
  const path = shop ? "/api/v1/agrovet-auth/verify/" : "/api/v1/auth/otp/verify/";
  const result = await post(path, { phone: e164(local), code }, fetchImpl);
  if (!result.ok || !result.data?.refresh) {
    const refused = { ok: false, problem: problem(result) };
    return result.status === 403 ? { ...refused, message: result.data?.message ?? "" } : refused;
  }
  store({ phone: local, access: result.data.access, refresh: result.data.refresh });
  return { ok: true, isNew: Boolean(result.data.is_new_user) };
}

const exclusive = (task) =>
  globalThis.navigator?.locks ? navigator.locks.request("agriguard-refresh", task) : task();

/** "ok" | "refused". Throws when there is no connection or the server is down. */
async function refreshOnce(usedAccess, fetchImpl) {
  return exclusive(async () => {
    const current = tokens();
    if (!current?.refresh) return "refused";
    if (current.access !== usedAccess) return "ok"; // another tab has just refreshed

    const result = await post(
      "/api/v1/auth/token/refresh/",
      { refresh: current.refresh },
      fetchImpl,
    );
    if (result.ok && result.data?.access) {
      // Signed out, or in as someone else, while this was on its way: keep theirs.
      if (tokens()?.refresh !== current.refresh) return "ok";
      store({ ...current, access: result.data.access, refresh: result.data.refresh });
      return "ok";
    }
    if (result.status === 401) {
      if (tokens()?.refresh === current.refresh) store(null);
      return "refused";
    }
    throw new TypeError("Could not refresh the session");
  });
}

let refreshing = null;

/**
 * `fetch` for endpoints that need a signed-in farmer. Throws only when there
 * is no connection, like `fetch`; a farmer with no session gets a 401.
 *
 * @param {string} path
 * @param {RequestInit} [init]
 * @param {{fetchImpl?: (url: string, init: object) => Promise<Response>,
 *   refreshImpl?: (url: string, init: object) => Promise<Response>}} [deps]
 */
export async function authFetch(
  path,
  init = {},
  { fetchImpl = (u, i) => fetch(u, i), refreshImpl = fetchImpl } = {},
) {
  const start = tokens();
  if (!start?.refresh) return new Response(null, { status: 401 });

  const send = (access) =>
    fetchImpl(apiUrl(path), {
      ...init,
      headers: { ...init.headers, Authorization: `Bearer ${access}` },
    });

  const response = await send(start.access);
  if (response.status !== 401) return response;

  refreshing ??= refreshOnce(start.access, refreshImpl).finally(() => {
    refreshing = null;
  });
  if ((await refreshing) !== "ok") return response;

  const next = tokens();
  // Never repeat one farmer's request with another farmer's token.
  if (!next?.access || next.phone !== start.phone) return response;
  return send(next.access);
}
