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
**Access → Approval rules → X account**, select **Connect with X**. Verify the
returned handle against the dedicated X account. The manual token option
accepts an existing user access token and requires manual replacement at
expiry. `X_BEARER_TOKEN` is the separate app-only recent-search credential.

On X, sign into the dedicated account and open **Settings and privacy → Your
account → Automation** where available. Follow the prompts to link the
managing human-run account, then check the automated label and managing
account link on the public profile. Contact X if the setting is unavailable.
Use the connected-apps settings on X to revoke provider access when retiring a
connection. **Disconnect X account** removes the local credential, stale
opportunities and unfinished connection attempts.
[X automated-account labels](https://help.x.com/en/using-x/automated-account-labels).

## Posts and mentions

Enable **X post** under **Channel permissions**. Add only public material
approved for this account and optionally set a schedule from 6 to 168 hours.
A schedule creates an opportunity for the agent to publish or skip. The first
opportunity is due one interval after saving the schedule. **Preview X post**
queues the same workflow and requires review. Shadow also requires review,
with approval available after the agent switches to Live. For automatic Live
posting, explicitly allow automatic scheduled posts. Approval rules can
still require review. Delivery rechecks current policy and the exact
connection. **History → Activity** shows the result, post ID and link.
[Create post](https://docs.x.com/x-api/posts/create-post).

The approval editor displays X's weighted text count. CJK characters and
emoji can weigh two, and valid URLs count as 23 characters.
[X character counting](https://docs.x.com/fundamentals/counting-characters).

Turn on **Check for mentions every 15 minutes** for that account. The account
settings show the latest poll time and result, including access errors. Each poll
reads up to ten entries from the official mention timeline and saves the cursor
and event jobs together. Replies can include the original post as thread context. Orbit accepts public mentions addressed to the
connected account within the last 48 hours. It preserves the author and
conversation ID and deduplicates repeat fetches. The agent can choose no
action. Inbound mentions never grant recipient consent. Record prior written
X approval for AI replies and record the author's permission before delivery.
X enforces its own reply eligibility at send time.
[Get mentions](https://docs.x.com/x-api/users/get-mentions)
· [X automation rules](https://help.x.com/en/rules-and-policies/x-automation).

An uncertain provider write is recorded as failed with an unconfirmed
outcome. Check the account on X for the post. Orbit blocks identical text
for the same agent and account after a confirmed or uncertain submission.
Changing the approved public material invalidates earlier drafts.
Orbit retries confirmed write rate limits and temporary token endpoint
failures within its queue retry limits. Reconnect if X rejects the refresh
token or the outcome of refresh rotation cannot be established.

## One-to-one direct messages

In **Access → Approval rules → X account**, enable the DM inbox and save.
Reconnect with X when prompted. The app needs user authentication with DM
access and the returned grant must include `dm.read` and `dm.write`.
The default connection continues to request the original public scopes.
Check DM endpoint entitlement, funding and limits in the X Developer Console.
[DM lookup](https://docs.x.com/x-api/direct-messages/lookup/integrate) ·
[DM sending](https://docs.x.com/x-api/direct-messages/manage/integrate).

Open **X DMs** on the agent to see its connected account's conversations.
The worker polls every 15 minutes. X exposes up to 30 days of history.
Initial history and messages sent by the account provide context. Disabled
replies keep the inbox receive-only. Require approval routes new reply drafts
to the thread. Automatic permits dispatch in Live, subject to the account's
written AI reply approval, recipient preference, budgets and pause controls.
The configured agent model receives the incoming message and up to six earlier
messages in the same conversation. It may choose no action.

Each reply identifies the inbound event and includes a STOP instruction.
Opt-outs are retained for the account and peer, including across reconnects.
The dispatcher verifies the conversation again before sending. Provider
timeouts or interrupted writes appear as **Delivery unconfirmed**. Subsequent
polls match a unique account-sent echo against the original thread, exact text
and two-minute dispatch window. Missing or ambiguous matches require inspection
on X. An unconfirmed write holds a slot in the agent’s outbound budget for
the original UTC day and month. Removing the account closes its pending reviews.
Turning Automatic back on applies to newly received DMs. Orbit does not
automatically repeat an uncertain write. X may limit
lookup or sending separately, and Orbit cannot recover events outside the
provider's lookup window.
[X automation rules](https://help.x.com/en/rules-and-policies/x-automation#C.-Automated-Direct-Messages).

## Adding another provider

Register a `ChannelAdapter` with its own stable provider ID. Supply schedule
and job handlers, normalize provider data through `enqueueChannelEvent`, and
provide account and conversation IDs for shared thread linkage. Register only
the provider's supported actions. An original publication action can define its
own draft validation and prompt constraints with the adapter's publication
profile. Each action supplies approval and delivery validation and its own
provider write. The registry connects those actions to grants, Approvals and
the outbound queue. Supply an Activity link resolver for provider IDs. OAuth,
credential rotation, mention cursors and reply invitations are X-specific.
