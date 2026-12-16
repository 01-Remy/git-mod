// Opérations git sur un seul dépôt : état, modifs locales, pull, changement de branche.
import type { RepoConf, Row } from '../types'
import type { Ctx, RunResult } from './env'
import { baseOf, firstLine, joinNotes, lines } from './util'

const TIMEOUT = 120_000
// Commandes qui passent par le serveur (fetch, pull). Un serveur qui ne répond pas est écarté bien avant par le
// délai de connexion ssh ; ce délai-ci laisse le temps à un gros fetch sur une connexion lente.
const NET_TIMEOUT = 120_000
// Aucune question posée par git (identifiants HTTPS…) : sans terminal, elle attendrait jusqu'au délai.
const ENV: Record<string, string> = { GIT_TERMINAL_PROMPT: '0' }
// ssh sans question ni attente sans fin : un serveur injoignable échoue en 15 s au lieu de bloquer.
// L'app n'accepte que cette valeur (app/src-tauri/src/guard.rs) : les deux doivent rester identiques.
export const SSH = 'ssh -o ConnectTimeout=15 -o BatchMode=yes'

// Code rendu pour une commande arrêtée au délai, et pour une commande qui n'a pas pu tourner (git introuvable…).
export const TIMED_OUT = -1
export const NOT_RUN = -2
// Message d'une commande arrêtée au délai : Claude Code et le runner de la commande en ligne disent tous deux
// « still running after ». Volontairement étroit : un mot comme « timeout » dans un chemin ne doit pas faire passer
// un git introuvable pour un serveur injoignable.
const TIMEOUT_ERROR = /still running after|\bETIMEDOUT\b/

// Ne lève jamais : un délai dépassé devient un résultat en échec. Un seul dépôt bloqué n'arrête donc pas l'action
// sur tous les autres, et les modifs locales mises de côté sont toujours réappliquées.
const runSafe = async (ctx: Ctx, argv: readonly string[], timeoutMs: number, env = ENV): Promise<RunResult> => {
  try {
    return await ctx.run(argv, { timeoutMs, env })
  } catch (err) {
    const message = firstLine(err instanceof Error ? err.message : String(err))
    return { exitCode: TIMEOUT_ERROR.test(message) ? TIMED_OUT : NOT_RUN, stdout: '', stderr: ctx.t.interrupted(message) }
  }
}

export const git = (ctx: Ctx, path: string, ...args: string[]) => runSafe(ctx, ['git', '-C', path, ...args], TIMEOUT)

// Commande git réseau. Un sshCommand déjà réglé (dépôt ou utilisateur) est respecté ; GIT_SSH_COMMAND aussi, car
// git le fait passer avant core.sshCommand.
export const netGit = async (ctx: Ctx, path: string, timeoutMs: number, ...args: string[]) => {
  const own = await git(ctx, path, 'config', '--get', 'core.sshCommand')
  const ssh = own.exitCode === 0 && own.stdout.trim() ? [] : ['-c', `core.sshCommand=${SSH}`]
  // Messages en anglais pour les commandes réseau : ceux du système (« Network is unreachable »…) seraient sinon
  // traduits et échapperaient à isNetworkFailure.
  return runSafe(ctx, ['git', '-C', path, ...ssh, ...args], timeoutMs, { ...ENV, LC_ALL: 'C' })
}

// Échec dû au réseau (serveur injoignable ou qui ne répond plus, délai dépassé), par opposition à un échec propre au
// dépôt : pas de remote origin, accès refusé, verrou git, git introuvable… Seul le premier rend les infos du serveur
// indisponibles.
const NETWORK_FAILURE = new RegExp(
  [
    'ssh: connect to host',
    'could not resolve (host|hostname)',
    'temporary failure in name resolution',
    'name or service not known',
    'connection (timed out|refused|reset|closed)',
    'network is unreachable',
    'no route to host',
    'operation timed out',
    'failed to connect to',
    'remote end hung up unexpectedly',
    'early eof',
    'empty reply from server',
    'http 50[234]',
    'returned error: 50[234]',
    'ssl connection timeout',
  ].join('|'),
  'i',
)
export const isNetworkFailure = (res: RunResult) => res.exitCode === TIMED_OUT || NETWORK_FAILURE.test(res.stderr)

export const fetchOrigin = (ctx: Ctx, path: string) => netGit(ctx, path, NET_TIMEOUT, 'fetch', '-q', '--prune', 'origin')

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
  const pull = await netGit(ctx, path, NET_TIMEOUT, 'pull', '-q', '--ff-only')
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
