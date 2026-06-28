'use client'

import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { supabase } from '@/lib/supabaseClient'
import { useAuth } from '@/lib/useAuth'

type Doc = { id: string; title: string; updated_at: string }

export default function Dashboard() {
  const router = useRouter()
  const { user, loading } = useAuth()
  const [docs, setDocs] = useState<Doc[]>([])
  const [title, setTitle] = useState('')
  const [joinId, setJoinId] = useState('')
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!loading && !user) router.replace('/login')
  }, [loading, user, router])

  useEffect(() => {
    if (user) loadDocs()
  }, [user])

  async function loadDocs() {
    const { data, error } = await supabase
      .from('documents')
      .select('id, title, updated_at')
      .order('updated_at', { ascending: false })
    if (error) setError(error.message)
    else setDocs(data ?? [])
  }

  async function createDoc() {
    if (!user) return
    const { data, error } = await supabase
      .from('documents')
      .insert({ title: title || 'Untitled', owner_id: user.id })
      .select('id')
      .single()
    if (error) return setError(error.message)
    router.push(`/doc/${data.id}`)
  }

  async function joinDoc() {
    if (!user || !joinId.trim()) return
    // "Join" = add yourself as a member, then open it.
    const { error } = await supabase
      .from('document_members')
      .insert({ document_id: joinId.trim(), user_id: user.id })
    // Ignore duplicate-membership errors; still try to open.
    if (error && !error.message.includes('duplicate')) {
      return setError(error.message)
    }
    router.push(`/doc/${joinId.trim()}`)
  }

  async function signOut() {
    await supabase.auth.signOut()
    router.replace('/login')
  }

  if (loading || !user) return <div className="p-8 text-black/40">Loading…</div>

  return (
    <main className="max-w-2xl mx-auto px-4 py-10">
      <div className="flex items-center justify-between mb-8">
        <div>
          <h1 className="text-2xl font-bold">Your documents</h1>
          <p className="text-sm text-black/50">{user.email}</p>
        </div>
        <button onClick={signOut} className="text-sm text-black/50 hover:text-black">
          Sign out
        </button>
      </div>

      {error && <p className="text-sm text-red-600 mb-4">{error}</p>}

      <div className="flex gap-2 mb-3">
        <input
          className="flex-1 rounded-lg border border-black/10 px-3 py-2 text-sm bg-white"
          placeholder="New document title"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && createDoc()}
        />
        <button onClick={createDoc} className="rounded-lg bg-black text-white px-4 text-sm font-medium">
          Create
        </button>
      </div>

      <div className="flex gap-2 mb-8">
        <input
          className="flex-1 rounded-lg border border-black/10 px-3 py-2 text-sm bg-white"
          placeholder="Join by document ID"
          value={joinId}
          onChange={(e) => setJoinId(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && joinDoc()}
        />
        <button onClick={joinDoc} className="rounded-lg border border-black/10 px-4 text-sm font-medium">
          Join
        </button>
      </div>

      <ul className="space-y-2">
        {docs.map((d) => (
          <li key={d.id}>
            <button
              onClick={() => router.push(`/doc/${d.id}`)}
              className="w-full text-left bg-white border border-black/5 rounded-xl px-4 py-3 hover:border-black/20"
            >
              <div className="font-medium">{d.title}</div>
              <div className="text-xs text-black/40">
                edited {new Date(d.updated_at).toLocaleString()} · {d.id}
              </div>
            </button>
          </li>
        ))}
        {docs.length === 0 && (
          <li className="text-sm text-black/40">No documents yet — create one above.</li>
        )}
      </ul>
    </main>
  )
}
