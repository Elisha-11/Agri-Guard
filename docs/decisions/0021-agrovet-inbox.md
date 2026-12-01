# 0021. Agrovet staff sign in by phone and reply in the app

- **Status:** Proposed
- **Date:** 2026-12-01
- **Deciders:** Elisha Lungu, Agness, Robert Ng'onga Chishangila

## Context

Under ADR 0020 only admin users could reply to farmers, which does not scale past a first trial.

## Decision

- Staff use the farmer sign-in (phone + SMS code). An admin links their account to a shop (`Agrovet.staff`).
- `GET /me/` says `is_agrovet_staff`; the app then shows an inbox of the shop's open requests and a reply form.
- The link is checked on every call: removing someone, or suspending the shop, takes effect at once. A request to
  another shop reads as 404.
- Staff see what the farmer shared and nothing else. The phone number appears only with `share_phone`, and the
  photo is served by the API, not from a media URL. Closing the request ends the shop's access to it.
- Replies are idempotent on `client_id` and record who sent them (`replied_by`, never shown to the farmer).
- The inbox needs signal and is kept in memory only, so farmers' details are not stored on a shop's phone.

## Alternatives considered

- **A separate staff account type or web portal:** more to build and secure than a pilot needs.
- **Staff adding themselves to a shop:** anyone could then read farmers' requests.

## Consequences

- Staff must sign in once before an admin can link them.
- Staff can read farmers' messages but answer them only with a reply; notifications and chat come later.
