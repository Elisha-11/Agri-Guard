/** Sign-in and tokens (src/auth.js). */

import { beforeEach, describe, expect, it } from "vitest";

const store = new Map();
globalThis.localStorage = {
  getItem: (key) => (store.has(key) ? store.get(key) : null),
  setItem: (key, value) => store.set(key, String(value)),
  removeItem: (key) => store.delete(key),
};

const { authFetch, clearTokens, hasTokens, requestCode, verifyCode } = await import(
  "../src/auth.js"
);

const answer = (status, body = {}) => new Response(JSON.stringify(body), { status });

async function signIn(phone = "971234567") {
  const result = await verifyCode(phone, "123456", {
    fetchImpl: async () => answer(200, { access: "a1", refresh: "r1", is_new_user: true }),
  });
  expect(result).toEqual({ ok: true, isNew: true });
}

beforeEach(() => store.clear());

describe("sign-in", () => {
  it("sends the number in international form", async () => {
    let sent;
    const result = await requestCode("971234567", {
      fetchImpl: async (url, init) => {
        sent = JSON.parse(init.body);
        return answer(202, { expires_in: 600 });
      },
    });
    expect(sent).toEqual({ phone: "+260971234567" });
    expect(result).toEqual({ ok: true, expiresIn: 600 });
  });

  it.each([
    [400, { code: "invalid_phone" }, "phone"],
    [401, { code: "invalid_code" }, "code"],
    [429, { code: "rate_limited" }, "limited"],
    [503, { code: "sms_unavailable" }, "sms"],
    [500, {}, "server"],
  ])("turns %i into a message", async (status, body, problem) => {
    const result = await verifyCode("971234567", "1", {
      fetchImpl: async () => answer(status, body),
    });
    expect(result).toEqual({ ok: false, problem });
    expect(hasTokens()).toBe(false);
  });

  it("says when there is no signal", async () => {
    const fetchImpl = async () => {
      throw new TypeError("Failed to fetch");
    };
    expect(await requestCode("971234567", { fetchImpl })).toEqual({
      ok: false,
      problem: "offline",
    });
  });
});

describe("authFetch", () => {
  it("answers 401 without a session, sending nothing", async () => {
    const fetchImpl = () => {
      throw new Error("should not be called");
    };
    expect((await authFetch("/x", {}, { fetchImpl })).status).toBe(401);
  });

  it("refreshes once for parallel calls, then repeats each with the new token", async () => {
    await signIn();
    let refreshes = 0;
    const fetchImpl = async (url, init) => {
      if (url.includes("refresh")) {
        refreshes += 1;
        expect(JSON.parse(init.body)).toEqual({ refresh: "r1" });
        return answer(200, { access: "a2", refresh: "r2" });
      }
      return answer(init.headers.Authorization === "Bearer a2" ? 200 : 401);
    };
    const [a, b] = await Promise.all([
      authFetch("/x", {}, { fetchImpl }),
      authFetch("/y", {}, { fetchImpl }),
    ]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(refreshes).toBe(1);
  });

  it("drops the session when the refresh is refused", async () => {
    await signIn();
    const response = await authFetch("/x", {}, { fetchImpl: async () => answer(401) });
    expect(response.status).toBe(401);
    expect(hasTokens()).toBe(false);
  });

  it("keeps the session when the refresh only failed to get through", async () => {
    await signIn();
    const fetchImpl = async (url) => answer(url.includes("refresh") ? 503 : 401);
    await expect(authFetch("/x", {}, { fetchImpl })).rejects.toThrow();
    expect(hasTokens()).toBe(true);
  });

  it("never repeats a request as another farmer", async () => {
    await signIn("971234567");
    const used = [];
    const fetchImpl = async (url, init) => {
      if (url.includes("refresh")) {
        clearTokens();
        await verifyCode("961234567", "123456", {
          fetchImpl: async () => answer(200, { access: "b1", refresh: "rb" }),
        });
        return answer(200, { access: "a2", refresh: "r2" });
      }
      used.push(init.headers.Authorization);
      return answer(401);
    };
    expect((await authFetch("/x", {}, { fetchImpl })).status).toBe(401);
    expect(used).toEqual(["Bearer a1"]);
  });
});
