// Tests du cœur contre de vrais dépôts git, créés dans un dossier temporaire : un dépôt nu joue le serveur.
// Lancement : npm run test:core (node --import ./node/register.mjs --test core-tests/core.spec.ts)
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, beforeEach, describe, test } from 'node:test'
import assert from 'node:assert/strict'

import type { RepoConf } from '../types'
import * as actions from '../core/actions'
import { NOT_RUN, SSH, TIMED_OUT, isNetworkFailure } from '../core/repo'
import type { Ctx, RunResult } from '../core/env'
import { texts } from '../core/i18n'
import { isRootTooBroad, keepSettings, normalizeRoot, scanRepos, withManualBranch } from '../core/scan'
import { addRoot, parseAppConfig, removeRoot, trackedRepos, updateRepo, withScan } from '../core/roots'
import { filterHelp, helpSections } from '../app/src/helpContent'

const sandbox = mkdtempSync(join(tmpdir(), 'git-mod-core-'))

// Git isolé de la config de la machine : identité fixe, branche initiale main, pas de config globale ni système.
const gitConfig = join(sandbox, 'gitconfig')
writeFileSync(gitConfig, '[init]\n\tdefaultBranch = main\n[advice]\n\tdetachedHead = false\n')
Object.assign(process.env, {
  GIT_CONFIG_GLOBAL: gitConfig,
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'test',
  GIT_AUTHOR_EMAIL: 'test@example.invalid',
  GIT_COMMITTER_NAME: 'test',
  GIT_COMMITTER_EMAIL: 'test@example.invalid',
  GIT_TERMINAL_PROMPT: '0',
})

const run = (argv: readonly string[], init?: { timeoutMs?: number }) =>
  new Promise<RunResult>((resolve, reject) => {
    execFile(argv[0] as string, argv.slice(1), { timeout: init?.timeoutMs ?? 30_000 }, (err, stdout, stderr) => {
      const code = (err as { code?: unknown } | null)?.code
      if (err && typeof code !== 'number') return reject(err)
      resolve({ exitCode: typeof code === 'number' ? code : 0, stdout, stderr })
    })
  })

const ctx: Ctx = { run, exists: async path => existsSync(path), t: texts('fr') }

const sh = async (cwd: string, ...args: string[]) => {
  const res = await run(['git', '-C', cwd, ...args])
  if (res.exitCode !== 0) throw new Error(`git ${args.join(' ')} : ${res.stderr}`)
  return res.stdout.trim()
}

const commit = async (repo: string, file: string, content: string, message = `modifie ${file}`) => {
  writeFileSync(join(repo, file), content)
  await sh(repo, 'add', file)
  await sh(repo, 'commit', '-q', '-m', message)
}

let n = 0
// Un « serveur » (dépôt nu) avec un premier commit sur main, et un clone de travail.
const setup = async () => {
  const dir = join(sandbox, `case-${++n}`)
  const server = join(dir, 'server.git')
  const seed = join(dir, 'seed')
  const work = join(dir, 'work', 'app')
  mkdirSync(join(dir, 'work'), { recursive: true })
  await run(['git', 'init', '-q', '--bare', server])
  await run(['git', 'clone', '-q', server, seed])
  await commit(seed, 'config.php', 'base\n', 'premier commit')
  await sh(seed, 'push', '-q', 'origin', 'main')
  await run(['git', 'clone', '-q', server, work])
  const repo: RepoConf = {
    path: work,
    name: 'app',
    isIncluded: true,
    keepsLocal: false,
    detectedBranch: 'main',
    detectSource: 'server',
    manualBranch: '',
  }
  return { dir, server, seed, work, repo }
}

after(() => rmSync(sandbox, { recursive: true, force: true }))

describe('état et mise à jour', () => {
  test('un clone propre sur sa branche par défaut est signalé à jour', async () => {
    const { repo } = await setup()
    const out = await actions.showStatus(ctx, [repo])
    assert.equal(out.message, ctx.t.allClean)
    assert.equal(out.rows[0]?.isOk, true)
    assert.equal(out.rows[0]?.text, 'main')
  })

  test('un commit du serveur rend le dépôt « en retard »', async () => {
    const { repo, seed } = await setup()
    await commit(seed, 'readme.md', 'nouveau\n')
    await sh(seed, 'push', '-q')
    const out = await actions.showStatus(ctx, [repo])
    assert.equal(out.rows[0]?.isOk, false)
    assert.match(out.rows[0]?.note ?? '', /1 en retard/)
  })

  test('le pull garde les modifs locales, sans les mettre dans l\'index', async () => {
    const { repo, seed, work } = await setup()
    await commit(seed, 'readme.md', 'nouveau\n')
    await sh(seed, 'push', '-q')
    writeFileSync(join(work, 'config.php'), 'config de dev\n')
    const out = await actions.pullCurrent(ctx, [{ ...repo, keepsLocal: true }])
    assert.equal(out.message, ctx.t.allUpToDate)
    assert.equal(readFileSync(join(work, 'readme.md'), 'utf8'), 'nouveau\n')
    assert.equal(readFileSync(join(work, 'config.php'), 'utf8'), 'config de dev\n')
    assert.equal(await sh(work, 'diff', '--cached', '--name-only'), '')
    assert.equal(await sh(work, 'stash', 'list'), '')
  })

  test('en cas de conflit au retour des modifs locales, les fichiers sans conflit ne restent pas dans l\'index', async () => {
    const { repo, seed, work } = await setup()
    await commit(seed, 'autre.php', 'base\n')
    await sh(seed, 'push', '-q')
    await sh(work, 'pull', '-q')
    await commit(seed, 'config.php', 'version serveur\n')
    await sh(seed, 'push', '-q')
    writeFileSync(join(work, 'config.php'), 'config de dev\n')
    writeFileSync(join(work, 'autre.php'), 'modif locale\n')
    const out = await actions.pullCurrent(ctx, [{ ...repo, keepsLocal: true }])
    assert.match(out.rows[0]?.note ?? '', /conflit en réappliquant les modifs locales : config\.php/)
    assert.equal(readFileSync(join(work, 'autre.php'), 'utf8'), 'modif locale\n')
    assert.doesNotMatch(await sh(work, 'diff', '--cached', '--name-only'), /autre\.php/)
  })

  test('sans « garder les modifs locales », un dépôt modifié n\'est pas changé de branche', async () => {
    const { repo, seed, work } = await setup()
    await sh(seed, 'switch', '-q', '-c', 'ticket')
    await sh(seed, 'push', '-q', 'origin', 'ticket')
    writeFileSync(join(work, 'config.php'), 'config de dev\n')
    const out = await actions.switchBranch(ctx, [repo], 'ticket')
    assert.match(out.rows[0]?.note ?? '', new RegExp(ctx.t.dirtySkipped))
    assert.equal(await sh(work, 'branch', '--show-current'), 'main')
  })
})

describe('bascule de branche', () => {
  test('bascule les seuls dépôts qui ont la branche, et la relie au serveur', async () => {
    const a = await setup()
    const b = await setup()
    await sh(a.seed, 'switch', '-q', '-c', '1234-ticket')
    await commit(a.seed, 'feature.php', 'x\n')
    await sh(a.seed, 'push', '-q', 'origin', '1234-ticket')
    const out = await actions.switchBranch(ctx, [a.repo, { ...b.repo, name: 'autre' }], '1234-ticket')
    assert.equal(out.rows.length, 1)
    assert.equal(out.message, ctx.t.onBranch(1, '1234-ticket'))
    assert.equal(await sh(a.work, 'rev-parse', '--abbrev-ref', '@{u}'), 'origin/1234-ticket')
    assert.equal(await sh(b.work, 'branch', '--show-current'), 'main')
  })

  test('ne recrée pas une branche supprimée en local et sur le serveur', async () => {
    const { repo, seed, work } = await setup()
    await sh(seed, 'push', '-q', 'origin', 'HEAD:refs/heads/ticket')
    await sh(work, 'fetch', '-q')
    await sh(seed, 'push', '-q', 'origin', '--delete', 'ticket')
    const out = await actions.switchBranch(ctx, [repo], 'ticket')
    assert.equal(out.message, ctx.t.noRepoHas('ticket'))
    assert.equal(await sh(work, 'branch', '--show-current'), 'main')
  })

  test('refuse un nom de branche qui ressemble à une option', async () => {
    const { repo } = await setup()
    const out = await actions.switchBranch(ctx, [repo], '--force')
    assert.equal(out.message, ctx.t.invalidBranch)
  })

  test('remet chaque dépôt sur sa branche par défaut', async () => {
    const { repo, work } = await setup()
    await sh(work, 'switch', '-q', '-c', 'travail')
    const out = await actions.toDefaults(ctx, [repo])
    assert.equal(out.message, ctx.t.allOnDefault)
    assert.equal(await sh(work, 'branch', '--show-current'), 'main')
  })
})

describe('branches fusionnées', () => {
  test('trouve puis supprime les branches fusionnées, jamais les protégées ni la courante', async () => {
    const { repo, work } = await setup()
    for (const b of ['fini-1', 'fini-2', 'develop']) await sh(work, 'branch', b)
    await sh(work, 'switch', '-q', '-c', 'en-cours')
    const found = await actions.findMerged(ctx, [repo])
    assert.deepEqual(found.cleanup?.[0]?.branches.sort(), ['fini-1', 'fini-2'])
    const out = await actions.deleteMerged(ctx, found.cleanup ?? [])
    assert.equal(out.message, ctx.t.deletedTotal(2, 0))
    assert.deepEqual((await sh(work, 'branch', '--format=%(refname:short)')).split('\n').sort(), ['develop', 'en-cours', 'main'])
  })

  test('ne supprime pas une branche qui a reçu un commit depuis la recherche', async () => {
    const { repo, work } = await setup()
    await sh(work, 'branch', 'fini')
    const found = await actions.findMerged(ctx, [repo])
    await sh(work, 'switch', '-q', 'fini')
    await commit(work, 'nouveau.php', 'x\n')
    await sh(work, 'switch', '-q', 'main')
    const out = await actions.deleteMerged(ctx, found.cleanup ?? [])
    assert.equal(out.rows[0]?.isOk, false)
    assert.match(await sh(work, 'branch'), /fini/)
  })
})

describe('alignement sur le serveur', () => {
  let c: Awaited<ReturnType<typeof setup>>
  beforeEach(async () => {
    c = await setup()
    await commit(c.seed, 'serveur.php', 'serveur\n')
    await sh(c.seed, 'push', '-q')
    await commit(c.work, 'local.php', 'local\n')
  })

  test('sauvegarde la branche locale divergente puis la remet sur le serveur', async () => {
    const status = await actions.showStatus(ctx, [c.repo])
    assert.equal(status.rows[0]?.isDiverged, true)
    const localHead = await sh(c.work, 'rev-parse', 'HEAD')
    const out = await actions.alignDiverged(ctx, [c.repo])
    assert.equal(out.message, ctx.t.alignedTotal(1))
    assert.equal(await sh(c.work, 'rev-parse', 'HEAD'), await sh(c.work, 'rev-parse', '@{u}'))
    const backup = await sh(c.work, 'branch', '--list', 'backup/*', '--format=%(refname:short)')
    assert.match(backup, /^backup\/main-local-\d{8}-\d{6}$/)
    assert.equal(await sh(c.work, 'rev-parse', backup), localHead)
  })

  test('n\'aligne pas quand un fichier non suivi serait écrasé', async () => {
    writeFileSync(join(c.work, 'serveur.php'), 'à moi\n')
    const out = await actions.alignDiverged(ctx, [c.repo])
    assert.equal(out.rows[0]?.isOk, false)
    assert.equal(readFileSync(join(c.work, 'serveur.php'), 'utf8'), 'à moi\n')
    assert.equal(await sh(c.work, 'branch', '--list', 'backup/*'), '')
  })
})

describe('serveur injoignable ou commande bloquée', () => {
  // Contexte où les commandes réseau d'un dépôt n'aboutissent jamais : ctx.run lève, comme $.process.run au délai.
  const hanging = (path: string): Ctx => ({
    ...ctx,
    run: (argv, init) =>
      argv.includes(path) && (argv.includes('fetch') || argv.includes('pull'))
        ? Promise.reject(new Error('$.process.run(git) aborted: still running after 120000ms'))
        : run(argv, init),
  })

  test('un dépôt bloqué n\'arrête pas l\'action sur les autres, et il est laissé tel quel', async () => {
    const a = await setup()
    const b = await setup()
    await sh(a.work, 'checkout', '-q', '-b', 'ticket')
    await sh(b.work, 'checkout', '-q', '-b', 'ticket')
    const repos = [a.repo, { ...b.repo, name: 'bloque' }]
    const out = await actions.toDefaults(hanging(b.work), repos)
    assert.equal(out.rows.length, 2)
    assert.equal(await sh(a.work, 'branch', '--show-current'), 'main')
    assert.equal(await sh(b.work, 'branch', '--show-current'), 'ticket')
    const blocked = out.rows.find(r => r.name === 'bloque')
    assert.equal(blocked?.isOk, false)
    assert.match(blocked?.note ?? '', /serveur injoignable, dépôt laissé tel quel : commande interrompue/)
    // L'état signale le dépôt sans planter.
    const status = await actions.showStatus(hanging(b.work), repos)
    assert.match(status.rows.find(r => r.name === 'bloque')?.note ?? '', /serveur injoignable/)
  })

  test('un pull bloqué réapplique quand même les modifs locales mises de côté', async () => {
    const { repo, work } = await setup()
    writeFileSync(join(work, 'config.php'), 'modif locale\n')
    const keep = { ...repo, keepsLocal: true }
    const out = await actions.pullCurrent(hanging(work), [keep])
    assert.equal(out.rows[0]?.isOk, false)
    assert.equal(readFileSync(join(work, 'config.php'), 'utf8'), 'modif locale\n')
    assert.equal(await sh(work, 'stash', 'list'), '')
  })

  test('les branches fusionnées ne sont pas cherchées sur un dépôt au serveur injoignable', async () => {
    const { repo, work } = await setup()
    await sh(work, 'branch', 'vieux-ticket')
    const out = await actions.findMerged(hanging(work), [repo])
    assert.deepEqual(out.cleanup, [])
    assert.match(out.message, /1 dépôt\(s\) non récupéré\(s\) depuis le serveur ignoré\(s\)/)
  })
})

describe('échec de récupération qui ne vient pas du réseau', () => {
  test('sans remote origin : la branche par défaut est remise quand même, avec une note neutre', async () => {
    const { repo, work } = await setup()
    await sh(work, 'checkout', '-q', '-b', 'ticket')
    await sh(work, 'remote', 'remove', 'origin')
    const out = await actions.toDefaults(ctx, [repo])
    assert.equal(await sh(work, 'branch', '--show-current'), 'main')
    assert.match(out.rows[0]?.note ?? '', /récupération impossible/)
    assert.doesNotMatch(out.rows[0]?.note ?? '', /injoignable/)
  })

  test('classement des échecs : seuls le réseau et le délai dépassé comptent comme « injoignable »', () => {
    const res = (exitCode: number, stderr: string) => ({ exitCode, stdout: '', stderr })
    assert.equal(isNetworkFailure(res(TIMED_OUT, 'commande interrompue')), true)
    assert.equal(isNetworkFailure(res(NOT_RUN, 'commande interrompue : spawn git ENOENT')), false)
    assert.equal(isNetworkFailure(res(128, 'error: RPC failed; HTTP 502 curl 22 The requested URL returned error: 502')), true)
    assert.equal(isNetworkFailure(res(128, 'fatal: the remote end hung up unexpectedly')), true)
    assert.equal(isNetworkFailure(res(128, 'ssh: connect to host git.example.invalid port 22: Network is unreachable')), true)
    assert.equal(isNetworkFailure(res(128, "fatal: unable to access 'https://x.invalid/r.git/': Could not resolve host: x.invalid")), true)
    assert.equal(isNetworkFailure(res(128, 'git@example.invalid: Permission denied (publickey).')), false)
    assert.equal(isNetworkFailure(res(128, "fatal: 'origin' does not appear to be a git repository")), false)
    assert.equal(isNetworkFailure(res(128, "fatal: unable to access 'https://x.invalid/r.git/': The requested URL returned error: 403")), false)
  })

  test('délai dépassé ou git introuvable : seul le premier compte comme « injoignable »', async () => {
    const { repo, work } = await setup()
    await sh(work, 'checkout', '-q', '-b', 'ticket')
    const failing = (message: string): Ctx => ({
      ...ctx,
      run: (argv, init) => (argv.includes('fetch') ? Promise.reject(new Error(message)) : run(argv, init)),
    })
    const timedOut = await actions.toDefaults(failing('$.process.run(git) aborted: still running after 120000ms'), [repo])
    assert.match(timedOut.rows[0]?.note ?? '', /injoignable/)
    assert.equal(await sh(work, 'branch', '--show-current'), 'ticket')
    // « timeout » dans un chemin ne doit pas faire croire à un délai dépassé.
    const notRun = await actions.toDefaults(failing('spawn /opt/timeout-tools/git ENOENT'), [repo])
    assert.match(notRun.rows[0]?.note ?? '', /récupération impossible/)
    assert.equal(await sh(work, 'branch', '--show-current'), 'main')
  })

  test('les commandes réseau tournent avec des messages en anglais (LC_ALL=C)', async () => {
    const { repo } = await setup()
    const seen: { argv: readonly string[]; env?: Record<string, string> }[] = []
    const spy: Ctx = { ...ctx, run: (argv, init) => (seen.push({ argv, env: init?.env }), run(argv, init)) }
    await actions.showStatus(spy, [repo])
    const fetch = seen.find(c => c.argv.includes('fetch'))
    assert.equal(fetch?.env?.LC_ALL, 'C')
    // Les autres gardent la langue de l'utilisateur.
    assert.equal(seen.find(c => c.argv.includes('status'))?.env?.LC_ALL, undefined)
  })

  test('git ne pose jamais de question : GIT_TERMINAL_PROMPT=0 est passé à chaque commande', async () => {
    const { repo } = await setup()
    const envs: (Record<string, string> | undefined)[] = []
    const spy: Ctx = { ...ctx, run: (argv, init) => (envs.push(init?.env), run(argv, init)) }
    await actions.showStatus(spy, [repo])
    assert.ok(envs.length > 0)
    assert.ok(envs.every(e => e?.GIT_TERMINAL_PROMPT === '0'))
  })
})

describe('scan et réglages', () => {
  let c: Awaited<ReturnType<typeof setup>>
  before(async () => {
    c = await setup()
    // Un dépôt imbriqué dans vendor ne doit pas être trouvé.
    await run(['git', 'clone', '-q', c.server, join(c.work, 'vendor', 'lib')])
  })

  test('trouve les dépôts, détecte la branche du serveur et garde les réglages connus', async () => {
    const root = join(c.dir, 'work')
    const known = [{ ...c.repo, isIncluded: false, keepsLocal: true }]
    const res = await scanRepos(ctx, `${root}/`, known)
    assert.equal(res.found?.root, root)
    assert.equal(res.found?.repos.length, 1)
    const repo = res.found?.repos[0]
    assert.equal(repo?.name, 'app')
    assert.equal(repo?.detectedBranch, 'main')
    assert.equal(repo?.detectSource, 'server')
    assert.equal(repo?.isIncluded, false)
    assert.equal(repo?.keepsLocal, true)
    assert.equal(res.message, ctx.t.scanned(1, 0))
  })

  test('hors réseau : la branche du serveur déjà connue reste, un nouveau dépôt prend la branche connue en local', async () => {
    const root = join(c.dir, 'work')
    // Le serveur ne répond pas : ls-remote échoue, comme sans réseau ou sans agent SSH.
    const offline: Ctx = {
      ...ctx,
      run: (argv, init) =>
        argv.includes('ls-remote') ? Promise.resolve({ exitCode: 128, stdout: '', stderr: 'fatal: injoignable' }) : run(argv, init),
    }
    const known = [{ ...c.repo, detectedBranch: 'develop', detectSource: 'server' as const }]
    const kept = (await scanRepos(offline, root, known)).found?.repos[0]
    assert.equal(kept?.detectedBranch, 'develop')
    assert.equal(kept?.detectSource, 'server')
    // Sans valeur connue, repli sur origin/HEAD posé par le clone.
    const fresh = (await scanRepos(offline, root, [])).found?.repos[0]
    assert.equal(fresh?.detectedBranch, 'main')
    assert.equal(fresh?.detectSource, 'local')
  })

  test('keepSettings reprend les réglages lus au moment d\'enregistrer', () => {
    const scanned = { ...c.repo, isIncluded: true, keepsLocal: false, manualBranch: '', detectedBranch: 'main', detectSource: 'server' as const }
    // Pendant le scan, l'utilisateur a exclu le dépôt et choisi de garder ses modifs.
    const current = { ...c.repo, isIncluded: false, keepsLocal: true, manualBranch: 'develop', detectedBranch: 'old', detectSource: 'local' as const }
    const [merged] = keepSettings([scanned], [current])
    assert.equal(merged?.isIncluded, false)
    assert.equal(merged?.keepsLocal, true)
    assert.equal(merged?.manualBranch, 'develop')
    // Une détection plus sûre remplace la valeur connue.
    assert.equal(merged?.detectedBranch, 'main')
    assert.equal(merged?.detectSource, 'server')
    // Un dépôt inconnu est rendu tel quel.
    const other = { ...scanned, path: '/ailleurs' }
    assert.deepEqual(keepSettings([other], [current]), [other])
  })

  test('refuse un chemin relatif ou absent sans rien rendre à enregistrer', async () => {
    assert.deepEqual(await scanRepos(ctx, 'www', []), { message: ctx.t.rootInvalid })
    // Trop large : refusé avant tout parcours du disque.
    assert.deepEqual(await scanRepos(ctx, '/', []), { message: ctx.t.rootTooBroad('/') })
    assert.deepEqual(await scanRepos(ctx, '/home/', []), { message: ctx.t.rootTooBroad('/home') })
    // « .. » est résolu : il ne permet pas de contourner la règle.
    assert.deepEqual(await scanRepos(ctx, '/home/remy/../..', []), { message: ctx.t.rootTooBroad('/') })
    assert.deepEqual(await scanRepos(ctx, '/var/www/..', []), { message: ctx.t.rootTooBroad('/var') })
    const missing = join(c.dir, 'absent')
    assert.deepEqual(await scanRepos(ctx, missing, []), { message: ctx.t.rootMissing(missing) })
  })

  test('branche corrigée à la main', () => {
    assert.equal(withManualBranch(c.repo, ' develop ')?.manualBranch, 'develop')
    assert.equal(withManualBranch(c.repo, 'main')?.manualBranch, '')
    assert.equal(withManualBranch(c.repo, '')?.manualBranch, '')
    assert.equal(withManualBranch(c.repo, 'a..b'), null)
  })
})

describe('config à plusieurs racines', () => {
  const repo = (path: string, over: Partial<RepoConf> = {}): RepoConf => ({
    path, name: path.split('/').at(-1) ?? path, isIncluded: true, keepsLocal: false, detectedBranch: 'main', detectSource: 'server', manualBranch: '', ...over,
  })

  test('une ancienne config à une racine devient une config à une racine', () => {
    const conf = parseAppConfig({ root: '/var/www/', lang: 'en', repos: [repo('/var/www/a')], scannedAt: 'hier' })
    assert.deepEqual(conf, { version: 2, lang: 'en', roots: [{ path: '/var/www', scannedAt: 'hier', repos: [repo('/var/www/a')] }] })
    // Sans dépôt, la racine notée reste (à rescanner) ; sans racine ni dépôt, rien.
    assert.deepEqual(parseAppConfig({ root: '/var/www', repos: [] }).roots, [{ path: '/var/www', scannedAt: '', repos: [] }])
    assert.deepEqual(parseAppConfig({ repos: [] }).roots, [])
    // Ni roots ni repos : pas une config git-mod. Version plus récente : refusée plutôt que dégradée.
    assert.throws(() => parseAppConfig({ autre: 1 }))
    assert.throws(() => parseAppConfig({ version: 3, roots: [] }))
  })

  test('racines relatives ou en double écartées, dépôts mal formés ignorés', () => {
    const conf = parseAppConfig({ roots: [{ path: '/a/', repos: [repo('/a/x'), { path: 1 }] }, { path: '/a' }, { path: 'rel' }] })
    assert.equal(conf.roots.length, 1)
    assert.equal(conf.roots[0]?.repos.length, 1)
  })

  test('racines et dépôts notés avec « . » ou « .. » résolus, racine vide écartée', () => {
    const conf = parseAppConfig({ roots: [
      { path: '/var/www/.', repos: [repo('/var/www/./x', { isIncluded: false }), repo('/..')] },
      { path: '/var/www' },
      { path: '/home/..', repos: [repo('/home/../y')] },
    ] })
    assert.deepEqual(conf.roots.map(r => r.path), ['/var/www'])
    assert.deepEqual(conf.roots[0]?.repos, [repo('/var/www/x', { name: 'x', isIncluded: false })])
  })

  test('ajout, scan qui garde les réglages, retrait', () => {
    let conf = addRoot(parseAppConfig({ roots: [] }), '/dev/')
    assert.deepEqual(conf.roots.map(r => r.path), ['/dev'])
    assert.equal(addRoot(conf, '/dev'), conf)
    conf = withScan(conf, '/dev', [repo('/dev/x')], 't1')
    conf = updateRepo(conf, '/dev/x', r => ({ ...r, isIncluded: false, keepsLocal: true }))
    conf = withScan(conf, '/dev', [repo('/dev/x'), repo('/dev/y')], 't2')
    const root = conf.roots[0]
    assert.equal(root?.scannedAt, 't2')
    assert.deepEqual(root?.repos.map(r => [r.path, r.isIncluded, r.keepsLocal]), [['/dev/x', false, true], ['/dev/y', true, false]])
    // withScan ajoute une racine inconnue.
    assert.equal(withScan(conf, '/autre', [], 't3').roots.length, 2)
    assert.deepEqual(removeRoot(conf, '/dev/').roots, [])
  })

  test('dépôts suivis : par racine ou tous, sans doublon entre racines imbriquées', () => {
    const conf = parseAppConfig({
      roots: [
        { path: '/var/www', repos: [repo('/var/www/a'), repo('/var/www/wp/t'), repo('/var/www/off', { isIncluded: false })] },
        { path: '/var/www/wp', repos: [repo('/var/www/wp/t', { keepsLocal: true })] },
        { path: '/dev', repos: [repo('/dev/x')] },
      ],
    })
    assert.deepEqual(trackedRepos(conf).map(r => r.path), ['/var/www/a', '/var/www/wp/t', '/dev/x'])
    // Les réglages de la première racine l'emportent.
    assert.equal(trackedRepos(conf).find(r => r.path === '/var/www/wp/t')?.keepsLocal, false)
    assert.deepEqual(trackedRepos(conf, '/dev/').map(r => r.path), ['/dev/x'])
    assert.deepEqual(trackedRepos(conf, '/nulle-part'), [])
  })
})

describe('app', () => {
  test('la commande ssh du cœur est celle que l\'app accepte', () => {
    const guard = readFileSync(new URL('../app/src-tauri/src/guard.rs', import.meta.url), 'utf8')
    assert.ok(guard.includes(`pub const SSH: &str = "${SSH}";`), 'SSH différent dans core/repo.ts et app/src-tauri/src/guard.rs')
  })

  test('la recherche de l\'aide ignore majuscules et accents, et retire les sections vides', () => {
    const sections = helpSections(texts('fr'))
    const names = (query: string) => filterHelp(sections, query).flatMap(s => s.entries.map(e => e.name))
    assert.ok(names('FUSION').includes('Branches fusionnées'))
    assert.ok(names('etat').includes('État des dépôts'))
    assert.deepEqual(filterHelp(sections, '  '), sections)
    assert.deepEqual(filterHelp(sections, 'introuvable-xyz'), [])
    assert.deepEqual(filterHelp(sections, 'Ne rien suivre').map(s => s.title), ['Réglages'])
  })
})

describe('racine', () => {
  test('normalisation : « . », « .. » et « / » en trop résolus, chemin relatif laissé tel quel', () => {
    assert.equal(normalizeRoot(' /var/www/ '), '/var/www')
    assert.equal(normalizeRoot('/var//www/./'), '/var/www')
    assert.equal(normalizeRoot('/var/www/x/..'), '/var/www')
    assert.equal(normalizeRoot('/..'), '')
    assert.equal(normalizeRoot('/'), '')
    assert.equal(normalizeRoot('www/'), 'www')
  })

  test('trop large : « / » et un seul niveau ; deux niveaux ou plus acceptés', () => {
    for (const root of ['/', '/home', '/var/', '/home/..', '/var/www/../..']) assert.equal(isRootTooBroad(root), true, root)
    for (const root of ['/var/www', '/home/remy/dev', '/var/www/./', '/home/remy/dev/x/..']) assert.equal(isRootTooBroad(root), false, root)
  })
})
