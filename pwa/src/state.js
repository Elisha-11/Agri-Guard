/**
 * App state for the AgriGuard PWA.
 *
 * Settings and the check history persist in localStorage so the app is usable
 * offline and across restarts. The image being diagnosed right now is held in
 * memory only — a full-size photo has no business in localStorage.
 *
 * Checks are sent to the server by src/sync.js; the entries here are what the
 * phone shows. On a shared phone each farmer sees only their own (`owner`).
 */

const KEY = "agriguard.v1";
const MAX_HISTORY = 50;

const defaults = {
  language: "en",
  voiceNarration: true,
  phone: "",
  signedIn: false,
  // Signed in on the shop screen: the app opens on the agrovet inbox.
  shopMode: false,
  // Nearby outbreak alerts use the phone's location only after the farmer
  // turns them on (docs/offline-sync.md "Location and privacy", ADR 0019).
  locationConsent: false,
  // The three below are opt-in, per farmer, and reset on sign-out (src/sync.js).
  shareLocation: false,
  photoConsent: false,
  photosOnMobileData: false,
  profile: {},
  profileUpdatedAt: null,
  history: [],
};

function load() {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return { ...defaults };
    return { ...defaults, ...JSON.parse(raw) };
  } catch {
    // Private mode, blocked storage or corrupt JSON — carry on with defaults.
    return { ...defaults };
  }
}

const persisted = load();

function save() {
  try {
    localStorage.setItem(
      KEY,
      JSON.stringify({
        language: persisted.language,
        voiceNarration: persisted.voiceNarration,
        phone: persisted.phone,
        signedIn: persisted.signedIn,
        shopMode: persisted.shopMode,
        locationConsent: persisted.locationConsent,
        shareLocation: persisted.shareLocation,
        photoConsent: persisted.photoConsent,
        photosOnMobileData: persisted.photosOnMobileData,
        profile: persisted.profile,
        profileUpdatedAt: persisted.profileUpdatedAt,
        history: persisted.history,
      }),
    );
  } catch {
    // Out of quota or storage denied: the session still works, it just will
    // not be remembered next time.
  }
}

/** Entries from before accounts existed have no owner and stay visible. */
const mine = (entry) => !entry.owner || entry.owner === persisted.phone;

export const state = {
  get language() {
    return persisted.language;
  },
  set language(value) {
    persisted.language = value;
    save();
  },

  get voiceNarration() {
    return persisted.voiceNarration;
  },
  set voiceNarration(value) {
    persisted.voiceNarration = Boolean(value);
    save();
  },

  get phone() {
    return persisted.phone;
  },
  set phone(value) {
    persisted.phone = value;
    save();
  },

  get signedIn() {
    return persisted.signedIn;
  },
  set signedIn(value) {
    persisted.signedIn = Boolean(value);
    save();
  },

  get shopMode() {
    return persisted.shopMode;
  },
  set shopMode(value) {
    persisted.shopMode = Boolean(value);
    save();
  },

  get locationConsent() {
    return persisted.locationConsent;
  },
  set locationConsent(value) {
    persisted.locationConsent = Boolean(value);
    save();
  },

  get shareLocation() {
    return persisted.shareLocation;
  },
  get photoConsent() {
    return persisted.photoConsent;
  },
  get photosOnMobileData() {
    return persisted.photosOnMobileData;
  },
  set photosOnMobileData(value) {
    persisted.photosOnMobileData = Boolean(value);
    save();
  },
  /** display_name, province, district and is_agrovet_staff. */
  get profile() {
    return persisted.profile;
  },
  get profileUpdatedAt() {
    return persisted.profileUpdatedAt;
  },

  get history() {
    return persisted.history.filter(mine);
  },
};

/**
 * The photo currently being diagnosed, plus its prediction once it arrives.
 * Lives only for the life of the page.
 */
export const session = {
  /** @type {Blob|null} */
  imageBlob: null,
  /** @type {string|null} object URL for display */
  imageUrl: null,
  /** @type {object|null} prediction from inference/diagnose.js */
  prediction: null,
  /** @type {string[]} reasons the quality check rejected the photo */
  rejectReasons: [],
  /** @type {string|null} client_id of this check, once it has a prediction */
  clientId: null,
};

export function setSessionImage(blob) {
  if (session.imageUrl) URL.revokeObjectURL(session.imageUrl);
  session.imageBlob = blob;
  session.imageUrl = blob ? URL.createObjectURL(blob) : null;
  session.prediction = null;
  session.clientId = null;
  session.rejectReasons = [];
}

/** Add a completed check to the history. `thumb` is a small data URL. */
export function addHistoryEntry(entry) {
  persisted.history.unshift({
    id: `check-${Date.now()}`,
    checkedAt: Date.now(),
    owner: persisted.phone,
    ...entry,
  });
  trimHistory();
  save();
}

/** Keep each farmer's newest MAX_HISTORY checks. */
function trimHistory() {
  const kept = new Map();
  persisted.history = persisted.history.filter((entry) => {
    const count = (kept.get(entry.owner) ?? 0) + 1;
    kept.set(entry.owner, count);
    return count <= MAX_HISTORY;
  });
}

/** Add checks restored from the server that this phone does not have. */
export function mergeHistory(entries, owner) {
  const known = new Set(persisted.history.map((entry) => entry.clientId).filter(Boolean));
  const fresh = entries.filter((entry) => !known.has(entry.clientId));
  if (!fresh.length) return;
  persisted.history.push(...fresh.map((entry) => ({ ...entry, owner })));
  persisted.history.sort((a, b) => b.checkedAt - a.checkedAt);
  trimHistory();
  save();
}

/** client_ids of every check on this phone, whoever it belongs to (src/photos.js). */
export function historyClientIds() {
  return new Set(persisted.history.map((entry) => entry.clientId).filter(Boolean));
}

export function updateHistoryEntry(clientId, changes) {
  const entry = persisted.history.find((item) => item.clientId === clientId);
  if (!entry) return;
  Object.assign(entry, changes);
  save();
}

export function findHistoryByClientId(clientId) {
  return (clientId && state.history.find((item) => item.clientId === clientId)) || null;
}

/** Take profile fields (contract `Farmer`, or part of it) for the farmer `owner`. */
export function adoptProfile(changes, owner) {
  if (owner !== persisted.phone) return; // signed out meanwhile
  for (const key of ["display_name", "province", "district", "is_agrovet_staff"]) {
    if (key in changes) persisted.profile = { ...persisted.profile, [key]: changes[key] };
  }
  if (changes.preferred_language) persisted.language = changes.preferred_language;
  if ("photo_consent" in changes) persisted.photoConsent = changes.photo_consent === true;
  if ("location_consent" in changes) persisted.shareLocation = changes.location_consent === true;
  if (changes.updated_at) persisted.profileUpdatedAt = changes.updated_at;
  save();
}

export function findHistoryEntry(id) {
  return state.history.find((item) => item.id === id) ?? null;
}

export function clearHistory() {
  persisted.history = persisted.history.filter((entry) => !mine(entry));
  save();
}

export function signOut() {
  persisted.signedIn = false;
  persisted.shopMode = false;
  persisted.phone = "";
  // A shared phone: the next person must opt in to location themselves.
  persisted.locationConsent = false;
  persisted.shareLocation = false;
  persisted.photoConsent = false;
  persisted.photosOnMobileData = false;
  persisted.profile = {};
  persisted.profileUpdatedAt = null;
  save();
}
