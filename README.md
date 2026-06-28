# Collaborative Document Editor

A real-time collaborative document editor (think Google Docs): multiple users edit
the same document simultaneously, changes appear instantly, presence shows who's
editing, everything persists, and it keeps working offline.

Built for the BuildableLabs Full-Stack Engineer assignment.

---

## How it works (the important part)

The hard requirement is **conflict resolution for simultaneous edits** plus
**offline support**. Both are solved by using a **CRDT** (Conflict-free Replicated
Data Type) for the document state, via **Yjs**:

- Every client holds a `Y.Doc`. Edits produce small binary updates.
- CRDT updates are **commutative** — they can be applied in any order and every
  client converges to the exact same document. No locks, no "last write wins"
  data loss, no manual merge logic.
- Offline edits are stored locally (IndexedDB) and merge cleanly on reconnect.

A **custom WebSocket server** (in `server/`, written with `ws` — **not** Supabase
Realtime) keeps one in-memory `Y.Doc` per document, relays updates between
connected clients, and tracks **presence/awareness** (who is here, cursor
positions). It persists document state to **Supabase** and writes periodic
snapshots for history.

```
 Browser A ─┐                          ┌─ Supabase Postgres (auth, doc state, snapshots)
            │   ws (Yjs sync +         │
   TipTap ──┤   awareness, binary) ──► WebSocket server ──► persist (debounced)
   + Yjs    │                          │
 Browser B ─┘                          └─ verifies JWT + membership on connect
   (+ IndexedDB for offline)
```

### Tech stack
| Layer | Choice |
|---|---|
| Frontend | Next.js 14 (App Router) + TipTap editor |
| CRDT | Yjs (`y-websocket` client provider, `y-indexeddb` offline) |
| Realtime | **Custom Node WebSocket server** (`ws` + `y-protocols`) |
| Auth + DB + storage | Supabase (email/password, Postgres, RLS) |
| LLM | Groq (optional — see "Stretch") |

---

## Setup (about 10 minutes)

### 1. Supabase
1. Create a project at https://supabase.com.
2. Open **SQL Editor**, paste the contents of `supabase/schema.sql`, run it.
3. **Project Settings → API**, copy:
   - Project URL
   - `anon` public key (browser)
   - `service_role` key (server — keep secret)
4. **Authentication → Providers → Email**: for fast local testing, turn **off**
   "Confirm email" so sign-ups log in immediately.

### 2. WebSocket server
```bash
cd server
cp .env.example .env        # fill SUPABASE_URL + SUPABASE_SERVICE_KEY
npm install
npm run dev                 # listens on :1234
```

### 3. Client
```bash
cd client
cp .env.local.example .env.local   # fill the NEXT_PUBLIC_* values + WS url
npm install
npm run dev                        # http://localhost:3000
```

### 4. Try it
1. Open http://localhost:3000 → sign up.
2. Create a document → start typing → refresh: text is still there.
3. Open the **same document URL** in a second browser / incognito window, sign up
   as a different user, and join. Edit from both — changes sync live, each
   person's cursor and name appear.
4. Kill the WebSocket server (or go offline) and keep typing — when it comes back,
   your edits sync automatically.

> Sharing a doc with another account: copy the doc ID (button in the editor) and
> use **Join by document ID** on their dashboard.

---

## What's implemented vs the rubric

**Core**
- [x] Login (email/password via Supabase)
- [x] Create / join documents
- [x] Single user edits, changes persist
- [x] Refresh browser → changes still there

**Real-Time Sync**
- [x] Multiple users edit simultaneously
- [x] Changes broadcast in real time over the custom WS server
- [x] Conflict resolution — CRDT (Yjs), convergent and lossless (the approach)
- [x] Presence — "Alice is editing" + avatar row

**Polish**
- [x] Cursor positions tracked (CollaborationCursor + Yjs awareness)
- [x] Offline support (IndexedDB; local edits sync on reconnect)
- [x] Undo/redo (Yjs UndoManager via the Collaboration extension; Ctrl/Cmd+Z)
- [x] Document history (periodic snapshots in `document_snapshots`, viewable)

## Design notes / trade-offs
- **Why a CRDT over Operational Transformation?** OT needs a central server to
  transform and order every operation and is notoriously hard to get right. A
  CRDT pushes convergence into the data type itself, which also gives offline
  support almost for free — a big win under a 48h budget.
- **Persistence model.** The server is the source of truth for *liveness* but
  Postgres is the source of truth for *durability*: doc state is saved as a
  base64-encoded Yjs update (debounced ~2s), and a snapshot every few saves.
- **Security.** The WS upgrade verifies the Supabase JWT and checks document
  membership before admitting a socket; RLS protects all table access from the
  client.

## Stretch (not required) — Groq smart features
Add a `/api/summarize` route in the Next app that reads the document text and
calls Groq's chat completions API with your `GROQ_API_KEY`, then surface a
"Summarize" button. Left as a documented extension to keep the core rock-solid.

## Project layout
```
collab-editor/
├── server/          # custom WebSocket backend (Yjs relay + persistence + auth)
│   └── index.js
├── client/          # Next.js app
│   ├── app/         # login, dashboard, /doc/[id]
│   ├── components/  # Editor.tsx (TipTap + Yjs + presence)
│   └── lib/         # supabase client, auth hook
└── supabase/
    └── schema.sql   # tables + RLS
```
