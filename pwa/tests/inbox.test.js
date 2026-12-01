/** The agrovet inbox (src/agrovet-inbox.js and its two screens). */

import { beforeEach, describe, expect, it } from "vitest";

const store = new Map();
globalThis.localStorage = {
  getItem: (key) => (store.has(key) ? store.get(key) : null),
  setItem: (key, value) => store.set(key, String(value)),
  removeItem: (key) => store.delete(key),
};

const { buildReply, createInbox, validPrice } = await import("../src/agrovet-inbox.js");
const { adoptProfile, signOut, state } = await import("../src/state.js");
const inboxScreen = await import("../src/screens/inbox.js");
const requestScreen = await import("../src/screens/inbox-request.js");

const item = {
  client_id: "r1",
  agrovet_name: "Shop",
  crop: "maize",
  class_id: "maize__streak_virus",
  prediction_status: "confident",
  district: null,
  description: "<b>Stripes</b>",
  farmer_phone: null,
  has_photo: false,
  status: "sent",
  created_at: "2026-12-01T08:00:00Z",
  replies: [],
  messages: [],
};
const answer = (status, body = {}) =>
  new Response(status === 204 ? null : JSON.stringify(body), { status });

function setup(reply) {
  const calls = [];
  const inbox = createInbox({
    native: false,
    api: async (path, init = {}) => {
      calls.push({ path, body: init.body ? JSON.parse(init.body) : null });
      const given = reply?.(path);
      if (given instanceof Error) throw given;
      if (given) return given;
      if (path.endsWith("/seen/")) return answer(204);
      if (path.endsWith("/replies/")) return answer(201, { id: "a1", text: "Yes", lang: "en" });
      return answer(200, [structuredClone(item)]);
    },
  });
  return { inbox, calls };
}

beforeEach(() => {
  signOut();
  state.phone = "971234567";
});

describe("reply form", () => {
  it("leaves out what was not said", () => {
    expect(buildReply({ clientId: "a", stock: "no" })).toEqual({ client_id: "a", in_stock: false });
    expect(buildReply({ clientId: "a", price: "150,50", text: " Hi " })).toEqual({
      client_id: "a",
      price_amount: 150.5,
      text: "Hi",
    });
  });

  it("refuses an empty reply and a bad price", () => {
    expect(buildReply({ clientId: "a", text: "  " })).toBeNull();
    expect(["", "0", "150", "150.50", "9,5"].every(validPrice)).toBe(true);
    expect(["-1", "abc", "1.234", "12345678"].some(validPrice)).toBe(false);
  });
});

describe("inbox", () => {
  it("loads, marks seen once, and shows the reply", async () => {
    const { inbox, calls } = setup();
    expect(await inbox.refresh()).toBeNull();
    await inbox.markSeen("r1");
    await inbox.markSeen("r1");
    expect(calls.filter((call) => call.path.endsWith("/seen/"))).toHaveLength(1);
    expect(await inbox.reply("r1", { client_id: "a", text: "Yes" })).toBeNull();
    expect(inbox.find("r1")).toMatchObject({ status: "replied", replies: [{ id: "a1" }] });
  });

  it("keeps nothing in storage, and nothing for the next person", async () => {
    const { inbox } = setup();
    await inbox.refresh();
    expect([...store.values()].join()).not.toContain("Stripes");
    state.phone = "961234567";
    expect(inbox.items()).toBeNull();
  });

  it("forgets everything when the account stops being staff", async () => {
    adoptProfile({ is_agrovet_staff: true }, state.phone);
    let status = 200;
    const { inbox } = setup(() => (status === 403 ? answer(403) : null));
    await inbox.refresh();
    status = 403;
    expect(await inbox.refresh()).toBe("notStaff");
    expect(inbox.items()).toBeNull();
    expect(state.profile.is_agrovet_staff).toBe(false);
  });

  it.each([
    [() => answer(401), "auth"],
    [() => answer(404), "gone"],
    [() => answer(409, { code: "request_closed" }), "closed"],
    [() => answer(500), "server"],
    [() => new TypeError("Failed to fetch"), "offline"],
  ])("says what went wrong (%#)", async (reply, problem) => {
    expect(await setup(reply).inbox.reply("r1", {})).toBe(problem);
  });
});

describe("screens", () => {
  it("escape what the farmer wrote, and hide the phone unless shared", () => {
    const html = requestScreen.render({}, { item });
    expect(html).not.toContain("<b>Stripes");
    expect(html).not.toContain("tel:");
    const shared = requestScreen.render({}, { item: { ...item, farmer_phone: "+260971234567" } });
    expect(shared).toContain("tel:+260971234567");
  });

  it("list requests, or say why not", () => {
    expect(inboxScreen.render({}, { items: [item] })).toContain('data-request="r1"');
    expect(inboxScreen.render({}, { items: null, problem: "offline" })).toContain(
      "inbox.problem.offline",
    );
  });
});
