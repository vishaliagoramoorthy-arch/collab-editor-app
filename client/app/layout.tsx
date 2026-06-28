import './globals.css'
import type { Metadata } from 'next'

export const metadata: Metadata = {
  title: 'Collab Editor',
  description: 'Real-time collaborative document editor',
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  )
}
