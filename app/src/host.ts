// Ce que l'app fournit au cœur git (../core) : lancer une commande, tester un dossier, lire et écrire la config,
// prendre le verrou « une action à la fois ». Tout passe par les commandes Rust de l'app (src-tauri/src/main.rs) :
// chaque commande y est vérifiée contre la liste de celles du cœur (guard.rs) avant d'être lancée.
import { invoke } from '@tauri-apps/api/core'

import type { RunResult, Runner } from '../../core/env'
import { EMPTY_CONFIG, parseAppConfig } from '../../core/roots'
import type { AppConfig } from '../../core/roots'

// Comme $.process.run : rend le résultat quel que soit le code de sortie ; rejette au délai (« still running after »,
// que le cœur reconnaît), si la commande ne peut pas démarrer ou si elle est refusée.
export const run: Runner = async (argv, init) => {
  try {
    return await invoke<RunResult>('run_command', { argv, timeoutMs: init?.timeoutMs ?? 30_000, env: init?.env ?? {} })
  } catch (err) {
    // Les erreurs des commandes Rust arrivent sous forme de texte.
    throw err instanceof Error ? err : new Error(String(err))
  }
}

export const exists = async (path: string) => (await run(['test', '-e', path], { timeoutMs: 5_000 })).exitCode === 0

// ---- config partagée avec la commande en ligne (même chemin : GIT_MOD_CONFIG, sinon ~/.config/git-mod) ----

export const configPath = () => invoke<string>('config_path')

// null si le fichier n'existe pas encore ; lève s'il est illisible (l'app le dit au lieu de l'écraser).
export const loadConfig = async (): Promise<AppConfig | null> => {
  const text = await invoke<string | null>('read_config')
  return text === null ? null : parseAppConfig(JSON.parse(text))
}

export const loadOrEmpty = async () => (await loadConfig()) ?? EMPTY_CONFIG

// Écriture dans un fichier voisin puis renommage, comme la commande en ligne : jamais de config à moitié écrite.
export const saveConfig = (config: AppConfig) => invoke<void>('write_config', { text: `${JSON.stringify(config, null, 2)}\n` })

// ---- verrou partagé avec la commande en ligne ----

// `own` : verrou tenu par l'app elle-même (commandes d'une page rechargée qui finissent).
type Acquired = 'taken' | { busy: { pid: string; own: boolean } }
export type Busy = { busyPid: string; isOwn: boolean }

// Lance `work` sous le verrou, ou rend qui tient déjà le verrou (app ou commande en ligne).
export const withLock = async <T>(work: () => Promise<T>): Promise<{ value: T } | Busy> => {
  const lock = await invoke<Acquired>('lock_acquire')
  if (lock !== 'taken') return { busyPid: lock.busy.pid, isOwn: lock.busy.own }
  try {
    return { value: await work() }
  } finally {
    await invoke('lock_release')
  }
}

// ---- modifications de la config ----

// Applique un changement à la config telle qu'elle est sur le disque au moment d'écrire, sous le verrou : un
// changement fait entre-temps par la commande en ligne (ou un scan) n'est jamais écrasé.
export const updateConfig = (change: (config: AppConfig) => AppConfig) =>
  withLock(async () => {
    const next = change((await loadConfig()) ?? EMPTY_CONFIG)
    await saveConfig(next)
    return next
  })
