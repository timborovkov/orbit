---
name: Orbit
description: A focused administration console for independent AI agents.
colors:
  bg: '#fafafa'
  surface: '#fff'
  subtle: '#f5f5f5'
  ink: '#171717'
  muted: '#666'
  faint: '#6b6b6b'
  border: '#e5e5e5'
  strong-border: '#d4d4d4'
  control-border: '#888'
  button: '#171717'
  button-ink: '#fff'
  hover: '#f0f0f0'
  focus: '#0070f3'
  danger: '#b42318'
  danger-bg: '#fff5f4'
  bg-dark: '#0a0a0a'
  surface-dark: '#0a0a0a'
  subtle-dark: '#111'
  ink-dark: '#ededed'
  muted-dark: '#a1a1a1'
  faint-dark: '#888'
  border-dark: '#292929'
  strong-border-dark: '#444'
  control-border-dark: '#777'
  button-dark: '#ededed'
  button-ink-dark: '#0a0a0a'
  hover-dark: '#1a1a1a'
  focus-dark: '#52a8ff'
  danger-dark: '#ff8a80'
  danger-bg-dark: '#251211'
  workspace-accent: '#563cc7'
  workspace-selection: '#f1edfc'
  workspace-accent-dark: '#baa9ff'
  workspace-selection-dark: '#241f35'
typography:
  headline:
    fontFamily: 'IBM Plex Sans Variable, Arial, sans-serif'
    fontSize: '1.5rem'
    fontWeight: 600
    lineHeight: 1.35
    letterSpacing: '-0.025em'
  title:
    fontFamily: 'IBM Plex Sans Variable, Arial, sans-serif'
    fontSize: '1rem'
    fontWeight: 600
    letterSpacing: '-0.015em'
  body:
    fontFamily: 'IBM Plex Sans Variable, Arial, sans-serif'
    fontSize: '0.875rem'
    lineHeight: 1.5
  label:
    fontFamily: 'IBM Plex Sans Variable, Arial, sans-serif'
    fontSize: '0.8125rem'
    fontWeight: 500
  metadata:
    fontFamily: 'IBM Plex Mono, monospace'
    fontSize: '0.75rem'
    fontWeight: 400
rounded:
  control: '6px'
  panel: '8px'
  tag: '5px'
spacing:
  small: '8px'
  medium: '16px'
  large: '24px'
  editor: '32px'
components:
  button-primary:
    backgroundColor: '{colors.button}'
    textColor: '{colors.button-ink}'
    rounded: '{rounded.control}'
    height: '36px'
    padding: '0 13px'
  button-outline:
    backgroundColor: '{colors.surface}'
    textColor: '{colors.ink}'
    rounded: '{rounded.control}'
  button-ghost:
    backgroundColor: 'transparent'
    textColor: '{colors.muted}'
    rounded: '{rounded.control}'
  button-destructive:
    backgroundColor: '{colors.surface}'
    textColor: '{colors.danger}'
    rounded: '{rounded.control}'
  workspace-input:
    backgroundColor: '{colors.surface}'
    textColor: '{colors.ink}'
    rounded: '{rounded.control}'
    padding: '10px 12px'
  workspace-tab:
    backgroundColor: 'transparent'
    textColor: '{colors.muted}'
    padding: '12px 2px'
  state-label:
    textColor: '{colors.muted}'
    rounded: '{rounded.tag}'
    padding: '3px 8px'
  configuration-workbench:
    backgroundColor: '{colors.surface}'
    rounded: '{rounded.panel}'
---

# Orbit design foundation

## Design direction

Orbit is a private administration console for independent AI agents. The
Vercel-inspired visual direction uses neutral surfaces, crisp one-pixel borders,
restrained density and clear type. Lead with operational content, visible state
and the next available action. Keep the original orbital emblem and its
violet/cyan colour in the header, sign-in and favicon.

This is the single design reference for Orbit. [Architecture](architecture.md)
owns product and runtime constraints. Update the relevant section here when
behavior or design decisions change.

## Visual system

Use the semantic tokens in the frontmatter for both light and dark appearances.
Primary actions reverse the neutral foreground/background pair. Violet marks
the active agent task, selected sections and the editor caret. Blue marks
keyboard focus. Red marks errors and destructive actions. The reversible global
pause uses a neutral outlined button. Use text alongside status colours.

Self-host IBM Plex Sans Variable for the interface. Use IBM Plex Mono at weight
400 for activity timestamps and small counts. Page headings use the headline
role and editor and result headings use the title role. Ordinary section
headings use 0.875rem at weight 600. Row titles and labels use 0.8125rem at
weight 500. Metadata starts at 0.75rem. Page headings reduce to 1.375rem on
phones, and text inputs use at least 1rem on narrow or coarse-pointer screens.
Use rem units for type and keep editor explanations within 68ch.

Controls use 6px corners, panels 8px, state labels 5px, dialog and sign-in
shells 10px, and agent monograms 12px. Use borders and tonal separation for
depth. Reserve shadows for inputs, selected appearance segments and
overlays. The shared dialog uses a 50% black backdrop.

## Console layout and navigation

Use a 1280px container for the sticky header and main content, with 40px
desktop gutters, 24px tablet gutters and 16px phone gutters. Main content
starts 32px below the header on larger screens and 24px below it at 600px
and narrower. Use a 4px spacing rhythm and align page headings and actions
to the same grid.

The desktop header keeps the brand, appearance and account controls above
a 44px navigation row. At 600px and narrower, the Workspace navigation menu
holds the same destinations and marks the active page. The global destinations
are Overview, Approvals, People, Evaluations, Templates, Knowledge, Skills and
MCP. The Approvals link shows the workspace-wide pending count when there are
pending items. Agents, recent activity and outbound controls are sections of
Overview. The agent breadcrumb
links directly to the Agents section.

Keep the header below menus and dialogs, respect the top safe area and leave
clearance for focused controls and anchor destinations. Every console page
starts with a keyboard-visible skip link to its main content.

When Orbit shows an external item, link directly to the original post, reply,
or page when a provider permalink is available. Use the shared external link
component for these links and announce that they open in a new tab. Link
citations and crawl targets to their original pages. Keep links to related
Orbit records available for reviewing runs, messages, and evidence. Use the
channel's permalink builder for X and future channels such as Reddit.

### Overview

Show database-derived counts, the agent table, recent audit activity and global
outbound controls. Explain that external writes stay suppressed except for
registered Live adapters under their configured approval rules.
Put the full mission beneath each agent name in muted,
wrapping text. Preserve line breaks and let long words wrap. Align table
headers to the logical start. Activity stacks below the primary column on
tablets. Controls stack and agent names wrap on phones.

The global pause action submits the desired state so repeating a request has
the same effect. Show its current state in text and give the action a pending
label while it saves.

Console routes share a persistent header layout. Segment `loading.tsx` files
keep that chrome mounted and show content-area skeletons shaped like lists or
forms instead of a full-page Orbit splash. Overview still streams its table and
activity behind placeholders. Keep skeletons static and out of the accessibility
tree; a visible loading status announces the wait. Spinner motion follows the
reduced-motion preference. Do not add skeletons to static public pages such as
sign-in.

### Sign-in and appearance

Use a centred, scrollable 400px panel with the 64px emblem, a 24px heading and
44px form controls. Provide a keyboard-accessible password visibility button
that preserves the password value. Sign-in and sign-out show pending feedback
and guard against repeated submissions.

Light, Dark and Auto use native radio segments with sun, moon and monitor icons.
The group takes one tab stop and supports arrow-key navigation. The selected
segment has a visible border and fill. Save the preference locally, apply it
before paint and change colours immediately. Auto tracks the operating system,
and browser theme colour follows the resolved appearance.

Validated local development with authentication disabled shows a persistent,
wrapping notice with the configured local identity and omits the Sign out control.
The identity is also used in the audit trail. See [local development](docs/development.md)
for the guarded launcher and environment options.

## Shared controls

Use the shared primary, outline, ghost and destructive buttons. The standard
height is 36px, workspace save controls are at least 40px and key touch actions
are at least 44px. Gate pointer hover effects by input capability. Pointer press
feedback uses a short scale transition with a strong ease-out. Keyboard actions
and reduced-motion interaction remain immediate. Use a subtle two-pixel
`:focus-visible` outline on interactive controls only. Skip-link targets and
other `tabIndex={-1}` landmarks must not draw a focus ring around large content
regions.

Use the shared shadcn Field, Label, Description, Error, Input and Textarea
primitives with the dedicated control-border token. Align related inputs at
40px on desktop, and place help below the control so wrapping help does not
stagger paired inputs. Link help and validation with `aria-describedby`
and use `aria-invalid` for invalid fields. Preserve entries on recoverable
errors and reveal the containing section before focusing an invalid field.
Use a shared form dialog with a compact header, scrollable body and a visible
action footer. Match the width to the task. Use a narrow dialog for agent
creation, a medium dialog for connections and a wide dialog for skills.
Separate save bars with a top border and subtle fill.

Use the Markdown editor for skill bodies and configuration prompt fields.
Write uses the editable Markdown source. Preview renders it and Split shows
both panes side by side, stacking them on phones. Toolbar actions format the
selection and participate in native undo. Keep the source value in the form
when changing modes. Email and approval drafts use the shared plain text
textarea.

Use the shared Select for choice lists and compact section navigation.
Menus align to the trigger and match its width. Flip or scroll the menu
when space is tight, allow long option labels to wrap and place the menu
above its dialog. Escape closes the menu first and restores focus to its
trigger. Use disclosures for optional settings and native details for
expandable records.

### Create agent

Use the shared Dialog with initial focus on Name and the template selector
immediately before it in the tab order. Choosing a template fills the mission.
Creation copies the selected defaults and starts the agent in Shadow with
external writes suppressed.

Trap focus in the dialog and return it to the trigger on dismissal. Escape,
Cancel and Close dismiss the dialog when idle. Backdrop clicks preserve the
draft. While submitting, keep text fields read-only and disable dismissal
and duplicate submissions. On validation failure, retain entries and focus
the first invalid field. On success, close after the server action completes.

## Agent workspace

Show agent identity, lifecycle, current configuration version and OpenRouter
status above the task tabs. The tasks are Configuration, Playground,
Knowledge, Memory, Email, Follow-ups, History, Approvals and Access. Save evaluation
cases from History or Email; open Comparisons from the global Evaluations
page. Use a horizontal tablist with Left, Right, Home and End support above
600px and a full-width Select at 600px and narrower. Keep task panels mounted
so drafts survive navigation.

### Configuration and identity

Use one editor and one save bar. Identity, Behaviour, Discovery and Models
each expose one field group. Discovery groups each source under its own heading.
Keep the polling switch beside **X search**. Lead with queries. Each query keeps
its expression, post type, optional max age and **Test query** together. Show
sample results inside the tested query, with the decision, reason and an
**Open on X** link for each post. Preview uses unsaved settings.

Keep shared filters and polling limits in disclosures beneath the queries.
Show the current settings in their summaries. A blank query age inherits the
agent default. On narrow screens, wrap the post type, age and test action
within their query. In Approvals, label the matched reply and group its saved
ancestors and conversation under **Reply context**. Mark partial threads in
the summary and show the missing evidence beside the available posts.

The section navigator is 192px wide and reduces to 156px at 900px and narrower.
At 600px and narrower it becomes a horizontal row and identity fields stack.

Each configuration save creates an immutable version. Keep unsaved values
on conflicts. After saving, Playground defaults to the newest version.
A deliberately selected historical version can be reused for replay.

Identity starts with a 64px picture preview, reduced to 48px on phones,
and Upload or Change and Remove controls. The agent heading and table
share the avatar and fall back to an initial when a picture is unavailable.
Keep uploaded pictures visible on narrow screens. Picture changes save
independently of configuration and preserve unsaved editor fields.
Accept JPEG, PNG and WebP up to 5 MB and normalize to a metadata-free
512px square WebP. Surface pending, failure and storage setup inline.
Serve private pictures from authenticated Orbit routes.

### Playground and history

Use a single conversation column. Align the configuration version and
optional recipient disclosure by label and control height on wider
screens, and stack them on phones. Keep the empty state compact so the
text composer is easy to reach. Explain that model usage can incur charges
and that the simulation does not post or send anything. Use the same
recipient IDs as the consent records.

The History tab is a compact, scannable run list: one line per run with source,
author/handle when known, a short plain-text title (HTML entities decoded and
tags stripped), status badge, relative time and configuration version. Expand a
row for full details. Filters stay client-side; paginate when the filtered set
is long. Keep the configuration-versions sidebar compact.

Show queued, running, awaiting approval, completed, failed and interrupted
states from persisted records. Stop watching explains that inference can
continue and links to the matching History entry. An awaiting-approval run
links to its review. Refresh while runs, knowledge jobs or scheduled
follow-ups are in flight so saved results appear without a manual reload.

History leads with the per-agent activity timeline (follow-up outcomes and
related internal events), then run details, exact configuration snapshots,
linked job status and the provider's recorded cost. Label missing cost
explicitly. Use a flexible primary column and a 280px version column,
stacked at 900px and narrower. Preserve source citations with saved runs.

Show web citations inside the originating run in Activity. Crawl results show
the target, status, pages read, page limit and depth limit. Keep an active crawl
run in Activity when newer runs fill History. Keep the most recently finished
crawl visible for ten minutes. Keep cancellation available while the crawl is pending. Show a final cancellation or failure reason
in the same row. Source excerpts render as plain text. An import disclosure
lets the administrator pick a shared library and then confirm the import.

Chromium verified grant and credential controls at desktop width and the
390px layout for cancellation, citation inspection, and explicit import.
It checked that the crawl target and saved citation link to their original
pages in new tabs.

### Follow-ups

Administrators create internal reminders from the Follow-ups tab. Agent-created
commitments appear in the same list with the reply deadline or due time.
Use the History disclosure pattern for notes, source and attempts. Keep
cancellation available while the timer or draft is pending. Use “Waiting
for reply” and “Preparing draft” for those states.

Activity shows the deadline and channel, then the outcome. Show a saved reply
excerpt as plain text with links to the message and continuation when available.
A ready draft links to Approvals filtered to the corresponding run. See
[durable follow-ups](docs/follow-ups.md).

Chromium verified reminder scheduling and cancellation at 1440px and 390px,
and Sarah’s commitment permissions and reply evidence links. The 390px Dark
view wrapped a long evidence string within the viewport.

### Knowledge

Use Documents, Inspector and Playground sections in a left navigator that
switches to a Select at 900px and narrower. Keep section drafts mounted.
Make Documents list-first. Show a dashed dropzone when empty and keep
Upload in the header once documents exist. Document rows show title,
status, file type, size, chunk count and relative update time with full UTC
available. Use an ellipsis menu for row actions, confirm deletion and show
failures inline with Retry.

Keep private document controls in Documents and list the agent’s granted shared
libraries below them. Show each library’s ready document count and link to its
workspace page. Indicate when the agent’s knowledge search is disabled.

Use an inline query and Inspect action for the Inspector. Show retrieval
errors in the Inspector panel. Results list rank, combined and component
scores, with detailed match reasons in a disclosure. Label stub embeddings.
The Inspector previews the private documents and shared libraries available to
the selected agent. It remains usable when the agent’s Playground search is off.
Playground retrieval uses a Switch. Grounded answers use numbered citations
with filename, page or section and the quoted passage. Inspector and citation
source links download the original through the selected agent’s current access.

### Memory

Use the workspace disclosure rows to list learned company, project and person facts.
Keep the fact, learned timestamp and active, review due or expired state visible
in the collapsed row. In the expanded row, use **View original source** across
channels and let admins correct the fact and UTC dates or confirm removal. A corrected
entry labels the original quote as the evidence for what was first learned.
Use a single date column on phones and keep source text readable as plain text.
Show memory evidence links alongside the corresponding answer in Playground,
History and replay comparisons. Keep Knowledge citations alongside their
quoted passages.

For person facts, label the controlled field (Company or Job title), use a
single-line correction input, and link to the current person in the owning
agent’s view. Keep the original evidence link on the same row.

Use a **Retention** disclosure above the entries. Provide independent day limits
for facts, notes and outcomes, plus a daily or weekly maintenance schedule. Keep
review due and expired labels on individual entries. Show the original evidence
for a note or a recorded send using the same evidence view.

Playwright verified evidence access at 1440px and correction, expiry and removal
at 390px in Dark mode, including keyboard focus and mobile overflow checks.
The mobile flow also saved separate fact and note retention periods with a weekly
maintenance schedule.

### Email

The Email task tab uses the existing responsive workspace navigation. The mailbox
card shows the assigned address and the enable or disable action. The thread list
highlights the selected conversation. Messages show the processing state beside the
subject and sender. Pending reply drafts use an editable textarea with Approve &
queue and Reject. Knowledge citations stay beneath the draft. After review, the
thread shows the send outcome (queued, sending, sent, failed, blocked) and reason.
Message content and replies render as plain text. Destination and threading headers
are never editable. Email work participates in the workspace’s pending-state refresh.

Playwright verified admin mailbox controls, thread navigation, draft review,
send-outcome rendering, and the mobile layout in both themes at 1440px and 390px.

### Access

Use a left navigator for Lifecycle, Budgets, Approvals, Commitments, Consent,
Skills, MCP, Web research and OpenRouter. At 900px and narrower, switch to a
Select. Keep panels mounted to preserve unsaved fields.

- **Lifecycle** uses radio cards and explicitly describes the current limits of Live mode.
- **Budgets** group related values in a two-column desktop grid. Align each No cap Switch with its spend label on wide screens and put it below the label on phones. Keep units next to the input.
- **Approvals** uses Switch rows with an action label and description, plus the optional spend threshold, expiry and rejection behavior. Saving these settings creates a configuration version.
- **Commitments** shows the two independent opt-in grants with their current state and enable or disable controls.
- **Consent** shows the assigned introduction recipient and confirmed email, with
  a People link, controls to change or remove it, and a blocker when the
  confirmation changes. Keep People search and the open-ended proposal grant
  separate. Scenario consent settings and evidence records follow. People proposals
  collect both participants’ decisions on the introduction detail page.
- **Skills and MCP** use checkboxes to assign library entries. Attached MCP connections show a nested checklist of administrator-classified read-only tools. New attachments start with an empty checklist.
- **Web research** shows independent grant checkboxes and a multiline list of
  approved crawl targets. The Firecrawl key uses the shared credential form.
  Show the credential source next to the Firecrawl heading.
- **OpenRouter** identifies the active source as an agent override, environment default or missing key. Use a password input for the override and clear it after submission. Removing the override falls back to the environment default if configured. Display only the source label.

## People

Use a searchable list of people and a detail page with the activity timeline
first. Show contact methods, linked identities and their source evidence next
to the timeline on larger screens and below it on smaller screens. Link the
email sender and X author from their existing agent workspaces using underlined
links. Keep a return link to each original thread or X activity.

Label inferred and confirmed links in text. Linking and unlinking both show
the evidence being acted on and require a reason. The relationship timeline
shows the observing agents. Choosing one agent narrows the timeline and
reveals only that agent’s private notes and their supporting excerpts. Manage
identities and contacts from the all-agents view.

Use a disclosure in the directory to add an internal contact. In Identities,
let an administrator confirm an address and show a confirmed state with a
revocation action. Internal contacts use the same People detail page.

Show active private memory facts with source links below the timeline when an
agent is selected. Place each fact on the current person of its source identity.

Playwright exercised the link and unlink flow at desktop and phone widths,
opened the supporting email from a private note, and checked keyboard access,
overflow, and automated accessibility in both themes at 390px.
Chromium also verified the structured Company correction, the return from
Memory to the agent’s People view, and the fact’s placement after unlinking.

### Introductions

Open Introductions from People. Use the same list and detail layout. Each
proposal shows its originating agent and run, the reason for the match, and
two independently labelled consent cards. Stack the cards on narrow screens.
Show each person’s display name and blurb beside the name of the person who
would receive them. Record an explicit decision and evidence reference for
each person. Keep a revocation action available after agreement.

Offer **Dismiss proposal** on unsent introductions, including those awaiting
an email. Confirm the action in an alert dialog. Keep the proposal in the list
with a Dismissed label and show who dismissed it and when on the detail page.
Keep existing consent and approval history visible after dismissal.
Chromium checked dialog cancellation and focus return, dismissal, and the
retained decisions on the 390px detail page.

For an X-only founder, show the saved post and its source link beside the
Scout’s rationale. When an eligible address is missing, show the pending
state, a selectable private opt-in message with a copy button, and a link to
the People email linking form. After the link is saved, return to the original
proposal and show the exact disclosure there.

For email introductions, put both visible To addresses, the subject and the
full body above the consent cards. Explain that each recipient will see both
addresses. Show the same read-only email in Approvals with a link back to
the consent evidence. When a proposal originates from an external post,
show the saved post and its permalink in both approval views.
Show delivery state, any blocking reason and the Resend
message ID on the introduction and in Activity. Keep revocation available
after approval and preserve the decision in history. Label earlier proposals
as review only. See [consent-based introductions](docs/introductions.md).

Playwright recorded the first agreement at 1440px, then exercised drafting,
approval, and revocation at 390px. It checked for horizontal overflow and ran
automated accessibility checks on the draft view at 390px. It verified the
original X permalink in both approval views for an introduction from discovery.
A live-mode run used OpenRouter to generate Maya’s proposal for synthetic
participants. The browser recorded both decisions, approval, and revocation.
Both saved-case replays completed with live inference and left the proposal
and delivery records untouched.

Chromium verified that both visible addresses, the subject and the full body
match the consent preview and the read-only email approval at 390px. It also
checked that the approval is disabled in Shadow and the consent view fits
without horizontal overflow.

Chromium verified the Scout’s recipient setup at 1440px. At 390px it copied
the private opt-in message, linked the founder’s email, and returned to the
same proposal for exact consent. It also checked the changed-confirmation and
removed-assignment blockers, viewport overflow, and automated accessibility
while awaiting the founder’s email.

## Workspace libraries and approvals

Templates are flat disclosure rows with title, role and revision. Expanded rows
use the shared section editor and save bar. Saved defaults apply to future
agent creation.

Skills and MCP have list-first pages with one New action in the heading, a
bordered table for saved entries and a concise empty state. Create and edit
open the shared form dialog. Give the skill body the largest editing surface
and keep the title, slug and usage guidance above it. The slug follows the
title until edited. The MCP connection form uses a
transport Select, chip rows for the tool allowlist, an optional Fetch tools
action and key/value rows for auth headers. Display stored auth as a masked
state. New tools default to Mutating. Changing an endpoint requires the
stored headers to be replaced or cleared before discovery or save.

Workspace Knowledge lists named libraries with document and access counts.
New library opens the shared form dialog. A library page uses the same document
controls and shows each agent’s grant with an explicit Grant access or Revoke
access button. Library membership takes effect on the agent’s next retrieval
request and source downloads check it each time.

Playwright verified library creation, keyboard focus return, and grants at
1440px, then revocation and document maintenance at 390px. It verified source
downloads at both widths and covered the private document flow.

The workspace Approvals inbox shows pending proposals newest first and groups
resolved entries under History. Show agent, action, recipients, originating
run link when available, draft and age. Use one initial timestamp for relative
ages on the server and browser and show the full UTC timestamp on demand.
Support filtering by agent or run, and cap bulk selection at 50. Approve and
Reject always show pending state plus toast and inline feedback. When the agent
is paused or the global outbound pause is on, disable Approve with a clear
reason; Reject still works. Agent Approvals uses the same horizontal action row
pattern as the inbox and email draft review.

Use the registered **X reply** label for reply proposals and channel
permissions. In both approval views, show the saved original post above the
draft, with the author when known and a link to the post on X. Open the link in
a new tab so any draft edits stay in place. Render the original text as plain
text and apply the same treatment to older Reply proposals from X discovery.
Keep the author and source post fixed. Shadow proposals stay
pending and Live agents can either send automatically or require individual
approval. Show the connected account by handle and accept replacement tokens
in a password field. Link the scope instructions to the token field and give
the required X approval checkbox its own labeled row. Activity shows the reply
outcome and provider reply ID when available, and links to the originating run.
Label fixture delivery explicitly.

The Chromium approval flow verifies the saved post, author and URL in the
1440px inbox and in the 390px agent Approvals tab for an older Reply proposal.
It checks that the source remains visible after review. The flow also covers
editing in Shadow, approving in Live, the fixture outcome in History, and
horizontal overflow on mobile.

### X account settings

Keep per-agent X settings in **Access → Approval rules**. Show the verified
handle and connection health together. Offer OAuth connection and reconnection
when configured and keep the user token entry masked. After X returns to Orbit,
the callback page automatically returns the administrator to the agent's
settings and provides a **Return to Orbit** link. Require explicit
confirmation of written X approval on the connected account. Provide separate
controls for mention polling, the posting interval, approved public material
and automatic Live posting. Preview creates a reviewable draft through the
same execution path as scheduled opportunities. Activity links the original
post to X once the provider confirms delivery.

Chromium verified two distinct seeded accounts, enabling the X post grant,
saving a schedule and public material, the Shadow preview in Approvals, and
the fixture post ID and outbound link in Activity. The cross-site OAuth
fixture returned to authenticated settings after authorization and cancellation.
The mobile Dark view
passed the Access card accessibility scan and keyboard focus check. Checked
horizontal overflow at 320, 390, 768 and 1024px. Captures are in
`test-results/approvals-artifacts/` with the `x-` prefix.

### X direct messages

Keep inbox enablement, DM permission readiness and reply mode in the connected
X account card. Disabled replies leave the enabled inbox available for reading.
Show the connected handle in the **X DMs** task, with conversation navigation,
chronological plain-text messages, opt-outs, draft review and delivery status.
Keep the recipient and original conversation fixed during review. Link global
approval entries to the owning private thread and link the sender to People.

Headless Chromium verified login, DM enablement, reconnect readiness, and the
private review link. At 390px it opened the thread by keyboard, edited and
queued the draft, and checked horizontal overflow with visual capture disabled.

Approval links open the page containing the selected private reply and anchor to its message, including in long conversations. The headless inbox fixture covers this path with more than 50 messages.

### Evaluations

Global Evaluations navigation lists saved cases and comparisons. Cases come
from completed History runs or inbound email via an inline “Save as case” form.
Use the source channel label in the case list and comparison heading. Starting a
comparison requires one case and two distinct configuration versions for the same
agent. The comparison detail page shows
the shared input once, then a two-column side-by-side of drafts, citations,
policy decisions and run status. Stack the columns below 900px. Pending
comparisons soft-refresh like other in-flight workspace work. Replay runs use
origin `replay`; the policy gateway and outbound dispatch gate always suppress
external writes for that execution context.

### Channel activity

Use the registered channel name in History, Evaluations and People. Show a
direct link beside the external item in run details, evaluation cases, People,
and memory evidence. In People, show whether an interaction was received or
sent and link each agent’s observation to its originating run or email thread.
In Access → Approvals, show channel
permission controls when a registered action supports individual agent grants.
Actions that always require review use the same Approvals inbox as other proposals.

Chromium verified saving an X run as an evaluation case, tracing email and X
sources in People, and inspecting evaluation and email approval states at
1440px and 390px. The People and email views passed their mobile accessibility
and overflow checks in Light and Dark mode. Chromium checked the original X
links in History, saved cases, and the People timeline. Opening a source from
the People directory kept the directory in its original tab.

## Design review and verification

Review the console as an operational tool. Use the task-appropriate
Impeccable, Emil Design Engineering, Better Interface or focused design
workflow. Prefer familiar controls, clear labels, short task paths and
behavior that the running application can demonstrate. Check formatting,
undo, preview, saving from Preview and focus return with the Skills browser
regression when changing the editor.

Use seeded local data for screenshots and a disposable test database for
browser integration. Check Light and Dark at desktop, tablet and phone
widths, including 1440, 1024, 768, 390 and 320px where relevant. Exercise
keyboard focus, Escape and focus return, pointer interaction, short
viewports, long content, 200% text enlargement, RTL and reduced motion
where the change could affect them.

Check contrast, accessible names and horizontal overflow with browser
automation. Exercise relevant empty, loading, pending, error and success
states. Validate saved behavior for agent creation, configuration versions,
libraries, run recovery and outbound controls when those flows change.
Use [the testing policy](docs/testing/README.md) for suite selection.
Record revision-specific results in the change review. Automated scans
complement rendered and keyboard review. Physical-device behavior,
screen-reader speech and real provider quality each need their own evidence.
