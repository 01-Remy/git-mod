import type { RepoConf } from '../types'

// Pas de « - » en tête (git le lirait comme une option) ni de « .. ».
export const BRANCH_NAME = /^(?!-)(?!.*\.\.)[\w./-]+$/
// Branches jamais proposées à la suppression, en plus de la branche par défaut du dépôt.
export const PROTECTED = ['develop', 'main', 'master']
// Le serveur git refuse au-delà de quelques connexions simultanées.
export const CONCURRENCY = 4

export const now = () => new Date().toLocaleString('fr-FR')
export const stamp = () => new Date().toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-')
export const firstLine = (text: string) => (text.trim().split(/\r?\n/)[0] ?? '').trim()
export const lines = (text: string) => text.split('\n').map(l => l.trim()).filter(Boolean)
export const baseOf = (repo: RepoConf) => repo.manualBranch || repo.detectedBranch
export const joinNotes = (...notes: string[]) => notes.filter(Boolean).join(' · ')

// Comme Promise.all, mais au plus `limit` à la fois.
export const mapLimit = async <T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>) => {
  const out: R[] = new Array(items.length)
  let next = 0
  const worker = async () => {
    while (next < items.length) {
      const i = next++
      out[i] = await fn(items[i] as T)
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
  return out
}
