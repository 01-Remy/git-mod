// Les actions sur l'ensemble des dépôts. Chacune rend les lignes de résultat et un message, sans rien savoir de
// l'interface qui l'affiche : le verrou « une action à la fois » et l'enregistrement de l'état restent chez l'hôte.
import type { Cleanup, RepoConf, Row } from '../types'
import type { Ctx } from './env'
import {
  aheadBehind,
  checkoutKeepingLocal,
  currentBranch,
  dirtyCount,
  fetchOrigin,
  isNetworkFailure,
  git,
  hasRef,
  localBranches,
  mergedInto,
  pullFastForward,
  restoreLocal,
  stashLocal,
  statusRow,
} from './repo'
import { BRANCH_NAME, CONCURRENCY, PROTECTED, baseOf, firstLine, joinNotes, lines, mapLimit, stamp } from './util'

export type Outcome = { rows: Row[]; message: string; cleanup?: Cleanup[] }

type FetchFailure = { isNetwork: boolean; reason: string }

// Récupère depuis le serveur ; rend, par chemin de dépôt, l'échec éventuel et s'il vient du réseau.
const fetchAll = async (ctx: Ctx, repos: RepoConf[]) => {
  const results = await mapLimit(repos, CONCURRENCY, async r => [r.path, await fetchOrigin(ctx, r.path)] as const)
  const failures = new Map<string, FetchFailure>()
  for (const [path, res] of results) {
    if (res.exitCode !== 0) failures.set(path, { isNetwork: isNetworkFailure(res), reason: firstLine(res.stderr) || `exit ${res.exitCode}` })
  }
  return failures
}

// Note d'un échec de récupération : « serveur injoignable » seulement quand c'est vraiment le réseau.
const fetchNote = (ctx: Ctx, failure: FetchFailure | undefined) =>
  !failure ? '' : failure.isNetwork ? ctx.t.unreachable(failure.reason) : ctx.t.fetchNotDone(failure.reason)

const failedCount = (rows: Row[]) => rows.filter(r => !r.isOk).length

export const showStatus = async (ctx: Ctx, repos: RepoConf[]): Promise<Outcome> => {
  const { t } = ctx
  const down = await fetchAll(ctx, repos)
  const rows = await mapLimit(repos, CONCURRENCY, r => {
    return statusRow(ctx, r, joinNotes(baseOf(r) ? '' : t.unknownDefault, fetchNote(ctx, down.get(r.path))))
  })
  const off = failedCount(rows)
  return { rows, message: off ? t.offCount(off) : t.allClean }
}

export const toDefaults = async (ctx: Ctx, repos: RepoConf[]): Promise<Outcome> => {
  const { t } = ctx
  const down = await fetchAll(ctx, repos)
  const rows = await mapLimit(repos, CONCURRENCY, async repo => {
    const base = baseOf(repo)
    if (!base) return statusRow(ctx, repo, t.unknownDefault)
    // Serveur injoignable : la branche par défaut locale peut dater, on ne touche à rien. Un autre échec (pas de
    // remote origin, accès refusé…) n'empêche pas le changement de branche local : il est seulement signalé.
    const failure = down.get(repo.path)
    if (failure?.isNetwork) return statusRow(ctx, repo, t.skippedUnreachable(failure.reason))
    return statusRow(ctx, repo, joinNotes(fetchNote(ctx, failure), await checkoutKeepingLocal(ctx, repo, base, !failure)))
  })
  const failed = failedCount(rows)
  return { rows, message: failed ? t.toCheck(failed) : t.allOnDefault }
}

export const pullCurrent = async (ctx: Ctx, repos: RepoConf[]): Promise<Outcome> => {
  const { t } = ctx
  const rows = await mapLimit(repos, CONCURRENCY, async repo => {
    if (!(await aheadBehind(ctx, repo.path))) return statusRow(ctx, repo, t.noUpstream)
    const isStashed = await stashLocal(ctx, repo)
    const problem = await pullFastForward(ctx, repo.path)
    const restored = await restoreLocal(ctx, repo, isStashed)
    // Être sur une branche de ticket est normal ici : seul compte d'être à jour.
    return statusRow(ctx, repo, joinNotes(problem, restored), await currentBranch(ctx, repo.path))
  })
  const failed = failedCount(rows)
  return { rows, message: failed ? t.toCheck(failed) : t.allUpToDate }
}

export const switchBranch = async (ctx: Ctx, repos: RepoConf[], branch: string): Promise<Outcome> => {
  const { t } = ctx
  if (!BRANCH_NAME.test(branch)) return { rows: [], message: t.invalidBranch }
  const down = await fetchAll(ctx, repos)
  const rows = (
    await mapLimit(repos, CONCURRENCY, async (repo): Promise<Row | null> => {
      const hasLocal = await hasRef(ctx, repo.path, `refs/heads/${branch}`)
      const hasRemote = await hasRef(ctx, repo.path, `refs/remotes/origin/${branch}`)
      if (!hasLocal && !hasRemote) return null
      const failure = down.get(repo.path)
      if (failure?.isNetwork) return statusRow(ctx, repo, t.skippedUnreachable(failure.reason), branch)
      const switched = await checkoutKeepingLocal(ctx, repo, branch, hasRemote && !failure)
      return statusRow(ctx, repo, joinNotes(fetchNote(ctx, failure), switched), branch)
    })
  ).filter((r): r is Row => r !== null)
  if (!rows.length) return { rows, message: t.noRepoHas(branch) }
  const failed = failedCount(rows)
  return { rows, message: failed ? t.toCheck(failed) : t.onBranch(rows.length, branch) }
}

export const findMerged = async (ctx: Ctx, repos: RepoConf[]): Promise<Outcome> => {
  const { t } = ctx
  const withBase = repos.filter(r => baseOf(r))
  const down = await fetchAll(ctx, withBase)
  // Sans récupération réussie, « fusionnée » se jugerait sur une branche par défaut qui date, quelle que soit la cause
  // de l'échec : ces dépôts sont laissés de côté.
  const reachable = withBase.filter(r => !down.get(r.path))
  const found = await mapLimit(reachable, CONCURRENCY, async (repo): Promise<Cleanup | null> => {
    const base = baseOf(repo)
    const current = await currentBranch(ctx, repo.path)
    const merged = await mergedInto(ctx, repo.path, `origin/${base}`)
    const branches = merged.filter(b => b !== current && b !== base && !PROTECTED.includes(b))
    return branches.length ? { name: repo.name, path: repo.path, base, branches } : null
  })
  const cleanup = found.filter((c): c is Cleanup => c !== null)
  const count = cleanup.reduce((n, c) => n + c.branches.length, 0)
  const skipped = withBase.length - reachable.length
  const message = count ? t.mergedFound(count) : t.mergedNone
  return { rows: [], cleanup, message: skipped ? `${message} (${t.unreachableIgnored(skipped)})` : message }
}

// `cleanup` est la liste rendue par findMerged et confirmée par l'utilisateur.
export const deleteMerged = async (ctx: Ctx, cleanup: Cleanup[]): Promise<Outcome> => {
  const { t } = ctx
  let keptTotal = 0
  const rows = await mapLimit(cleanup, CONCURRENCY, async (repo): Promise<Row> => {
    const current = await currentBranch(ctx, repo.path)
    // On revérifie juste avant : seules les branches toujours fusionnées partent.
    const merged = new Set(await mergedInto(ctx, repo.path, `origin/${repo.base}`))
    const targets = repo.branches.filter(b => merged.has(b) && b !== current && b !== repo.base)
    // -D car -d compare à la branche suivie ou à HEAD, pas à la branche par défaut.
    for (let i = 0; i < targets.length; i += 100) await git(ctx, repo.path, 'branch', '-D', ...targets.slice(i, i + 100))
    const left = new Set(await localBranches(ctx, repo.path))
    const kept = repo.branches.filter(b => left.has(b))
    keptTotal += kept.length
    const names = kept.slice(0, 5).join(', ') + (kept.length > 5 ? ', …' : '')
    return {
      name: repo.name,
      path: repo.path,
      text: t.deleted(repo.branches.length - kept.length),
      isOk: kept.length === 0,
      note: kept.length ? t.kept(kept.length, names) : '',
      isDiverged: false,
    }
  })
  const total = cleanup.reduce((n, c) => n + c.branches.length, 0)
  return { rows, message: t.deletedTotal(total - keptTotal, failedCount(rows)) }
}

// `repos` : les dépôts signalés divergents par la dernière action, confirmés par l'utilisateur.
export const alignDiverged = async (ctx: Ctx, repos: RepoConf[]): Promise<Outcome> => {
  const { t } = ctx
  const rows = await mapLimit(repos, CONCURRENCY, async repo => {
    const fetch = await fetchOrigin(ctx, repo.path)
    const branch = await currentBranch(ctx, repo.path)
    if (fetch.exitCode !== 0) return statusRow(ctx, repo, t.fetchFailed(firstLine(fetch.stderr)), branch)
    if (!branch) return statusRow(ctx, repo, t.detachedHead, branch)
    // Le résultat affiché peut dater : on ne touche qu'à une branche encore divergente maintenant.
    const sync = await aheadBehind(ctx, repo.path)
    if (!sync || !sync.ahead || !sync.behind) return statusRow(ctx, repo, t.notDiverged, branch)
    // reset --hard écraserait sans prévenir un fichier non suivi (ou ignoré) que le serveur versionne au même endroit.
    const incoming = new Set(lines((await git(ctx, repo.path, 'diff', '--name-only', 'HEAD', '@{u}')).stdout))
    const untracked = lines((await git(ctx, repo.path, 'ls-files', '--others')).stdout)
    const blocking = untracked.filter(f => incoming.has(f))
    if (blocking.length) return statusRow(ctx, repo, t.untrackedBlocking(blocking.slice(0, 5).join(', ')), branch)
    const isStashed = await stashLocal(ctx, repo)
    if (!isStashed && (await dirtyCount(ctx, repo.path))) return statusRow(ctx, repo, t.dirtySkipped, branch)
    const backup = `backup/${branch}-local-${stamp()}`
    const saved = await git(ctx, repo.path, 'branch', backup, branch)
    // Sans sauvegarde, pas d'alignement : les commits locaux ne seraient plus référencés.
    if (saved.exitCode !== 0) {
      const restored = await restoreLocal(ctx, repo, isStashed)
      return statusRow(ctx, repo, joinNotes(t.backupFailed(firstLine(saved.stderr)), restored), branch)
    }
    const reset = await git(ctx, repo.path, 'reset', '-q', '--hard', '@{u}')
    const restored = await restoreLocal(ctx, repo, isStashed)
    const extra = joinNotes(reset.exitCode ? firstLine(reset.stderr) : '', restored)
    const row = await statusRow(ctx, repo, extra, branch)
    return extra ? row : { ...row, note: joinNotes(t.aligned(backup), row.note) }
  })
  const done = rows.filter(r => r.isOk).length
  return { rows, message: done === rows.length ? t.alignedTotal(done) : t.toCheck(rows.length - done) }
}
