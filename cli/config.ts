// Config de la commande en ligne : un fichier JSON à part, indépendant du stockage de Claude Code.
import { randomBytes } from 'node:crypto'
import { existsSync, linkSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

import type { Config, RepoConf } from '../types'

export const DEFAULT_CONFIG: Config = { root: '/var/www', lang: 'fr', repos: [], scannedAt: '' }

// GIT_MOD_CONFIG remplace le chemin entier ; sinon ~/.config/git-mod/config.json (ou $XDG_CONFIG_HOME).
export const configPath = (env = process.env) =>
  env.GIT_MOD_CONFIG || join(env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'git-mod', 'config.json')

const isRepo = (r: unknown): r is RepoConf => {
  const x = r as Partial<RepoConf> | null
  return !!x && typeof x.path === 'string' && typeof x.name === 'string' && typeof x.isIncluded === 'boolean'
}

// Ne garde que ce qui a la forme attendue : un fichier édité à la main ne doit pas faire planter une action.
export const parseConfig = (raw: unknown): Config => {
  const c = (raw ?? {}) as Partial<Config>
  if (!Array.isArray(c.repos)) throw new Error('« repos » doit être une liste')
  return {
    root: typeof c.root === 'string' ? c.root : DEFAULT_CONFIG.root,
    lang: c.lang === 'en' ? 'en' : 'fr',
    scannedAt: typeof c.scannedAt === 'string' ? c.scannedAt : '',
    repos: c.repos.filter(isRepo).map(r => ({
      path: r.path,
      name: r.name,
      isIncluded: r.isIncluded,
      keepsLocal: r.keepsLocal === true,
      manualBranch: typeof r.manualBranch === 'string' ? r.manualBranch : '',
      detectedBranch: typeof r.detectedBranch === 'string' ? r.detectedBranch : '',
      detectSource: r.detectSource === 'server' || r.detectSource === 'local' ? r.detectSource : 'unknown',
    })),
  }
}

// null si le fichier n'existe pas encore.
export const loadConfig = (path: string): Config | null =>
  existsSync(path) ? parseConfig(JSON.parse(readFileSync(path, 'utf8'))) : null

// Écriture dans un fichier voisin puis renommage : une coupure ne laisse jamais une config à moitié écrite.
export const saveConfig = (path: string, config: Config) => {
  mkdirSync(dirname(path), { recursive: true })
  const tmp = `${path}.${process.pid}.tmp`
  writeFileSync(tmp, `${JSON.stringify(config, null, 2)}\n`)
  renameSync(tmp, path)
}

// Fichier du store où le mod Claude Code range sa config ; le plus récent s'il y en a plusieurs (inline, marketplace).
export const claudeStoreFile = (home = homedir()) => {
  const dir = join(home, '.claude', 'plugins', 'store')
  if (!existsSync(dir)) return null
  const files = readdirSync(dir)
    .filter(f => /^git-mod[_-].*\.json$/.test(f))
    .map(f => join(dir, f))
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)
  return files[0] ?? null
}

export const readClaudeStore = (file: string) => parseConfig((JSON.parse(readFileSync(file, 'utf8')) as { config?: unknown }).config)

// ---- une action à la fois ----

const isAlive = (pid: number) => {
  // Un contenu vide ou abîmé donnerait 0, qui viserait tout le groupe de processus : verrou considéré comme mort.
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM'
  }
}

const readOrNull = (path: string) => {
  try {
    return readFileSync(path, 'utf8').trim()
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw err
  }
}

const unique = (path: string, tag: string) => `${path}.${tag}.${process.pid}.${randomBytes(4).toString('hex')}`

// Crée le verrou d'un coup, pid compris : le pid est écrit dans un fichier à part, puis relié sous le nom du verrou.
// Le lien échoue si le verrou existe déjà, et un verrou n'est jamais visible vide.
const tryCreate = (path: string) => {
  const tmp = unique(path, 'new')
  writeFileSync(tmp, String(process.pid))
  try {
    linkSync(tmp, path)
    return true
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') return false
    throw err
  } finally {
    rmSync(tmp, { force: true })
  }
}

export type Lock = { release: () => void } | { busyPid: string; path: string }

// Âge d'un fichier en millisecondes, ou null s'il n'existe plus.
const ageMs = (path: string) => {
  try {
    return Date.now() - statSync(path).mtimeMs
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw err
  }
}

const sleep = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)

// Un verrou est périmé si son processus est mort. Vide, il ne l'est qu'après quelques secondes : l'ancienne version
// créait le fichier puis écrivait son pid, et un fichier tout juste vide peut être celui d'une action qui démarre.
const EMPTY_GRACE_MS = 2_000
const isStale = (content: string, path: string) =>
  content === '' ? (ageMs(path) ?? 0) >= EMPTY_GRACE_MS : !isAlive(Number(content))

// La reprise elle-même est réservée à un seul processus, par un dossier créé de façon atomique. Il n'est tenu que le
// temps de relire et retirer le verrou mort ; s'il traîne (processus tué à ce moment-là), il est repris après 10 s.
const RECLAIM_STALE_MS = 10_000
const takeReclaim = (guard: string) => {
  try {
    mkdirSync(guard)
    return true
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err
    if ((ageMs(guard) ?? 0) > RECLAIM_STALE_MS) rmSync(guard, { recursive: true, force: true })
    return false
  }
}

// Pose le verrou ou rend le pid de l'action déjà en cours. Un verrou laissé par un processus mort (ou vide depuis
// plus de quelques secondes) est repris.
// Pourquoi c'est sûr : seule la création par lien pose un verrou, et elle échoue tant que le fichier existe ; le
// seul retrait d'un verrou mort se fait sous le verrou de reprise, après avoir revérifié qu'il est toujours mort.
// Un verrou vivant ne peut donc jamais être retiré par un autre processus.
export const acquireLock = (configFile: string): Lock => {
  const path = join(dirname(configFile), 'lock')
  const guard = `${path}.reclaim`
  mkdirSync(dirname(path), { recursive: true })
  const deadline = Date.now() + 3_000
  while (Date.now() < deadline) {
    if (tryCreate(path)) {
      // Ne retire que son propre verrou, jamais celui qu'un autre processus aurait posé entre-temps.
      return { release: () => readOrNull(path) === String(process.pid) && rmSync(path, { force: true }) }
    }
    const holder = readOrNull(path)
    if (holder === null) continue
    if (!isStale(holder, path)) return { busyPid: holder || '?', path }
    if (!takeReclaim(guard)) {
      sleep(20)
      continue
    }
    try {
      const current = readOrNull(path)
      if (current !== null && isStale(current, path)) rmSync(path, { force: true })
    } finally {
      rmSync(guard, { recursive: true, force: true })
    }
  }
  return { busyPid: readOrNull(path) || '?', path }
}
