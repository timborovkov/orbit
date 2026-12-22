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
    backgroundColor: '#5839bd'
    textColor: '#fff'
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
Use a solid violet button with white text for the one action a page or form is for: Create agent, Save after an edit, Approve, the next setup step.
Everything beside it uses an outline, so a screen never shows two competing primary actions. A form’s save button is an outline until something changed. Use a danger outline for removal or rejection.
Violet also identifies the current destination, selected tasks and editor caret. Blue marks
keyboard focus. Red marks errors and destructive actions. Use text alongside status colours.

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

Group daily work under Workspace (Home, Agents, Approvals and People), what
agents have in common under Shared by your agents (Knowledge, Skills and
Connected tools) and occasional work under Setup (Templates, Evaluations and
Settings). Highlight the current section on detail pages.
Show the pending count beside Approvals. Find settings in the agent header searches every agent view, routine and Settings entry by task or field. Selecting a result updates the URL so Back returns to the prior task. Before typing, show a short set of common settings. The agent breadcrumb returns to the directory. Show the signed-in identity in the rail or compact menu.

Give main content 24–48px horizontal gutters on larger screens and 16px on
phones. Start content 32px below the bar on desktop and 24px on phones.

Keep the header below menus and dialogs, respect the top safe area and leave
clearance for focused controls and anchor destinations. Every console page
starts with a keyboard-visible skip link to its main content.

When Orbit shows an external item, link directly to the original post, reply,
or page when a provider permalink is available. Use the shared external link
component for these links and announce that they open in a new tab. Link
citations and crawl targets to their original pages. Keep links to related
Orbit records available for reviewing work, messages, and evidence. Use the
channel's permalink builder for X and future channels such as Reddit.

### Home

Home answers one question: does anything need me? Lead with **Needs you**, one
plain sentence per thing that waits, each with the link that resolves it, then
**Coming up** with the reminders and written, waiting sends of every working agent, then
the agents with what each is for and when it last worked. When sending is off
for every agent, say so in a banner above both, with **Resume sending** in it;
while sending is on, pausing everything stays available but quiet. Recent
changes to the workspace sit in a closed disclosure at the end.

The global pause action submits the desired state so repeating a request has
the same effect. Give the action a pending label while it saves.

Console routes share a persistent header layout. Segment `loading.tsx` files
keep that chrome mounted and show content-area skeletons shaped like lists or
forms instead of a full-page Orbit splash. Home streams its roster and
activity behind placeholders. Keep skeletons static and out of the accessibility
tree; a visible loading status announces the wait. Spinner motion follows the
reduced-motion preference. Do not add skeletons to static public pages such as
sign-in.

### Agent directory

Open the directory from the rail, compact menu or Home. Search matches
agent names and missions. Combine search with a lifecycle filter and retain
both in the URL. Show the result count, provide a clear-filters action for
any active filter and return focus to search after clearing it. Keep agent creation available when the workspace is empty.

Each row says what the agent is waiting on: pending approvals and work that
failed in the last 24 hours link to where they are handled, followed by when
it last worked. **Needs you** narrows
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
Separate save bars with a top border and subtle fill. Shared workspace forms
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

Ask what the agent should do, as a set of radio cards with every job in view
and **Something else** last, then its name and mission. Focus starts on Name.
Choosing a job fills the mission until the user edits it. Preserve a custom
mission when the job changes and offer Use the suggested mission to replace it.
Show the instructions it starts with on request.
Creation copies the selected defaults and starts the agent in practice
mode, where nothing leaves Orbit.

Trap focus in the dialog and return it to the trigger on dismissal. Escape,
Cancel and Close dismiss the dialog when idle. Backdrop clicks preserve the
draft. While submitting, keep text fields read-only and disable dismissal
and duplicate submissions. On validation failure, retain entries and focus
the first invalid field. On success, close after the server action completes.

Creation opens the agent itself. There is no separate wizard: the Overview
carries the setup checklist until the agent has been tried.

## Agent workspace

The person using this console runs an agent; they did not build Orbit. Arrange
every screen by what they want the agent to do. Write labels as they would say
them (“Ask me before sending each reply”, “Spending limits”), and keep runtime
terms such as grant, session, polling and shadow out of the copy.
Internal IDs, URLs and stored values keep their names. Call the shadow
lifecycle **Practice**.

Show agent identity, lifecycle and current configuration version above the
workspace navigation, with **Chat with {name}** and **Try it out** beside them. Leave a working model key unmentioned; a missing one is
in Needs you and in the setup checklist.

An agent opens on **Overview**, which answers what the agent is doing and what
it needs before any settings appear. Until the agent has been tried or gone live, the
Overview leads with **Get {name} working**: connect a model, write the brief,
choose where it works, try it out, go live. Read each step from saved state,
expand only the next one and put its action or form inside it. Other views show
the progress and next step as one line. The checklist never blocks other work.

Then lead with the lifecycle in a sentence and
the one-step moves out of it, with the full set of modes in Settings. Needs you lists pending approvals, a missing model key, an X account
that must be reconnected, recent failures and failed knowledge documents,
each with a link to where it is resolved. Say so plainly when nothing is
waiting.

**Plan** shows what the agent itself intends, in its own words: whether it is
working or when it looks again and why, then its plan, with its notes in a
disclosure. The administrator cannot edit either. **Tell {name} something** sits
below, because a message is how they change the agent’s mind. **See what it did**
opens the log. **Up next** holds only what has a set time: reminders, and
answers and posts that are written and wait to go out. **Routines** lists the
kinds of work and what each may do. Spending against limits sits
beside it, and each panel links to the place that edits it. When the agent runs an older version than the one being edited, say
that the routine states describe the saved version.

Navigate in two levels. The first row holds eight areas: Overview,
Routines, Inbox, Activity, Brief, Channels, Knowledge and Settings. An area with
several views shows them in a second row. Inbox holds what waits for the
administrator: Approvals, X Reply Review, Email and X DMs. Routines holds
Routines and Schedules. Leave an inbox view out of the navigation while
its channel is off and holds nothing to review; links still open it, and it
shows in the row while open. Activity holds What it did, History, Following and Browser.
Channels holds the setup of Email, X and Browser. Knowledge holds Knowledge and
Memory. Badge an area only with counts that wait on the administrator. Returning
to an area reopens the view last used there. Save evaluation cases from a try,
an email or History and open comparisons from global Evaluations.

Both rows are tab lists with Left, Right, Home and End support above 600px.
Smaller screens use one labelled Select that lists every view under its area
and Settings as a single entry.
Store the active view in the URL so refresh, Back, Forward and direct links
restore it. Links that predate a move open the setting where it lives now.
Keep panels mounted while switching to preserve drafts.

### Settings

Settings holds what applies across channels. One section list sits beside the
editors, in three groups by what an administrator comes for: **Control** (On, off
and practice; Ask me first; Spending limits), **What it can use**, and **Under
the hood**. At 900px and below the
list becomes one labelled Select with the same groups. Keep the selected
section in the URL and preserve drafts while switching.

Something that is only on or off is a switch that saves at once, with one
sentence on what it lets the agent do. Values that belong together share a form
with one save action. What few administrators change sits in a closed disclosure
named after its contents.

- **On, off and practice** shows the current mode and a button for each alternative. Explain that the choice applies immediately. Going live is refused with a reason until the version in use has been tried to the end and its newest evaluation has not failed.
- **Ask me first** lists what must wait in Approvals whatever a routine chose. Answering someone on X and joining a conversation there are separate entries. Split the list into what happens on its channels and everything else. The spend threshold and expiry sit in a disclosure. Whether an agent may do something at all belongs to the channel that does it.
- **Spending limits** leads with money per day and per month, each with a No limit switch and what was spent so far beside it. Counts of calls, messages and searches sit in a disclosure. Spend totals include reservations and use UTC accounting periods.
- **AI model** holds the key and the models together. Identify the active key as the agent’s own, the server’s or missing; clear the password input after submission and display only the source. Provider default omits the parameter. Put validation beside the affected row, and stack fields when space is tight.
- **People and introductions** shows the person the agent introduces others to and their confirmed email, with
  a People link, controls to change or remove them, and a blocker when the
  confirmation changes. Keep looking people up and suggesting introductions as
  separate switches. Consent settings and evidence records follow. People proposals
  collect both participants’ decisions on the introduction detail page.
- **Skills and Connected tools** use checkboxes to assign library entries. Attached connections show a nested checklist of administrator-classified read-only tools. New attachments start with an empty checklist.
- **Web research** reveals the list of sites the agent may read in full only while that is on. The Firecrawl key uses the shared credential form with its source next to the heading.
- **Company and people data** leads with the suggested lookups. Searching the Treg catalog for more, limits and the account key follow. Show an operation’s provider, method, price and effect alongside its control. Try it out and History show citations with the operation name and an expandable source excerpt.

### Routines

A routine is a kind of work the agent may do, named as a task (“Publish posts”,
“Find conversations to join”). It is not a timed job: the agent decides when the
work is worth doing. An administrator comes here to decide how much it may do, to
see what it did and why, and to guide it. The page is a view of the work with
settings in it, not a form. Never word a routine as if it ran on a clock.

List the routines on the left under their channel. Each entry carries one line
that answers “what happens next?”: Off, the one thing it still needs, the next
reminder, or that the agent does it when something arrives or when it sees a good
moment. A dot repeats on, off or problem, never color alone. The open
routine fills the rest. At 900px and below, show the list or one routine with
**All routines** to go back. Keep the routine in the URL.

Every routine reads top to bottom in the same order:

1. **How much it may do**, one segmented control: Off, Only read where that makes
   sense, Ask me first, By itself. Leave out a choice that is never true, such as
   By itself for following. Choosing saves at once and sets both the permission
   and whether it needs approval; no other setting changes either. Working by itself asks for
   confirmation. Below it, name what is still missing with the action that fixes
   it, or the rule in Settings that holds it back.
2. **Next**: the next reminder with **Change time**, or that the agent acts when it
   sees a good moment. **Ask for a post now** and **Ask it to look now** send the
   agent a message, and it may still decide against it. Publishing adds a
   week with what was posted, what is planned, and dashed times that are only
   likely.
   Drafts that wait for a decision show in full here with the post they answer.
3. **How it works**: each setting is a row with its current value in words and
   **Change**. The row opens a dialog with only its own controls, and saving one
   leaves the others as they were. Writing gets a tall field in a wide dialog.
   Offer usual answers in a list before asking for a number. Say when a value is
   a limit for the whole agent, as quiet hours, the response delay and posts per
   day are. Searches are suggestions: say that the agent may write its own, and
   show **Its own choice** when none are set.
4. **The last 7 days**: from what came in to what went out, in counts, including
   what the agent left alone.
5. **What it decided**: each item with its outcome, the text, the draft and the
   agent’s own reason. Publishing shows its posts with their numbers, and
   **Posts it did not publish** below them.

Reading the home timeline and introducing people stay in the list with a switch. A save conflicts only when the same routine changed in
another tab. Keep what was written when a save fails, and do not close a dialog
with edits on a click outside it. Show times in the viewer’s timezone.

### Schedules

A reminder wakes the agent at a set time and does nothing else. Say so in the first
line, because an agent works without any. **Yours** can be added, changed and
removed here. The agent’s own are listed below and are read only; tell it in a
message to change them. Times are set in the agent’s time zone and shown in the
reader’s.

### Channels

Each channel page holds the connection: the account or address, its health and
what it needs. **What {name} does here** links to its routines with their state.
Do not repeat a routine’s settings there.

### Brief and writing fields

**Brief** is one page for who the agent is and how it behaves: name, role,
picture, mission, instructions, personality and who to respond to. Lay it out as
a document: a heading and one line on what to write above each field, with
Mission and Instructions across the full column.
Channel settings, searches and models do not belong here.

Give prose room. A field for a prompt, instructions or public material spans
its column, uses the reading size, starts tall enough to show a paragraph and
grows with its text instead of scrolling inside a small box. Pair short fields,
such as numbers and handles, but never a writing area. Every writing field
carries an example placeholder or one line on what to write.

The Brief, the searches and the models save separately. Each save creates an immutable
configuration version on top of the latest one, and conflicts only when the
same part changed in the meantime. Show the save bar in reach while editing,
with an in-flow footer on short viewports, and name the agent and next version
in it. Discarding a draft requires confirmation and restores the loaded values.
Cancelling returns focus to Discard changes. Keep unsaved values on conflicts.
After saving, Try it out defaults to the newest version. A deliberately selected
historical version can be tried again.

Templates edit the same fields in one form with Identity, Behaviour, Discovery
and Models sections, and their save bar explains that the scope is future agents.

Searches live in **Find conversations to join** under Routines and save with it.
Each search is one line; the kind of post and its age are in a disclosure whose
summary states what is set.

Place one **Search tips** disclosure below the
searches. Use copyable examples for combining terms and filtering geotagged posts.
Distinguish post geotags, place names in post text, the author’s self-entered
Profile location text rule and X’s inferred “Account based in” label. Explain
that the last signal is unavailable through Orbit’s X API search. In Approvals, label the matched reply and group its saved
ancestors and conversation under **Reply context**. Mark partial threads in
the summary and show the missing evidence beside the available posts.

The picture saves separately, with a 64px preview reduced to 48px on
phones, and Upload or Change and Remove controls. The agent heading and directory
share the avatar and fall back to an initial when a picture is unavailable.
Keep uploaded pictures visible on narrow screens. Picture changes save
independently of the brief and preserve unsaved editor fields.
Accept JPEG, PNG and WebP up to 5 MB and normalize to a metadata-free
512px square WebP. Surface pending, failure and storage setup inline.
Serve private pictures from authenticated Orbit routes.

### Admin chat

Open **Chat with {name}** from the agent heading, or **Ask about this run** from an
expanded History entry. Keep the selected run visible beside the composer so
the administrator can rewrite the question or remove the reference. The chat is
apart from the agent’s work: it can look things up and pass a message on, but
sends nothing to anyone. Show what it looked up in the same form as What it did.

The agent cannot change its own settings, so an edit is a proposal card in the
conversation. Show each field’s full saved and proposed values. Place them
side by side on desktop and stack them on phones. Name the version on the
approval button and keep the saved version or dismissal visible after review.
If the base version has changed, show the active version and invite a fresh
proposal. Keep the brief, activity and settings available from the chat heading.

Fill the remaining viewport beneath the chat heading, including in an empty
conversation. Keep short threads close to the composer and scroll longer threads
inside the panel. Keep the composer at the bottom edge with a thin divider.
Reserve space for page navigation and agent status when present. Start the message
field at one line and let it grow with the draft. Keep Send at the trailing edge
on desktop and phones.

Use the AI Elements prompt input with Enter to send and Shift+Enter for a new
line. Show the outgoing message immediately, then the answer as it is written.
The page polls for new text, more slowly while the agent waits for a time, and
stops when nothing can change. Show a proposal only once it is saved. Reloading restores the conversation and follows
an answer still in progress.

### Try it out

It opens from the page header rather than the
navigation, because it is something to do, not a place to look. Say in one line
that nothing is sent, and offer example messages while the conversation is
empty. A try is a separate session with its own plan, so it never touches the
agent’s real work. The administrator writes either as someone outside or as
themselves; keep that choice, the version to try and whom it is talking to under
**Options**. Show what the agent did in the same form as What it did, with its
plan and notes in a disclosure, because an agent may rightly answer by waiting.

**Start over** stops an unfinished try and keeps it under **Earlier tries**.
Offer **Save as evaluation case** on the try itself. The conversation
uses the space left beneath, including on portrait monitors, and on phones it is
tall enough to show the examples in full. Let multiline drafts grow with
viewport height while leaving room to read the conversation. Explain that each
try uses a little of the AI budget.

### What it did and History

A request or a sent item links to the step in the log that led to it, and that step is
highlighted. A step with a tool is a card with its state. What came from outside shows its
author and text, with raw input and output only inside the card.

**What it did** is the log of the agent’s one ongoing session, oldest first, opening at
the newest page. Separate three voices: what arrived from outside, labelled **From
outside**; what Orbit reported, muted; and what the agent said and did. A step is a
disclosure with **Asked for** and **Result**. A proposed action stays open, with
the exact text and its state, because it is what an administrator checks. Render
everything as plain text. Use this same form in the chat, tries and evaluations.

**History** keeps the runs from before the agent had one session, with sent actions,
publishing and web research. The run list is compact and scannable: one line per run with source,
author/handle when known, a short plain-text title (HTML entities decoded and
tags stripped), status badge, relative time and configuration version. Expand a
row for full details. Filters stay client-side; paginate when the filtered set
is long. Search by title, author or run ID alongside status, source and version. Keep the result count and reset action beside the filters.
Expanded runs show exact configuration snapshots, linked job status and the provider's recorded cost. Label missing cost explicitly. Preserve source citations with saved runs.

Read states from persisted records and word them the same everywhere. A session is
Working on it, Waiting, Ended or Failed. An action that waits for a decision links to
its review. Refresh while work is in flight so saved results appear without a manual
reload.

Show web citations beside the answer that used them. Crawl results show
the target, status, pages read, page limit and depth limit. Keep the most recently finished
crawl visible for ten minutes. Keep cancellation available while the crawl is pending. Show a final cancellation or failure reason
in the same row. Source excerpts render as plain text. An import disclosure
lets the administrator pick a shared library and then confirm the import.

Chromium verified grant and credential controls at desktop width and the
390px layout for cancellation, citation inspection, and explicit import.
It checked that the crawl target and saved citation link to their original
pages in new tabs.

### Knowledge

Knowledge is one page. It leads with the switch **Look things up before
answering**, which applies to all of the agent’s work, then Documents, Shared
libraries and **Check what it finds**. Make Documents list-first. Show a dashed dropzone when empty and keep
Upload in the header once documents exist. Document rows show title,
status, file type, size, chunk count and relative update time with full UTC
available. Use an ellipsis menu for row actions, confirm deletion and show
failures inline with Retry.

Keep private document controls in Documents and list the agent’s granted shared
libraries below them. Show each library’s ready document count and link to its
workspace page.

**Check what it finds** takes a question and shows the passages the agent would
read, with ranks, scores and match reasons in a disclosure. It searches the
private documents and shared libraries available to the agent and remains usable
while the switch is off. Show retrieval errors in place and label stub embeddings.
Grounded answers use numbered citations with filename, page or section and the
quoted passage. Source links download the original through the agent’s current access.

### Memory

Use the workspace disclosure rows to list learned company, project and person facts.
Keep the fact, learned timestamp and active, review due or expired state visible
in the collapsed row. In the expanded row, use **View original source** across
channels and let admins correct the fact and UTC dates or confirm removal. A corrected
entry labels the original quote as the evidence for what was first learned.
Use a single date column on phones and keep source text readable as plain text.
Show memory evidence links alongside the corresponding answer in Try it out,
What it did, History and comparisons. Keep Knowledge citations alongside their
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

Channels → Email shows the assigned address and turns it on or off. Inbox →
Email holds the conversations and links back to that page. The thread list
highlights the selected conversation. Pending reply drafts use an editable textarea with Approve &
queue and Reject. Knowledge citations stay beneath the draft. After review, the
thread shows the send outcome (queued, sending, sent, failed, blocked) and reason.
Message content and replies render as plain text. A message whose sending domain failed its checks says “Unverified sender” with the reason under the sender. Destination and threading headers
are never editable.

Playwright verified admin mailbox controls, thread navigation, draft review,
send-outcome rendering, and the mobile layout in both themes at 1440px and 390px.

### Browser

Setup and watching are separate views that link to each other. Browser under
Channels decides which sites the agent may use and what it may
change there. Browser under Activity holds Live view and Recent steps, and says
when browsing is off with a link to turn it on. Both use a 54rem column and
show a notice naming any site waiting for a human check, which is passed in
Live view. Activity also names sites the agent could not sign in to and links to
their log-ins. When a site refuses the browser itself, the notice gives the
reason and no log-in link, because the log-in is not the problem.

Three switches lead the page: Use a browser, Read any public page, and Post on X
and Reddit.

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
status so the next visit re-checks the login. Recent steps shows one row per step: the time in mono, the
action with its site and purpose, then links to the page and the screenshot while
it is retained.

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
revocation action. The assigned recipient in Settings links directly to these identities. Internal contacts use the same People detail page.

Show active private memory facts with source links below the timeline when an
agent is selected. Place each fact on the current person of its source identity.

Playwright exercised the link and unlink flow at desktop and phone widths,
opened the supporting email from a private note, and checked keyboard access,
overflow, and automated accessibility in both themes at 390px.
Chromium also verified the structured Company correction, the return from
Memory to the agent’s People view, and the fact’s placement after unlinking.

### Introductions

Open Introductions from People. Use the same list and detail layout. Each
proposal shows its originating agent, the reason for the match, and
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

Chromium verified that both visible addresses, the subject and the full body
match the consent preview and the read-only email approval at 390px. It also
checked that the approval is disabled in practice mode and the consent view fits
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

Skills and Connected tools have list-first pages with one New action in the heading, a
bordered table for saved entries and a concise empty state. Select a record name to edit it. Keep deletion in the row menu on desktop and phone. Skills, Connected tools and Knowledge combine text search with agent usage filters and retain both in the URL. Create and edit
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

An approval is a request from a colleague. Its heading is a sentence, “Sarah
wants to send an email to ada@example.com”, followed by why, what it answers and
the exact text that would go out, with Approve and Reject. Do not print internal
action names, identifiers or empty drafts. **See how it got here** opens the
work it came from.

The inbox lists waiting requests newest first and **Earlier decisions** below,
with their own search and outcome filter. Use one initial timestamp for relative
ages on the server and browser and show the full UTC timestamp on demand.
Support filtering by agent, and cap bulk selection at 50. Approve and
Reject always show pending state plus toast and inline feedback. When sending is
off for every agent, say it once above the list with the way to turn it back on;
a reason that concerns one request, such as a paused agent, stays on that request.
Both disable Approve while Reject still works. Agent Approvals uses the same
cards.

In both approval views, show the saved original post above the
draft, with the author when known and a link to the post on X. Open the link in
a new tab so any draft edits stay in place. Render the original text as plain
text and apply the same treatment to older Reply proposals.
Keep the author and source post fixed. Shadow proposals stay
pending and Live agents can either send automatically or require individual
approval. Show the connected account by handle and accept replacement tokens
in a password field. Link the scope instructions to the token field and give
the required X approval checkbox its own labeled row. Activity shows the reply
outcome and provider reply ID when available.
Label fixture delivery explicitly.

The Chromium approval flow verifies the saved post, author and URL in the
1440px inbox and in the 390px agent Approvals tab for an older Reply proposal.
It checks that the source remains visible after review. The flow also covers
editing in Shadow, approving in Live, the fixture outcome in History, and
horizontal overflow on mobile.

### X account settings

Keep per-agent X settings on **Channels → X**. Show the verified
handle and connection health together. Offer OAuth connection and reconnection
when configured and keep the user token entry masked. After X returns to Orbit,
the callback page automatically returns the administrator to the agent's
settings and provides a **Return to Orbit** link. Require explicit
confirmation of written X approval on the connected account. Facts the agent may
publish are a setting of **Publish posts**. Connecting a different account turns off
posting, answering and direct messages until they are allowed again. Activity links the original
post to X once the provider confirms delivery.

### Manual X reply review

Use **X Reply Review** in the agent Inbox, switched on by **I post the replies
myself** in the account panel on the X page. It works without a connected account. Group drafts beneath their source
post. At desktop widths, put the source in a quiet left column beside the
reply editor; stack source above drafts on smaller screens. Expand the first
draft and show compact previews of alternatives. Keep unsaved wording when a
reviewer collapses and reopens a draft. Put the original text in a disclosure, and label the engagement rationale **Why engage**.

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

**Answer direct messages** in Routines decides whether the agent reads and
answers them. **Only read** leaves the inbox available without replies.
Show the connected handle in the **X DMs** task, with conversation navigation,
chronological plain-text messages, opt-outs, draft review and delivery status.
Keep the recipient and original conversation fixed during review. Link global
approval entries to the owning private thread and link the sender to People.

Headless Chromium verified login, DM enablement, reconnect readiness, and the
private review link. At 390px it opened the thread by keyboard, edited and
queued the draft, and checked horizontal overflow with visual capture disabled.

Approval links open the page containing the selected private reply and anchor to its message, including in long conversations. The headless inbox fixture covers this path with more than 50 messages.

### Evaluations

Evaluations lists saved cases and comparisons. A case is one or more things the agent
is told, in order, with the results its tools got at the time. A case title opens the
comparison form with that case and its agent selected. Keep lengthy inputs inside a
disclosure. Cases come from a try, an inbound email or a History run via an inline
“Save as case” form. Use the source channel label in the case list and comparison
heading. Starting a comparison requires one case and two distinct configuration
versions for the same agent.

A comparison reaches no service: both versions get the recorded results and the same
memory. The comparison page shows the
shared input once, then both versions side by side: what each did, its plan and notes,
and what it cost. Stack the columns below 900px. Comparisons made before sessions keep
showing their drafts, citations and policy decisions.

### Sources and channel names

Use the registered channel name in Activity, Evaluations and People. Show a
direct link beside the external item in the log, run details, evaluation cases, People,
and memory evidence. In People, show whether an interaction was received or
sent and link each agent’s observation to where it came from.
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
Chromium checked Home in Light and Dark at 1440, 1024, 768, 390
and 320px, including automated accessibility and horizontal overflow checks.
Browser tests covered empty and populated rosters, long missions at 200%
text size, right-to-left layout, agent creation, validation and global pause.
The seeded flow also checked menu focus return, directory searches after
reload, direct agent task links and Back and Forward with an unsaved edit.

Seeded Chromium verified the settings finder and Back, jumping from email to its reply routine, opening template tool defaults, and choosing a saved case for comparison. The email, template and evaluation views fit at 390px and 1440px.

Chromium checked library filtering, reload, edit focus return, deletion cancellation and agent access links at 390px and 1440px. People profile links reach contact methods directly, and an empty directory page retains the search when paging back. The directory also fit at 320px.

Chromium checked run search, clearing combined filters and decision history at 390px and 1440px.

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
libraries, interrupted work and outbound controls when those flows change.
Use [the testing policy](docs/testing/README.md) for suite selection.
Record revision-specific results in the change review. Automated scans
complement rendered and keyboard review. Physical-device behavior,
screen-reader speech and real provider quality each need their own evidence.

Version history opens on the active, latest, and tagged revisions. Keep tag names beside resolved version numbers in comparisons. A pinned workspace identifies the editing and running versions independently. Compare saved fields by workspace section, with removed and added text readable in either theme.

Browser verification covered creating and removing a tag at 390px, then comparing tagged versions, moving a tag before queuing an eval, and switching the running version at desktop width.

The Following view in Activity shows the connected X account, list limits and relationship history. Following settings opens the **Follow the right people** routine.

Orbit keeps a copy of whom the account follows, which the limits rely on. The agent decides when to review it, and an administrator always approves an unfollow.

Posting hours belong to the agent’s time zone. Daily limits, minimum spacing and quiet hours are limits that hold whatever the agent decides, so a post that is ready may still wait. Say what it waits for. The formats offered depend on the connected account. Published posts link each confirmed segment of a partial thread.

The manual editor displays the raw character count. X’s composer handles account-specific posting limits. Open in X keeps the review queue in place and loads the saved draft in a separate tab. When the browser blocks the popup, the queue offers a link to the saved reply.
