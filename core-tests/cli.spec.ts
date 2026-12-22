// Tests de la commande en ligne : le vrai lanceur bin/git-mod, contre de vrais dépôts git temporaires.
// Lancement : npm run test:core
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { after, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'

import { acquireLock } from '../cli/config'

const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'git-mod')
const sandbox = mkdtempSync(join(tmpdir(), 'git-mod-cli-'))
const gitConfig = join(sandbox, 'gitconfig')
writeFileSync(gitConfig, '[init]\n\tdefaultBranch = main\n[advice]\n\tdetachedHead = false\n')

// Git isolé de la machine ; HOME isolé pour l'import ; config de git-mod dans le bac à sable.
const env = {
  ...process.env,
  HOME: join(sandbox, 'home'),
  GIT_MOD_CONFIG: join(sandbox, 'conf', 'config.json'),
  GIT_CONFIG_GLOBAL: gitConfig,
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'test',
  GIT_AUTHOR_EMAIL: 'test@example.invalid',
  GIT_COMMITTER_NAME: 'test',
  GIT_COMMITTER_EMAIL: 'test@example.invalid',
  NO_COLOR: '1',
}

type Result = { code: number; out: string; err: string }

const exec = (cmd: string, args: string[], cwd?: string) =>
  new Promise<Result>(resolve => {
    execFile(cmd, args, { env, cwd, timeout: 60_000 }, (err, stdout, stderr) => {
      const code = (err as { code?: unknown } | null)?.code
      resolve({ code: typeof code === 'number' ? code : 0, out: stdout, err: stderr })
    })
  })

// stdin n'est pas un terminal ici : une confirmation demandée sans --yes est refusée.
const gitMod = (...args: string[]) => exec(BIN, args)

const sh = async (cwd: string, ...args: string[]) => {
  const res = await exec('git', ['-C', cwd, ...args])
  if (res.code !== 0) throw new Error(`git ${args.join(' ')} : ${res.err}`)
  return res.out.trim()
}

const commit = async (repo: string, file: string, content: string) => {
  writeFileSync(join(repo, file), content)
  await sh(repo, 'add', file)
  await sh(repo, 'commit', '-q', '-m', `modifie ${file}`)
}

const root = join(sandbox, 'www')
const server = join(sandbox, 'server.git')
const seed = join(sandbox, 'seed')
const work = join(root, 'app')

before(async () => {
  mkdirSync(root, { recursive: true })
  await exec('git', ['init', '-q', '--bare', server])
  await exec('git', ['clone', '-q', server, seed])
  await commit(seed, 'config.php', 'base\n')
  await sh(seed, 'push', '-q', 'origin', 'main')
  await sh(seed, 'checkout', '-q', '-b', '1234-ticket')
  await commit(seed, 'ticket.php', 'ticket\n')
  await sh(seed, 'push', '-q', 'origin', '1234-ticket')
  await sh(seed, 'checkout', '-q', 'main')
  await exec('git', ['clone', '-q', server, work])
})

after(() => rmSync(sandbox, { recursive: true, force: true }))

describe('commande en ligne', () => {
  test('sans config : explique comment en créer une', async () => {
    const res = await gitMod('status')
    assert.equal(res.code, 2)
    assert.match(res.err, /git-mod import/)
  })

  test('import de la config du mod Claude Code, sans écraser une config existante', async () => {
    const store = join(sandbox, 'home', '.claude', 'plugins', 'store')
    mkdirSync(store, { recursive: true })
    const repo = { path: work, name: 'app', isIncluded: true, keepsLocal: false, detectedBranch: 'main', detectSource: 'server', manualBranch: '' }
    writeFileSync(join(store, 'git-mod_inline-abc.json'), JSON.stringify({ config: { root, lang: 'fr', repos: [repo], scannedAt: '' } }))
    const res = await gitMod('import')
    assert.equal(res.code, 0, res.err)
    assert.match(res.out, /1 dépôt\(s\) repris/)
    assert.equal(JSON.parse(readFileSync(env.GIT_MOD_CONFIG, 'utf8')).roots[0].repos[0].path, work)
    const again = await gitMod('import')
    assert.equal(again.code, 1)
    assert.match(again.err, /--yes/)
  })

  test('scan, puis état : le dépôt est sur sa branche par défaut', async () => {
    const scan = await gitMod('scan', `${root}/`)
    assert.equal(scan.code, 0, scan.err)
    assert.match(scan.out, /1 dépôt\(s\) trouvé\(s\)/)
    const status = await gitMod()
    assert.equal(status.code, 0, status.err)
    assert.match(status.out, /✓ app\s+main/)
  })

  test('bascule sur une branche du serveur, puis retour aux branches par défaut', async () => {
    const sw = await gitMod('switch', '1234-ticket')
    assert.equal(sw.code, 0, sw.err)
    assert.equal(await sh(work, 'branch', '--show-current'), '1234-ticket')
    // Hors branche par défaut : l'état le signale avec le code 1.
    assert.equal((await gitMod('status')).code, 1)
    const back = await gitMod('defaults')
    assert.equal(back.code, 0, back.err)
    assert.equal(await sh(work, 'branch', '--show-current'), 'main')
  })

  test('branches fusionnées : rien n\'est supprimé sans confirmation', async () => {
    await sh(work, 'branch', 'vieux-ticket')
    const list = await gitMod('merged')
    assert.match(list.out, /vieux-ticket/)
    const refused = await gitMod('merged', '--delete')
    assert.equal(refused.code, 1)
    assert.match(refused.err, /--yes/)
    assert.equal(await sh(work, 'branch', '--list', 'vieux-ticket'), 'vieux-ticket')
    const done = await gitMod('merged', '--delete', '--yes')
    assert.equal(done.code, 0, done.err)
    assert.equal(await sh(work, 'branch', '--list', 'vieux-ticket'), '')
  })

  test('alignement d\'un dépôt divergent, avec sauvegarde de la version locale', async () => {
    await commit(seed, 'serveur.php', 'serveur\n')
    await sh(seed, 'push', '-q')
    await commit(work, 'local.php', 'local\n')
    const refused = await gitMod('align')
    assert.equal(refused.code, 1)
    assert.match(refused.out, /backup\/<branche>-local-<date>/)
    const done = await gitMod('align', '-y')
    assert.equal(done.code, 0, done.err)
    assert.match(done.out, /aligné, ancienne version dans backup\/main-local-/)
    assert.equal(existsSync(join(work, 'serveur.php')), true)
    assert.match(await sh(work, 'branch', '--list', 'backup/*'), /backup\/main-local-/)
  })

  test('une seule action à la fois ; un verrou laissé par un processus mort est repris', async () => {
    const lock = join(dirname(env.GIT_MOD_CONFIG), 'lock')
    // Le processus de test est vivant : il tient le verrou.
    writeFileSync(lock, String(process.pid))
    const busy = await gitMod('defaults')
    assert.equal(busy.code, 1)
    assert.match(busy.err, new RegExp(`processus ${process.pid}`))
    // Le message donne le chemin du verrou à supprimer si aucune action ne tourne.
    assert.match(busy.err, new RegExp(`supprime le verrou : ${lock}`))
    // Pid d'un processus qui n'existe plus.
    writeFileSync(lock, '999999999')
    const res = await gitMod('defaults')
    assert.equal(res.code, 0, res.err)
    assert.equal(existsSync(lock), false)
  })

  test('erreurs d\'usage', async () => {
    assert.equal((await gitMod('inconnue')).code, 2)
    const sw = await gitMod('switch')
    assert.equal(sw.code, 2)
    assert.match(sw.err, /git-mod switch <branche>/)
    // Nom invalide : refusé par le cœur, aucune commande git lancée.
    const bad = await gitMod('switch', 'a..b')
    assert.match(bad.out, /Nom de branche invalide/)
  })
  test('config illisible : seuls scan et import la remplacent, et seulement avec --yes', async () => {
    writeFileSync(env.GIT_MOD_CONFIG, '{ "repos": [')
    const status = await gitMod('status')
    assert.equal(status.code, 2)
    assert.match(status.err, /Config illisible/)
    assert.match(status.err, /git-mod scan <dossier> --yes/)
    // Sans --yes, le fichier (peut-être juste mal édité) n'est pas touché.
    assert.equal((await gitMod('scan', root)).code, 2)
    assert.equal(readFileSync(env.GIT_MOD_CONFIG, 'utf8'), '{ "repos": [')
    const rebuilt = await gitMod('scan', root, '--yes')
    assert.equal(rebuilt.code, 0, rebuilt.err)
    // L'ancien fichier est gardé à côté, pour retrouver ses réglages.
    assert.match(rebuilt.out, /copiée dans .*config\.json\.bak/)
    assert.equal(readFileSync(`${env.GIT_MOD_CONFIG}.bak`, 'utf8'), '{ "repos": [')
    assert.equal(JSON.parse(readFileSync(env.GIT_MOD_CONFIG, 'utf8')).roots[0].repos[0].path, work)
    // import --yes répare aussi.
    writeFileSync(env.GIT_MOD_CONFIG, 'pas du json')
    assert.equal((await gitMod('import', '--yes')).code, 0)
    assert.equal(readFileSync(`${env.GIT_MOD_CONFIG}.bak`, 'utf8'), 'pas du json')
    assert.equal((await gitMod('status')).code, 0)
  })
})

describe('plusieurs racines', () => {
  const root2 = join(sandbox, 'dev')
  const tool = join(root2, 'outil')

  before(async () => {
    mkdirSync(root2, { recursive: true })
    await exec('git', ['clone', '-q', server, tool])
  })

  test('ajout d\'une racine, actions sur une racine ou sur toutes', async () => {
    const add = await gitMod('roots', 'add', `${root2}/`)
    assert.equal(add.code, 0, add.err)
    const roots = await gitMod('roots')
    assert.match(roots.out, new RegExp(`${root}\\s`))
    assert.match(roots.out, new RegExp(`${root2}\\s+1 suivi\\(s\\) sur 1 dépôt`))
    const one = await gitMod('status', '--root', root2)
    assert.match(one.out, /outil/)
    assert.doesNotMatch(one.out, /\bapp\b/)
    const all = await gitMod('status')
    assert.match(all.out, /outil/)
    assert.match(all.out, /\bapp\b/)
    // Option sans valeur : erreur, jamais une action élargie à toutes les racines.
    for (const args of [['merged', '--delete', '-r'], ['pull', '--root=']]) {
      const res = await gitMod(...args)
      assert.equal(res.code, 2, args.join(' '))
      assert.match(res.err, /Indique la racine après --root/)
    }
    const noFolder = await gitMod('roots', 'add')
    assert.equal(noFolder.code, 2)
    assert.match(noFolder.err, /git-mod roots add <dossier>/)
    const unknown = await gitMod('status', `--root=${join(sandbox, 'ailleurs')}`)
    assert.equal(unknown.code, 2)
    assert.match(unknown.err, /Racine inconnue/)
  })

  test('scan sans dossier : rescanne toutes les racines', async () => {
    const res = await gitMod('scan')
    assert.equal(res.code, 0, res.err)
    assert.match(res.out, new RegExp(`${root} : 1 dépôt`))
    assert.match(res.out, new RegExp(`${root2} : 1 dépôt`))
  })

  test('retirer une racine l\'oublie sans rien supprimer sur le disque', async () => {
    const res = await gitMod('roots', 'remove', root2)
    assert.equal(res.code, 0, res.err)
    assert.match(res.out, /rien n'a été supprimé/)
    assert.doesNotMatch((await gitMod('roots')).out, new RegExp(root2))
    assert.equal(existsSync(join(tool, '.git')), true)
    assert.equal((await gitMod('roots', 'remove', root2)).code, 2)
  })

  test('une config à une seule racine (version précédente) est reprise puis réécrite au nouveau format', async () => {
    const repo = { path: work, name: 'app', isIncluded: true, keepsLocal: true, detectedBranch: 'main', detectSource: 'server', manualBranch: '' }
    writeFileSync(env.GIT_MOD_CONFIG, JSON.stringify({ root, lang: 'fr', repos: [repo], scannedAt: '' }))
    assert.match((await gitMod('roots')).out, new RegExp(root))
    assert.equal((await gitMod('scan')).code, 0)
    const saved = JSON.parse(readFileSync(env.GIT_MOD_CONFIG, 'utf8'))
    assert.equal(saved.version, 2)
    assert.equal(saved.roots[0].path, root)
    // Le réglage du dépôt a survécu à la conversion et au scan.
    assert.equal(saved.roots[0].repos[0].keepsLocal, true)
  })
})

describe('verrou', () => {
  const configFile = join(sandbox, 'lock-case', 'config.json')
  const lockFile = join(sandbox, 'lock-case', 'lock')

  test('une seule prise à la fois, même dans un seul processus', () => {
    const first = acquireLock(configFile)
    assert.ok('release' in first)
    assert.equal(readFileSync(lockFile, 'utf8'), String(process.pid))
    const second = acquireLock(configFile)
    assert.ok('busyPid' in second && second.busyPid === String(process.pid) && second.path === lockFile)
    first.release()
    assert.equal(existsSync(lockFile), false)
    const third = acquireLock(configFile)
    assert.ok('release' in third)
    third.release()
  })

  test('un verrou vide est repris s\'il est ancien, respecté s\'il vient d\'être créé', () => {
    // Tout juste créé : peut-être une ancienne version qui n'a pas encore écrit son pid.
    writeFileSync(lockFile, '')
    const fresh = acquireLock(configFile)
    assert.ok('busyPid' in fresh && fresh.busyPid === '?')
    // Vide depuis une minute : laissé par un processus interrompu.
    const old = new Date(Date.now() - 60_000)
    utimesSync(lockFile, old, old)
    const lock = acquireLock(configFile)
    assert.ok('release' in lock)
    assert.equal(readFileSync(lockFile, 'utf8'), String(process.pid))
    lock.release()
  })

  test('libérer ne retire jamais le verrou posé par un autre processus', () => {
    const lock = acquireLock(configFile)
    assert.ok('release' in lock)
    // Un autre processus a repris le verrou entre-temps.
    writeFileSync(lockFile, '424242')
    lock.release()
    assert.equal(readFileSync(lockFile, 'utf8'), '424242')
    rmSync(lockFile)
  })

  test('plusieurs processus qui reprennent tour à tour un verrou mort ne sont jamais deux à la fois', async () => {
    const log = join(sandbox, 'lock-case', 'sections.log')
    mkdirSync(dirname(lockFile), { recursive: true })
    writeFileSync(lockFile, '999999999')
    const worker = join(dirname(fileURLToPath(import.meta.url)), 'lock-worker.ts')
    const loader = join(dirname(fileURLToPath(import.meta.url)), '..', 'node', 'register.mjs')
    const runs = Array.from({ length: 16 }, () =>
      exec(process.execPath, ['--disable-warning=ExperimentalWarning', '--import', loader, worker, configFile, log]),
    )
    const codes = (await Promise.all(runs)).map(r => r.code)
    assert.deepEqual(codes, Array(16).fill(0))
    const lines = readFileSync(log, 'utf8').trim().split('\n')
    assert.equal(lines.length, 32)
    // Chaque entrée est suivie de la sortie du même processus : aucune section ne se chevauche.
    for (let i = 0; i < lines.length; i += 2) {
      const [, pid] = (lines[i] ?? '').split(' ')
      assert.equal(lines[i], `start ${pid}`)
      assert.equal(lines[i + 1], `end ${pid}`)
    }
    rmSync(log)
    rmSync(lockFile, { force: true })
  })

  test('aucun fichier temporaire ne reste à côté du verrou', () => {
    writeFileSync(lockFile, '999999999')
    const lock = acquireLock(configFile)
    assert.ok('release' in lock)
    lock.release()
    assert.deepEqual(readdirSync(dirname(lockFile)), [])
  })
})
