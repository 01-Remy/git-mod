// Le panneau tel que Claude Code le dessine, sur le terminal et sur le bureau, avec un git simulé :
// le test répond lui-même à $.process.run et $.fs.exists, sous le mod.
// Lancement : claude plugin test .
import { expect, mock, test, type TestBody } from 'claude-code/testing'

const ROOT = '/srv/www'
const APP = `${ROOT}/app`
const PANE = { title: 'Git mod', isFocused: true, bodyColumns: 100, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} } as const

const ok = (stdout = '') => ({ exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false })
const ko = (stderr = '') => ({ ...ok(), exitCode: 1, stderr })

// Un seul dépôt, sur une branche de ticket au départ ; le serveur a main (défaut) et 1234-ticket.
const fakeGit = () => {
  const state = { branch: 'ticket', local: ['main', 'ticket'], remote: ['main', '1234-ticket'], repos: [APP] }
  const answer = (argv: readonly string[]) => {
    if (argv[0] === 'find') return ok(state.repos.map(r => `${r}/.git\n`).join(''))
    // Options « -c clé=valeur » placées avant la commande (ssh des commandes réseau) : sans effet ici.
    const args = argv.slice(3)
    while (args[0] === '-c') args.splice(0, 2)
    const [cmd, ...rest] = args
    if (cmd === 'branch' && rest[0] === '--show-current') return ok(`${state.branch}\n`)
    if (cmd === 'status') return ok('')
    if (cmd === 'rev-list') return ok('0\t0\n')
    if (cmd === 'ls-remote') return ok('ref: refs/heads/main\tHEAD\n')
    if (cmd === 'rev-parse') {
      const ref = rest.at(-1) ?? ''
      const has = ref.startsWith('refs/heads/')
        ? state.local.includes(ref.slice('refs/heads/'.length))
        : state.remote.includes(ref.slice('refs/remotes/origin/'.length))
      return has ? ok('abc\n') : ko()
    }
    if (cmd === 'checkout') {
      const target = rest[0] ?? ''
      if (!state.local.includes(target) && !state.remote.includes(target)) return ko(`error: pathspec '${target}'`)
      if (!state.local.includes(target)) state.local.push(target)
      state.branch = target
      return ok()
    }
    // fetch, pull, branch --set-upstream-to, stash list… : rien à signaler.
    return ok()
  }
  return { state, answer }
}

// Branchements communs : git simulé, dossier racine, placement du panneau et notifications.
const setup = (on: Parameters<TestBody>[1]) => {
  mock.store(on)
  const git = fakeGit()
  on('process.run', async (_$, e) => ({ value: git.answer(e.argv) }))
  on('fs.exists', async (_$, e) => ({ value: e.path === ROOT }))
  on('ui.open', async () => ({ value: { isPlaced: true as const } }))
  on('ui.toast', async () => ({ value: undefined }))
  return git
}

for (const surface of ['terminal', 'desktop'] as const) {
  test(`panneau sur ${surface} : le champ de branche se ferme quand un scan retire le dépôt`, async ($, on) => {
    const git = setup(on)
    await $.command.run({ command: 'git-mod', args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 100 } })
    const ui = await $.ui.mount({ plugin: 'git-mod', surface, component: 'Pane', requestId: 'git-mod', props: PANE })
    await ui.input({ key: 'root', text: ROOT })
    await ui.press({ key: 'scan' })

    // Un nom invalide garde le champ ouvert pour être corrigé.
    await ui.press({ key: `br-${APP}` })
    await ui.input({ key: `edit-${APP}`, text: '--force' })
    expect(await ui.find({ key: `edit-${APP}` })).toBeDefined()

    // Le dépôt disparaît au scan suivant, puis revient : le champ ne doit pas se rouvrir tout seul.
    git.state.repos = []
    await ui.press({ key: 'scan' })
    expect(await ui.find({ key: `br-${APP}` })).toBeUndefined()
    git.state.repos = [APP]
    await ui.press({ key: 'scan' })
    expect(await ui.find({ key: `br-${APP}` })).toBeDefined()
    expect(await ui.find({ key: `edit-${APP}` })).toBeUndefined()

    await ui.unmount()
  })

  test(`panneau sur ${surface} : réglages, scan, état, branches par défaut, bascule`, async ($, on) => {
    mock.store(on)
    const git = fakeGit()
    const calls: string[] = []
    on('process.run', async (_$, e) => {
      calls.push(e.argv.join(' '))
      return { value: git.answer(e.argv) }
    })
    on('fs.exists', async (_$, e) => ({ value: e.path === ROOT }))
    // Le test tient lieu de surface : il place le panneau et reçoit les notifications.
    on('ui.open', async () => ({ value: { isPlaced: true as const } }))
    const toasts: string[] = []
    on('ui.toast', async (_$, e) => {
      toasts.push(JSON.stringify(e))
      return { value: undefined }
    })

    // Sans dépôt configuré, la commande ouvre le panneau sur les réglages.
    const opened = await $.command.run({
      command: 'git-mod',
      args: '',
      origin: { kind: 'composer' },
      presentation: { isFullscreen: true, columns: 100 },
    })
    expect(opened.text).toContain('Git mod')
    const ui = await $.ui.mount({ plugin: 'git-mod', surface, component: 'Pane', requestId: 'git-mod', props: PANE })
    expect(await ui.find({ type: 'Text', text: 'Réglages' })).toBeDefined()

    // Dossier, puis scan : le dépôt apparaît avec la branche annoncée par le serveur.
    await ui.input({ key: 'root', text: `${ROOT}/` })
    await ui.press({ key: 'scan' })
    expect(await ui.find({ text: /1 dépôt\(s\) trouvé\(s\), dont 1 nouveau/ })).toBeDefined()
    expect(await ui.find({ key: `inc-${APP}` })).toBeDefined()
    expect(await ui.find({ key: `br-${APP}`, text: 'branche : main (serveur)' })).toBeDefined()

    // État : le dépôt est sur sa branche de ticket, donc hors branche par défaut.
    await ui.press({ key: 'screen' })
    await ui.press({ key: 'status' })
    expect(await ui.find({ type: 'Text', text: /✗ app\s+ticket/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: '1 dépôt(s) hors branche par défaut ou pas à jour' })).toBeDefined()

    // Branches par défaut : retour sur main.
    await ui.press({ key: 'defaults' })
    expect(git.state.branch).toBe('main')
    expect(await ui.find({ type: 'Text', text: /✓ app\s+main/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: 'Tous les dépôts sont sur leur branche par défaut' })).toBeDefined()

    // Bascule sur une branche qui n'existe que sur le serveur : elle est reliée à origin.
    await ui.input({ key: 'branch', text: '1234-ticket' })
    expect(git.state.branch).toBe('1234-ticket')
    expect(calls).toContain(`git -C ${APP} branch -q --set-upstream-to=origin/1234-ticket 1234-ticket`)
    expect(await ui.find({ type: 'Text', text: '1 dépôt(s) sur 1234-ticket' })).toBeDefined()

    // Un nom de branche invalide ne lance aucune commande git.
    const before = calls.length
    await ui.input({ key: 'branch', text: '--force' })
    expect(calls.length).toBe(before)
    expect(await ui.find({ type: 'Text', text: 'Nom de branche invalide' })).toBeDefined()

    // Chaque action terminée prévient par une notification.
    expect(toasts.some(t => t.includes('Branches par défaut'))).toBe(true)

    await ui.unmount()
  })
}
