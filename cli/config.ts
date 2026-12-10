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

// Pose le verrou ou rend le pid de l'action déjà en cours. Un verrou laissé par un processus mort (ou vide, laissé
// par une ancienne version) est repris.
export const acquireLock = (configFile: string): Lock => {
  const path = join(dirname(configFile), 'lock')
  mkdirSync(dirname(path), { recursive: true })
  for (let attempt = 0; attempt < 5; attempt++) {
    if (tryCreate(path)) {
      // Ne retire que son propre verrou, jamais celui qu'un autre processus aurait posé entre-temps.
      return { release: () => readOrNull(path) === String(process.pid) && rmSync(path, { force: true }) }
    }
    const holder = readOrNull(path)
    if (holder === null) continue
    if (isAlive(Number(holder))) return { busyPid: holder, path }
    // Reprise d'un verrou mort : le renommage n'a qu'un gagnant. Si le fichier déplacé n'est plus celui qu'on a lu,
    // un autre processus l'a repris et recréé entre-temps : on le remet en place (sans rien écraser) et on recommence.
    const grave = unique(path, 'stale')
    try {
      renameSync(path, grave)
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') continue
      throw err
    }
    if (readOrNull(grave) !== holder) {
      try {
        linkSync(grave, path)
      } catch {
        // Un troisième processus a déjà posé un verrou : c'est lui qui le détient.
      }
    }
    rmSync(grave, { force: true })
  }
  return { busyPid: readOrNull(path) || '?', path }
}
