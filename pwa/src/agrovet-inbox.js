/**
 * The agrovet's side: open requests to the shop this account works for
 * (ADR 0021, contract 0.7.0).
 *
 * Needs signal, unlike the farmer's side. Requests are kept in memory only,
 * never in storage: they hold what farmers chose to share with the shop.
 */

import { authFetch } from "./auth.js";
import { isNative } from "./native.js";
import { adoptProfile, state } from "./state.js";

/**
 * The reply form as the request body, or null when it says nothing.
 * Empty fields are left out; "" for stock means the shop has not said.
 */
export function buildReply({
  clientId,
  stock = "",
  price = "",
  product = "",
  visit = false,
  text = "",
}) {
  const reply = { client_id: clientId };
  if (stock) reply.in_stock = stock === "yes";
  const amount = String(price).trim().replace(",", ".");
  if (amount !== "") reply.price_amount = Number(amount);
  if (product.trim()) reply.product_name = product.trim();
  if (visit) reply.visit_farm = true;
  if (text.trim()) reply.text = text.trim();
  return Object.keys(reply).length > 1 ? reply : null;
}

/** A price the API accepts: empty, or 0 or more with at most 2 decimals. */
export const validPrice = (value) => /^(\d{1,7}([.,]\d{1,2})?)?$/.test(String(value).trim());

export function createInbox({ api = authFetch, native = isNative } = {}) {
  let cache = { owner: null, items: null };
  const items = () => (cache.owner === state.phone ? cache.items : null);

  async function call(path, init) {
    try {
      const response = await api(path, init);
      if (response.status === 401) return { problem: "auth" };
      if (response.status === 403) {
        adoptProfile({ is_agrovet_staff: false }, state.phone);
        cache = { owner: null, items: null };
        return { problem: "notStaff" };
      }
      if (response.status === 404) return { problem: "gone" };
      if (response.status === 409) {
        const body = await response.json().catch(() => null);
        return { problem: body?.code === "request_closed" ? "closed" : "server" };
      }
      return response.ok ? { response } : { problem: "server" };
    } catch {
      return { problem: "offline" };
    }
  }

  return {
    items,

    find: (clientId) => items()?.find((item) => item.client_id === clientId) ?? null,

    /** @returns {Promise<string|null>} what went wrong, as in `inbox.problem.*`, or null */
    async refresh() {
      const owner = state.phone;
      const { problem, response } = await call("/api/v1/agrovet-inbox/", { cache: "no-store" });
      if (problem) return problem;
      const list = await response.json().catch(() => null);
      if (!Array.isArray(list)) return "server";
      if (state.phone === owner) cache = { owner, items: list };
      return null;
    },

    async markSeen(clientId) {
      const item = this.find(clientId);
      if (item?.status !== "sent") return;
      const { problem } = await call(`/api/v1/agrovet-inbox/${clientId}/seen/`, { method: "POST" });
      if (!problem) item.status = "seen";
    },

    /** A URL to show, or null. The caller revokes it if it is a blob: URL. */
    async photoUrl(clientId) {
      const { response } = await call(`/api/v1/agrovet-inbox/${clientId}/photo/`);
      if (!response) return null;
      // Capacitor's fetch hands an image over as base64 text.
      if (native) return `data:image/jpeg;base64,${await response.text()}`;
      return URL.createObjectURL(await response.blob());
    },

    async reply(clientId, reply) {
      const { problem, response } = await call(`/api/v1/agrovet-inbox/${clientId}/replies/`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(reply),
      });
      if (problem) return problem;
      const stored = await response.json().catch(() => null);
      const item = this.find(clientId);
      if (item && stored) {
        item.status = "replied";
        item.replies = [...item.replies.filter((other) => other.id !== stored.id), stored];
      }
      return null;
    },
  };
}

export const inbox = createInbox();
