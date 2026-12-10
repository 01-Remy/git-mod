// Config de la commande en ligne : un fichier JSON à part, indépendant du stockage de Claude Code.
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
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

// Pose le verrou ou rend le pid de l'action déjà en cours. Un verrou laissé par un processus mort est repris.
export const acquireLock = (configFile: string): { release: () => void } | { busyPid: string } => {
  const path = join(dirname(configFile), 'lock')
  mkdirSync(dirname(path), { recursive: true })
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(path, 'wx')
      writeFileSync(fd, String(process.pid))
      closeSync(fd)
      return { release: () => rmSync(path, { force: true }) }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err
      const pid = readFileSync(path, 'utf8').trim()
      // Vide : l'autre processus vient de créer le verrou et n'a pas encore écrit son pid.
      if (!pid) return { busyPid: '?' }
      if (isAlive(Number(pid))) return { busyPid: pid }
      rmSync(path, { force: true })
    }
  }
  return { busyPid: '?' }
}
