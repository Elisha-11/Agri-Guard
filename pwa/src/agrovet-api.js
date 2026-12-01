/**
 * Network calls for the agrovet feature, behind ONE switch.
 *
 * Calls go to the backend (contract 0.6.0) as the signed-in farmer. The fake
 * server in src/agrovet-mock.js is for demos without a backend:
 *
 *   npm run dev                          mock off (VITE_AGROVET_MOCK=true turns it on)
 *   vite build                           mock OFF: a release never has fake shops
 *   vite build --mode demo               mock on, for demo builds only
 *
 * Every agrovet screen shows a "Demo data" banner while the mock is on. The
 * fake server is loaded only through a dynamic import behind the switch, so a
 * release build leaves it, its fake shops and their dummy numbers out
 * entirely.
 */

import { authFetch } from "./auth.js";
import { apiUrl } from "./native.js";

// A build decides on PROD and MODE only: the bundler replaces both with
// literals, so in a release this folds to `false` and the mock module is never
// emitted. (An unset VITE_ variable is not a literal at that stage, which is
// why it is only read in development.)
export const AGROVET_MOCK = import.meta.env.PROD
  ? import.meta.env.MODE === "demo"
  : import.meta.env.VITE_AGROVET_MOCK === "true";

/** Longest message a farmer can send (1,000 characters, confirmed by the project lead). */
export const MESSAGE_MAX_LENGTH = 1000;

/** The farmer's district in mock mode. The real one is in the profile. */
export const MOCK_DISTRICT = AGROVET_MOCK ? "Example District" : null;

/** `fetch` for agrovet endpoints: the fake server in mock mode, the network otherwise. */
export async function agrovetFetch(path, init = {}) {
  if (AGROVET_MOCK) {
    const { mockServer } = await import("./agrovet-mock.js");
    return mockServer.handle(path, init);
  }
  // The directory is public; everything else belongs to the signed-in farmer.
  return path.startsWith("/api/v1/agrovets/") ? fetch(apiUrl(path), init) : authFetch(path, init);
}
