/** Sending checks, photos, feedback and profile edits (src/sync.js). */

import { beforeEach, describe, expect, it } from "vitest";

const store = new Map();
globalThis.localStorage = {
  getItem: (key) => (store.has(key) ? store.get(key) : null),
  setItem: (key, value) => store.set(key, String(value)),
  removeItem: (key) => store.delete(key),
};

const { memoryStorage } = await import("../src/outbox.js");
const { adoptProfile, addHistoryEntry, mergeHistory, signOut, state } = await import(
  "../src/state.js"
);
const { createSync, historyEntry, onMeteredConnection } = await import("../src/sync.js");

const prediction = {
  class_id: "maize__streak_virus",
  class_index: 5,
  confidence: 0.9,
  status: "confident",
  severity: "unknown",
  top_k: [{ class_id: "maize__streak_virus", confidence: 0.9 }],
  model_version: "2026.11.0",
};
const answer = (status, body = {}) => new Response(JSON.stringify(body), { status });

/** A server that accepts everything, unless `reply` says otherwise. */
function setup({ reply = () => null, ...deps } = {}) {
  const calls = [];
  const api = async (path, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ path, method: init.method ?? "GET", body });
    const given = reply(path, body);
    if (given) return given;
    if (path.includes("/diagnoses/sync/")) {
      const results = body.items.map((item) => ({ client_id: item.client_id, status: "created" }));
      return answer(200, { results });
    }
    if (path === "/api/v1/me/") return answer(200, { updated_at: "2026-12-01T00:00:00Z", ...body });
    return answer(201);
  };
  const uploads = [];
  const upload = async (path) => {
    uploads.push(path);
    return { ok: true, status: 204 };
  };
  const storage = memoryStorage();
  const sync = createSync({
    storage,
    api,
    upload,
    position: async () => ({ lat: -15.41234, lng: 28.28765 }),
    metered: () => false,
    ...deps,
  });
  return { sync, calls, uploads, storage };
}

beforeEach(() => {
  signOut();
  state.phone = "971234567";
  state.signedIn = true;
});

describe("checks", () => {
  it("sends a check in the contract's shape, without location by default", async () => {
    const { sync, calls } = setup();
    expect(await sync.addDiagnosis({ clientId: "c1", prediction, capturedAt: 0 })).toBe("empty");
    expect(calls[0].body.items[0]).toMatchObject({
      client_id: "c1",
      crop: "maize",
      captured_at: "1970-01-01T00:00:00.000Z",
      location: null,
      prediction,
    });
    expect((await sync.pending()).waiting).toBe(0);
  });

  it("adds a rounded location with consent, and none outside Zambia", async () => {
    adoptProfile({ location_consent: true }, state.phone);
    const here = setup();
    await here.sync.addDiagnosis({ clientId: "c1", prediction });
    expect(here.calls[0].body.items[0].location).toEqual({ lat: -15.41, lng: 28.29 });

    const abroad = setup({ position: async () => ({ lat: 51.5, lng: 0 }) });
    await abroad.sync.addDiagnosis({ clientId: "c2", prediction });
    expect(abroad.calls[0].body.items[0].location).toBeNull();
  });

  it("sends at most 25 at a time", async () => {
    let online = false;
    const { sync, calls } = setup({ reply: () => (online ? null : answer(503)) });
    for (let i = 0; i < 30; i += 1) await sync.addDiagnosis({ clientId: `c${i}`, prediction });
    calls.length = 0;
    online = true;
    expect(await sync.flush()).toBe("empty");
    expect(calls.map((call) => call.body.items.length)).toEqual([25, 5]);
  });

  it("keeps an invalid check aside and carries on", async () => {
    const { sync } = setup({
      reply: (path, body) =>
        path.includes("sync") &&
        answer(200, {
          results: body.items.map((item) => ({ client_id: item.client_id, status: "invalid" })),
        }),
    });
    expect(await sync.addDiagnosis({ clientId: "c1", prediction })).toBe("empty");
    expect(await sync.pending()).toEqual({ waiting: 0, failed: 1 });
  });

  it("stops at a 401 and keeps everything", async () => {
    const { sync } = setup({ reply: () => answer(401) });
    expect(await sync.addDiagnosis({ clientId: "c1", prediction })).toBe("auth");
    expect((await sync.pending()).waiting).toBe(1);
  });

  it("never sends one farmer's check from another's account", async () => {
    let online = false;
    const { sync, calls, storage } = setup({ reply: () => (online ? null : answer(503)) });
    await sync.addDiagnosis({ clientId: "c1", prediction });
    online = true;
    calls.length = 0;

    state.phone = "961234567";
    expect(await sync.flush()).toBe("empty");
    expect(calls).toEqual([]);
    expect((await sync.pending()).waiting).toBe(0);
    expect(await storage.all()).toHaveLength(1);

    state.phone = "971234567";
    await sync.flush();
    expect(calls).toHaveLength(1);
  });
});

describe("photos", () => {
  const photo = new Blob(["x"], { type: "image/jpeg" });

  it("are not queued without consent", async () => {
    const { sync, uploads } = setup();
    await sync.addDiagnosis({ clientId: "c1", prediction, photo });
    expect(uploads).toEqual([]);
  });

  it("follow their check", async () => {
    adoptProfile({ photo_consent: true }, state.phone);
    const { sync, uploads } = setup();
    await sync.addDiagnosis({ clientId: "c1", prediction, photo });
    expect(uploads).toEqual(["/api/v1/diagnoses/c1/photo/"]);
  });

  it("wait for Wi-Fi without holding up other items, unless allowed", async () => {
    adoptProfile({ photo_consent: true }, state.phone);
    const { sync, uploads } = setup({ metered: () => true });
    expect(await sync.addDiagnosis({ clientId: "c1", prediction, photo })).toBe("empty");
    expect(uploads).toEqual([]);
    expect((await sync.pending()).waiting).toBe(1);
    state.photosOnMobileData = true;
    await sync.flush();
    expect(uploads).toHaveLength(1);
  });

  it("waiting ones are deleted when consent is withdrawn", async () => {
    adoptProfile({ photo_consent: true }, state.phone);
    const { sync, uploads } = setup({ metered: () => true });
    await sync.addDiagnosis({ clientId: "c1", prediction, photo });
    await sync.editProfile({ photo_consent: false });
    expect((await sync.pending()).waiting).toBe(0);
    expect(uploads).toEqual([]);
  });

  it("knows mobile data and data saver", () => {
    expect(onMeteredConnection({ type: "cellular" })).toBe(true);
    expect(onMeteredConnection({ type: "wifi", saveData: true })).toBe(true);
    expect(onMeteredConnection({ type: "wifi" })).toBe(false);
  });
});

describe("profile and order", () => {
  it("sends the profile, then checks, then feedback", async () => {
    let online = false;
    const { sync, calls } = setup({ reply: () => (online ? null : answer(503)) });
    await sync.addFeedback({ diagnosisClientId: "c1", wasCorrect: true });
    await sync.addDiagnosis({ clientId: "c1", prediction });
    await sync.editProfile({ district: "Choma" });
    online = true;
    calls.length = 0;
    await sync.flush();
    expect(calls.map((call) => call.path)).toEqual([
      "/api/v1/me/",
      "/api/v1/diagnoses/sync/",
      "/api/v1/feedback/",
    ]);
  });

  it("dates an edit after the copy it changes, even on a slow clock", async () => {
    adoptProfile({ updated_at: "2026-12-01T12:00:00.000Z" }, state.phone);
    const { sync, calls } = setup({ now: () => Date.parse("2026-12-01T11:00:00Z") });
    await sync.editProfile({ photo_consent: false });
    expect(calls[0].body.updated_at > "2026-12-01T12:00:00.000Z").toBe(true);
  });

  it("leaves out a correction when the answer was right", async () => {
    const { sync, calls } = setup();
    await sync.addFeedback({ diagnosisClientId: "c1", wasCorrect: true, correctedClassId: "x" });
    expect(calls[0].body).not.toHaveProperty("corrected_class_id");
  });

  it("signing out resets consents", () => {
    adoptProfile({ photo_consent: true, location_consent: true, district: "Choma" }, state.phone);
    signOut();
    expect([state.photoConsent, state.shareLocation, state.profile]).toEqual([false, false, {}]);
  });
});

describe("history", () => {
  const remote = { client_id: "r1", captured_at: "2026-11-01T08:00:00Z", prediction };

  it("restores once, and is only shown to its farmer", () => {
    mergeHistory([historyEntry(remote)], state.phone);
    mergeHistory([historyEntry(remote)], state.phone);
    expect(state.history.filter((entry) => entry.clientId === "r1")).toHaveLength(1);

    state.phone = "961234567";
    expect(state.history).toEqual([]);
    addHistoryEntry({ clientId: "mine", classId: "maize__healthy" });
    expect(state.history.map((entry) => entry.clientId)).toEqual(["mine"]);
  });
});
