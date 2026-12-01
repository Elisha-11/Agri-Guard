# 0020. Farmers ask agrovets through the app; staff relay replies for now

- **Status:** Proposed
- **Date:** 2026-12-01
- **Deciders:** Elisha Lungu, Agness, Robert Ng'onga Chishangila

## Context

The PWA's "Find agrovet" screens (contract 0.6.0) need a directory, requests, replies and messages. The spec left
open the photo endpoint and the rate limits.

## Decision

- **Photo:** its own endpoint, `PUT /agrovet-requests/{client_id}/photo/`. Showing a photo to one agrovet is not
  consent to train on it, so it neither needs nor implies `photo_consent`. Metadata is stripped as in ADR 0011.
- **Limits:** 10 requests per farmer and 100 per agrovet in 24 hours (settings). Past them the API answers 429 and
  the phone keeps the request queued.
- **Phone numbers:** the farmer's number is shown only with `share_phone`. The admin shows `contact`, never the
  farmer's account.
- **Suspended agrovet:** 400 `agrovet_unavailable` for a new request; a resend of one already stored still succeeds.
- **Times** are written in UTC, because the phone compares them as text.
- **Agrovets have no sign-in yet.** Staff enter replies and messages in the admin.

## Consequences

- Relaying by staff does not scale past a pilot; agrovets need their own sign-in and inbox next.
- The limits count rows, so two requests sent at the same instant can pass a limit by one. That is acceptable.
