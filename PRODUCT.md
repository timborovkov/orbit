# Orbit product context

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users and purpose

A private administrator creates independent AI agents, gives each a mission, decides
what it may do and follows its work. The authoritative product
and infrastructure specification is [architecture.md](architecture.md).

## Capabilities and constraints

Administrators manage versioned agent configurations, reusable templates, Skills,
MCP connections, shared Knowledge, People and agent-private Memory. They can try an
agent out without sending anything and compare saved evaluations.

Each agent pursues its mission in one ongoing session: it reads what arrives, plans,
acts through its tools and decides when to continue. It works through email, X and a
browser of its own. The administrator decides per kind of work whether it is off, asks
first or goes out by itself, and in Practice nothing is sent. Reminders are
optional. The console shows recorded provider outcomes. X limits what an account may
reply to; see [X accounts](docs/x-agent-accounts.md#public-replies).

Firecrawl provides independently granted web search, page reads and bounded crawls.
Operators inspect progress and citations in Activity and can explicitly import
saved pages into a shared Knowledge library. Provider activity, availability and
successful actions displayed in the console come from recorded results.

Agents with a People introduction grant can propose matches from their own
observed profiles. Administrators record each participant’s decision on the
displayed disclosure. Two agreements prepare a draft for review. See
[consent-based introductions](docs/introductions.md).

## Confirmed commitments

Use the Orbit logo, IBM Plex typography, light/dark/automatic appearance and responsive
web controls. The user rejected the original workspace's visual treatment and long
form on 16 November 2026 and requested a redesign using Impeccable. The user selected
“Both: rethink the layout and visual treatment.” Design decisions and verification
remain in the repository's single [design.md](design.md) reference.
