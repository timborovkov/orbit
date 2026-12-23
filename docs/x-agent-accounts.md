# X agent accounts

## Connect a dedicated account

In X Developer Console, configure a confidential OAuth 2.0 Web App with user
authentication, Read and Write access, and the exact redirect URI
`<APP_URL>/api/x/oauth/callback`. Set `X_OAUTH_CLIENT_ID` and
`X_OAUTH_CLIENT_SECRET` on both Orbit services. Configure
`ORBIT_ENCRYPTION_KEY` before connecting. Enable API access and fund the app
where required. X documents pay-per-use and Enterprise access. Check endpoint
availability, credits and limits in the app's Developer Console.
[Authentication mapping](https://docs.x.com/fundamentals/authentication/guides/v2-authentication-mapping)
· [OAuth PKCE](https://docs.x.com/fundamentals/authentication/oauth-2-0/authorization-code)
· [Pricing](https://docs.x.com/x-api/getting-started/pricing).

Orbit requests `tweet.read` and `users.read` for identity and mentions,
`tweet.write` for posts and replies, and `offline.access` for refresh. Under
**Abilities → X**, select **Connect with X**. Verify the returned handle against
the dedicated X account. The manual token option accepts an existing user access
token and requires manual replacement at expiry. `X_BEARER_TOKEN` is the separate
app-only credential for recent search, which finds posts and the deeper replies
under the agent's own posts. Reading a post or a profile uses the connected account.

On X, sign into the dedicated account and open **Settings and privacy → Your
account → Automation** where available. Follow the prompts to link the
managing human-run account, then check the automated label and managing
account link on the public profile. Contact X if the setting is unavailable.
Use the connected-apps settings on X to revoke provider access when retiring a
connection. [X automated-account labels](https://help.x.com/en/using-x/automated-account-labels).

Permission to post, answer posts and answer direct messages belongs to the account
it was given for. Connecting a different account, or disconnecting, withdraws those
grants and the confirmation that X approved AI replies. Choose again what it may do
afterwards. Reconnecting the same account keeps them.

## Daily reads

X bills each post, profile and other item it returns. The daily X read limit under
**Settings → Spending limits** covers every read Orbit makes for the agent: its own
searches and lookups, and the checks for mentions, replies, direct messages,
follows and post metrics. Pass every new X request through
[`xReader`](../apps/web/src/lib/runtime/x/reads.ts), or it escapes the limit.

Reads can be missing from the count in one case. A caller that already holds the
agent lock counts them in its own transaction, so a rollback removes the count while
X still bills the request.

## Posts

The approval editor displays X's weighted text count. CJK characters and
emoji can weigh two, and valid URLs count as 23 characters.
[X character counting](https://docs.x.com/fundamentals/counting-characters).

An uncertain provider write is recorded as failed with an unconfirmed
outcome. Check the account on X for the post. Orbit blocks identical text
for the same agent and account after a confirmed or uncertain submission.
Changing the publishing guidance or the facts it may publish invalidates earlier
drafts. Reconnect if X rejects the refresh token or the outcome of refresh rotation
cannot be established.

## Public replies

**X accepts a reply through its API only when the post's author mentioned the account
or quoted one of its posts.** Orbit checks this with X before it sends. An agent that
may join conversations uninvited therefore still cannot do so through the API. Use
one of these instead:

- **I post the replies myself** in the X account panel on Abilities. The agent drafts, and an
  administrator posts from **Conversations**. This also works without a connected account.
- The agent's own browser, under **Abilities → Browser**.

A post gets one reply, whichever way it is sent.
[X Manage Posts](https://docs.x.com/x-api/posts/manage-tweets/introduction).

Confirm in Orbit only what X has approved in writing for AI replies. Without that
confirmation the agent drafts replies but cannot send them.
[X automation rules](https://help.x.com/en/rules-and-policies/x-automation).

A reply through the API also needs the author's recorded permission, even when the
author addressed the account. Record it under **Abilities → People →
Record someone's answer** with the author's numeric account ID prefixed with `x:`.
Without it the policy gateway refuses the reply.

No hosted reply has been verified yet. For the first one, use a controlled post that
mentions the account, record the author's permission, and keep **Ask me first** on.
Confirm that exactly one reply appears on X.

## One-to-one direct messages

Turn on **Answer direct messages** on its Abilities page and reconnect with X when prompted.
The app needs user authentication with DM access and the returned grant must include
`dm.read` and `dm.write`. The default connection continues to request the original
public scopes. Check DM endpoint entitlement, funding and limits in the X Developer
Console.
[DM lookup](https://docs.x.com/x-api/direct-messages/lookup/integrate) ·
[DM sending](https://docs.x.com/x-api/direct-messages/manage/integrate).

X exposes up to 30 days of history. Older messages and those sent by the account
serve as context and do not wake the agent.

Each reply identifies the inbound event and includes a STOP instruction.
Opt-outs are retained for the account and peer, including across reconnects.
The dispatcher verifies the conversation again before sending. Provider
timeouts or interrupted writes appear as **Delivery unconfirmed**. Subsequent
polls match a unique account-sent echo against the original thread, exact text
and two-minute dispatch window. Missing or ambiguous matches require inspection
on X. An unconfirmed write holds a slot in the agent’s outbound budget for
the original UTC day and month. Removing the account closes its pending reviews.
Orbit does not automatically repeat an uncertain write. X may limit
lookup or sending separately, and Orbit cannot recover events outside the
provider's lookup window.
[X automation rules](https://help.x.com/en/rules-and-policies/x-automation#C.-Automated-Direct-Messages).
