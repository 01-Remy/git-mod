// Config à plusieurs racines, partagée par l'app et la commande en ligne (le mod Claude Code garde la sienne).
// Fonctions pures : lire, migrer et modifier la config ; l'hôte se charge de la lire et de l'écrire.
import type { Lang, RepoConf } from '../types'
import { keepSettings, normalizeRoot } from './scan'

export type RootConf = { path: string; scannedAt: string; repos: RepoConf[] }
export type AppConfig = { version: 2; lang: Lang; roots: RootConf[] }

export const EMPTY_CONFIG: AppConfig = { version: 2, lang: 'fr', roots: [] }

const isRepo = (r: unknown): r is RepoConf => {
  const x = r as Partial<RepoConf> | null
  return !!x && typeof x.path === 'string' && typeof x.name === 'string' && typeof x.isIncluded === 'boolean'
}

// Ne garde que ce qui a la forme attendue : un fichier édité à la main ne doit pas faire planter une action.
const parseRepos = (raw: unknown): RepoConf[] =>
  (Array.isArray(raw) ? raw : []).filter(isRepo).map((r): RepoConf => ({
    // Résolu comme la racine : un dépôt trouvé sous « /var/www/. » doit rester reconnu par le prochain scan.
    path: normalizeRoot(r.path),
    name: r.name,
    isIncluded: r.isIncluded,
    keepsLocal: r.keepsLocal === true,
    manualBranch: typeof r.manualBranch === 'string' ? r.manualBranch : '',
    detectedBranch: typeof r.detectedBranch === 'string' ? r.detectedBranch : '',
    detectSource: r.detectSource === 'server' || r.detectSource === 'local' ? r.detectSource : 'unknown',
  })).filter(r => r.path)

// Lit une config : la forme à plusieurs racines, ou l'ancienne à une seule racine (commande en ligne d'avant, store
// du mod Claude Code), convertie au passage. Lève si ce n'est ni l'une ni l'autre.
export const parseAppConfig = (raw: unknown): AppConfig => {
  const c = (raw ?? {}) as { version?: unknown; lang?: unknown; roots?: unknown; root?: unknown; repos?: unknown; scannedAt?: unknown }
  const lang: Lang = c.lang === 'en' ? 'en' : 'fr'
  // Écrite par une version plus récente : la relire en v2 puis la réécrire la dégraderait.
  if (typeof c.version === 'number' && c.version > 2) throw new Error(`version ${c.version} de la config, plus récente que cet outil`)
  if (Array.isArray(c.roots)) {
    const roots: RootConf[] = []
    for (const r of c.roots as { path?: unknown; scannedAt?: unknown; repos?: unknown }[]) {
      if (!r || typeof r.path !== 'string' || !r.path.startsWith('/')) continue
      const path = normalizeRoot(r.path)
      // « / » ou « /home/.. » : une racine vide serait prise pour « toutes les racines ».
      if (!path || roots.some(x => x.path === path)) continue
      roots.push({ path, scannedAt: typeof r.scannedAt === 'string' ? r.scannedAt : '', repos: parseRepos(r.repos) })
    }
    return { version: 2, lang, roots }
  }
  if (Array.isArray(c.repos)) {
    const path = typeof c.root === 'string' && c.root.startsWith('/') ? normalizeRoot(c.root) : ''
    const repos = parseRepos(c.repos)
    const scannedAt = typeof c.scannedAt === 'string' ? c.scannedAt : ''
    // La racine notée est gardée, même sans dépôt (à rescanner). Sans racine notée mais avec des dépôts, celle par
    // défaut du mod.
    const rootPath = path || (repos.length ? '/var/www' : '')
    return { version: 2, lang, roots: rootPath ? [{ path: rootPath, scannedAt, repos }] : [] }
  }
  throw new Error('ni « roots » ni « repos » : ce n\'est pas une config git-mod')
}

// Ajoute une racine vide (à scanner) ; sans effet si elle existe déjà.
export const addRoot = (config: AppConfig, path: string): AppConfig => {
  const root = normalizeRoot(path)
  if (config.roots.some(r => r.path === root)) return config
  return { ...config, roots: [...config.roots, { path: root, scannedAt: '', repos: [] }] }
}

// Retire une racine et les réglages de ses dépôts. Rien n'est touché sur le disque.
export const removeRoot = (config: AppConfig, path: string): AppConfig => {
  const root = normalizeRoot(path)
  return { ...config, roots: config.roots.filter(r => r.path !== root) }
}

// Enregistre le résultat d'un scan pour une racine (ajoutée si besoin), en gardant les réglages connus de ses
// dépôts. À appeler avec la config lue au moment d'enregistrer : un réglage changé pendant le scan reste.
export const withScan = (config: AppConfig, path: string, repos: RepoConf[], scannedAt: string): AppConfig => {
  const root = normalizeRoot(path)
  const withRoot = addRoot(config, root)
  return {
    ...withRoot,
    roots: withRoot.roots.map(r => (r.path === root ? { ...r, scannedAt, repos: keepSettings(repos, r.repos) } : r)),
  }
}

// Change les réglages d'un dépôt, dans toutes les racines qui le contiennent.
export const updateRepo = (config: AppConfig, repoPath: string, change: (r: RepoConf) => RepoConf): AppConfig => ({
  ...config,
  roots: config.roots.map(root => ({ ...root, repos: root.repos.map(r => (r.path === repoPath ? change(r) : r)) })),
})

export const findRoot = (config: AppConfig, path: string) => {
  const root = normalizeRoot(path)
  return config.roots.find(r => r.path === root) ?? null
}

// Dépôts suivis sur lesquels agir : ceux d'une racine, ou de toutes. Un dépôt présent dans deux racines
// imbriquées (/var/www et /var/www/wordpress) n'est compté qu'une fois, avec les réglages de la première.
export const trackedRepos = (config: AppConfig, rootPath?: string): RepoConf[] => {
  const roots = rootPath ? config.roots.filter(r => r.path === normalizeRoot(rootPath)) : config.roots
  const seen = new Set<string>()
  const out: RepoConf[] = []
  for (const root of roots) {
    for (const repo of root.repos) {
      if (!repo.isIncluded || seen.has(repo.path)) continue
      seen.add(repo.path)
      out.push(repo)
    }
  }
  return out
}
