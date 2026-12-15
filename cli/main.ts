// Commande en ligne git-mod : les actions du cœur, sans Claude Code. Lancement : bin/git-mod.
import { execFile } from 'node:child_process'
import { copyFileSync, existsSync } from 'node:fs'
import { createInterface } from 'node:readline/promises'

import type { RepoConf, Row } from '../types'
import * as actions from '../core/actions'
import type { Outcome } from '../core/actions'
import type { Ctx, RunResult } from '../core/env'
import { texts } from '../core/i18n'
import { EMPTY_CONFIG, findRoot, removeRoot, trackedRepos, withScan } from '../core/roots'
import type { AppConfig } from '../core/roots'
import { scanRepos } from '../core/scan'
import { baseOf, now } from '../core/util'
import { acquireLock, claudeStoreFile, configPath, loadConfig, readClaudeStore, saveConfig } from './config'
import { cliTexts } from './texts'

// Codes de sortie : 0 tout va bien, 1 au moins un dépôt à vérifier ou action refusée, 2 erreur d'usage ou de config.
const OK = 0
const TO_CHECK = 1
const USAGE = 2

const run = (argv: readonly string[], init?: { timeoutMs?: number; env?: Record<string, string> }) =>
  new Promise<RunResult>((resolve, reject) => {
    const [cmd = '', ...args] = argv
    // Pas d'invite de mot de passe : sans terminal relié, git attendrait indéfiniment.
    const env = { ...process.env, GIT_TERMINAL_PROMPT: '0', ...init?.env }
    const timeoutMs = init?.timeoutMs ?? 120_000
    execFile(cmd, args, { timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024, env }, (err, stdout, stderr) => {
      const code = (err as { code?: unknown } | null)?.code
      // Arrêtée au délai : le dire, pour que le cœur la classe en « délai dépassé » et pas en autre échec.
      // (Une sortie trop longue tue aussi la commande, mais avec son propre code : ce n'est pas un délai.)
      const isTimeout = !!err && (err as { killed?: boolean }).killed === true && code !== 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'
      if (isTimeout) return reject(new Error(`still running after ${timeoutMs}ms`))
      if (err && typeof code !== 'number') return reject(err)
      resolve({ exitCode: typeof code === 'number' ? code : 0, stdout, stderr })
    })
  })

// ---- affichage ----

const isColor = process.stdout.isTTY && !process.env.NO_COLOR
const paint = (code: number) => (s: string) => (isColor ? `\x1b[${code}m${s}\x1b[0m` : s)
const green = paint(32)
const red = paint(31)
const dim = paint(2)
const bold = paint(1)

const printRows = (rows: Row[]) => {
  const nameWidth = Math.max(0, ...rows.map(r => r.name.length))
  const branchWidth = Math.max(0, ...rows.map(r => r.text.length))
  for (const r of rows) {
    const mark = r.isOk ? green('✓') : red('✗')
    const note = r.note ? `  ${dim(r.note)}` : ''
    console.log(`${mark} ${r.name.padEnd(nameWidth)}  ${r.text.padEnd(branchWidth)}${note}`.trimEnd())
  }
}

const report = (label: string, out: Outcome) => {
  console.log(bold(label))
  printRows(out.rows)
  if (out.rows.length) console.log('')
  console.log(out.message)
  return out.rows.some(r => !r.isOk) ? TO_CHECK : OK
}

// ---- entrée ----

const parseArgs = (input: string[]) => {
  // --root <dossier>, --root=<dossier> ou -r <dossier> : limite l'action à une racine.
  // Sans valeur, l'option est une erreur : l'ignorer élargirait l'action à toutes les racines.
  const argv = [...input]
  let root: string | undefined
  let isRootMissing = false
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] ?? ''
    if (a.startsWith('--root=')) {
      root = a.slice('--root='.length)
      argv.splice(i--, 1)
    } else if (a === '--root' || a === '-r') {
      root = argv[i + 1]
      argv.splice(i--, 2)
    } else continue
    if (!root || root.startsWith('-')) isRootMissing = true
  }
  const flags = new Set(argv.filter(a => a.startsWith('-')))
  const words = argv.filter(a => !a.startsWith('-'))
  return {
    root,
    isRootMissing,
    command: words[0] ?? 'status',
    rest: words.slice(1),
    isYes: flags.has('-y') || flags.has('--yes'),
    isDelete: flags.has('--delete'),
    isHelp: flags.has('-h') || flags.has('--help') || words[0] === 'help',
  }
}

const ask = async (question: string) => {
  const rl = createInterface({ input: process.stdin, output: process.stdout })
  try {
    return await rl.question(question)
  } finally {
    rl.close()
  }
}

// ---- programme ----

const main = async (argv: string[]): Promise<number> => {
  const args = parseArgs(argv)
  const file = configPath()
  let stored: AppConfig | null = null
  // Config illisible : seuls scan et import, qui la reconstruisent, peuvent passer outre, et seulement avec --yes,
  // pour ne pas écraser sans le vouloir un fichier édité à la main qui n'aurait qu'une faute de frappe.
  let broken = ''
  try {
    stored = loadConfig(file)
  } catch (err) {
    broken = err instanceof Error ? err.message : String(err)
  }
  if (broken) {
    const canRebuild = (args.command === 'scan' || args.command === 'import') && args.isYes
    if (!canRebuild && !args.isHelp && args.command !== 'config') {
      console.error(cliTexts('fr').badConfig(file, broken))
      return USAGE
    }
  }
  const conf = stored ?? EMPTY_CONFIG
  const c = cliTexts(conf.lang)
  const ctx: Ctx = { run, exists: async path => existsSync(path), t: texts(conf.lang) }
  const { t } = ctx

  if (args.isHelp) {
    console.log(c.usage)
    return OK
  }
  if (args.isRootMissing) {
    console.error(c.missingRootValue)
    return USAGE
  }

  // Confirmation d'une action qui supprime ou réécrit : --yes, sinon une question au terminal.
  const confirmed = async () => {
    if (args.isYes) return true
    if (!process.stdin.isTTY) {
      console.error(c.needsTty)
      return false
    }
    return c.isYes(await ask(c.confirm))
  }

  // Avant de remplacer une config illisible : une copie, pour retrouver les réglages d'un fichier juste mal édité.
  const backupBroken = () => {
    if (!broken) return
    const backup = `${file}.bak`
    copyFileSync(file, backup)
    console.log(c.backedUp(backup))
  }

  // Une action qui modifie des dépôts ou la config à la fois, même lancée depuis deux terminaux.
  const locked = async (work: () => Promise<number>) => {
    const lock = acquireLock(file)
    if ('busyPid' in lock) {
      console.error(c.busy(lock.busyPid, lock.path))
      return TO_CHECK
    }
    try {
      return await work()
    } finally {
      lock.release()
    }
  }

  if (args.command === 'config') {
    console.log(file)
    return OK
  }

  if (args.command === 'import') {
    const from = args.rest[0] ?? claudeStoreFile()
    if (!from || !existsSync(from)) {
      console.error(c.importNotFound)
      return USAGE
    }
    if (stored && !args.isYes) {
      console.error(c.importExists(file))
      return TO_CHECK
    }
    return locked(async () => {
      const imported = readClaudeStore(from)
      backupBroken()
      saveConfig(file, imported)
      console.log(c.imported(imported.roots.reduce((n, r) => n + r.repos.length, 0), from, file))
      return OK
    })
  }

  // scan <dossier> (ou roots add <dossier>) : ajoute la racine ou la rescanne. scan seul : rescanne toutes les racines.
  const isAdd = args.command === 'roots' && args.rest[0] === 'add'
  if (args.command === 'scan' || isAdd) {
    const target = isAdd ? args.rest[1] : (args.rest[0] ?? args.root)
    // roots add sans dossier : erreur, pas un rescan de toutes les racines.
    if (isAdd && !target) {
      console.error(c.missingRootToAdd)
      return USAGE
    }
    const targets = target ? [target] : conf.roots.map(r => r.path)
    if (!targets.length) {
      console.error(c.noRoots)
      return USAGE
    }
    return locked(async () => {
      let code = OK
      for (const root of targets) {
        const known = findRoot(conf, root)?.repos ?? []
        const out = await scanRepos(ctx, root, known)
        console.log(targets.length > 1 ? `${root} : ${out.message}` : out.message)
        if (!out.found) {
          code = TO_CHECK
          continue
        }
        // Réglages relus au moment d'enregistrer : une modif du fichier pendant le scan est gardée.
        // Config illisible remplacée avec --yes : on repart d'une config vide.
        const current = (broken ? null : loadConfig(file)) ?? conf
        backupBroken()
        broken = ''
        saveConfig(file, withScan(current, out.found.root, out.found.repos, now()))
      }
      return code
    })
  }

  if (!stored) {
    console.error(c.noConfig(file))
    return USAGE
  }

  if (args.root !== undefined && !findRoot(conf, args.root)) {
    console.error(c.unknownRoot(args.root))
    return USAGE
  }
  const selected = args.root === undefined ? null : findRoot(conf, args.root)
  const shownRoots = selected ? [selected] : conf.roots

  if (args.command === 'roots') {
    if (args.rest[0] === 'remove') {
      const target = args.rest[1]
      if (!target) {
        console.error(c.missingRoot)
        return USAGE
      }
      if (!findRoot(conf, target)) {
        console.error(c.unknownRoot(target))
        return USAGE
      }
      return locked(async () => {
        const current = loadConfig(file) ?? conf
        saveConfig(file, removeRoot(current, target))
        console.log(c.rootRemoved(findRoot(current, target)?.path ?? target))
        return OK
      })
    }
    if (args.rest[0]) {
      console.error(c.unknownCommand(`roots ${args.rest[0]}`))
      return USAGE
    }
    if (!conf.roots.length) console.log(c.noRoots)
    for (const r of conf.roots) {
      const tracked = r.repos.filter(x => x.isIncluded).length
      console.log(`${r.path}  ${dim(c.rootLine(tracked, r.repos.length, r.scannedAt))}`)
    }
    return OK
  }

  if (args.command === 'repos') {
    for (const root of shownRoots) {
      console.log(bold(root.path))
      const width = Math.max(0, ...root.repos.map(r => r.name.length))
      for (const r of root.repos) {
        const source = r.manualBranch ? t.srcManual : r.detectSource === 'server' ? t.srcServer : r.detectSource === 'local' ? t.srcLocal : t.srcUnknown
        const line = `  ${r.name.padEnd(width)}  ${c.branchLine(baseOf(r), source)}  ${dim(c.repoLine(r.isIncluded, r.keepsLocal))}`
        console.log(r.isIncluded ? line : dim(line))
      }
    }
    return OK
  }

  const repos: RepoConf[] = trackedRepos(conf, args.root)
  if (!repos.length) {
    console.error(c.noRepos)
    return USAGE
  }

  switch (args.command) {
    case 'status':
      return report(t.statusLabel, await actions.showStatus(ctx, repos))
    case 'defaults':
      return locked(async () => report(t.defaultsLabel, await actions.toDefaults(ctx, repos)))
    case 'pull':
      return locked(async () => report(t.pullLabel, await actions.pullCurrent(ctx, repos)))
    case 'switch': {
      const branch = args.rest[0]
      if (!branch) {
        console.error(c.missingBranch)
        return USAGE
      }
      return locked(async () => report(t.switchAction(branch), await actions.switchBranch(ctx, repos, branch)))
    }
    case 'merged':
      return locked(async () => {
        const found = await actions.findMerged(ctx, repos)
        console.log(bold(t.mergedAction))
        for (const repo of found.cleanup ?? []) console.log(`${repo.name}  ${dim(`(${repo.base})`)}  ${repo.branches.join(' ')}`)
        if (found.cleanup?.length) console.log('')
        console.log(found.message)
        if (!found.cleanup?.length || !args.isDelete) return OK
        if (!(await confirmed())) {
          console.log(t.cancelled)
          return TO_CHECK
        }
        // Le cœur revérifie chaque branche juste avant de la supprimer.
        return report(t.deleteAction, await actions.deleteMerged(ctx, found.cleanup))
      })
    case 'align':
      return locked(async () => {
        const status = await actions.showStatus(ctx, repos)
        const diverged = status.rows.filter(r => r.isDiverged)
        if (!diverged.length) {
          console.log(c.nothingDiverged)
          return OK
        }
        printRows(diverged)
        console.log(`\n${t.alignWarning}`)
        if (!(await confirmed())) {
          console.log(t.cancelled)
          return TO_CHECK
        }
        const paths = new Set(diverged.map(r => r.path))
        return report(t.alignAction, await actions.alignDiverged(ctx, repos.filter(r => paths.has(r.path))))
      })
    default:
      console.error(c.unknownCommand(args.command))
      return USAGE
  }
}

main(process.argv.slice(2)).then(
  code => {
    process.exitCode = code
  },
  err => {
    console.error(err instanceof Error ? err.message : String(err))
    process.exitCode = USAGE
  },
)
