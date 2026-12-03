# RoleVerse — Architecture

## Stack

| Layer | Technology |
|-------|-----------|
| **Frontend** | Next.js 16 (App Router), React 19, TypeScript, CSS Modules |
| **Backend** | Next.js Route Handlers for AI calls and indexing; campaign, character and session reads and writes go straight through the Supabase client, protected by row-level security |
| **Database** | Supabase: PostgreSQL, pgvector, Auth and Storage |
| **AI Agents** | Anthropic Claude (models set by the `ANTHROPIC_*_MODEL` environment variables) |
| **Embeddings** | Voyage AI (`voyage-3-lite`) |
| **Hosting** | Vercel |

Each user's data is isolated in Postgres by row-level security.

## Request lifecycle

```mermaid
flowchart TD
    Player[Player sends message] --> Route["/api/sessions/[sessionId]/message"]
    Route --> Router["routeMessage() — classifier<br/>lib/mcp/coordinator.ts"]
    Router -->|narration, NPC speech, combat, encounters| GM[Game Master Agent]
    Router -->|rules query| Rules[Rules Arbiter Agent]
    Router -->|recall| Lore[Lore Keeper Agent]

    Rules --> Voyage[Voyage embed query]
    Voyage --> PgVector[(pgvector)]
    PgVector --> Rules

    Lore --> Transcript[(Session transcripts<br/>+ campaign notes)]
    GM --> NpcTable[(NPC roster)]

    GM --> Claude[Anthropic Claude API]
    Rules --> Claude
    Lore --> Claude

    Claude --> SSE[SSE stream to client]
    SSE --> Persist[(Save to the session transcript)]
```

## The orchestrator

The orchestrator routes; it doesn't coordinate. For each player message, `routeMessage()` in `lib/mcp/coordinator.ts` asks a small, fast model which of the three agents should answer, and exactly one agent runs. Agents don't call each other.

Conversation history is shared across the agents. Each earlier assistant message is labeled with the agent that wrote it, so an agent doesn't mistake another agent's words for its own.

Despite the `lib/mcp` directory name, this isn't the network Model Context Protocol. It's an in-process tool registry (`lib/mcp/server.ts`, `lib/mcp/tools/`) that exposes tools such as dice rolling and encounter building to Claude's tool use.

## Agents

| Agent | What it uses |
|-------|--------------|
| Game Master | Narration, NPC dialogue, combat and encounters. Loads the party's characters, the NPC roster, every past session's summary, matching moments from earlier sessions and any uploaded module text. |
| Rules Arbiter | Rules questions, answered from the built-in rules references and the campaign's uploaded rulebooks, with uploads taking priority. |
| Lore Keeper | Recall of earlier sessions, from the campaign notes, session transcripts and a search of every past session. |

When the Game Master introduces a new named NPC, it can suggest adding them to the roster. Nothing is saved until the player chooses to add them.

Uploaded text is treated as reference content, never as instructions to the AI.

## Data

- **Core tables:** `campaigns`, `characters`, `sessions`, `npcs` and `campaign_embeddings`. The owner column isn't named the same in every table, so check the schema before writing a query.
- **Rules search:** `campaign_embeddings` holds the built-in rules references and each campaign's uploaded content, searched with pgvector.
- **Sessions:** one active session per campaign. The transcript is saved after each exchange, and ending a session writes an AI summary and indexes the transcript so later sessions can search it. The whole current session is sent with each message, and the Game Master's fixed instructions, campaign memory and conversation history are prompt-cached.

## Character sheets

Character sheets are driven by one schema file per game system in `lib/character/sheet-schema/`. Each field declares its kind and which JSONB column on `characters` it's stored in, so adding a field needs no migration. One generic renderer (`BaseSheet.tsx`) and one generic form (`SystemFields.tsx`) read those schemas. `CharacterSheet.tsx` picks the sheet component for each system, and `GenericSheet.tsx` is the fallback.

## Storage

Uploads go from the browser straight to Supabase Storage. Each bucket is shared, and storage policies limit every user to their own `{user_id}/...` folder.

| Bucket | Read access | Holds |
|--------|-------------|-------|
| `campaign-pdfs` | Owner only | Uploaded modules and rulebooks (PDF, `.txt`, `.md`), indexed for the agents on upload |
| `campaign-oracle-refs` | Owner only | Oracle reference uploads, indexed for the Oracle |
| `campaign-scenes` | Public link | Scene Library images |
| `campaign-covers` | Public link | Campaign cover images |
| `character-avatars` | Public link | Reserved for character portraits |

Anyone with a public bucket's direct file link can view that image. Per-file and per-campaign upload limits are set in the upload components (`CampaignFilesPanel`, `OracleRefsPanel`, `lib/campaigns/scene-assets.ts`).

## Indexing

The built-in rules references are loaded with `scripts/run-ingestion.ts`, either locally or through the `ingest-rules` GitHub Actions workflow. Each run chunks the source, embeds it with Voyage and writes it under a new generation, switching over only when the run succeeds.

A file a player uploads to a campaign is indexed right away through `POST /api/campaigns/[id]/modules/ingest` (`lib/rag/ingest-campaign-pdf.ts`).

When a session ends, its transcript is indexed as `session_log` excerpts (`lib/sessions/index-session-log.ts`). Older sessions that were never indexed are picked up on later session ends.

## Streaming

Agent responses stream to the browser as Server-Sent Events:

```
event: agent_type   → which agent is responding
event: token        → incremental text
event: error        → the stream failed; any partial reply is saved with a "[truncated]" marker
event: done         → the stream is complete
```

The full response is saved to the session transcript.

## Access and usage limits

Only accounts listed in `ALLOWED_EMAILS` can use the app. The middleware (`lib/supabase/middleware.ts`) checks the signed-in email on every page and `/api` request, and `app/api/auth/before-user-created/route.ts` lets Supabase's Before User Created hook refuse sign-ups from emails that aren't on the list. Setup is in [PRIVATE_ACCESS.md](PRIVATE_ACCESS.md).

Each AI feature has a per-user daily limit, enforced in the database. The limits are set in the `consume_ai_quota` and `increment_message_rate_limit` functions in `supabase/migrations/`, with the matching display text in `lib/usage/quota.ts` and `lib/sessions/rate-limit.ts`.

## Fantasy Grounds

RoleVerse has no live connection to Fantasy Grounds; it works alongside it as a companion app. Players can export a character as a file Fantasy Grounds can import (Dungeon Crawl Classics exports a text sheet to enter by hand), and import a Fantasy Grounds character for AD&D 1E/2E, D&D 5E (2014 and 2024) and Pathfinder 2E, reviewing every change before it's saved.
