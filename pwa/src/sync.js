/**
 * Sending the farmer's checks, photos, feedback and profile edits to the
 * server (docs/offline-sync.md), and getting their history back on a new phone.
 *
 * Order: profile edits, diagnoses, feedback, photos. The server only keeps a
 * location or a photo once it knows the farmer agreed, and feedback and photos
 * need their diagnosis to be there first.
 *
 * Location: added only when the farmer turned it on in Settings, rounded to
 * 2 decimal places (~1 km, what the alerts card promises; the contract allows 3).
 * Photos: queued only with the farmer's consent, resized, never sent on mobile
 * data unless they allow it, and dropped when they withdraw consent.
 */

import { AUTH_DEMO, authFetch, hasTokens } from "./auth.js";
import { createOutbox } from "./outbox.js";
import { currentPosition, refreshAlerts, roundCoord } from "./alerts.js";
import { isNative, putJpegNative } from "./native.js";
import { state, adoptProfile, mergeHistory } from "./state.js";
import { setLanguage } from "./i18n.js";
import pkg from "../package.json";

/** Fired on window when the queue changes, so a "pending" count can redraw. */
export const SYNC_UPDATED = "agriguard:sync-updated";
export const BATCH_SIZE = 25; // contract: items maxItems
export const BACKOFF_MS = [30_000, 120_000, 600_000, 3_600_000];
const PHOTO_MAX_BYTES = 1024 * 1024; // contract
const ORDER = ["profile", "diagnosis", "feedback", "photo"];

/** The contract's GeoPoint bounds. Outside Zambia the server would refuse the whole item. */
const inZambia = ({ lat, lng }) => lat >= -18.1 && lat <= -8.2 && lng >= 21.9 && lng <= 33.8;

export function onMeteredConnection(connection = globalThis.navigator?.connection) {
  return Boolean(connection?.saveData) || connection?.type === "cellular";
}

/** Contract `DiagnosisCreate` for a prediction from inference/diagnose.js. */
export function buildDiagnosis({ clientId, prediction, capturedAt, location }) {
  return {
    client_id: clientId,
    crop: prediction.class_id.split("__")[0],
    captured_at: new Date(capturedAt).toISOString(),
    location: location ?? null,
    prediction,
    app_version: pkg.version,
  };
}

/** A contract `Diagnosis` as a history entry. The photo itself stays on the old phone. */
export function historyEntry(diagnosis) {
  return {
    id: diagnosis.client_id,
    clientId: diagnosis.client_id,
    checkedAt: Date.parse(diagnosis.captured_at),
    classId: diagnosis.prediction.class_id,
    confidence: diagnosis.prediction.confidence,
    severity: diagnosis.prediction.severity,
    status: diagnosis.prediction.status,
    modelVersion: diagnosis.prediction.model_version,
    thumb: null,
  };
}

export async function putJpeg(path, blob) {
  const body = new Uint8Array(await blob.arrayBuffer());
  return authFetch(
    path,
    { method: "PUT", headers: { "Content-Type": "image/jpeg" }, body },
    isNative ? { fetchImpl: putJpegNative, refreshImpl: (u, i) => fetch(u, i) } : {},
  );
}

const refused = (status) =>
  status === 401 ? "auth" : status === 429 || status >= 500 ? "retry" : null;

/**
 * @param {{storage?: object, api?: typeof authFetch, upload?: typeof putJpeg,
 *   position?: () => Promise<object|null>, metered?: () => boolean, uuid?: () => string, now?: () => number}} [deps]
 */
export function createSync(deps = {}) {
  const {
    api = authFetch,
    upload = putJpeg,
    position = currentPosition,
    metered = onMeteredConnection,
    uuid = () => crypto.randomUUID(),
    now = Date.now,
  } = deps;

  const json = (path, method, body) =>
    api(path, {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

  const outbox = createOutbox({
    ...(deps.storage ? { storage: deps.storage } : {}),
    owner: () => state.phone,
    order: ORDER,
    handlers: {
      async profile(item) {
        const response = await json("/api/v1/me/", "PATCH", item.payload);
        const stop = refused(response.status);
        if (stop) return stop;
        if (!response.ok) return "failed";
        // Later edits may still be queued; only adopt the server's copy after the last one.
        const left = (await outbox.items()).filter((other) => other.kind === "profile");
        if (left.length <= 1) adoptProfile(await response.json(), item.owner);
        return "done";
      },

      async feedback(item) {
        const response = await json("/api/v1/feedback/", "POST", item.payload);
        return refused(response.status) ?? (response.ok ? "done" : "failed");
      },

      async photo(item) {
        if (!state.photoConsent) return "drop";
        if (!state.photosOnMobileData && metered()) return "skip";
        const response = await upload(`/api/v1/diagnoses/${item.client_id}/photo/`, item.blob);
        return refused(response.status) ?? (response.ok ? "done" : "drop");
      },
    },
    batches: {
      diagnosis: {
        max: BATCH_SIZE,
        async send(items) {
          const response = await json("/api/v1/diagnoses/sync/", "POST", {
            items: items.map((item) => item.payload),
          });
          const stop = refused(response.status);
          if (stop) return stop;
          if (!response.ok) return "failed";

          const { results } = await response.json();
          const byId = new Map(results.map((result) => [result.client_id, result]));
          return items.map((item) => {
            const result = byId.get(item.client_id);
            if (!result) return "retry";
            if (result.status === "created" || result.status === "duplicate") return "done";
            console.warn("Diagnosis could not sync:", result.status, result.errors ?? "");
            return "failed";
          });
        },
      },
    },
  });

  let timer = null;
  let failures = 0;

  const changed = () => globalThis.window?.dispatchEvent?.(new Event(SYNC_UPDATED));

  async function flush() {
    if (AUTH_DEMO || !state.signedIn) return "off";
    clearTimeout(timer);
    let result;
    try {
      result = await outbox.flush();
    } catch (error) {
      console.error("Sync queue unavailable:", error);
      return "retry";
    }
    if (result === "retry") {
      const wait = BACKOFF_MS[Math.min(failures, BACKOFF_MS.length - 1)];
      failures += 1;
      timer = setTimeout(flush, wait);
      timer.unref?.();
    } else {
      failures = 0;
      if (result === "empty") refreshAlerts().catch(() => {});
    }
    changed();
    return result;
  }

  async function queue(kind, data) {
    if (AUTH_DEMO) return; // a demo has no account to send anything to
    await outbox.add(kind, data);
    changed();
  }

  return {
    outbox,
    flush,

    /** Queue a check and, with consent, its photo. Never rejects: a check must not fail over syncing. */
    async addDiagnosis({ clientId, prediction, capturedAt = now(), photo = null }) {
      try {
        let location = null;
        if (state.shareLocation) {
          const here = await position();
          const rough = here && { lat: roundCoord(here.lat), lng: roundCoord(here.lng) };
          // Consent may have been withdrawn while the phone was finding its position.
          if (rough && inZambia(rough) && state.shareLocation) location = rough;
        }
        await queue("diagnosis", {
          client_id: clientId,
          payload: buildDiagnosis({ clientId, prediction, capturedAt, location }),
        });
        if (photo && state.photoConsent && photo.size <= PHOTO_MAX_BYTES) {
          await queue("photo", { client_id: clientId, blob: photo });
        }
      } catch (error) {
        console.error("Could not queue the check:", error);
      }
      return flush();
    },

    async addFeedback({ diagnosisClientId, wasCorrect, correctedClassId = null }) {
      const payload = {
        client_id: uuid(),
        diagnosis_client_id: diagnosisClientId,
        was_correct: wasCorrect,
      };
      if (!wasCorrect && correctedClassId) payload.corrected_class_id = correctedClassId;
      await queue("feedback", { client_id: payload.client_id, payload });
      return flush();
    },

    /**
     * Change the profile here and on the server. `updated_at` is always after
     * the copy the edit was made from, so a phone whose clock runs slow cannot
     * have its edits (withdrawing consent, say) thrown away as out of date.
     */
    async editProfile(changes) {
      const seen = Date.parse(state.profileUpdatedAt ?? "") || 0;
      const updatedAt = new Date(Math.max(now(), seen + 1)).toISOString();
      adoptProfile({ ...changes, updated_at: updatedAt }, state.phone);
      if (changes.photo_consent === false) {
        for (const item of await outbox.items()) {
          if (item.kind === "photo") await outbox.remove(item.id);
        }
      }
      await queue("profile", { payload: { ...changes, updated_at: updatedAt } });
      return flush();
    },

    /** How many items wait to be sent, and how many the server refused. */
    async pending() {
      const items = await outbox.items();
      const count = (suffix) =>
        items.filter((item) => ORDER.some((kind) => item.kind === kind + suffix)).length;
      return { waiting: count(""), failed: count("_failed") };
    },

    /** After signing in: take the account's profile and earlier checks. Never rejects. */
    async restore({ isNew = false } = {}) {
      if (AUTH_DEMO || !hasTokens()) return;
      const owner = state.phone;
      try {
        if (isNew) {
          await this.editProfile({ preferred_language: state.language });
        } else if (!(await outbox.items()).some((item) => item.kind === "profile")) {
          const response = await api("/api/v1/me/", { cache: "no-store" });
          if (response.ok) {
            const profile = await response.json();
            adoptProfile(profile, owner);
            if (state.phone === owner) await setLanguage(state.language);
          }
        }
        const response = await api("/api/v1/diagnoses/", { cache: "no-store" });
        if (response.ok) {
          const page = await response.json(); // 100 newest; the phone keeps 50
          // As on the phone itself: a "consult" result named nothing, so it isn't listed.
          const named = page.results.filter((item) => item.prediction.status !== "consult");
          mergeHistory(named.map(historyEntry), owner);
        }
      } catch {
        // no signal: the next sign-in or sync tries again
      }
      await flush();
    },
  };
}

export const sync = createSync();

/** Flush now and whenever signal comes back. */
export function startSync() {
  if (AUTH_DEMO) return;
  sync.flush();
  window.addEventListener("online", () => sync.flush());
}
