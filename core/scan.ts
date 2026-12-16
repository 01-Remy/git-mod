// Recherche des dépôts d'un dossier et réglages par dépôt.
import type { RepoConf } from '../types'
import type { Ctx } from './env'
import { git, netGit } from './repo'
import { BRANCH_NAME, lines, mapLimit } from './util'

// Chemin de racine sans « / » final ; un chemin absolu est aussi résolu (« . », « .. », « // »), pour que la règle
// ci-dessous juge le dossier réellement parcouru (« /home/.. » est « / »). « / » lui-même devient « ». Pas de
// node:path : le cœur tourne aussi dans le mod Claude Code, sans Node.
export const normalizeRoot = (value: string) => {
  const raw = value.trim()
  if (!raw.startsWith('/')) return raw.replace(/\/+$/, '')
  const parts: string[] = []
  for (const part of raw.split('/')) {
    if (part === '..') parts.pop()
    else if (part && part !== '.') parts.push(part)
  }
  return parts.length ? `/${parts.join('/')}` : ''
}

// « / » ou un dossier de premier niveau (/home, /var…) : le scan parcourrait une grande partie du disque, en
// interrogeant le serveur de chaque dépôt trouvé et en gardant le verrou pendant tout ce temps.
export const isRootTooBroad = (root: string) => normalizeRoot(root).split('/').filter(Boolean).length < 2

// Dépôts git sous `root`, à tous les niveaux, sans descendre dans un dépôt déjà trouvé.
export const findRepos = async (ctx: Ctx, root: string) => {
  const res = await ctx.run(
    ['find', root, '(', '-name', 'node_modules', '-o', '-name', 'vendor', ')', '-prune', '-o', '-name', '.git', '-print', '-prune'],
    { timeoutMs: 120_000 },
  )
  const found = lines(res.stdout)
    .map(p => p.replace(/\/\.git$/, ''))
    .sort()
  return found.filter(p => !found.some(other => other !== p && p.startsWith(`${other}/`)))
}

// Branche par défaut annoncée par le serveur, sinon celle connue en local.
export const detectDefault = async (ctx: Ctx, path: string) => {
  const remote = await netGit(ctx, path, 20_000, 'ls-remote', '--symref', 'origin', 'HEAD')
  const fromServer = remote.stdout.match(/^ref: refs\/heads\/(\S+)\s+HEAD/m)?.[1]
  if (fromServer) return { branch: fromServer, source: 'server' as const }
  const local = await git(ctx, path, 'symbolic-ref', '-q', '--short', 'refs/remotes/origin/HEAD')
  const fromLocal = local.stdout.trim().replace(/^origin\//, '')
  if (local.exitCode === 0 && fromLocal) return { branch: fromLocal, source: 'local' as const }
  return { branch: '', source: 'unknown' as const }
}

export type ScanResult = { message: string; found?: { root: string; repos: RepoConf[] } }

// Fiabilité d'une détection : une valeur moins sûre ne remplace jamais une valeur plus sûre déjà connue.
const RELIABILITY = { unknown: 0, local: 1, server: 2 } as const

// Reporte sur les dépôts trouvés les réglages des dépôts déjà connus (inclus, modifs gardées, branche manuelle).
// La branche détectée garde la valeur connue quand la nouvelle détection est moins sûre : un scan hors réseau ou
// sans agent SSH ne doit pas effacer la branche annoncée plus tôt par le serveur.
// À appeler au moment d'enregistrer, avec la liste connue lue à cet instant : un réglage changé pendant le scan
// est ainsi conservé.
export const keepSettings = (found: RepoConf[], known: RepoConf[]): RepoConf[] => {
  const byPath = new Map(known.map(r => [r.path, r]))
  return found.map(repo => {
    const previous = byPath.get(repo.path)
    if (!previous) return repo
    const isLessSure = RELIABILITY[repo.detectSource] < RELIABILITY[previous.detectSource]
    return {
      ...repo,
      isIncluded: previous.isIncluded,
      keepsLocal: previous.keepsLocal,
      manualBranch: previous.manualBranch,
      ...(isLessSure && previous.detectedBranch
        ? { detectedBranch: previous.detectedBranch, detectSource: previous.detectSource }
        : {}),
    }
  })
}

// Scanne `rootInput` (obligatoire : chaque hôte choisit où il range la racine et la passe ici) et rend la nouvelle
// liste de dépôts, avec les réglages de `known` reportés par keepSettings.
// Rien n'est enregistré ici : `found` absent veut dire que le dossier est refusé et que la config ne change pas.
// L'hôte doit réappliquer keepSettings avec sa liste du moment quand il enregistre, le scan pouvant durer.
export const scanRepos = async (ctx: Ctx, rootInput: string, known: RepoConf[]): Promise<ScanResult> => {
  const { t } = ctx
  if (!rootInput.trim().startsWith('/')) return { message: t.rootInvalid }
  const root = normalizeRoot(rootInput)
  if (isRootTooBroad(root)) return { message: t.rootTooBroad(root || '/') }
  if (!(await ctx.exists(root))) return { message: t.rootMissing(root) }
  const paths = await findRepos(ctx, root)
  // Une requête à la fois : en parallèle, le serveur git en refuse une partie.
  const detected = await mapLimit(paths, 1, async (path): Promise<RepoConf> => {
    const { branch, source } = await detectDefault(ctx, path)
    return {
      path,
      name: path.slice(root.length + 1) || path,
      isIncluded: true,
      keepsLocal: false,
      manualBranch: '',
      detectedBranch: branch,
      detectSource: source,
    }
  })
  const repos = keepSettings(detected, known)
  const knownPaths = new Set(known.map(r => r.path))
  const added = repos.filter(r => !knownPaths.has(r.path)).length
  return { message: t.scanned(repos.length, added), found: { root, repos } }
}

// Branche par défaut corrigée à la main ; null si le nom est invalide. Vide, ou égale à la détectée : plus de correction.
export const withManualBranch = (repo: RepoConf, value: string): RepoConf | null => {
  const branch = value.trim()
  if (branch && !BRANCH_NAME.test(branch)) return null
  return { ...repo, manualBranch: branch === repo.detectedBranch ? '' : branch }
}
