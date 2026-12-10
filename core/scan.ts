// Recherche des dépôts d'un dossier et réglages par dépôt.
import type { RepoConf } from '../types'
import type { Ctx } from './env'
import { git } from './repo'
import { BRANCH_NAME, lines, mapLimit } from './util'

export const normalizeRoot = (value: string) => value.trim().replace(/\/+$/, '')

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
  const remote = await ctx.run(['git', '-C', path, 'ls-remote', '--symref', 'origin', 'HEAD'], { timeoutMs: 20_000 }).catch(() => null)
  const fromServer = remote?.stdout.match(/^ref: refs\/heads\/(\S+)\s+HEAD/m)?.[1]
  if (fromServer) return { branch: fromServer, source: 'server' as const }
  const local = await git(ctx, path, 'symbolic-ref', '-q', '--short', 'refs/remotes/origin/HEAD')
  const fromLocal = local.stdout.trim().replace(/^origin\//, '')
  if (local.exitCode === 0 && fromLocal) return { branch: fromLocal, source: 'local' as const }
  return { branch: '', source: 'unknown' as const }
}

export type ScanResult = { message: string; found?: { root: string; repos: RepoConf[] } }

// Scanne `rootInput` et rend la nouvelle liste de dépôts, en gardant les réglages des dépôts déjà connus.
// Rien n'est enregistré ici : `found` absent veut dire que le dossier est refusé et que la config ne change pas.
export const scanRepos = async (ctx: Ctx, rootInput: string, known: RepoConf[]): Promise<ScanResult> => {
  const { t } = ctx
  const root = normalizeRoot(rootInput)
  if (!root.startsWith('/')) return { message: t.rootInvalid }
  if (!(await ctx.exists(root))) return { message: t.rootMissing(root) }
  const paths = await findRepos(ctx, root)
  const byPath = new Map(known.map(r => [r.path, r]))
  // Une requête à la fois : en parallèle, le serveur git en refuse une partie.
  const repos = await mapLimit(paths, 1, async (path): Promise<RepoConf> => {
    const detected = await detectDefault(ctx, path)
    const previous = byPath.get(path)
    return {
      path,
      name: path.slice(root.length + 1) || path,
      isIncluded: previous?.isIncluded ?? true,
      keepsLocal: previous?.keepsLocal ?? false,
      manualBranch: previous?.manualBranch ?? '',
      detectedBranch: detected.branch,
      detectSource: detected.source,
    }
  })
  const added = repos.filter(r => !byPath.has(r.path)).length
  return { message: t.scanned(repos.length, added), found: { root, repos } }
}

// Branche par défaut corrigée à la main ; null si le nom est invalide. Vide, ou égale à la détectée : plus de correction.
export const withManualBranch = (repo: RepoConf, value: string): RepoConf | null => {
  const branch = value.trim()
  if (branch && !BRANCH_NAME.test(branch)) return null
  return { ...repo, manualBranch: branch === repo.detectedBranch ? '' : branch }
}
