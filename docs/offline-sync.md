# Offline Sync Rules (contract v0.3.0)

The PWA must work with **no connectivity for days**. Diagnoses are created on the device and pushed to the server
later. The server is never required for a diagnosis to happen.

## Identity

- Every diagnosis gets a **client-generated UUIDv4** (`client_id`) at the moment of capture.
- `client_id` is the idempotency key. Sending the same `client_id` twice never creates two rows.

## Queue (PWA, IndexedDB store `sync_queue`)

- Every new diagnosis and every feedback item is appended to the queue.
- Flush in this order: profile edits (`PATCH /me/`), then farms (`POST /farms/`), then diagnoses, then feedback.
  A diagnosis can only reference a farm the server already has, and a location is only kept if the server
  already knows the farmer consented (see below). Photos go last, after their diagnosis.
- Flush when: the app opens online, the `online` event fires, the farmer comes back to the app, or
  Background Sync fires (where supported).
- Items are tagged with the signed-in farmer and only sent from that account (shared phones).
- Batch size: up to **25 items** per `POST /api/v1/diagnoses/sync/`.
- Retry with exponential backoff: 30 s, 2 min, 10 min, then every 10 min while the app is open. Reset on
  success. Only timed retries lengthen the wait. Needed because a phone can report being online without reaching the
  server, and then no `online` event ever comes.
- On metered connections, photos are **not** uploaded unless the farmer allows it in Settings. Diagnosis metadata
  (a few hundred bytes) always syncs.
- The UI shows a "pending sync: N" count while the queue is non-empty.

## Server behaviour per item

| Situation | Server action | Per-item result `status` |
|-----------|---------------|--------------------------|
| New `client_id` | Create diagnosis | `created` |
| Known `client_id`, same owner | No change. Return existing server id. | `duplicate` |
| Known `client_id`, different owner | Reject | `conflict` |
| Fails validation (unknown `class_id`, bad coordinates, …) | Reject that item only | `invalid` + `errors` |

A `duplicate` is reported even if the resent copy differs or is invalid: the stored copy is kept as it was.

The batch always returns **HTTP 200** with one result per item, in order, unless the whole request is malformed
(400: `items` missing, empty or over 25, or an item without a valid UUID `client_id`) or unauthenticated (401). The PWA removes `created` and `duplicate` items from the queue, keeps `invalid` items
for inspection in a "could not sync" list, and logs `conflict` to Sentry.

## Conflict policy

Diagnoses are **append-only**. A farmer cannot edit the model's prediction after the fact, so there are no edit
conflicts. Corrections ("this was wrong, it is actually X") are separate `Feedback` records, which are also
append-only and keyed by their own `client_id`.

Profile edits use **last-write-wins** on `updated_at` (client timestamp, server clamps future timestamps to now).

## Clock skew

`captured_at` is the device clock and may be wrong. The server stores it as sent and also records `received_at`.
Reporting uses `captured_at` unless it is more than 30 days after `received_at` or before 2026-01-01, in which case
`received_at` is used.

## Location and privacy

- GPS is **optional** and requires explicit consent on first use.
- The server stores a diagnosis's location only if the farmer's profile has `location_consent: true`. Otherwise
  it drops the location and still creates the diagnosis.
- Coordinates are rounded on the device to **3 decimal places (~110 m)** before storage or sync. That is enough for
  district-level outbreak mapping without pinpointing a homestead.
