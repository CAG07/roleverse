# <img src="assets/dice-d20-svgrepo-com.svg" width="28" height="28"> RoleVerse - AI-Powered RPG Companion

A tabletop RPG companion that brings **AI-powered DM assistance** to your solo campaigns. Use it on its own, or as a companion app alongside **Fantasy Grounds** and your own table.

## 🖥️ Web App

The three-column session layout with sidebar navigation, AI chat with scene display, and character sheet panel.

![RoleVerse Web App Session View](assets/demo/web-app-session.png)

### A Companion to Fantasy Grounds
RoleVerse isn't a virtual tabletop, and it doesn't replace one. If you play in Fantasy Grounds Unity, keep it open next to RoleVerse: export a character to a file Fantasy Grounds can import, or bring a Fantasy Grounds character back into RoleVerse. Nothing syncs live, so you export or import whenever you choose.

<a href="https://www.fantasygrounds.com">
  <img src="https://github.com/user-attachments/assets/3a4b905f-182d-4f56-ae52-af336e83528c" alt="Fantasy Grounds Unity" />
</a>

> [Fantasy Grounds Unity](https://www.fantasygrounds.com) is a virtual tabletop by SmiteWorks. RoleVerse is not affiliated with SmiteWorks.


## ✨ Features

### AI Dungeon Master (3 Specialized Agents)

- **Game Master**: Narrates scenes, roleplays NPCs with consistent personalities, runs combat, and builds encounters
- **Rules Arbiter**: Answers rules questions from the system's reference material and your uploaded rulebooks, with your uploads taking priority
- **Lore Keeper**: Recalls what happened in earlier sessions, and the NPCs and places you've met

### Campaign Management

- **Upload modules and rulebooks** (PDF, text, Markdown), indexed so the agents can draw on them
- **Map reading** for uploaded modules, so the Game Master knows the rooms and exits
- **Character sheets** for each supported system, with a live Spell Book, AI-generated premade characters, and AI fill-in for unfinished sheets
- **Session history**, with full transcripts and an AI summary of each session
- **NPC Roster**: persistent per-campaign NPCs with disposition and known facts; the Game Master suggests new ones during play for you to add or dismiss
- **Scene Library**: attach your own images to a scene
- **My Oracle** for solo-play questions, and a zero-AI **Journal mode** for playing without any AI assistance

### Character Export and Import

- **Fantasy Grounds**: export characters as Fantasy Grounds files (Dungeon Crawl Classics exports a text sheet to enter by hand); import Fantasy Grounds characters for AD&D 1E/2E, D&D 5E (2014 and 2024) and Pathfinder 2E
- **Plain text and print**: export or import any character as text, or print it and save it as a PDF
- **Kanka**: export characters, NPCs and session journals as CSV files for Kanka

### Play Your Way

- **Roll your own dice.** The Game Master asks for the rolls and you report the results, so physical dice, a dice app or your virtual tabletop all work.
- **Bring your own oracle.** Use the built-in Quick Oracle and My Oracle, or any oracle, tables or solo rules you already like.
- **Pen and paper welcome.** Keep notes and sheets however you prefer. Journal mode turns the AI off completely, so RoleVerse becomes a campaign journal for your own play.

### Supported Game Systems

- AD&D 1st Edition
- AD&D 2nd Edition
- D&D 3.5
- D&D 4E
- D&D 5E (2014 & 2024)
- Pathfinder 2E
- Dungeon Crawl Classics
- The One Ring 2E
- Cyberpunk 2020
- Fallout 2d20

### Access Control

Every AI call is billed to the deployment's own API keys, so each deployment lets in only the accounts listed in its `ALLOWED_EMAILS` setting and gives each player daily limits on AI use. See [PRIVATE_ACCESS.md](docs/PRIVATE_ACCESS.md).

## 🏗️ Technology Stack

| Layer          | Technology                                   |
| -------------- | -------------------------------------------- |
| **Frontend**   | Next.js 16 + React 19                        |
| **Backend**    | Next.js API Routes (serverless)              |
| **Database**   | Supabase (PostgreSQL + pgvector)             |
| **Auth**       | Google sign-in                               |
| **AI Agents**  | Anthropic Claude                             |
| **Embeddings** | Voyage AI voyage-3-lite                      |
| **Hosting**    | Vercel                                       |

## 🚀 Run Your Own RoleVerse

RoleVerse is meant to be run as your own copy, with your own accounts and API keys.

1. **Fork or clone** this repository.
2. **Create a Supabase project** and apply the migrations in `supabase/migrations`.
3. **Get API keys** from Anthropic (Claude) and Voyage AI (embeddings).
4. **Deploy to Vercel** with these environment variables:
   - `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`
   - `ANTHROPIC_API_KEY`, `ANTHROPIC_MODEL`, `ANTHROPIC_HAIKU_MODEL`, `ANTHROPIC_VISION_MODEL`
   - `VOYAGE_API_KEY`
   - `ALLOWED_EMAILS`: a comma-separated list of accounts allowed in. In production, nobody can sign in until it's set.
   - `SUPABASE_AUTH_HOOK_SECRET`: the secret for Supabase's Before User Created hook, which stops accounts being created for anyone not on that list. Setup is in [PRIVATE_ACCESS.md](docs/PRIVATE_ACCESS.md).
5. **Load the built-in rules references** for the systems you play, for example `npx tsx scripts/run-ingestion.ts 5E_2014`. The script needs `NEXT_PUBLIC_SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` and `VOYAGE_API_KEY`; `GITHUB_TOKEN` is optional and helps with the D&D 3.5 and Pathfinder 2E sources. The system IDs are listed in `scripts/run-ingestion.ts`.

Players then sign in with Google and accept the Terms of Use. See [SETUP.md](docs/SETUP.md) for how to play, and [PRIVATE_ACCESS.md](docs/PRIVATE_ACCESS.md) for adding and removing players.

## 📖 Documentation

- **[SETUP.md](docs/SETUP.md)** - Complete user instructions and troubleshooting
- **[PRIVATE_ACCESS.md](docs/PRIVATE_ACCESS.md)** - How access works, and adding or removing a player
- **[ARCHITECTURE.md](./docs/ARCHITECTURE.md)** - System architecture (Mermaid diagram + prose)
- **[WORKSHOP.pdf](./docs/WORKSHOP.pdf)** - Guidelines for RPG resources and contributions

## 📝 License

GNU AFFERO GENERAL PUBLIC LICENSE Version 3

## 🙏 Acknowledgments

- **Anthropic** - Claude AI powers the DM agents and routing
- **Voyage AI** - Embeddings for RAG
- **Supabase** - Database, auth, and storage
- **Vercel** - Hosting and deployment
- **SmiteWorks** - Fantasy Grounds VTT, the target of the character export

## <img src="assets/dice-d20-svgrepo-com.svg" width="22" height="22"> Happy Adventuring!

Build something amazing. Share it with friends. Roll for initiative! ⚔️
