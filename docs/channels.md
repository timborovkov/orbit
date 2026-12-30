# Connectors

A connector brings in what happened, offers tools and delivers what the policy
gateway allowed. It contains no agent logic: no scoring, no stages and no code
that decides what is worth doing. The agent's session decides, as
[architecture.md](../architecture.md#11-mission-loop-and-execution-modes)
describes.

## What comes in

- Record an event and call `postToMission` from
  [the session store](../apps/web/src/lib/runtime/sessions/store.ts) in the same
  transaction. Posting it afterwards can lose the event, and advancing a
  provider cursor before it is recorded loses it for good.
- Use `source: 'external'` for anything whose text comes from outside. Only that
  marks it as untrusted for the model.
- Give the event a `key` that names the provider's item, so a repeated webhook or
  poll does nothing. The body needs the IDs that the connector's tools take.
- An event that a provider pushes while the agent is paused is recorded and posted
  as usual, and the agent reads it after it resumes. A poll waits instead and
  leaves its cursor where it was.
- Resolve the agent and account on the server from trusted routing data. Leave
  secrets and authentication headers out of the stored payload.

## What the agent can do

Tools live in [one source per connector](../apps/web/src/lib/runtime/sessions/tools/index.ts).
A source offers only what the agent was granted, and the gateway checks again.

- **Every channel action needs its own grant.** An empty tool list allows the
  native tools that stay inside Orbit, but no channel action.
- **An outbound tool proposes and never sends.** Its idempotency key names the
  provider target, such as the post it answers, so that no other path can act on
  the same target twice.
- **One action can have two permissions.** `x.reply` covers answering someone who
  addressed the account, and `x.engage` joining a conversation uninvited. Both
  are `x.reply` actions with one key per post. Orbit tells them apart from its own
  records, when the agent proposes, at approval and at dispatch. It never relies
  on what the model says.
- **Email review depends on two action names.** An answer written after a
  `people.search` or `people.introduce` action always waits for approval, because
  those tools show what others told the agent. Renaming either one, or no longer
  recording it, silently removes that check.
- **Tests and evaluations use the same tools.** The gateway suppresses their
  writes. A connector must also leave people, memory and its own tables alone when
  `session.simulated` is set. Evaluations answer reads from recorded results and
  reach no service.

## Delivery

`prepareDelivery` checks the connection, recipient and opt-outs again, because an
approval can be days old. If the provider has no idempotency keys, set
`requiresDispatchMarker` and retry only what the provider clearly rejected.

`send` runs inside the dispatch transaction, which holds the agent lock and the
global pause row. Work that takes more than a few seconds must not happen there.
Give the action a `dispatch` handler that prepares outside the transaction and
then calls `processOutboundJob` with an override whose `send` makes only the
final write, as [browser submissions](../apps/web/src/lib/runtime/browser/submit.ts)
do.

## Work that outlives a tool call

Register a job for provider work that finishes later in
[`pendingWork`](../apps/web/src/lib/runtime/pending-work.ts), and enqueue it in the
transaction that writes the domain row. Generic queue cancellation does not know
that row, so `finalizeLifecycle`, `onDeadLetter` and `reconcile` must each be able
to close it, and more than once. Set `keepJobForCancellation` when the provider
has to confirm a cancellation after a pause or stop.

## Evidence

Memory and People trace every fact to a message. `run_memory_evidence` contains
only messages that belong to a run from before sessions, and exists for that
history. New code reads `message_evidence`, or `memory_evidence` to include
outcomes. With the old view it would find nothing and report no error.

See also [X accounts](x-agent-accounts.md) and [introductions](introductions.md).
