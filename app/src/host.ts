// Ce que l'app fournit au cœur git (../core) : lancer une commande, tester un dossier, lire et écrire la config.
// Les commandes passent par le plugin shell de Tauri, limité à git, find et test (src-tauri/capabilities).
import { BaseDirectory, exists as fsExists, mkdir, readTextFile, rename, writeTextFile } from '@tauri-apps/plugin-fs'
import { Command } from '@tauri-apps/plugin-shell'

import type { RunResult, Runner } from '../../core/env'
import { EMPTY_CONFIG, parseAppConfig } from '../../core/roots'
import type { AppConfig } from '../../core/roots'

const ALLOWED = new Set(['git', 'find', 'test'])

// Comme $.process.run : rend le résultat quel que soit le code de sortie, rejette au délai (après avoir arrêté la
// commande) ou si elle ne peut pas démarrer. « still running after » est le message que le cœur reconnaît.
export const run: Runner = (argv, init) =>
  new Promise<RunResult>((resolve, reject) => {
    const [cmd = '', ...args] = argv
    if (!ALLOWED.has(cmd)) return reject(new Error(`commande non autorisée : ${cmd}`))
    const timeoutMs = init?.timeoutMs ?? 30_000
    const command = Command.create(cmd, args, { env: init?.env })
    const out: string[] = []
    const err: string[] = []
    let timer: ReturnType<typeof setTimeout> | undefined
    command.stdout.on('data', line => out.push(line))
    command.stderr.on('data', line => err.push(line))
    command.on('error', e => {
      clearTimeout(timer)
      reject(new Error(String(e)))
    })
    command.on('close', ({ code }) => {
      clearTimeout(timer)
      // Une commande tuée par un signal n'a pas de code : comme Claude Code, on la lit comme un échec (1).
      resolve({ exitCode: code ?? 1, stdout: out.join('\n'), stderr: err.join('\n') })
    })
    command.spawn().then(
      child => {
        timer = setTimeout(() => {
          void child.kill()
          reject(new Error(`still running after ${timeoutMs}ms`))
        }, timeoutMs)
      },
      e => reject(e instanceof Error ? e : new Error(String(e))),
    )
  })

export const exists = async (path: string) => (await run(['test', '-e', path], { timeoutMs: 5_000 })).exitCode === 0

// ---- config partagée avec la commande en ligne : ~/.config/git-mod/config.json ----

const DIR = 'git-mod'
const FILE = `${DIR}/config.json`
const at = { baseDir: BaseDirectory.Config }

// null si le fichier n'existe pas encore ; lève s'il est illisible (l'app le dit au lieu de l'écraser).
export const loadConfig = async (): Promise<AppConfig | null> =>
  (await fsExists(FILE, at)) ? parseAppConfig(JSON.parse(await readTextFile(FILE, at))) : null

export const loadOrEmpty = async () => (await loadConfig()) ?? EMPTY_CONFIG

// Écriture dans un fichier voisin puis renommage, comme la commande en ligne : jamais de config à moitié écrite.
export const saveConfig = async (config: AppConfig) => {
  await mkdir(DIR, { ...at, recursive: true })
  const tmp = `${FILE}.app.tmp`
  await writeTextFile(tmp, `${JSON.stringify(config, null, 2)}\n`, at)
  await rename(tmp, FILE, { oldPathBaseDir: BaseDirectory.Config, newPathBaseDir: BaseDirectory.Config })
}
