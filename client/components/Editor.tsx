'use client'

import { useEffect, useMemo, useState } from 'react'
import { useEditor, EditorContent } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import Collaboration from '@tiptap/extension-collaboration'
import CollaborationCursor from '@tiptap/extension-collaboration-cursor'
import * as Y from 'yjs'
import { WebsocketProvider } from 'y-websocket'
import { IndexeddbPersistence } from 'y-indexeddb'
import { supabase } from '@/lib/supabaseClient'

const WS_URL = process.env.NEXT_PUBLIC_WS_URL || 'ws://localhost:1234'

const COLORS = ['#ef4444', '#f59e0b', '#10b981', '#3b82f6', '#8b5cf6', '#ec4899']
function colorFor(seed: string) {
  let h = 0
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) | 0
  return COLORS[Math.abs(h) % COLORS.length]
}

type Peer = { name: string; color: string }

export default function Editor({
  docId,
  token,
  userName,
  userId,
}: {
  docId: string
  token: string
  userName: string
  userId: string
}) {
  const color = useMemo(() => colorFor(userId), [userId])

  // CRDT document + providers — created once per mount (client only).
  const ydoc = useMemo(() => new Y.Doc(), [docId])
  const provider = useMemo(
    () =>
      new WebsocketProvider(WS_URL, docId, ydoc, {
        params: { token }, // sent as ?token=… → server verifies the JWT
        connect: true,
      }),
    [docId, ydoc, token]
  )
  // Offline support: local edits are stored in IndexedDB and sync on reconnect.
  const persistence = useMemo(() => new IndexeddbPersistence(docId, ydoc), [docId, ydoc])

  const [status, setStatus] = useState<'connecting' | 'connected' | 'disconnected'>(
    'connecting'
  )
  const [online, setOnline] = useState(true)
  const [peers, setPeers] = useState<Peer[]>([])
  const [title, setTitle] = useState('Untitled')
  const [history, setHistory] = useState<{ created_at: string }[]>([])
  const [showHistory, setShowHistory] = useState(false)

  const editor = useEditor({
    extensions: [
      // Collaboration replaces StarterKit's history with a Yjs-backed
      // undo/redo stack, so we disable the built-in one.
      StarterKit.configure({ history: false }),
      Collaboration.configure({ document: ydoc }),
      CollaborationCursor.configure({
        provider,
        user: { name: userName, color },
      }),
    ],
    immediatelyRender: false,
  })

  // Connection status + presence wiring.
  useEffect(() => {
    const onStatus = ({ status }: { status: typeof status }) => setStatus(status)
    provider.on('status', onStatus)

    const onAwareness = () => {
      const states = Array.from(provider.awareness.getStates().values())
      const list: Peer[] = states
        .map((s: any) => s.user)
        .filter((u: any) => u && u.name)
      setPeers(list)
    }
    provider.awareness.on('change', onAwareness)
    onAwareness()

    return () => {
      provider.off('status', onStatus)
      provider.awareness.off('change', onAwareness)
    }
  }, [provider])

  // Browser online/offline indicator.
  useEffect(() => {
    const up = () => setOnline(true)
    const down = () => setOnline(false)
    setOnline(navigator.onLine)
    window.addEventListener('online', up)
    window.addEventListener('offline', down)
    return () => {
      window.removeEventListener('online', up)
      window.removeEventListener('offline', down)
    }
  }, [])

  // Load title + history list.
  useEffect(() => {
    supabase
      .from('documents')
      .select('title')
      .eq('id', docId)
      .single()
      .then(({ data }) => data?.title && setTitle(data.title))
  }, [docId])

  // Tear everything down on unmount.
  useEffect(() => {
    return () => {
      provider.destroy()
      persistence.destroy()
      ydoc.destroy()
    }
  }, [provider, persistence, ydoc])

  async function saveTitle() {
    await supabase.from('documents').update({ title }).eq('id', docId)
  }

  async function loadHistory() {
    const { data } = await supabase
      .from('document_snapshots')
      .select('created_at')
      .eq('document_id', docId)
      .order('created_at', { ascending: false })
      .limit(20)
    setHistory(data ?? [])
    setShowHistory(true)
  }

  // De-dupe presence by name for the little avatar row.
  const uniquePeers = Array.from(
    new Map(peers.map((p) => [p.name + p.color, p])).values()
  )

  const statusLabel = !online
    ? 'Offline — editing locally'
    : status === 'connected'
    ? 'Live'
    : status === 'connecting'
    ? 'Connecting…'
    : 'Reconnecting…'

  const statusColor = !online
    ? '#f59e0b'
    : status === 'connected'
    ? '#10b981'
    : '#9ca3af'

  return (
    <div className="max-w-3xl mx-auto px-4 py-6">
      {/* top bar */}
      <div className="flex items-center justify-between gap-3 mb-1">
        <input
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          onBlur={saveTitle}
          className="text-2xl font-bold bg-transparent outline-none flex-1"
        />
        <div className="flex items-center gap-2 text-sm">
          <span
            className="inline-flex items-center gap-1.5 px-2 py-1 rounded-full"
            style={{ background: '#fff', border: '1px solid rgba(0,0,0,0.06)' }}
          >
            <span
              className="w-2 h-2 rounded-full"
              style={{ background: statusColor }}
            />
            {statusLabel}
          </span>
        </div>
      </div>

      {/* presence + actions */}
      <div className="flex items-center justify-between mb-4">
        <div className="flex items-center gap-2">
          <div className="flex -space-x-2">
            {uniquePeers.map((p, i) => (
              <div
                key={i}
                title={p.name}
                className="w-7 h-7 rounded-full border-2 border-white flex items-center justify-center text-[11px] font-bold text-white"
                style={{ background: p.color }}
              >
                {p.name.charAt(0).toUpperCase()}
              </div>
            ))}
          </div>
          <span className="text-xs text-black/50">
            {uniquePeers.length <= 1
              ? 'Only you'
              : `${uniquePeers.map((p) => p.name).join(', ')} editing`}
          </span>
        </div>

        <div className="flex items-center gap-3 text-xs">
          <button
            onClick={() => {
              navigator.clipboard?.writeText(docId)
            }}
            className="text-black/50 hover:text-black"
          >
            Copy doc ID
          </button>
          <button onClick={loadHistory} className="text-black/50 hover:text-black">
            History
          </button>
        </div>
      </div>

      {/* editor surface */}
      <div className="bg-white rounded-2xl border border-black/5 shadow-sm px-8 py-6">
        <EditorContent editor={editor} />
      </div>

      <p className="text-xs text-black/30 mt-3">
        Tip: open this same URL in another browser/incognito window and sign in as a
        second user to see live collaboration. Ctrl/Cmd+Z = undo.
      </p>

      {/* history drawer */}
      {showHistory && (
        <div
          className="fixed inset-0 bg-black/30 flex justify-end"
          onClick={() => setShowHistory(false)}
        >
          <div
            className="w-80 h-full bg-white p-5 overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between mb-4">
              <h2 className="font-bold">Document history</h2>
              <button onClick={() => setShowHistory(false)} className="text-black/40">
                ✕
              </button>
            </div>
            {history.length === 0 && (
              <p className="text-sm text-black/40">
                No snapshots yet. They are written periodically as you edit.
              </p>
            )}
            <ul className="space-y-2">
              {history.map((h, i) => (
                <li
                  key={i}
                  className="text-sm border border-black/5 rounded-lg px-3 py-2"
                >
                  {new Date(h.created_at).toLocaleString()}
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}
    </div>
  )
}
