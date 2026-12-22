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
  page-action: '#5839bd'
  workspace-accent: '#563cc7'
  workspace-selection: '#f1edfc'
  workspace-accent-dark: '#baa9ff'
  workspace-selection-dark: '#241f35'
typography:
  headline:
    fontFamily: 'IBM Plex Sans Variable, Arial, sans-serif'
    fontSize: 'clamp(1.65rem, 2.3vw, 2.15rem)'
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
    backgroundColor: '{colors.workspace-selection}'
    textColor: '{colors.workspace-accent}'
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
    padding: '6px 8px'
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
visual direction uses neutral surfaces, crisp one-pixel borders,
restrained density and clear type. Lead with operational content, visible state
and the next available action. Keep the original orbital emblem and its
violet/cyan colour in the header, sign-in and favicon.

This is the single design reference for Orbit. [Architecture](architecture.md)
owns product and runtime constraints. Update the relevant section here when
behavior or design decisions change.

## Visual system

Use the semantic tokens in the frontmatter for both light and dark appearances.
Use violet for the primary action in a page heading and on the sign-in form.
Repeated workspace actions use an outline at rest. Editing a form gives its save button a violet tint in both themes. Use that tint for the principal action in a review, and a danger outline for removal or rejection.
Violet also identifies the current destination, selected tasks and editor caret. Blue marks
keyboard focus. Red marks errors and destructive actions. The reversible global
pause uses a neutral outlined button. Use text alongside status colours.

Self-host IBM Plex Sans Variable for the interface. Use IBM Plex Mono at weight
400 for activity timestamps and small counts. Page headings use the headline
role and editor and result headings use the title role. Ordinary section
headings use 0.875rem at weight 600. Row titles and labels use 0.8125rem at
weight 500. Metadata starts at 0.75rem. Page headings reduce to 1.65rem on
phones, and text inputs use at least 1rem on narrow or coarse-pointer screens.
Use rem units for type and keep editor explanations within 68ch.

Controls use 6px corners, panels 8–10px and dialog shells 10px. Use rounded
lifecycle pills and 11–12px corners on agent monograms. Use borders and tonal separation for
depth. Reserve shadows for inputs, selected appearance segments and
overlays. The shared dialog uses a 50% black backdrop.

## Console layout and navigation

Use a persistent 218px navigation rail and a compact location bar. The rail
narrows to 184px at 1100px. At 900px and narrower, a keyboard-accessible
menu presents the same groups. Keep appearance and sign-out in the top bar.

Group daily work under Workspace (Overview, Agents, Approvals, People and
Evaluations), reusable resources under Library (Templates, Knowledge,
Skills and MCP connections) and workspace-wide Settings under System. Highlight the current section on detail pages.
Show the pending count beside Approvals. Find settings in the agent header searches all workspace tabs and the nested Configuration and Access sections by task or field. Selecting a result updates the URL so Back returns to the prior task. Before typing, show a short set of common settings. The agent breadcrumb returns to the directory. Show the signed-in identity in the rail or compact menu.

Give main content 24–48px horizontal gutters on larger screens and 16px on
phones. Start content 32px below the bar on desktop and 24px on phones.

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

Lead with Create agent and a fleet summary backed by the workspace counts.
Use the orbital horizon image behind the summary, with a dark overlay behind
text. Each count opens the directory with its matching lifecycle filter. The overview previews two lines of each mission for the five newest agents. The directory shows the full mission.

Place the pending approval count and the link to its inbox together.
Keep the global pause state beside its control and the recent audit activity
in a separate list. Display the actor and relative time for each event.
At phone widths, stack the panels and put activity below operational controls.

The global pause action submits the desired state so repeating a request has
the same effect. Show its current state in text and give the action a pending
label while it saves.

Console routes share a persistent header layout. Segment `loading.tsx` files
keep that chrome mounted and show content-area skeletons shaped like lists or
forms instead of a full-page Orbit splash. Overview streams its roster and
activity behind placeholders. Keep skeletons static and out of the accessibility
tree; a visible loading status announces the wait. Spinner motion follows the
reduced-motion preference. Do not add skeletons to static public pages such as
sign-in.

### Agent directory

Open the directory from the rail, compact menu or overview. Search matches
agent names and missions. Combine search with a lifecycle filter and retain
both in the URL. Show the result count, provide a clear-filters action for
any active filter and return focus to search after clearing it. Keep agent creation available when the workspace is empty.

Each row says what the agent is waiting on: pending approvals and runs that
failed in the last 24 hours link to where they are handled, followed by the
time of the last run. A postponed run is not a failure. **Needs you** narrows
the list to agents with either signal, shows how many there are and is kept
in the URL with the other filters.

### Sign-in and appearance

Use a two-column sign-in screen with the orbital horizon and original emblem
beside a 365px credential form. At 760px and narrower, put the brand and
appearance controls above the single-column form. Keep inputs at least 44px high. Provide a keyboard-accessible password visibility button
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
Separate save bars with a top border and subtle fill. List routines in one column. Each summary shows the saved sending mode, cadence or off state and opens its own editor. Email replies starts expanded and its heading remains a direct link from the inbox. Shared workspace forms
keep entries when a request fails. Settings retain their values after save.
Show units, time zones and the scope of a change alongside the relevant control.

Use the Markdown editor for skill bodies and configuration prompt fields.
Prompts open as plain writing areas. Formatting options reveals the toolbar
and view controls. Closing it returns to Write. Skills open with formatting visible.
Write uses the editable Markdown source. Preview renders it and Split shows
both panes side by side, stacking them on phones. Toolbar actions format the
selection and participate in native undo. Keep the source value in the form
when changing modes. Email and approval drafts use the shared plain text
textarea.

Use the shared Select for choice lists and compact section navigation, and the shared Input for form fields. Do not ship browser-default selects, checkboxes or text inputs. A form that posts a choice uses the choice Select, which submits its value, reports edits and follows resets like a native field. Form checkboxes stay native inputs restyled in CSS: the Radix Checkbox emits a change when a saved form resets, which dismisses the save confirmation and shows the stale value, so keep it for selection lists outside forms. File pickers and the appearance and query-type radio segments stay native. Choose compact or desktop navigation in CSS so the correct controls and current section are visible before hydration. Browser checks at 320px, 768px and 1440px verified both navigation levels with application JavaScript blocked.
Menus align to the trigger and match its width. Flip or scroll the menu
when space is tight, allow long option labels to wrap and place the menu
above its dialog. Escape closes the menu first and restores focus to its
trigger. Use disclosures for optional settings and native details for
expandable records.

### Create agent

Use the shared Dialog with initial focus on Name and the template selector
immediately before it in the tab order. Choosing a template fills the mission
until the user edits it. Preserve a custom mission on later template changes
and offer Use template mission to replace it. Show template defaults on request.
Creation copies the selected defaults and starts the agent in Shadow with
external writes suppressed.

Trap focus in the dialog and return it to the trigger on dismissal. Escape,
Cancel and Close dismiss the dialog when idle. Backdrop clicks preserve the
draft. While submitting, keep text fields read-only and disable dismissal
and duplicate submissions. On validation failure, retain entries and focus
the first invalid field. On success, close after the server action completes.

After creation, show one onboarding step at a time: connect a model, optionally enable an email inbox, then choose the first run. Read readiness from the saved key source and mailbox. Keep Skip onboarding available throughout. Skip opens Configuration, and finishing with a connected model opens Playground. Replace the onboarding URL on exit so ordinary workspace visits go directly to the agent. Browser checks covered skipping and reloading, moving back a step, deferring email, creating an inbox, and opening Playground with the workspace key. The progress indicator and navigation fit at 320px.

## Agent workspace

Show agent identity, lifecycle, current configuration version and OpenRouter
status above the workspace navigation. Link the provider status to its Access settings.

An agent opens on **Overview**, which answers what the agent is doing and what
it needs before any settings appear. Lead with the lifecycle in a sentence and
the one-step moves out of it, with All modes linking to the full Lifecycle
section. Needs you lists pending approvals, a missing model key, an X account
that must be reconnected, recent failed runs and failed knowledge documents,
each with a link to where it is resolved. Say so plainly when nothing is
waiting. Recent runs, channels and routine states, usage against budgets and
the mission sit beside it, and each panel links to the place that edits it.
Count attention items and runs in progress over all runs, not the History
preview. When the agent runs an older version than the one being edited, say
that routine states describe the saved version.

Navigate in two levels. The first row holds seven areas: Overview, Inbox,
Activity, Knowledge, Memory, Playground and Settings. An area with several
views shows them in a second row. Inbox holds Approvals, X Reply Review,
Email, X DMs and Follow-ups. Leave a channel view out of the navigation while
that channel is off and holds nothing to review; links still open it, and it
shows in the row while open. Email is set up from its own view, so the Overview
and the Email reply routine link there. Activity holds History, Following and Browser. Badge an
area only with counts that wait on the administrator. Returning to an area reopens the view last used
there. Save evaluation cases from History or Email and open comparisons from
global Evaluations.

Both rows are tab lists with Left, Right, Home and End support above 600px.
Smaller screens use one labelled Select that lists every view under its area
and Settings as a single entry.
Store the active view in the URL so refresh, Back, Forward and direct links
restore it. Keep panels mounted while switching to preserve drafts.

### Settings

Settings has no second row. One section list sits beside every settings
editor and names what the administrator wants to change, not which editor
saves it: Agent holds Identity, Behaviour and Models. Channels holds Routines,
Discovery and Browser. Operation, Permissions and Tools and connections hold the
Access sections. At 900px and below the list becomes one labelled Select with
the same groups. Configuration, Routines, Browser and Access keep their own save
actions and URLs, so existing links still open the right section.

### Routines

List Routines under Channels in Settings. Give each built-in routine its own save action. For
inbound routines, show sending mode and minimum response delay in seconds.
Show cadence and publishing controls when the registered routine supports them.
Reflect the Email mailbox’s enabled state until the routine has its own setting.
Use a secondary action to open X discovery queries. Keep the X publishing
interval and instructions together. Show publishing metrics beside the agent’s
run history with the age of each snapshot.
The demo-seeded Chromium check verified that the Email delay saves and
survives a reload at desktop width and fits the 390px layout. A fixture post
also verified the view count, engagement rate and reply rate in History.

### Configuration and identity

Use one editor and one save bar. Identity, Behaviour, Discovery and Models
each expose one field group. Restore an agent’s selected group on save, reload
and browser navigation. Template rows keep independent section selections while editing.
Discovery groups each source under its own heading.
Keep the polling switch beside **X search**. Lead with queries. Each query keeps
its expression, post type, optional max age and **Test query** together. Show
sample results inside the tested query, with the decision, reason and an
**Open on X** link for each post. Preview uses unsaved settings.

Place one native “How to build an X search query” disclosure above the query
rows. Use copyable examples for combining terms and filtering geotagged posts.
Distinguish post geotags, place names in post text, the author’s self-entered
Profile location text rule and X’s inferred “Account based in” label. Explain
that the last signal is unavailable through Orbit’s X API search.
Chromium component checks verified keyboard toggling, a single guide across
multiple rows, draft preservation and wrapping at 1440px (Light) and 320px (Dark).
Keep shared filters and polling limits in disclosures beneath the queries.
Show the current settings in their summaries. A blank query age inherits the
agent default. On narrow screens, wrap the post type, age and test action
within their query. In Approvals, label the matched reply and group its saved
ancestors and conversation under **Reply context**. Mark partial threads in
the summary and show the missing evidence beside the available posts.

The section navigator is 192px wide and reduces to 156px at 900px and narrower.
At 600px and below it becomes a compact grid above the fields, and identity fields stack.
The configuration buttons use their visible titles and subtitles as accessible names.

Show the agent and next version beside Save configuration. Keep this bar
in reach while editing, with an in-flow footer on short viewports. Show the edited sections in that footer and let each link focus its section heading. Discarding an agent or template draft requires confirmation and restores the loaded values across sections. Cancelling returns focus to Discard changes. Template save bars
explain that their scope is future agents. Each configuration save creates an
immutable version. Keep unsaved values on conflicts. After saving, Playground defaults to the newest version.
A deliberately selected historical version can be reused for replay.

Models opens with two compact disclosures for Incoming evaluator and Main.
Overrides shows only the channel-stage pairs the operator adds. Choose the
channel before the stage. In each expanded row, show the effective settings
and where they come from. Keep Inherit and Provider default distinct so
operators can omit a parameter explicitly. Put row-specific validation
beside the affected summary, and stack fields when space is tight.

Identity starts with name, role and mission. Put the separately saved
picture below the writing fields, with a 64px preview reduced to 48px on
phones, and Upload or Change and Remove controls. The agent heading and directory
share the avatar and fall back to an initial when a picture is unavailable.
Keep uploaded pictures visible on narrow screens. Picture changes save
independently of configuration and preserve unsaved editor fields.
Accept JPEG, PNG and WebP up to 5 MB and normalize to a metadata-free
512px square WebP. Surface pending, failure and storage setup inline.
Serve private pictures from authenticated Orbit routes.

### Admin chat

Open **Admin chat** from the agent heading, or **Ask about this run** from an
expanded History entry. Keep the selected run visible beside the composer so
the administrator can rewrite the question or remove the reference. Label
each reply with the agent name and configuration version. For proposed edits,
show each field’s full saved and proposed values below the reply. Place them
side by side on desktop and stack them on phones. Name the version on the
approval button and keep the saved version or dismissal visible after review.
If the base version has changed, show the active version and invite a fresh
proposal. Keep Configuration and Access available from the chat heading.

Fill the remaining viewport beneath the chat heading, including in an empty
conversation. Keep short threads close to the composer and scroll longer threads
inside the panel. Keep the composer at the bottom edge with a thin divider.
Reserve space for page navigation and agent status when present. Start the message
field at one line and let it grow with the draft. Keep Send at the trailing edge
on desktop and phones.

Use the AI Elements prompt input with Enter to send and Shift+Enter for a new
line. Show the outgoing message immediately, then the queued state and the
worker’s answer as it arrives. Show the configuration review only after the
worker saves the complete decision. Reloading restores the saved conversation
and follows any turn still in progress. A browser check paused a fixture model
mid-answer and verified that the new proposal appeared only after completion.

Seeded Chromium checks covered opening a run, editing and sending the question,
and reloading both the queued turn and its fixture-model reply. The conversation
filled the available height at 320px, 390px and 1440px wide, including after
a viewport resize or a multiline edit. At 320px the keyboard reached Send from the
message field and the dark conversation passed its automated accessibility scan.
Chromium checked the proposal at 1440px and 390px, approved it by keyboard,
and verified the saved version after reload. The phone review passed the
accessibility and overflow checks. At 320px a stale proposal could be dismissed
and the dismissal survived reload.

### Playground and history

Use a single conversation column. Align the configuration version and
optional recipient disclosure by label and control height on wider
screens, and stack them on phones. Both chat views use the space left beneath
their controls, including on portrait monitors. Keep the empty prompt centered
and the composer reachable. Let multiline drafts grow with viewport height
while leaving room to read the conversation. Explain that model usage can incur charges
and that the simulation does not post or send anything. Use the same
recipient IDs as the consent records. At 1080 × 1920, Chromium verified that
the Playground filled the viewport and that a multiline draft left Send visible.

The History tab is a compact, scannable run list: one line per run with source,
author/handle when known, a short plain-text title (HTML entities decoded and
tags stripped), status badge, relative time and configuration version. Expand a
row for full details. Filters stay client-side; paginate when the filtered set
is long. Search by title, author or run ID alongside status, source and version. Keep the result count and reset action beside the filters.

Show queued, running, awaiting approval, completed, failed and interrupted
states from persisted records. Stop watching explains that inference can
continue and links to the matching History entry. An awaiting-approval run
links to its review. Refresh while runs, knowledge jobs or scheduled
follow-ups are in flight so saved results appear without a manual reload.

Lead History with the run list. Link to configuration versions and the follow-up activity timeline from the run heading. Place outbound and publishing activity below the runs. Expanded runs show exact configuration snapshots, linked job status and the provider's recorded cost. Label missing cost explicitly. Preserve source citations with saved runs.
Record model settings for each dispatched call, including tool rounds.
Show X DM calls in the same list with a link to the private thread.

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

Lead the Follow-ups tab with the queue. Put the reminder form beside it on wide screens and link directly to its subject field on phones. Agent-created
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
Message content and replies render as plain text. A message whose sending domain failed its checks says “Unverified sender” with the reason under the sender. Destination and threading headers
are never editable. Email work participates in the workspace’s pending-state refresh.

Playwright verified admin mailbox controls, thread navigation, draft review,
send-outcome rendering, and the mobile layout in both themes at 1440px and 390px.

### Browser

Setup and watching are separate views that link to each other. Browser under
Channels in Settings decides which sites the agent may use and what it may
change there. Browser under Activity holds Live view and Recent steps, and says
when browsing is off with a link to turn it on. Both use a 54rem column and
show a notice naming any site waiting for a human check, which is passed in
Live view. Activity also names sites the agent could not sign in to and links to
their log-ins. When a site refuses the browser itself, the notice gives the
reason and no log-in link, because the log-in is not the problem.

The settings follow the Routines pattern. An Access panel holds two rows, Browsing and Read the open web, each with
an On/Off state label and one outline Turn on/Turn off button.

Sites lists one collapsible card per site: X and Reddit first, then added
domains, then Add a site, which opens when there are no added sites. A
collapsed card shows a mark, the name, a line with the handle or the write mode
and hourly limit, and state labels: sign-in state, No log-in, and Not labelled
as automated. Attention states (Needs you, Sign-in failed, Browser refused, not
labelled) use the violet selection tint; Signed in adds a dot; a card whose
site needs a human check opens by default. An added site's card holds its
settings form, then a Log-in section with the optional account form. Each form
has one footer: Remove on the left as a danger outline, Save on the right.
Passwords and authenticator keys are write-only: the form shows whether one is
stored, never its value.

Live view shows the latest frame while a session runs. Take over opens an
administrator session on that site; the frame becomes a click target and
typing, keys, scroll and Hand back sit below it. Hand back resets the account
status so the next run re-checks the login. Recent steps shows one row per step: the time in mono, the
action with its site and purpose, then links to the page, the screenshot while
it is retained, and the run.

Configuration’s model editor has a Browser row that defaults to the Main model;
Choose a browser model sets a separate profile for browser sub-runs.

### Access

Group Lifecycle and Budgets under Operation. Permissions holds Approval rules,
Commitments and Consent. Tools and connections holds Skills, MCP, Social feeds, Web research,
Treg and OpenRouter.
Keep the selected section in the URL and preserve drafts while switching panels.

- **Lifecycle** shows the current mode and a button for each alternative. Explain that the choice applies immediately. Live is refused with a reason until the version in use has a completed run and its newest evaluation has not failed.
- **Budgets** group related values in a two-column desktop grid. Align each No cap Switch with its spend label on wide screens and put it below the label on phones. Keep units next to the input. Spend totals include reservations and use UTC accounting periods.
- **Approvals** explains once what enabling an action means, then lists the switches. Group the spend threshold, expiry and rejection behavior below them. Saving these settings creates a configuration version.
- **Commitments** shows the two independent opt-in grants with their current state and enable or disable controls.
- **Consent** shows the assigned introduction recipient and confirmed email, with
  a People link, controls to change or remove it, and a blocker when the
  confirmation changes. Keep People search and the open-ended proposal grant
  separate. Scenario consent settings and evidence records follow. People proposals
  collect both participants’ decisions on the introduction detail page.
- **Skills and MCP** use checkboxes to assign library entries. Attached MCP connections show a nested checklist of administrator-classified read-only tools. New attachments start with an empty checklist.
- **Social feeds** shows the connected X account and its read permission together. Link directly to account settings. Chromium coverage checks grant persistence and revocation across desktop and compact Access layouts.
- **Web research** shows independent grant checkboxes and a multiline list of
  approved crawl targets. The Firecrawl key uses the shared credential form.
  Show the credential source next to the Firecrawl heading.
- **Treg** leads with the active credential source and individual suggested lookups. Search the public catalog or team tools for additional grants. Show an operation’s provider, method, price and effect alongside its grant control. Keep spending limits and recent results together.
- Playground and History show Treg citations with the operation name and an expandable source excerpt.
- **Tool availability** starts with access everywhere. Admins can select a granted tool, narrow an exception by flow, channel or model stage, preview the effective access and remove the exception. Templates use the same vocabulary for workspace and template starting access.
- **OpenRouter** identifies the active source as an agent override, environment default or missing key. Use a password input for the override and clear it after submission. Removing the override falls back to the environment default if configured. Display only the source label.

Chromium verified catalog search, grant persistence, credential override and fallback, and introduction exception edits on the 1440px desktop and 390px compact Access layouts.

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
revocation action. The assigned recipient in Access links directly to these identities. Internal contacts use the same People detail page.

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
bordered table for saved entries and a concise empty state. Select a record name to edit it. Keep deletion in the row menu on desktop and phone. Skills, MCP and Knowledge combine text search with agent usage filters and retain both in the URL. Create and edit
open the shared form dialog. Give the skill body the largest editing surface
and keep the title, slug and usage guidance above it. The slug follows the
title until edited. The MCP connection form uses a
transport Select, chip rows for the tool allowlist, an optional Fetch tools
action and a disclosure for optional authentication headers. Open the disclosure when stored credentials exist. Display stored auth as a masked
state. New tools default to Mutating. A tool whose description or inputs changed since approval is withheld from agents; its row says so and offers Accept. Changing an endpoint requires the
stored headers to be replaced or cleared before discovery or save.

Settings holds workspace-wide access. API tokens use the library table and phone cards with name, display prefix, scope, status and created, expiry and last-used dates. New token opens the narrow form dialog: name, a scope Select that defaults to Read and labels Admin as full control with a red warning, and a 30/90/365-day expiry. After creation the same dialog shows the plaintext once in a monospace read-only field with Copy and Done, then drops it when the dialog closes. Revoke is a danger button on active rows behind a confirmation dialog.

Connected clients sits under API tokens on Settings in the same library table and phone cards: connection name, client name, the redirect host in monospace, scope, status, and connected and last-used dates. Revoke is a danger button behind a confirmation dialog; there is no create button because assistants start the connection themselves. Tokens never appear in the UI.

Do not contact, on Settings, uses the same library table and phone cards: contact with its evidence, channel, and whether they opted out or were added by hand, with who and when. Add contact opens the narrow form dialog with a contact and a reason. Remove is a danger button behind a confirmation that says agents can contact them again. A search field appears only when the list is longer than one page.

The OAuth consent screen at `/oauth/authorize` reuses the sign-in shell (image panel, theme switch, single reading column) with a wider 440px card. The heading names the client, and a subtle bordered block says who vouches for that name, then, below a hairline, shows the redirect host in bold monospace so a look-alike client name cannot hide where the code goes. For a client identified by a metadata document URL the block leads with “Identity published by” and that URL's host in the same bold monospace; for a self-registered client it says the name is self-chosen and unverified. When a published client redirects to the administrator's own computer, a line with a danger icon under the redirect host says Orbit cannot verify that the local app really is that client, because any local program can use a published identity. Its text stays in the normal color, since every genuine command-line sign-in shows it. Client logos are never shown. Access is a three-row radio list (Read, Operate, Admin) with each scope's help text; the requested scope is tagged Requested and preselected, except Admin: a client that asks for Admin starts on Read, and choosing Admin shows a red warning with a required confirmation checkbox. The selected row takes the workspace accent. A connection-name field defaults to the client name and becomes the audit name. Deny (outline) and Approve (primary) share one row. A request with an unknown client, an unregistered redirect URI, an error for a local port the client did not list, or a metadata document Orbit could not fetch or accept shows a danger-icon explanation on the same shell and never redirects. The page refuses framing.

When an API client's configuration save is waiting as a draft, the agent page shows a status notice above the approvals notice, in the same quiet bordered style: the draft and running versions, that the next save in Orbit builds on the draft and activates it, and a Review in Versions link. It appears only for a draft hold, not for a deliberate pin, which the header's Editing/Running label already shows.

Workspace Knowledge lists named libraries with document and access counts.
New library opens the shared form dialog. A library page uses the same document
controls and shows each agent’s grant with an explicit Grant access or Revoke
access button. Library membership takes effect on the agent’s next retrieval
request and source downloads check it each time.

Playwright verified library creation, keyboard focus return, and grants at
1440px, then revocation and document maintenance at 390px. It verified source
downloads at both widths and covered the private document flow.

The workspace Approvals inbox shows pending proposals newest first and groups
resolved entries under History. Link directly to decision history from the inbox header. Its search and outcome filter operate independently of pending selections. Show agent, action, recipients, originating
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

### Manual X reply review

Use **X Reply Review** in the agent Inbox, with the toggle under
**Access → Approval rules → X account**. Group drafts beneath their source
post. At desktop widths, put the source in a quiet left column beside the
reply editor; stack source above drafts on smaller screens. Expand the first
draft and show compact previews of alternatives. Keep unsaved wording when a
reviewer collapses and reopens a draft. Put the original text and originating
run in a disclosure, and label the engagement rationale **Why engage**.

Lead the editor with **Open in X**, followed by Save edit and Copy reply.
Show saved or unsaved state and a character count below the writing area.
Explain that opening X saves the edit but leaves the draft pending. Label
that state **Opened on X · Pending** and emphasize **Confirm posted** after
handoff. Confirmation collects the exact wording published on X and an
optional URL. Keep rejection and dismissal secondary, and state beside
Dismiss draft that it provides no feedback for the agent. After a sibling
reply is confirmed, require acknowledgement before handing off another reply.
Review history labels the original draft, Orbit edit and final wording
separately, with reviewer confirmation distinguished from X verification.

Chromium verified keyboard disclosures, unsaved draft preservation, the composer
target and prefill, closing without confirmation, wording edited on X, sibling
dismissal and rejection feedback. Checks covered desktop Light and 768px, 390px
and 320px Dark layouts, with no horizontal overflow or automated accessibility
violations in the review workbench.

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

Global Evaluations navigation lists saved cases and comparisons. A case title opens the comparison form with that case and its agent selected. Keep lengthy inputs inside a disclosure. Cases come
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

## Landing page

The public page in `site/` explains Orbit to people who have never used it. It is plain
HTML, CSS and JavaScript with no build step, and it is always dark. Orbit creates AI
personas: characters with their own name, personality, accounts, tools and memory, such as a
developer advocate or a connector who introduces people. Say "persona" on this page, not
"agent", which is too generic. The console keeps its own terms.

Lead with the example personas Nora, Maya, John and Sarah. Each has a drawn portrait in
`site/assets/personas/`, a profile and a real conversation. Show where personas work with named icons (X, Reddit, email, any website) in the opening
and on each profile, because the browser and tools are what let them go anywhere.
Portraits are flat illustrations,
never photos of people who don't exist, because the page also says Orbit doesn't disguise
automation.

The page should read as a calm product page. It scrolls normally: nothing is pinned, animated
by scrolling or played automatically. The planet with its orbiting personas is the one
decorative moment and stays in the opening. It has no pause button, by the owner's choice. It
stops when it leaves the screen and holds still under reduced motion. Everything below it is
flat, left-aligned and static, with one surface colour, hairline borders and 8 to 12px corners.

Lilac, orchid, cyan and blue identify personas, and peach identifies people. Use them for
portraits and small markers, not large fills. Mona Sans is the only typeface apart from the
clone command. Headlines are slightly expanded to match the wordmark. Use sentence case
throughout, and no page text smaller than 16px apart from initials and the names on the planet.

Design for phones first. Copy comes before the planet, personas are chosen from a two-by-two
grid, and the console shows real phone screenshots instead of shrunken desktop ones.

Claims must match what Orbit does today, and the console images are real screens of the demo
seed. Replace both sizes when the console changes. The page links to GitHub and never offers
a sign-up. The questions near the end appear three times: on the page, in its structured data
and in `site/llms.txt`. Change all three together, and the date in `site/sitemap.xml`.

Analytics uses the same Google Analytics stream as timb.dev, only on orbit.timb.dev, with ad
storage denied. Chrome checks covered 320, 390, 768, 1024 and 1440px, every persona and console
screen, keyboard use, reduced motion and the page without scripts.

## Design review and verification

The desktop and compact menus were exercised against a seeded workspace.
Chromium checked the overview in Light and Dark at 1440, 1024, 768, 390
and 320px, including automated accessibility and horizontal overflow checks.
Browser tests covered empty and populated rosters, long missions at 200%
text size, right-to-left layout, agent creation, validation and global pause.
The seeded flow also checked menu focus return, directory searches after
reload, direct agent task links and Back and Forward with an unsaved edit.

For the form redesign, seeded Chromium checks covered agent creation, Identity,
Discovery, approval rules and budgets across desktop and phone layouts. The
eight inspected views passed automated accessibility and horizontal overflow
checks. The configuration flow tested the visible save bar after typing, focus
recovery for invalid model IDs, returning from OpenRouter with a draft, and
remaining in Discovery after saving and reloading. Browser regressions also
covered retaining a custom mission across template changes, revealing an
invalid numeric limit inside a closed disclosure, and correcting a rejected
contact entry without retyping it. The People regression twice timed out
following an author link from History before reaching the contact form. The
complete flow passed on a traced rerun.

The Models browser regression opens the editor with the keyboard, adds an
Email Main override at phone width, checks that its cap survives a section
switch and reload, and verifies that removing the override restores the
two-default view. It checks accessibility and overflow with the row open.
The X DM browser regression checks the saved Main call settings in History
and follows the link back to the private thread.

Seeded Chromium verified the settings finder and Back, jumping from email to its reply routine, focusing the reminder subject, opening template tool defaults, and choosing a saved case for comparison. The follow-up, email, template and evaluation views fit at 390px and 1440px.

Chromium checked library filtering, reload, edit focus return, deletion cancellation and agent access links at 390px and 1440px. People profile links reach contact methods directly, and an empty directory page retains the search when paging back. The directory also fit at 320px.

Chromium checked run search, clearing combined filters and decision history at 390px and 1440px. The agent queue opened an expanded originating run, and an awaiting-approval run linked back to its filtered queue.

Chromium verified editing across Identity and Behaviour, heading focus from the save bar, cancelling and confirming discard, and restored values in both agent and template editors at 320px and 1440px. Discovery checks covered restoring polling and a button-added filter rule.

Seeded Chromium checks covered the agent tasks at 320, 390, 1024 and 1440px, the four Configuration and eleven Access sections on desktop, and saving and reloading a routine. The agent, skill, MCP connection and knowledge library creation dialogs opened and closed with Escape in desktop Dark and phone Light.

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

Version history opens on the active, latest, and tagged revisions. Keep tag names beside resolved version numbers in comparisons. A pinned workspace identifies the editing and running versions independently. Compare saved fields by workspace section, with removed and added text readable in either theme.

Browser verification covered creating and removing a tag at 390px, then comparing tagged versions, moving a tag before queuing an eval, and switching the running version at desktop width.

The console review exercised fleet filters, all agent tabs, the Configuration, Access and Knowledge sections, routine disclosures, and the four creation dialogs. Seeded pages fit at 320px in light appearance and 1440px in dark appearance. The knowledge readiness badge also passed a contrast check in system appearance with each device preference.

The Following view in Activity shows the connected X account, list limits and relationship history. Following settings opens the X following routine and focuses its strategy field. Keep handle lists and account limits paired on larger screens and stack the fields on phones. Chromium verified keyboard focus and horizontal fit at 320, 390, 1024 and 1440px.

With the X following routine enabled, a daily paginated scan tracks the connected account’s followers. The first complete scan establishes a baseline. Later scans surface up to 12 newly observed followers at a time for the agent to evaluate against its strategy. Follow-back proposals verify the incoming relationship by X account ID and use the usual approval and capacity checks.

The X publishing routine groups editorial preferences with their local timezone and posting windows. Explicit daily limits, minimum spacing and quiet hours apply at dispatch. The format controls depend on the connected account, and Publishing activity links each confirmed segment of a partial thread.

The manual editor displays the raw character count. X’s composer handles account-specific posting limits. Open in X keeps the review queue in place and loads the saved draft in a separate tab. When the browser blocks the popup, the queue offers a link to the saved reply.
