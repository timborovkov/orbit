# Consent-based introductions

To give an agent a fixed introduction recipient, add an internal contact in
**People** or confirm an email on an existing record. In the agent’s
**Settings → People and introductions → Who it introduces people to**, select the
person and confirmed address. That assignment gives the agent permission to propose
introductions to the selected person even with the introduction switch under **What it
may do** off. Agents without an assignment use that switch for open-ended
matchmaking. Looking people up is an independent switch, limited to the agent’s own
observations.

For email delivery, turn on **Introduce people by email** under **Routines → Introduce people**
and enable the agent’s email mailbox. Email delivery requires a configured
worker Resend key and a mailbox on the configured sending domain when one is set.

## Continue an introduction from an X post

The Nordic Agent Builders Scout can propose a founder and its assigned recipient
from a saved X post. **People → Introductions** shows the post, the match rationale
and the missing email. Use **Copy private opt-in message** to ask about interest
privately. The message asks the founder to email the Scout from their preferred
address when the mailbox is enabled.

After the Scout receives an email, open **Link eligible email** on the proposal.
Enter the address and explain why the email and X post belong to the same person.
Orbit checks the Scout’s inbound evidence and links the email to the founder’s
existing People record. The same proposal can then show the final disclosure.
A reply to the private message expresses interest. Record each participant’s
consent after they review the exact email.

## Review and send

Open **People → Introductions** and show both participants the exact subject,
body and two visible To addresses. Each person will see the other’s address.
For the assigned person, Orbit uses the confirmed address selected in Settings.
Other participants each need one distinct eligible email identity backed by
inbound evidence the proposing agent can access.

Obtain each person’s decision separately and record its evidence on the
proposal. The first agreement leaves it waiting. The second creates a
read-only **Email introduction** in Approvals. Declining blocks the send.
Changing the disclosure or its identity bindings requires a new proposal
and fresh consent. Historical review-only proposals and their approvals
remain available. Use a new proposal to collect consent for email disclosure.

Switch the agent to **Live** and release the global outbound pause before
approving. Approval queues one new email from the agent’s mailbox. Both
addresses go in To, and replies can return to the agent’s mailbox. The worker
checks both current agreements, the addresses and identities, the approved
payload, the grant, Live mode, lifecycle, global pause, outbound budget and
sender configuration before sending. Removing or replacing the assignment,
invalidating the selected email, or withdrawing consent blocks an unsent
introduction.

An administrator can dismiss an unsent proposal from its detail page, including
one awaiting a founder email. Dismissal closes linking, consent, and approval,
and blocks queued delivery. Orbit keeps the proposal and records the operator’s
dismissal alongside any earlier decisions.

The proposal and the agent’s **Activity → History** show the delivery
outcome and the Resend message ID upon provider acceptance. Retries reuse the
same provider idempotency key while Resend can still deduplicate the request.
A blocked or failed send stays in history.
Check the reason and confirm the provider outcome before considering a new
proposal.

## Verify the workflow

Run the targeted scenarios against a migrated PostgreSQL test database.

```sh
bun test tests/introductions.test.ts tests/outbound-email.test.ts
```

The scenarios use synthetic observations and a stubbed transport. They cover
the Scout with the general proposal grant off, a saved X post without a founder
email, linking and resuming the same proposal, and exact consent and approval.
The Playwright spec also covers the Scout setup, private message copy, People
linking and approval blockers. `bun run db:seed:demo` creates a Shadow Scout
with a saved synthetic founder post for local UI checks.

```sh
bun run build
bunx playwright test tests/introductions.spec.ts
```
