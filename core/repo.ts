// Opérations git sur un seul dépôt : état, modifs locales, pull, changement de branche.
import type { RepoConf, Row } from '../types'
import type { Ctx } from './env'
import { baseOf, firstLine, joinNotes, lines } from './util'

const TIMEOUT = 120_000

export const git = (ctx: Ctx, path: string, ...args: string[]) => ctx.run(['git', '-C', path, ...args], { timeoutMs: TIMEOUT })

export const fetchOrigin = (ctx: Ctx, path: string) => git(ctx, path, 'fetch', '-q', 'origin')

// ---- état d'un dépôt ----

export const currentBranch = async (ctx: Ctx, path: string) => (await git(ctx, path, 'branch', '--show-current')).stdout.trim()

export const dirtyCount = async (ctx: Ctx, path: string) =>
  lines((await git(ctx, path, 'status', '--porcelain', '-uno')).stdout).length

// Retard et avance par rapport à la branche suivie, ou null s'il n'y en a pas.
export const aheadBehind = async (ctx: Ctx, path: string) => {
  const res = await git(ctx, path, 'rev-list', '--left-right', '--count', '@{u}...HEAD')
  if (res.exitCode !== 0) return null
  const [behind, ahead] = res.stdout.trim().split(/\s+/).map(Number)
  return { behind: behind ?? 0, ahead: ahead ?? 0 }
}

export const hasRef = async (ctx: Ctx, path: string, ref: string) =>
  (await git(ctx, path, 'rev-parse', '-q', '--verify', ref)).exitCode === 0

export const localBranches = async (ctx: Ctx, path: string) =>
  lines((await git(ctx, path, 'branch', '--format=%(refname:short)')).stdout)

export const mergedInto = async (ctx: Ctx, path: string, ref: string) =>
  lines((await git(ctx, path, 'branch', '--format=%(refname:short)', '--merged', ref)).stdout)

export const statusRow = async (ctx: Ctx, repo: RepoConf, extra = '', expected = baseOf(repo)): Promise<Row> => {
  const { t } = ctx
  const [branch, dirty, sync] = await Promise.all([
    currentBranch(ctx, repo.path),
    dirtyCount(ctx, repo.path),
    aheadBehind(ctx, repo.path),
  ])
  const syncNote = !sync
    ? t.noUpstream
    : [sync.behind && t.behind(sync.behind), sync.ahead && t.ahead(sync.ahead)].filter(Boolean).join(', ')
  const dirtyNote = dirty ? (repo.keepsLocal ? t.localKept(dirty) : t.dirty(dirty)) : ''
  return {
    name: repo.name,
    path: repo.path,
    text: branch,
    isOk:
      !extra && !!expected && branch === expected && !!sync && !sync.behind && !sync.ahead && (!dirty || repo.keepsLocal),
    note: joinNotes(extra, syncNote, dirtyNote),
    isDiverged: !!sync && sync.behind > 0 && sync.ahead > 0,
  }
}

// ---- modifs locales ----

const stashCount = async (ctx: Ctx, path: string) => lines((await git(ctx, path, 'stash', 'list')).stdout).length

// Met les modifs locales de côté si le dépôt est réglé pour les garder ; renvoie true si c'est fait.
export const stashLocal = async (ctx: Ctx, repo: RepoConf) => {
  if (!repo.keepsLocal || !(await dirtyCount(ctx, repo.path))) return false
  const before = await stashCount(ctx, repo.path)
  await git(ctx, repo.path, 'stash', 'push', '-q', '-m', 'git-mod modifs locales')
  return (await stashCount(ctx, repo.path)) > before
}

// Réapplique les modifs locales ; renvoie '' ou la note du conflit.
export const restoreLocal = async (ctx: Ctx, repo: RepoConf, isStashed: boolean) => {
  if (!isStashed) return ''
  const { t } = ctx
  const files = lines((await git(ctx, repo.path, 'stash', 'show', '--name-only', 'stash@{0}')).stdout)
  const pop = await git(ctx, repo.path, 'stash', 'pop')
  const conflicts = lines((await git(ctx, repo.path, 'diff', '--name-only', '--diff-filter=U')).stdout)
  // En cas de conflit, git ajoute à l'index les fichiers réappliqués sans souci : on les en retire,
  // des modifs locales ne doivent jamais se retrouver prêtes à être commitées.
  const toUnstage = files.filter(f => !conflicts.includes(f))
  // Un pop qui échoue sans conflit n'a rien réappliqué : ne rien désindexer dans ce cas.
  const isApplied = pop.exitCode === 0 || conflicts.length > 0
  if (isApplied && toUnstage.length) await git(ctx, repo.path, 'restore', '--staged', '--', ...toUnstage)
  if (pop.exitCode === 0) return ''
  return conflicts.length ? t.localConflict(conflicts.join(' ')) : t.localNotReapplied(firstLine(pop.stderr))
}

// ---- pull et changement de branche ----

// Pull en avance rapide ; renvoie '' ou une note lisible, divergence comprise.
export const pullFastForward = async (ctx: Ctx, path: string) => {
  const pull = await git(ctx, path, 'pull', '-q', '--ff-only')
  if (pull.exitCode === 0) return ''
  const sync = await aheadBehind(ctx, path)
  if (sync && sync.ahead && sync.behind) return ctx.t.diverged(sync.ahead, sync.behind)
  return firstLine(pull.stderr)
}

// Change de branche en gardant ou en protégeant les modifs locales ; renvoie '' ou une note.
export const checkoutKeepingLocal = async (ctx: Ctx, repo: RepoConf, branch: string, hasRemote: boolean) => {
  const isStashed = await stashLocal(ctx, repo)
  if (!isStashed && (await dirtyCount(ctx, repo.path))) return ctx.t.dirtySkipped
  let problem = ''
  const co = await git(ctx, repo.path, 'checkout', branch)
  if (co.exitCode !== 0) problem = firstLine(co.stderr)
  else if (hasRemote) {
    await git(ctx, repo.path, 'branch', '-q', `--set-upstream-to=origin/${branch}`, branch)
    problem = await pullFastForward(ctx, repo.path)
  }
  // Les modifs locales reviennent quoi qu'il arrive, même si le changement de branche a échoué.
  const restored = await restoreLocal(ctx, repo, isStashed)
  return joinNotes(problem, restored)
}
