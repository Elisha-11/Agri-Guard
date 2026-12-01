/** Problems found on a real phone: lost codes, slow retries, tiny photos. */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const store = new Map();
globalThis.localStorage = {
  getItem: (key) => (store.has(key) ? store.get(key) : null),
  setItem: (key, value) => store.set(key, String(value)),
  removeItem: (key) => store.delete(key),
};

const { forgetCode, pendingCode, rememberCode } = await import("../src/pending-code.js");
const { createRetry, onReturn, BACKOFF_MS } = await import("../src/retry.js");
const { keepPhoto, loadPhoto } = await import("../src/photos.js");
const { memoryStorage } = await import("../src/outbox.js");
const { createSync } = await import("../src/sync.js");
const { createAgrovetRequests } = await import("../src/agrovet-requests.js");
const { historyClientIds, addHistoryEntry, state } = await import("../src/state.js");
const signIn = await import("../src/screens/sign-in.js");

beforeEach(() => store.clear());
afterEach(() => vi.useRealTimers());

describe("a code the farmer is waiting for", () => {
  it("survives a restart with the time that is left", () => {
    rememberCode("971234567", 600, { now: 0 });
    expect(pendingCode("971234567", { now: 45_000 })).toEqual({
      phone: "971234567",
      secondsLeft: 555,
      cooldownLeft: 15,
    });
    expect(pendingCode(null, { now: 120_000 }).cooldownLeft).toBe(0);
  });

  it("is not offered to another number, after it expires, or with a wrong clock", () => {
    rememberCode("971234567", 600, { now: 1_000_000 });
    expect(pendingCode("961234567", { now: 1_001_000 })).toBeNull();
    expect(pendingCode("971234567", { now: 1_600_000 })).toBeNull();
    expect(pendingCode("971234567", { now: 0 })).toBeNull();
    forgetCode();
    expect(pendingCode("971234567", { now: 1_001_000 })).toBeNull();
  });

  it("is offered on the phone number screen", () => {
    expect(signIn.render()).not.toContain("ag-have-code");
    rememberCode("971234567", 600);
    expect(signIn.render()).toContain("ag-have-code");
  });

  it("never stores the code itself", () => {
    rememberCode("971234567", 600);
    expect(Object.keys(JSON.parse([...store.values()][0]))).toEqual([
      "phone",
      "sentAt",
      "expiresIn",
      "purpose",
    ]);
  });
});

describe("retrying", () => {
  it("waits longer after timed tries only, at most 10 minutes", async () => {
    vi.useFakeTimers();
    let tries = 0;
    const retry = createRetry(() => {
      tries += 1;
      retry.settle("retry");
    });
    for (let i = 0; i < 20; i += 1) retry.settle("retry"); // the farmer keeps doing things
    await vi.advanceTimersByTimeAsync(BACKOFF_MS[0]);
    expect(tries).toBe(1);
    await vi.advanceTimersByTimeAsync(BACKOFF_MS[1]);
    expect(tries).toBe(2);
    await vi.advanceTimersByTimeAsync(600_000);
    await vi.advanceTimersByTimeAsync(600_000);
    expect(tries).toBe(4);
  });

  it("stops once everything is sent", async () => {
    vi.useFakeTimers();
    const attempt = vi.fn();
    const retry = createRetry(attempt);
    retry.settle("retry");
    retry.settle("empty");
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(attempt).not.toHaveBeenCalled();
  });

  it("runs when the farmer comes back to the app", () => {
    const listeners = {};
    globalThis.window = { addEventListener: (type, run) => (listeners[type] = run) };
    globalThis.document = {
      visibilityState: "hidden",
      addEventListener: (type, run) => (listeners[type] = run),
    };
    const run = vi.fn();
    onReturn(run);
    listeners.visibilitychange();
    expect(run).not.toHaveBeenCalled();
    document.visibilityState = "visible";
    listeners.visibilitychange();
    listeners.online();
    expect(run).toHaveBeenCalledTimes(2);
    delete globalThis.window;
    delete globalThis.document;
  });

  it("sends checks and agrovet requests by itself when the server answers again", async () => {
    vi.useFakeTimers();
    state.phone = "971234567";
    state.signedIn = true;
    let up = false;
    const sent = [];
    const api = async (path, init = {}) => {
      if (!up) throw new TypeError("Failed to fetch");
      sent.push(path);
      const body = init.body ? JSON.parse(init.body) : null;
      const results = body?.items?.map((item) => ({
        client_id: item.client_id,
        status: "created",
      }));
      return new Response(JSON.stringify(results ? { results } : []), { status: 200 });
    };

    const sync = createSync({ storage: memoryStorage(), api });
    const requests = createAgrovetRequests({ outboxStorage: memoryStorage(), fetchImpl: api });
    expect(await sync.addFeedback({ diagnosisClientId: "c1", wasCorrect: true })).toBe("retry");
    const request = await requests.send({
      agrovet: { id: "a1", name: "Shop" },
      description: "",
      share: {},
    });
    expect(request.status).toBe("queued");

    up = true; // no `online` event: the phone thought it was online all along
    await vi.advanceTimersByTimeAsync(BACKOFF_MS[0] + 100);
    expect(sent).toContain("/api/v1/feedback/");
    expect(sent).toContain("/api/v1/agrovet-requests/");
    expect(requests.find(request.client_id).status).toBe("sent");
  });
});

describe("photos of saved checks", () => {
  it("are kept while the check is in the history, then removed", async () => {
    const blob = new Blob(["full size"]);
    await keepPhoto("c1", blob, new Set(["c1"]));
    expect(await (await loadPhoto("c1")).text()).toBe("full size");
    await keepPhoto("c2", blob, new Set(["c2"]));
    expect(await loadPhoto("c1")).toBeNull();
    expect(await loadPhoto("c2")).not.toBeNull();
    expect(await loadPhoto(null)).toBeNull();
  });

  it("of another farmer on a shared phone are not removed", () => {
    state.phone = "971234567";
    addHistoryEntry({ clientId: "mine", classId: "maize__healthy" });
    state.phone = "961234567";
    expect(historyClientIds().has("mine")).toBe(true);
    expect(state.history.some((entry) => entry.clientId === "mine")).toBe(false);
  });
});
