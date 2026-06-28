/**
 * Custom collaborative-editing WebSocket server.
 *
 * This is intentionally NOT Supabase Realtime. It is a hand-written WebSocket
 * backend (using `ws`) that speaks the Yjs sync + awareness protocol, keeps one
 * in-memory Y.Doc per document ("room"), relays updates between connected
 * clients, and persists the document state to Supabase.
 *
 * Why Yjs (a CRDT)?
 *   Conflict resolution for simultaneous edits is the genuinely hard part of a
 *   collaborative editor. A CRDT makes concurrent edits *commutative* — every
 *   client converges to the same document regardless of the order updates
 *   arrive in, and offline edits merge cleanly on reconnect. We let the CRDT do
 *   the merging and this server just (a) relays binary updates and (b) persists.
 */

require('dotenv').config()
const http = require('http')
const { WebSocketServer } = require('ws')
const Y = require('yjs')
const syncProtocol = require('y-protocols/sync')
const awarenessProtocol = require('y-protocols/awareness')
const encoding = require('lib0/encoding')
const decoding = require('lib0/decoding')
const { createClient } = require('@supabase/supabase-js')

const PORT = process.env.PORT || 1234
const SUPABASE_URL = process.env.SUPABASE_URL
const SUPABASE_SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY // server-side, bypasses RLS

// The server uses the service role key so it can read/write any document it is
// asked to host. Access control (who may open which doc) is enforced below by
// verifying the user's JWT and checking document membership.
const supabase =
  SUPABASE_URL && SUPABASE_SERVICE_KEY
    ? createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY, {
        auth: { persistSession: false },
      })
    : null

if (!supabase) {
  console.warn(
    '[warn] SUPABASE_URL / SUPABASE_SERVICE_KEY not set — running WITHOUT persistence or auth. Set them in server/.env for the real thing.'
  )
}

// ---- protocol message types (matches the y-websocket client provider) ----
const messageSync = 0
const messageAwareness = 1

// ---- room registry: docId -> Room ----
const rooms = new Map()

class Room {
  constructor(docId) {
    this.docId = docId
    this.doc = new Y.Doc()
    this.awareness = new awarenessProtocol.Awareness(this.doc)
    this.awareness.setLocalState(null)
    this.conns = new Map() // ws -> Set<clientID> (awareness ids it controls)
    this.loaded = false
    this.saveTimer = null
    this.savesSinceSnapshot = 0

    // Broadcast every document update to all connected clients.
    this.doc.on('update', (update, origin) => {
      const encoder = encoding.createEncoder()
      encoding.writeVarUint(encoder, messageSync)
      syncProtocol.writeUpdate(encoder, update)
      this.broadcast(encoding.toUint8Array(encoder), origin)
      this.scheduleSave()
    })

    // Broadcast presence (cursors / "who is editing") changes.
    this.awareness.on('update', ({ added, updated, removed }, origin) => {
      const changed = added.concat(updated, removed)
      const encoder = encoding.createEncoder()
      encoding.writeVarUint(encoder, messageAwareness)
      encoding.writeVarUint8Array(
        encoder,
        awarenessProtocol.encodeAwarenessUpdate(this.awareness, changed)
      )
      this.broadcast(encoding.toUint8Array(encoder), null)
    })
  }

  broadcast(message, exclude) {
    this.conns.forEach((_ids, conn) => {
      if (conn !== exclude && conn.readyState === conn.OPEN) {
        try {
          conn.send(message)
        } catch (e) {
          this.closeConn(conn)
        }
      }
    })
  }

  scheduleSave() {
    if (!supabase) return
    if (this.saveTimer) return
    // Debounce: persist at most once every 2s of activity.
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null
      this.persist().catch((e) => console.error('[persist]', e.message))
    }, 2000)
  }

  async load() {
    if (this.loaded || !supabase) {
      this.loaded = true
      return
    }
    const { data, error } = await supabase
      .from('documents')
      .select('ystate')
      .eq('id', this.docId)
      .single()
    if (error) console.warn('[load]', this.docId, error.message)
    if (data && data.ystate) {
      const update = Buffer.from(data.ystate, 'base64')
      Y.applyUpdate(this.doc, new Uint8Array(update), 'persistence')
    }
    this.loaded = true
  }

  async persist() {
    if (!supabase) return
    const state = Y.encodeStateAsUpdate(this.doc)
    const b64 = Buffer.from(state).toString('base64')
    await supabase
      .from('documents')
      .update({ ystate: b64, updated_at: new Date().toISOString() })
      .eq('id', this.docId)

    // Keep a periodic snapshot for the "document history" feature.
    this.savesSinceSnapshot++
    if (this.savesSinceSnapshot >= 5) {
      this.savesSinceSnapshot = 0
      await supabase
        .from('document_snapshots')
        .insert({ document_id: this.docId, ystate: b64 })
    }
  }

  closeConn(conn) {
    if (this.conns.has(conn)) {
      const controlledIds = this.conns.get(conn)
      this.conns.delete(conn)
      awarenessProtocol.removeAwarenessStates(
        this.awareness,
        Array.from(controlledIds),
        null
      )
    }
    try {
      conn.close()
    } catch (_) {}
    // Last one out persists and frees the room.
    if (this.conns.size === 0) {
      this.persist()
        .catch((e) => console.error('[persist-on-empty]', e.message))
        .finally(() => {
          this.doc.destroy()
          rooms.delete(this.docId)
        })
    }
  }
}

function getRoom(docId) {
  let room = rooms.get(docId)
  if (!room) {
    room = new Room(docId)
    rooms.set(docId, room)
  }
  return room
}

// ---- per-connection message handling ----
function onMessage(conn, room, data) {
  const message = new Uint8Array(data)
  const decoder = decoding.createDecoder(message)
  const messageType = decoding.readVarUint(decoder)

  switch (messageType) {
    case messageSync: {
      const encoder = encoding.createEncoder()
      encoding.writeVarUint(encoder, messageSync)
      // readSyncMessage handles sync step 1/2 and applies incoming updates,
      // writing a reply into `encoder` when the peer needs one.
      syncProtocol.readSyncMessage(decoder, encoder, room.doc, conn)
      if (encoding.length(encoder) > 1) {
        conn.send(encoding.toUint8Array(encoder))
      }
      break
    }
    case messageAwareness: {
      awarenessProtocol.applyAwarenessUpdate(
        room.awareness,
        decoding.readVarUint8Array(decoder),
        conn
      )
      break
    }
  }
}

async function setupConnection(conn, docId, userName) {
  const room = getRoom(docId)
  await room.load()

  room.conns.set(conn, new Set())
  conn.binaryType = 'arraybuffer'

  conn.on('message', (data) => {
    try {
      onMessage(conn, room, data)
    } catch (e) {
      console.error('[message]', e.message)
    }
  })

  // Track which awareness ids this connection controls so we can clean them up.
  const awarenessChange = ({ added, updated, removed }, origin) => {
    if (origin === conn) {
      const ids = room.conns.get(conn)
      if (ids) {
        added.forEach((id) => ids.add(id))
        removed.forEach((id) => ids.delete(id))
      }
    }
  }
  room.awareness.on('update', awarenessChange)

  // Keepalive: drop dead sockets so presence stays accurate.
  let alive = true
  conn.on('pong', () => (alive = true))
  const ping = setInterval(() => {
    if (!alive) {
      clearInterval(ping)
      room.closeConn(conn)
      return
    }
    alive = false
    try {
      conn.ping()
    } catch (_) {
      room.closeConn(conn)
    }
  }, 25000)

  conn.on('close', () => {
    clearInterval(ping)
    room.awareness.off('update', awarenessChange)
    room.closeConn(conn)
  })

  // 1) Send sync step 1 so the client can reconcile against our state.
  {
    const encoder = encoding.createEncoder()
    encoding.writeVarUint(encoder, messageSync)
    syncProtocol.writeSyncStep1(encoder, room.doc)
    conn.send(encoding.toUint8Array(encoder))
  }
  // 2) Send current presence so the new client sees who's already here.
  const states = room.awareness.getStates()
  if (states.size > 0) {
    const encoder = encoding.createEncoder()
    encoding.writeVarUint(encoder, messageAwareness)
    encoding.writeVarUint8Array(
      encoder,
      awarenessProtocol.encodeAwarenessUpdate(
        room.awareness,
        Array.from(states.keys())
      )
    )
    conn.send(encoding.toUint8Array(encoder))
  }

  console.log(`[conn] ${userName || 'anon'} joined ${docId} (${room.conns.size} online)`)
}

// ---- access control: verify JWT + document membership ----
async function authorize(token, docId) {
  if (!supabase) return { ok: true, userName: 'dev' } // no auth in dev mode
  if (!token) return { ok: false, reason: 'missing token' }

  const { data: userData, error } = await supabase.auth.getUser(token)
  if (error || !userData?.user) return { ok: false, reason: 'invalid token' }
  const user = userData.user

  const { data: member } = await supabase
    .from('document_members')
    .select('document_id')
    .eq('document_id', docId)
    .eq('user_id', user.id)
    .maybeSingle()

  if (!member) return { ok: false, reason: 'not a member of this document' }
  const userName =
    user.user_metadata?.name || user.email?.split('@')[0] || 'user'
  return { ok: true, userName }
}

// ---- HTTP + WS bootstrap ----
const server = http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/plain' })
  res.end('collab-editor websocket server: ok\n')
})

const wss = new WebSocketServer({ noServer: true })

server.on('upgrade', async (req, socket, head) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host}`)
    // We expect URLs like  ws://host/<docId>?token=<jwt>
    const docId = decodeURIComponent(url.pathname.slice(1))
    const token = url.searchParams.get('token')
    if (!docId) {
      socket.destroy()
      return
    }

    const auth = await authorize(token, docId)
    if (!auth.ok) {
      console.warn(`[deny] ${docId}: ${auth.reason}`)
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n')
      socket.destroy()
      return
    }

    wss.handleUpgrade(req, socket, head, (conn) => {
      setupConnection(conn, docId, auth.userName)
    })
  } catch (e) {
    console.error('[upgrade]', e.message)
    socket.destroy()
  }
})

server.listen(PORT, () => {
  console.log(`WebSocket server listening on :${PORT}`)
})
