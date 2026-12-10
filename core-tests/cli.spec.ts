// Tests de la commande en ligne : le vrai lanceur bin/git-mod, contre de vrais dépôts git temporaires.
// Lancement : npm run test:core
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { after, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'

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
    assert.equal(JSON.parse(readFileSync(env.GIT_MOD_CONFIG, 'utf8')).repos[0].path, work)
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
})
