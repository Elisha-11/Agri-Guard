# 0022. Shops register in the app; an admin approves before they can sign in

- **Status:** Proposed (changes how staff are linked in ADR 0021)
- **Date:** 2026-12-01
- **Deciders:** Robert Ng'onga Chishangila (chose SMS codes and keeping both sides); Elisha Lungu and Agness to confirm

## Context

Under ADR 0021 an admin added each shop and linked its staff by hand.

## Decision

- A shop registers with its details and a phone number proved by SMS code. Registering creates no account, shop or
  session, so there is nothing to sign in to before approval.
- The credential is phone + SMS code, as for farmers. No passwords.
- An admin approves or rejects in the admin. Rejecting needs a reason, which the shop sees. A decision is final; a
  rejected shop may register again, and an approved one is suspended on its own page.
- Shop sign-in is its own endpoint, which refuses anyone not approved and says why, but only after the code is right.
- A number may be both a farmer and a shop. Registering, waiting or being rejected never affects farmer sign-in.
- One registration may wait per number.

## Alternatives considered

- **Password:** needs a reset flow and limits on guessing; SMS codes already do both.
- **One role per number:** shop owners who also farm would need a second number.

## Consequences

- Admins must check that the person really works at the shop, because staff see what farmers share.
- The shop is not told of the decision; it finds out when it next tries to sign in.
- More staff for a shop are still linked by an admin.
