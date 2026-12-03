# RoleVerse — Setup Guide

Everything you need to get started with RoleVerse and begin your AI-powered tabletop RPG sessions.

---

## Table of Contents

- [What You Need](#what-you-need)
- [1. Sign In to RoleVerse](#1-sign-in-to-roleverse)
- [Using RoleVerse](#using-roleverse)
- [Supported Game Systems](#supported-game-systems)
- [Troubleshooting](#troubleshooting)

---

## What You Need

RoleVerse is a web app — there's nothing to install. Combat and DM actions are handled in-app; Fantasy Grounds is not required.

| What | Why | Required? |
|------|-----|-----------|
| **A Google account** | To sign in to RoleVerse | Yes |
| **A modern web browser** | Chrome, Firefox, Edge, or Safari | Yes |

---

## 1. Sign In to RoleVerse

1. Open the RoleVerse web app in your browser.
2. Click **Sign in with Google**.
3. Choose your Google account and authorize access.
4. You'll be taken to your **Dashboard** — that's it, you're in!

> **Tip:** RoleVerse uses your Google account for sign-in. No separate password to remember.

---

## Using RoleVerse

### Creating a Campaign

1. From your **Dashboard**, click **New Campaign**.
2. Enter a **campaign name** (e.g., "The Lost Mines of Phandelver").
3. Optionally add a **description**.
4. Select a **game system** from the dropdown (see [Supported Game Systems](#supported-game-systems) below).
5. Click **Create Campaign**.

### Campaign Overview

After creating a campaign, you'll see its overview page with:

- Campaign name, description, and game system details.
- Quick-action cards for starting sessions and viewing characters.
- **NPC Roster** — a persistent list of named NPCs in your campaign, with disposition and known facts.

### Starting a Session

From a campaign's overview page, click **Start Session** to enter the session view:

- **Left sidebar** — Session notes and party status.
- **Center** — Chat window for AI game narrative and scene display.
- **Right** — Character sheet panel (changes based on your game system).

Type a message or player action in the chat window and the AI will respond as your Dungeon Master. Three specialized AI agents handle different request types automatically:

| Agent | Handles |
|-------|---------|
| **Game Master** | Player actions, scene descriptions, exploration, speaking to and voicing named NPCs, designing and running combat encounters |
| **Rules Arbiter** | Rules questions and mechanical lookups |
| **Lore Keeper** | Recall of campaign facts, past sessions, NPC history |

You don't need to choose which agent to use — the router selects the right one based on your message.

---

## Supported Game Systems

When you create a campaign, choose from the systems below. Each one has a built-in rules reference the Rules Arbiter can search. For full rules, upload your own rulebooks to the campaign; the Rules Arbiter checks your uploads first.

| System | Built-in rules reference |
|--------|--------------------------|
| **D&D 5E (2014)** | 5E SRD via Open5e: spells, monsters, classes, races and rules |
| **D&D 5E (2024)** | SRD 5.2 via Open5e: spells, monsters, core rules and conditions |
| **D&D 3.5** | 3.5 SRD: spells, class spell lists, and the combat and conditions rules |
| **Pathfinder 2E** | Open-licensed remastered spells and conditions |
| **AD&D 1st and 2nd Edition** | A hand-written rules summary based on OSRIC, covering where the editions differ |
| **D&D 4th Edition** | A hand-written rules summary |
| **Dungeon Crawl Classics** | A hand-written rules summary |
| **The One Ring 2nd Edition** | A hand-written rules summary |
| **Cyberpunk 2020** | A hand-written rules summary |
| **Fallout 2d20** | A hand-written rules summary |

---

## Troubleshooting

### "Sign in with Google" doesn't work

- Make sure you're using a supported browser (Chrome, Firefox, Edge, or Safari).
- Check that pop-ups are not blocked — the Google sign-in window may be prevented from opening.
- Try clearing your browser cache or using a private/incognito window.

### I signed in but got sent back to the landing page

- Try signing in again. Your session may have expired.
- If the issue persists, clear your browser cookies for the RoleVerse site and try again.

### I see an "Access Restricted" page after signing in

- RoleVerse is a private application, and only invited Google accounts can use it. Contact the RoleVerse administrator to have your Google email added, then sign out and sign in again.

### The page won't load or looks broken

- Make sure your browser is up to date.
- Try a hard refresh: **Ctrl+Shift+R** (Windows/Linux) or **Cmd+Shift+R** (macOS).
- If the problem continues, [open an issue on GitHub](https://github.com/CAG07/roleverse/issues).
