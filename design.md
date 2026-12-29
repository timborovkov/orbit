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
  agent-tab:
    backgroundColor: 'transparent'
    textColor: '{colors.muted}'
  state-label:
    textColor: '{colors.muted}'
    rounded: '{rounded.tag}'
    padding: '3px 8px'
  group:
    backgroundColor: '{colors.surface}'
    rounded: '{rounded.panel}'
---

# Orbit design foundation

## Design direction

Orbit is a private administration console for independent AI agents. One person runs a
handful of agents. They come, most often first, to decide what waits for them, to see what an
agent is doing, to steer it by telling it, to change what it may do, and to hire a new one.
Limits, keys, models and versions are touched almost never. Every screen follows that order.

This is the single design reference for Orbit. [Architecture](architecture.md) owns product
and runtime constraints. Update the relevant section here when a decision changes.

### Three rules

1. **State first, form never.** A page says in words what is true. Nothing is an input until the
   administrator asks to change that one thing. Then a panel opens with only its controls and one
   Save, and the controls are not in the page before that. Exceptions are search and filters,
   message composers, switches and mode segments, which save at once.
2. **One home per thing.** A setting can be edited in one place. Everywhere else, link to it.
3. **Advanced is behind one door.** A panel has at most one closed **More options**. What is
   rarely used lives on the agent’s Settings or in a “…” menu, never beside daily work. Defaults
   must be good enough that nobody has to open them.

Decide where you read: approve and reject on Home, Today and in the log without another page.
Use at most one line of explanation, and none where the label is clear. Keep raw IDs, JSON, UTC
times, version numbers and runtime words (grant, session, polling, shadow, chunk) out of daily
views; a **Details** disclosure may hold them. Call the shadow lifecycle **Practice**.

## Visual system

Use the semantic tokens in the frontmatter for both light and dark appearances.
Use a solid violet button with white text for the one action a page or form is for: Create agent, Save after an edit, Approve, the next setup step.
Everything beside it uses an outline, so a screen never shows two competing primary actions. A form’s save button is an outline until something changed. Use a danger outline for removal or rejection.
Violet also identifies the current destination, selected tasks and editor caret. Blue marks
keyboard focus. Red marks errors and destructive actions. Use text alongside status colours.

Self-host IBM Plex Sans Variable for the interface. Use IBM Plex Mono at weight
400 for activity timestamps and small counts. Page headings use the headline
role and editor and result headings use the title role. Ordinary section
headings use 0.875rem at weight 600. Row titles use 0.875rem at
weight 500 and their state 0.8125rem. Metadata starts at 0.75rem. Page headings reduce to 1.65rem on
phones, and text inputs use at least 1rem on narrow or coarse-pointer screens.
Use rem units for type and keep editor explanations within 68ch.

Controls use 6px corners, panels 8–10px and dialog shells 10px. Use rounded
lifecycle pills and 11–12px corners on agent monograms. Use borders and tonal separation for
depth. Reserve shadows for inputs, selected appearance segments and
overlays. The shared dialog uses a 50% black backdrop.

## Layout and navigation

The rail holds Home, Approvals with its pending count and People; then the agents by name with
a status dot, up to eight before **All agents**, and **New agent**; and at the bottom Library,
Settings and the account menu with appearance and sign-out. Library is one page with three
segments: Knowledge, Skills and Connected tools. At 900px and narrower the rail becomes a menu
behind a top bar, which exists only there. Show a way back only on pages deeper than a tab.

Reading pages keep a 47.5rem column. Everything starts with a skip link to the main content.
`loading.tsx` files keep the rail and header mounted. Loading shows static placeholders shaped
like the content, outside the accessibility tree, with a visible status.

Every address of an agent comes from `lib/agent-links.ts`, in pages, actions and the worker
alike. An open panel is part of the address, so a link can lead to it and Back closes it.

When something came from outside, link to the original with the shared external link component,
which announces the new tab.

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

## Shared parts

Use these everywhere and add no variant for one page.

- **Group** is a heading and one surface whose rows are divided by hairlines. Do not put a box in a
  box. Its header may carry a state and one action.
- **SettingRow** is one thing and its state in words. It opens a page, opens a panel or carries its
  own switch.
- **EditRow and EditPanel** open a sheet from the right, full screen on phones, with one Save. A
  save sends only what its panel owns, so it never overwrites what changed elsewhere, and a
  conflict keeps what was written. Closing or leaving with edits asks first.
- **Segment** and **Switch** save at once and show the choice immediately. Letting an agent act alone
  asks for confirmation.
- **DecisionCard** is a request from a colleague: a sentence, why, what it answers with a link to
  the original, and the exact text, with Approve and Reject. The text can be edited in place. A
  reason that blocks approval stays on the card, and Reject still works. A direct message is decided in
  its conversation, because the answer depends on what was said before.
- **MoreOptions** is the one disclosure for what is rarely needed, at the end of a panel.
- **EmptyState** is one sentence and one action.

Buttons are primary, outline, ghost or destructive. Touch targets are at least 44px on coarse
pointers. Gate hover effects by input capability, and keep keyboard actions and reduced motion
immediate. Regions that only receive focus from a link draw no focus ring.

Put help below its control and connect it with `aria-describedby`. Keep entries on every failed
save and focus the first invalid field. Show units, time zone and the scope of a change where it
is made. Do not ship browser-default selects. Checkboxes inside forms stay native inputs restyled
in CSS, because the Radix Checkbox emits a change when a saved form resets. Keep radio segments
and file pickers native.

Prose gets a tall field at reading size that grows with its text. Skill bodies and the texts of
the brief use the Markdown editor, whose toolbar works on the source and with native undo. Drafts
for email and approvals are plain text. Render everything that came from outside as plain text.

## Home, Approvals and agents

Home answers one question: does anything need me? **Needs you** leads with decision cards and one
sentence for each thing to fix or to post by hand, with its link. **Coming up** and the agents follow, each with what it
is doing. When sending is off for every agent, a banner there and on Today says so with
**Resume sending**. Pausing everything stays available but quiet. The action submits the
wanted state, so repeating it has the same effect.

Approvals lists every waiting request, newest first, and earlier decisions as a second view.
Filters live in the address, and bulk decisions stop at 50.

**New agent** asks what the agent should do and its name, and opens the agent in practice mode,
where nothing leaves Orbit. There is no wizard: Today carries the setup steps until the agent
has been tried, showing only the next one open.

An archived agent is stopped and leaves the navigation, Home and the list on All agents, where an
**Archived** group below keeps it reachable. Its pages stay readable: the header says **Archived**
in place of the status menu and the ways to talk to it, and a notice carries **Restore**. Today asks
for nothing and lists nothing coming up. Memory limits wait while an agent is archived, so its history
is kept until it is restored. A restored agent stays stopped.

## Agent pages

The header holds the picture, the name, a status menu, **Try it out** and **Message {name}**. The status menu says in a sentence what each choice does, and is where the agent is started, paused
and stopped. One row of tabs follows, and each tab is a
route of its own that loads only what it shows.

- **Today**: what needs you, what it is doing and its plan in its own words, what is coming up, and
  one line on spending. Reminders are added and changed here; they wake the agent and do nothing
  else. The administrator cannot edit the plan. The composer is how they change its mind.
- **Activity**: the log as a feed that can be narrowed to conversations, what was sent, and the
  browser. Keep three voices apart: what arrived, what Orbit reported, and what the agent said and
  did. A step opens to **Asked for** and **Result**. Older history and following are links at the end.
- **Conversations**: email, direct messages and replies posted by hand in one list. The tab
  appears once one of them is on or holds something.
- **Brief**: a document. Selecting a section edits that section only. **What it knows** holds documents,
  shared libraries, skills and what it learned. Asking the agent to rewrite a section opens the chat,
  which proposes a card with the text before and after.
- **Abilities**: see below.
- **Settings**: spending limits, what things cost, model and key, approval rules, memory and
  versions, one row each. **Archive** is the last row and asks first.

Word states the same everywhere. Never word an ability as if it ran on a clock: the agent
decides when work is worth doing.

### Abilities

Abilities are grouped by the place where the agent acts, with the account and its health in the
group header. A place that was never set up is one line with **Set up**. Each ability is a row: a plain
verb phrase, its price, how much it may do (Off, Only read, Ask me first, By itself, leaving out what is
never true), and at most one line that answers what happens next or what is missing.

The row opens a panel in the same order for every ability: what is missing and how to fix it, what
comes next, how it works, the last 7 days, and what it decided with its own reasons. Say when a
value is a limit for the whole agent. Searches and posts per week are suggestions, so an empty one reads
**Its own choice**. The time zone is chosen in the brief, and hours elsewhere name it and link there. A
saved choice that the account cannot use now is kept, not shown.

A price is quiet text beside the name, for one use, or the plan or balance that pays. **Free** means
nothing beyond the AI model. Show no price when Orbit does not know one, so that nothing looks free by
mistake. Something free only up to a limit says what pays after it. When a whole group costs the same,
say it once in the group header. All prices, their sources and the date they were checked are under
**What things cost** on the agent’s Settings.

When X refuses calls because the API credits ran out, say that before anything else that is missing,
and link to X’s console.

### The agent's browser

Every agent starts with its browser on and may read public pages, signed out. Abilities switches off
either. In the setup steps only a site of its own, not the browser itself, counts as a place it works.

It shows as a browser window under Activity: an address bar over the live page, and tabs when a site
opens more than one. While the agent works it is read-only, and the one action is **Take over**, which
ends the agent's session and reopens the page it was on. It is unavailable during an approved action.
During a takeover the window works like any browser: back, forward, reload and the address bar, which
also searches, sit on top, and pointer, wheel, keyboard, paste and touch go straight to the page. Never
add buttons that stand in for keys or scrolling. Shift+Escape moves keyboard focus out of the page.
**Hand back** resets the account status, so that the agent checks the log-in next time.
A log-in that failed after the password was typed is paused, and its notice names both ways on: enter
the password again, or take over and sign in.

### Chat and Try it out

The chat fills the space beneath its heading, shows the answer as it is written and shows what the
agent looked up in the same form as Activity. The agent cannot change its own settings, so an
edit is a proposal to approve or dismiss. When the base has changed since, invite a new proposal.

A try is separate from the agent’s real work and sends nothing. The version, who is writing and whom
it is talking to are under **Options**. An agent may rightly answer by waiting, so its plan stays
one click away.

### Replies posted by hand

When the administrator posts the replies, group the drafts beneath the post they answer. **Open in X**
saves the edit and leaves the draft pending; **Confirm posted** records the exact wording. After one
reply is confirmed, ask before handing off another. Keep what the agent wrote, what was edited and what
was posted apart, and do not call a reviewer’s word a confirmation by X.

## People, Library and Settings

A person’s page leads with the timeline of every agent that met them. Label inferred and confirmed
links in text. Linking and unlinking show the evidence and require a reason. Private notes show only
once one agent is chosen.

An introduction shows why the two fit, each person’s consent with its evidence, and the exact email.
Each decision can be taken back, and dismissed introductions stay in the list. See
[consent-based introductions](docs/introductions.md).

Library lists lead with search and one New action. A connected tool whose description or inputs changed
since it was approved is withheld from agents, and its row says so and offers **Accept**. Stored
credentials show only that they exist.

Settings is one page of rows: do not contact, agent templates, test cases, API access and connected
apps, and recent changes. Templates apply to agents created from then on, and say so. A new token is
shown once. Revoking and removing ask first and say what follows.

A comparison of versions shows the shared input once, then what each version did, side by side, and
stacked below 900px.

The OAuth consent screen at `/oauth/authorize` reuses the sign-in shell (image panel, theme switch, single reading column) with a wider 440px card. The heading names the client, and a subtle bordered block says who vouches for that name, then, below a hairline, shows the redirect host in bold monospace so a look-alike client name cannot hide where the code goes. For a client identified by a metadata document URL the block leads with “Identity published by” and that URL's host in the same bold monospace; for a self-registered client it says the name is self-chosen and unverified. When a published client redirects to the administrator's own computer, a line with a danger icon under the redirect host says Orbit cannot verify that the local app really is that client, because any local program can use a published identity. Its text stays in the normal color, since every genuine command-line sign-in shows it. Client logos are never shown. Access is a three-row radio list (Read, Operate, Admin) with each scope's help text; the requested scope is tagged Requested and preselected, except Admin: a client that asks for Admin starts on Read, and choosing Admin shows a red warning with a required confirmation checkbox. The selected row takes the workspace accent. A connection-name field defaults to the client name and becomes the audit name. Deny (outline) and Approve (primary) share one row. A request with an unknown client, an unregistered redirect URI, an error for a local port the client did not list, or a metadata document Orbit could not fetch or accept shows a danger-icon explanation on the same shell and never redirects. The page refuses framing.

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

## Review and verification

Use the seeded demo for screenshots and a disposable database for browser tests. Check Light and Dark
at 1440, 1024, 768, 390 and 320px where relevant, with keyboard focus, Escape and focus return, short
viewports, long names and content, 200% text, right-to-left text and reduced motion where the change
could affect them. Check contrast, accessible names and horizontal overflow with browser automation,
and the empty, loading, pending, error and success states.

A page must not grow input fields again: the browser tests check that agent pages hold no
form control before a panel is opened. Use the [testing policy](docs/testing/README.md) to choose
suites, and record results for one revision in its pull request, not here. Automated scans complement
looking at the page; physical devices, screen-reader speech and real providers need their own evidence.
