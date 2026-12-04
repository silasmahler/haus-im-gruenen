import type { Metadata } from 'next'

import { VerwaltungContent } from './VerwaltungContent'

// Owner admin for the occupancy calendar: not linked anywhere, not in the sitemap.
export const metadata: Metadata = {
  title: 'Belegung verwalten – Haus im Grünen',
  robots: { index: false, follow: false },
}

export default function VerwaltungPage() {
  return <VerwaltungContent />
}
