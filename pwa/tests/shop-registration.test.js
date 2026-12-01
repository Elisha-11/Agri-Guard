/** Shop registration and shop sign-in. */

import { beforeEach, describe, expect, it } from "vitest";

const store = new Map();
globalThis.localStorage = {
  getItem: (key) => (store.has(key) ? store.get(key) : null),
  setItem: (key, value) => store.set(key, String(value)),
  removeItem: (key) => store.delete(key),
};

const { hasTokens, verifyCode } = await import("../src/auth.js");
const { pendingCode, rememberCode } = await import("../src/pending-code.js");
const { adoptProfile, signOut, state } = await import("../src/state.js");
const registration = await import("../src/shop-registration.js");
const screen = await import("../src/screens/shop-register.js");
const signIn = await import("../src/screens/sign-in.js");

const answer = (status, body = {}) => new Response(JSON.stringify(body), { status });
const draft = {
  client_id: "c1",
  name: " Shop ",
  contact_name: "Person",
  province: "Southern",
  district: "Choma",
  town: "Choma",
  phone: "951234567",
  shop_phone: null,
  whatsapp: "971111111",
};

beforeEach(() => {
  store.clear();
  signOut();
});

describe("the form", () => {
  it("says what is missing", () => {
    expect(registration.missing(draft)).toBeNull();
    expect(registration.missing({ ...draft, name: "  " })).toBe("name");
    expect(registration.missing({ ...draft, phone: null })).toBe("phone");
  });

  it("leaves out empty numbers and sends the rest in international form", () => {
    expect(registration.buildRegistration(draft, "123456")).toEqual({
      client_id: "c1",
      phone: "+260951234567",
      code: "123456",
      name: "Shop",
      contact_name: "Person",
      province: "Southern",
      district: "Choma",
      town: "Choma",
      whatsapp: "+260971111111",
    });
  });

  it.each([
    [answer(201), null],
    [answer(409, { code: "already_registered" }), "already"],
    [answer(400), "details"],
    [answer(401), "code"],
    [answer(429), "limited"],
    [answer(500), "server"],
  ])("reports the answer (%#)", async (response, problem) => {
    const fetchImpl = async () => response;
    expect(await registration.sendRegistration(draft, "123456", { fetchImpl })).toBe(problem);
    expect(hasTokens()).toBe(false);
  });

  it("comes back to the code after a restart, with the details kept and the code not", () => {
    registration.saveDraft(draft);
    expect(screen.render()).toContain("ag-next");
    rememberCode(draft.phone, 600, { purpose: "register" });
    expect(screen.render()).toContain("ag-submit");
    expect(screen.render({ edit: true })).toContain('value=" Shop "');
    expect(Object.keys(registration.loadDraft())).not.toContain("code");
  });

  it("escapes what was typed", () => {
    registration.saveDraft({ ...draft, name: '"><img src=x>' });
    expect(screen.render()).not.toContain("<img src=x>");
  });
});

describe("codes are kept apart by purpose", () => {
  it("a code for registering is not offered as a sign-in code", () => {
    rememberCode("951234567", 600, { purpose: "register" });
    expect(pendingCode("951234567")).toBeNull();
    expect(signIn.render()).not.toContain("ag-have-code");
    rememberCode("951234567", 600, { purpose: "shop" });
    expect(signIn.render()).not.toContain("ag-have-code");
    expect(signIn.render({ shop: true })).toContain("ag-have-code");
  });
});

describe("shop sign-in", () => {
  it("uses its own endpoint", async () => {
    let url;
    const fetchImpl = async (given) => {
      url = given;
      return answer(200, { access: "a", refresh: "r", is_new_user: false });
    };
    const result = await verifyCode("951234567", "123456", { fetchImpl, shop: true });
    expect(url).toContain("/api/v1/agrovet-auth/verify/");
    expect(result.ok).toBe(true);
  });

  it.each([
    ["registration_pending", "shopPending"],
    ["registration_rejected", "shopRejected"],
    ["shop_suspended", "shopSuspended"],
    ["not_registered", "shopUnknown"],
  ])("is refused: %s", async (code, problem) => {
    const fetchImpl = async () => answer(403, { code, message: "Why" });
    const result = await verifyCode("951234567", "123456", { fetchImpl, shop: true });
    expect(result).toEqual({ ok: false, problem, message: "Why" });
    expect(hasTokens()).toBe(false);
  });

  it("is forgotten on sign-out", () => {
    state.phone = "951234567";
    state.shopMode = true;
    adoptProfile({ is_agrovet_staff: true }, state.phone);
    signOut();
    expect([state.shopMode, state.profile]).toEqual([false, {}]);
  });
});
