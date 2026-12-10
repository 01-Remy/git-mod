import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Config, RepoConf, Run, View } from '../types'
import * as actions from '../core/actions'
import type { Outcome } from '../core/actions'
import type { Ctx } from '../core/env'
import { texts } from '../core/i18n'
import type { Texts } from '../core/i18n'
import { keepSettings, normalizeRoot, scanRepos, withManualBranch } from '../core/scan'
import { baseOf, now } from '../core/util'

// Ce module n'est que l'adaptateur Claude Code : état affiché, verrou d'action et panneau.
// La logique git vit dans ../core, qui ne dépend pas de Claude Code.

const PANE = 'git-mod'
const STORE_KEY = 'config'

const DEFAULT_CONFIG: Config = { root: '/var/www', lang: 'fr', repos: [], scannedAt: '' }
const IDLE: Run = { action: '', status: 'idle', finishedAt: '', message: '', rows: [], cleanup: [] }
const DEFAULT_VIEW: View = { screen: 'actions', isHelpShown: false, editing: '', isAlignAsked: false }

// Change le tag quand une forme change : l'ancien état stocké est alors ignoré.
const config = atom({ plugin: 'git-mod', key: 'config' } as const, DEFAULT_CONFIG, { shape: 'config-1' })
const run = atom({ plugin: 'git-mod', key: 'run' } as const, IDLE, { shape: 'run-1' })
const view = atom({ plugin: 'git-mod', key: 'view' } as const, DEFAULT_VIEW, { shape: 'view-1' })

// Au-delà de cette longueur, un chemin de dépôt s'affiche « .../<dossier final> » pour tenir sur une ligne.
const NAME_MAX = 24
// Largeur en dessous de laquelle le nom ne rétrécit plus quand le panneau est étroit.
const NAME_MIN = 12
const displayName = (name: string) =>
  name.length <= NAME_MAX || !name.includes('/') ? name : `.../${name.split('/').at(-1) ?? name}`

const saveConfig = async ($: EngineInterface, change: (c: Config) => Config) => {
  const saved = await update($, config, change)
  await $.store.set(STORE_KEY, saved)
  return saved
}

const t$ = async ($: EngineInterface) => texts((await read($, config)).lang)

const includedRepos = async ($: EngineInterface) => (await read($, config)).repos.filter(r => r.isIncluded)

// Ce que le cœur attend de l'hôte, fourni par le moteur de Claude Code.
const ctxOf = async ($: EngineInterface): Promise<Ctx> => ({
  run: (argv, init) => $.process.run(argv, init),
  exists: path => $.fs.exists(path),
  t: await t$($),
})

// ---- exécution d'une action ----

// Lance une action en empêchant deux actions en même temps. Les boutons et champs l'appellent avec
// `void` : un handler de saisie ou de clic n'a que quelques secondes, une action peut durer plus.
const perform = async ($: EngineInterface, action: string, work: () => Promise<Outcome>) => {
  // Lecture et pose du verrou en une seule écriture : deux appuis rapprochés ne lancent pas deux actions.
  let isBusy = false
  await update($, run, (s): Run => {
    isBusy = s.status === 'running'
    return isBusy ? s : { ...IDLE, action, status: 'running' }
  })
  if (isBusy) return
  let toast = ''
  try {
    const t = await t$($)
    await update($, view, v => ({ ...v, isAlignAsked: false }))
    try {
      const out = await work()
      const failed = out.rows.filter(r => !r.isOk).length
      await update($, run, () => ({ ...IDLE, ...out, action, status: failed ? 'error' : 'done', finishedAt: now() }))
      toast = `${t.title} : ${action} — ${out.message}`
    } catch (err) {
      await update($, run, () => ({ ...IDLE, action, status: 'error', finishedAt: now(), message: t.failure(String(err)) }))
    }
  } finally {
    // Quoi qu'il arrive, le verrou ne reste pas posé : sinon plus aucune action ne se lancerait.
    await update($, run, (s): Run => (s.status === 'running' ? { ...s, status: 'error', finishedAt: now() } : s)).catch(
      () => undefined,
    )
  }
  if (toast) $.ui.toast(toast)
}

// Prépare le contexte du cœur puis lance l'action sous le verrou.
const withCore = async ($: EngineInterface, label: (t: Texts) => string, work: (ctx: Ctx) => Promise<Outcome>) => {
  const ctx = await ctxOf($)
  return perform($, label(ctx.t), () => work(ctx))
}

// ---- actions ----

const showStatus = ($: EngineInterface) =>
  withCore($, t => t.statusLabel, async ctx => actions.showStatus(ctx, await includedRepos($)))

const toDefaults = ($: EngineInterface) =>
  withCore($, t => t.defaultsLabel, async ctx => actions.toDefaults(ctx, await includedRepos($)))

const pullCurrent = ($: EngineInterface) =>
  withCore($, t => t.pullLabel, async ctx => actions.pullCurrent(ctx, await includedRepos($)))

const switchBranch = ($: EngineInterface, branch: string) =>
  withCore($, t => t.switchAction(branch), async ctx => actions.switchBranch(ctx, await includedRepos($), branch))

const findMerged = ($: EngineInterface) =>
  withCore($, t => t.mergedAction, async ctx => actions.findMerged(ctx, await includedRepos($)))

const deleteMerged = async ($: EngineInterface) => {
  // À lire avant perform : il remet l'état à zéro, liste comprise.
  const { cleanup } = await read($, run)
  return withCore($, t => t.deleteAction, ctx => actions.deleteMerged(ctx, cleanup))
}

const alignDiverged = async ($: EngineInterface) => {
  // À lire avant perform, comme pour la suppression.
  const paths = (await read($, run)).rows.filter(r => r.isDiverged).map(r => r.path)
  const repos = (await read($, config)).repos.filter(r => paths.includes(r.path))
  return withCore($, t => t.alignAction, ctx => actions.alignDiverged(ctx, repos))
}

// ---- scan et réglages ----

const scan = ($: EngineInterface, rootInput?: string) =>
  withCore($, t => t.scanAction, async ctx => {
    const conf = await read($, config)
    const { message, found } = await scanRepos(ctx, rootInput ?? conf.root, conf.repos)
    if (found) {
      // Réglages repris de la config du moment, pas de celle lue avant le scan : une case cochée pendant le scan reste.
      await saveConfig($, c => ({ ...c, root: found.root, repos: keepSettings(found.repos, c.repos), scannedAt: now() }))
      // Le dépôt en cours d'édition n'existe plus : son champ ne doit pas rouvrir s'il revient à un scan suivant.
      await update($, view, v => (found.repos.some(r => r.path === v.editing) ? v : { ...v, editing: '' }))
    }
    return { rows: [], message }
  })

// Enregistre le dossier sans scanner : le scan se lance avec le bouton « Scanner ».
const setRoot = ($: EngineInterface, value: string) => saveConfig($, c => ({ ...c, root: normalizeRoot(value) }))

const editRepo = ($: EngineInterface, path: string, change: (r: RepoConf) => RepoConf) =>
  saveConfig($, c => ({ ...c, repos: c.repos.map(r => (r.path === path ? change(r) : r)) }))

const setManualBranch = async ($: EngineInterface, path: string, value: string) => {
  const repo = (await read($, config)).repos.find(r => r.path === path)
  // Nom invalide : le champ reste ouvert pour être corrigé.
  if (repo && !withManualBranch(repo, value)) return
  // Dépôt retiré entre-temps (re-scan) : rien à enregistrer, on ferme quand même le champ.
  if (repo) await editRepo($, path, r => withManualBranch(r, value) ?? r)
  await update($, view, v => ({ ...v, editing: '' }))
}

const runAction = ($: EngineInterface, key: string) => {
  if (key === 'status') return showStatus($)
  if (key === 'defaults') return toDefaults($)
  if (key === 'pull') return pullCurrent($)
  return findMerged($)
}

const ACTIONS = [
  { key: 'status', hotkey: 's', label: 'statusLabel', help: 'statusHelp', isPrimary: false },
  { key: 'defaults', hotkey: 'd', label: 'defaultsLabel', help: 'defaultsHelp', isPrimary: true },
  { key: 'pull', hotkey: 'p', label: 'pullLabel', help: 'pullHelp', isPrimary: false },
  { key: 'merged', hotkey: 'n', label: 'mergedLabel', help: 'mergedHelp', isPrimary: false },
] as const

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    // Les réglages vivent dans $.store (d'une session à l'autre) et sont recopiés dans l'état pour l'affichage.
    const saved = (await $.store.get(STORE_KEY)) as Partial<Config> | undefined
    if (saved && Array.isArray(saved.repos)) await update($, config, () => ({ ...DEFAULT_CONFIG, ...saved }))
    await $.command.register({ name: 'git-mod', description: texts(saved?.lang ?? 'fr').commandDescription })

    return next(e)
  })

  on('command.run', { command: 'git-mod' }, async $ => {
    const t = await t$($)
    await $.ui.open({ id: PANE, title: t.title })
    if ((await read($, config)).repos.length) void showStatus($)
    else await update($, view, (v): View => ({ ...v, screen: 'settings' }))

    return { text: t.opened }
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const ui = $.ui.resolve(e)
    const { Box, Text, Button } = ui
    // Le champ texte n'existe pas sur toutes les surfaces (mobile, VS Code).
    const Input = 'Input' in ui ? ui.Input : undefined
    const conf = await read($, config)
    const state = await read($, run)
    const v = await read($, view)
    const t = texts(conf.lang)
    const isRunning = state.status === 'running'
    const isSettings = v.screen === 'settings'
    const total = state.cleanup.reduce((n, c) => n + c.branches.length, 0)
    const diverged = state.rows.filter(r => r.isDiverged).length
    const width = Math.max(12, ...conf.repos.map(r => displayName(r.name).length)) + 1

    const header = (
      <Box flexDirection="row" gap={2}>
        <Text>{t.intro}</Text>
        <Box flexDirection="column" gap={1}>
          <Button key="screen" hotkey="g" onPress={() => update($, view, (w): View => ({ ...w, screen: isSettings ? 'actions' : 'settings', editing: '' }))}>
            {isSettings ? t.back : t.settings}
          </Button>
          <Button key="help" hotkey="h" onPress={() => update($, view, w => ({ ...w, isHelpShown: !w.isHelpShown }))}>
            {v.isHelpShown ? t.hideHelp : t.help}
          </Button>
        </Box>
      </Box>
    )

    const results = (
      <Box flexDirection="column" marginTop={1}>
        {state.action !== '' && (
          <Text bold>
            {state.action} {isRunning ? `— ${t.running}` : state.finishedAt && `(${state.finishedAt})`}
          </Text>
        )}
        {state.message !== '' && <Text color={state.status === 'error' ? 'red' : 'green'}>{state.message}</Text>}
        {state.rows.map(r => (
          <Text key={`row-${r.path}-${r.text}`} dimColor={r.isOk}>
            {r.isOk ? '✓' : '✗'} {displayName(r.name).padEnd(width)} {r.text} {r.note && `— ${r.note}`}
          </Text>
        ))}
        {state.cleanup.map(c => (
          <Text key={`clean-${c.path}`}>
            {displayName(c.name).padEnd(width)} ({c.branches.length}) {c.branches.slice(0, 5).join(', ')}
            {c.branches.length > 5 ? ', …' : ''}
          </Text>
        ))}
        {total > 0 && !isRunning && (
          <Box flexDirection="row" gap={1} marginTop={1}>
            <Button key="delete" variant="primary" onPress={() => void deleteMerged($)}>{t.deleteButton(total)}</Button>
            <Button key="cancel-delete" onPress={() => update($, run, s => ({ ...s, cleanup: [], message: t.cancelled }))}>
              {t.cancel}
            </Button>
          </Box>
        )}
        {diverged > 0 && !isRunning && !v.isAlignAsked && (
          <Box marginTop={1}>
            <Button key="align-ask" onPress={() => update($, view, w => ({ ...w, isAlignAsked: true }))}>
              {t.alignOffer(diverged)}
            </Button>
          </Box>
        )}
        {diverged > 0 && !isRunning && v.isAlignAsked && (
          <Box flexDirection="column" marginTop={1}>
            <Text color="yellow">{t.alignWarning}</Text>
            <Box flexDirection="row" gap={1}>
              <Button key="align" variant="primary" onPress={() => void alignDiverged($)}>{t.alignConfirm}</Button>
              <Button key="cancel-align" onPress={() => update($, view, w => ({ ...w, isAlignAsked: false }))}>{t.cancel}</Button>
            </Box>
          </Box>
        )}
      </Box>
    )

    if (isSettings) {
      return (
        <Box flexDirection="column">
          {header}
          <Text bold>{t.settingsTitle}</Text>
          <Box marginBottom={1}>
            <Button key="lang" plain onPress={() => saveConfig($, c => ({ ...c, lang: c.lang === 'fr' ? 'en' : 'fr' }))}>
              {t.language}
            </Button>
          </Box>
          {Input && (
            <Input
              key="root"
              label={t.rootLabel}
              placeholder={t.rootPlaceholder}
              value={conf.root}
              submitLabel={t.rootSubmit}
              onSubmit={(value: string) => setRoot($, value)}
            />
          )}
          {v.isHelpShown && <Text dimColor>{t.rootHelp}</Text>}
          <Box flexDirection="row" gap={2} marginTop={1}>
            <Button key="scan" variant="primary" hotkey="c" onPress={() => void scan($)}>{t.scan}</Button>
            <Text dimColor>{conf.scannedAt ? t.lastScan(conf.scannedAt) : t.neverScanned}</Text>
          </Box>
          {v.isHelpShown && <Text dimColor>{t.scanHelp}</Text>}
          {v.isHelpShown && conf.repos.length > 0 && <Text dimColor>{t.reposHelp}</Text>}
          <Box flexDirection="column" marginTop={1}>
            {conf.repos.map(r => {
              const source = r.manualBranch
                ? t.srcManual
                : r.detectSource === 'server'
                  ? t.srcServer
                  : r.detectSource === 'local'
                    ? t.srcLocal
                    : t.srcUnknown
              return (
                <Box key={`repo-${r.path}`} flexDirection="column">
                  <Box flexDirection="row" gap={1}>
                    <Button key={`inc-${r.path}`} plain onPress={() => editRepo($, r.path, x => ({ ...x, isIncluded: !x.isIncluded }))}>
                      {r.isIncluded ? t.included : t.excluded}
                    </Button>
                    <Box minWidth={NAME_MIN} flexShrink={1}>
                      <Text dimColor={!r.isIncluded} wrap="truncate">
                        {displayName(r.name).padEnd(width)}
                      </Text>
                    </Box>
                    <Button key={`br-${r.path}`} plain dimColor onPress={() => update($, view, w => ({ ...w, editing: r.path }))}>
                      {t.branchOf(baseOf(r) || '?', source)}
                    </Button>
                    <Button key={`keep-${r.path}`} plain dimColor onPress={() => editRepo($, r.path, x => ({ ...x, keepsLocal: !x.keepsLocal }))}>
                      {r.keepsLocal ? t.keepOn : t.keepOff}
                    </Button>
                  </Box>
                  {Input && v.editing === r.path && (
                    <Box flexDirection="column" marginLeft={4}>
                      <Input
                        key={`edit-${r.path}`}
                        label={t.branchEdit(displayName(r.name))}
                        placeholder={r.detectedBranch}
                        value={r.manualBranch}
                        submitLabel={t.branchSubmit}
                        autoFocus
                        onSubmit={(value: string) => setManualBranch($, r.path, value)}
                      />
                      <Text dimColor>{t.branchEditHelp}</Text>
                    </Box>
                  )}
                </Box>
              )
            })}
          </Box>
          {results}
        </Box>
      )
    }

    return (
      <Box flexDirection="column">
        {header}
        {conf.repos.length === 0 && <Text color="yellow">{t.noRepos}</Text>}
        <Text> </Text>
        {ACTIONS.map(a => (
          <Box key={`act-${a.key}`} flexDirection="column" marginBottom={1}>
            <Button key={a.key} variant={a.isPrimary ? 'primary' : undefined} hotkey={a.hotkey} onPress={() => void runAction($, a.key)}>
              {t[a.label]}
            </Button>
            {v.isHelpShown && <Text dimColor>{t[a.help]}</Text>}
          </Box>
        ))}
        {Input && (
          <Box flexDirection="column">
            <Input
              key="branch"
              label={t.switchLabel}
              placeholder={t.switchPlaceholder}
              submitLabel={t.switchSubmit}
              onSubmit={(value: string) => void switchBranch($, value.trim())}
            />
            {v.isHelpShown && <Text dimColor>{t.switchHelp}</Text>}
          </Box>
        )}
        {v.isHelpShown && <Text dimColor>{t.localHelp}</Text>}
        {results}
      </Box>
    )
  })
}
