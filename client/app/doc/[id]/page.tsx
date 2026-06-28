'use client'

import { useEffect, useState } from 'react'
import { useParams, useRouter } from 'next/navigation'
import dynamic from 'next/dynamic'
import { supabase } from '@/lib/supabaseClient'
import { useAuth } from '@/lib/useAuth'

// The editor touches IndexedDB + WebSocket, so it must run in the browser only.
const Editor = dynamic(() => import('@/components/Editor'), { ssr: false })

export default function DocPage() {
  const params = useParams()
  const router = useRouter()
  const { session, user, loading } = useAuth()
  const docId = Array.isArray(params.id) ? params.id[0] : (params.id as string)
  const [ready, setReady] = useState(false)

  useEffect(() => {
    if (!loading && !user) router.replace('/login')
    if (user) setReady(true)
  }, [loading, user, router])

  if (loading || !ready || !session) {
    return <div className="p-8 text-black/40">Loading document…</div>
  }

  const userName =
    (user!.user_metadata?.name as string) || user!.email?.split('@')[0] || 'user'

  return (
    <main>
      <div className="max-w-3xl mx-auto px-4 pt-4">
        <button
          onClick={() => router.push('/')}
          className="text-sm text-black/40 hover:text-black"
        >
          ← All documents
        </button>
      </div>
      <Editor
        docId={docId}
        token={session.access_token}
        userName={userName}
        userId={user!.id}
      />
    </main>
  )
}
