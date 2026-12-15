// Écran principal (direction A des maquettes) : racines à gauche, actions, résultat de la dernière action.
// Une seule action à la fois ; celles qui suppriment ou réécrivent passent par une confirmation (dialogs.tsx).
import { useEffect, useMemo, useState } from 'react'
import type { FormEvent } from 'react'

import * as actions from '../../core/actions'
import type { Outcome } from '../../core/actions'
import type { Ctx } from '../../core/env'
import { texts } from '../../core/i18n'
import { trackedRepos } from '../../core/roots'
import type { AppConfig } from '../../core/roots'
import { BRANCH_NAME } from '../../core/util'
import type { Cleanup, Row } from '../../types'
import { AlignDialog, MergedDialog } from './dialogs'
import { exists, loadOrEmpty, run, withLock } from './host'
import type { Busy } from './host'

type Loaded = { config: AppConfig } | { error: string } | null
// Résultat affiché : l'action, sur quelle racine (null = toutes), quand, et ce que le cœur a rendu.
type Result = { label: string; scope: string | null; at: string; outcome: Outcome }
type Pending = { kind: 'merged'; cleanup: Cleanup[] } | { kind: 'align'; rows: Row[] } | null

const time = () => new Date().toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })
const message = (err: unknown) => (err instanceof Error ? err.message : String(err))
const busyText = ({ busyPid, isOwn }: Busy) =>
  isOwn
    ? "L'action interrompue par le rechargement de la fenêtre finit ses dernières commandes : rien n'a été lancé. Réessaie dans quelques secondes."
    : `Une autre action git-mod est en cours (processus ${busyPid}, l'app ou la commande en ligne) : rien n'a été lancé. Réessaie quand elle sera finie.`

export const App = () => {
  const [loaded, setLoaded] = useState<Loaded>(null)
  const [root, setRoot] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [result, setResult] = useState<Result | null>(null)
  const [pending, setPending] = useState<Pending>(null)
  const [branch, setBranch] = useState('')
  const [onlyToCheck, setOnlyToCheck] = useState(false)

  useEffect(() => {
    loadOrEmpty().then(
      config => setLoaded({ config }),
      err => setLoaded({ error: message(err) }),
    )
  }, [])

  const config = loaded && 'config' in loaded ? loaded.config : null
  const lang = config?.lang ?? 'fr'
  const t = useMemo(() => texts(lang), [lang])
  const ctx: Ctx = useMemo(() => ({ run, exists, t }), [t])

  if (!loaded) return <p className="pad">Chargement…</p>
  if ('error' in loaded || !config) return <p className="pad">Config illisible : {'error' in loaded ? loaded.error : ''}</p>

  const repos = trackedRepos(config, root ?? undefined)
  // Racine d'un dépôt : la plus longue qui le contient (racines imbriquées).
  const rootOf = (path: string) =>
    config.roots
      .filter(r => path.startsWith(`${r.path.replace(/\/$/, '')}/`))
      .reduce((best, r) => (r.path.length > best.length ? r.path : best), '')

  // Lance une action : une seule à la fois, y compris avec la commande en ligne (verrou partagé, sauf pour « État »
  // qui ne change rien, comme dans la commande en ligne). Toute erreur imprévue devient un résultat lisible.
  const perform = async (label: string, work: () => Promise<Outcome>, after?: (outcome: Outcome) => void, isLocked = true) => {
    if (busy) return
    setBusy(label)
    setOnlyToCheck(false)
    try {
      let outcome: Outcome
      if (isLocked) {
        const locked = await withLock(work)
        if ('busyPid' in locked) {
          setResult({ label, scope: root, at: time(), outcome: { rows: [], message: busyText(locked) } })
          return
        }
        outcome = locked.value
      } else {
        outcome = await work()
      }
      setResult({ label, scope: root, at: time(), outcome })
      after?.(outcome)
    } catch (err) {
      setResult({ label, scope: root, at: time(), outcome: { rows: [], message: t.failure(message(err)) } })
    } finally {
      setBusy(null)
    }
  }

  const findMerged = () =>
    perform(t.mergedAction, () => actions.findMerged(ctx, repos), outcome => {
      if (outcome.cleanup?.length) setPending({ kind: 'merged', cleanup: outcome.cleanup })
    })

  const deleteMerged = (selected: Cleanup[]) => {
    setPending(null)
    void perform(t.deleteAction, () => actions.deleteMerged(ctx, selected))
  }

  const cancelPending = () => {
    setPending(null)
    if (result) setResult({ ...result, outcome: { ...result.outcome, message: `${result.outcome.message} · ${t.cancelled}` } })
  }

  const switchBranch = (e: FormEvent) => {
    e.preventDefault()
    const name = branch.trim()
    if (name) void perform(t.switchAction(name), () => actions.switchBranch(ctx, repos, name))
  }

  // Alignement : seulement les dépôts signalés divergents par la dernière action, retrouvés dans la config.
  const diverged = result?.outcome.rows.filter(r => r.isDiverged) ?? []
  const align = () => {
    const paths = new Set(diverged.map(r => r.path))
    const targets = trackedRepos(config).filter(r => paths.has(r.path))
    setPending(null)
    void perform(t.alignAction, () => actions.alignDiverged(ctx, targets))
  }

  const roots = config.roots
  const total = roots.reduce((n, r) => n + r.repos.length, 0)
  const rows = result?.outcome.rows ?? []
  const toCheck = rows.filter(r => !r.isOk).length
  const shown = onlyToCheck ? rows.filter(r => !r.isOk) : rows
  const isBranchValid = !branch.trim() || BRANCH_NAME.test(branch.trim())
  const disabled = !!busy || !repos.length
  const button = (label: string, onClick: () => void, className = '') => (
    <button type="button" className={className} disabled={disabled} onClick={onClick}>
      {busy === label ? t.running : label}
    </button>
  )

  return (
    <div className="layout">
      <nav className="side" aria-label="Racines">
        <div className="label">Racines</div>
        <button type="button" className={root === null ? 'root on' : 'root'} aria-current={root === null} disabled={!!busy} onClick={() => setRoot(null)}>
          <span className="mono">Toutes les racines</span>
          <span className="count">
            {trackedRepos(config).length} suivis · {total} dépôts
          </span>
        </button>
        {roots.map(r => (
          <button
            key={r.path}
            type="button"
            className={root === r.path ? 'root on' : 'root'}
            aria-current={root === r.path}
            disabled={!!busy}
            onClick={() => setRoot(r.path)}
          >
            <span className="mono">{r.path}</span>
            <span className="count">
              {r.repos.filter(x => x.isIncluded).length} suivis · {r.repos.length} dépôts
            </span>
          </button>
        ))}
        {!roots.length && <p className="hint">Aucune racine. Pour l'instant : git-mod roots add /var/www</p>}
      </nav>

      <main className="main">
        <header>
          <h1>{root ?? 'Toutes les racines'}</h1>
          <p className="muted">
            {repos.length} dépôts suivis · les actions portent sur {root ? 'cette racine' : 'toutes les racines'}
          </p>
        </header>

        <div className="toolbar" role="toolbar" aria-label="Actions">
          {button(t.defaultsLabel, () => void perform(t.defaultsLabel, () => actions.toDefaults(ctx, repos)), 'primary')}
          {button(t.statusLabel, () => void perform(t.statusLabel, () => actions.showStatus(ctx, repos), undefined, false))}
          {button(t.pullLabel, () => void perform(t.pullLabel, () => actions.pullCurrent(ctx, repos)))}
          {button(t.mergedAction, () => void findMerged())}
          <form className="switch" onSubmit={switchBranch}>
            <label htmlFor="branch" className="sr">
              {t.switchLabel}
            </label>
            <input
              id="branch"
              className="mono"
              placeholder={t.switchPlaceholder}
              value={branch}
              aria-invalid={!isBranchValid}
              onChange={e => setBranch(e.target.value)}
            />
            <button type="submit" disabled={disabled || !branch.trim() || !isBranchValid}>
              {busy?.startsWith(t.switchAction('')) ? t.running : t.switchSubmit}
            </button>
          </form>
        </div>
        {!isBranchValid && <p className="error small">{t.invalidBranch}</p>}

        {busy && (
          <p className="banner" aria-live="polite">
            <strong>{busy}</strong> <span>{t.running}</span>
          </p>
        )}

        {result && !busy && (
          <>
            <div className={toCheck ? 'banner warn' : 'banner'} aria-live="polite">
              <strong>{result.label}</strong>
              <span>
                {result.at} · {result.scope ?? 'toutes les racines'} · {result.outcome.message}
              </span>
              <span className="grow" />
              {diverged.length > 0 && (
                <button type="button" className="danger" onClick={() => setPending({ kind: 'align', rows: diverged })}>
                  {t.alignOffer(diverged.length)}
                </button>
              )}
              {rows.length > 0 && (
                <div role="group" aria-label="Filtre" className="pills">
                  <button type="button" aria-pressed={!onlyToCheck} onClick={() => setOnlyToCheck(false)}>
                    Tout · {rows.length}
                  </button>
                  <button type="button" aria-pressed={onlyToCheck} disabled={!toCheck} onClick={() => setOnlyToCheck(true)}>
                    À vérifier · {toCheck}
                  </button>
                </div>
              )}
            </div>
            {shown.length > 0 && (
              <div className="table">
                <table>
                  <thead>
                    <tr>
                      <th scope="col">
                        <span className="sr">État</span>
                      </th>
                      <th scope="col">Dépôt</th>
                      <th scope="col">Racine</th>
                      <th scope="col">Branche</th>
                      <th scope="col">Remarque</th>
                    </tr>
                  </thead>
                  <tbody>
                    {shown.map(row => (
                      <tr key={row.path}>
                        <td className={row.isOk ? 'ok' : 'ko'} aria-label={row.isOk ? 'en ordre' : 'à vérifier'}>
                          {row.isOk ? '✓' : '!'}
                        </td>
                        <td>{row.name}</td>
                        <td className="mono muted">{rootOf(row.path)}</td>
                        <td className="mono">{row.text}</td>
                        <td className="muted">{row.note}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}

        <p className="foot muted small">Une seule action à la fois · ~/.config/git-mod/config.json</p>
      </main>

      {pending?.kind === 'merged' && <MergedDialog t={t} cleanup={pending.cleanup} onConfirm={deleteMerged} onCancel={cancelPending} />}
      {pending?.kind === 'align' && <AlignDialog t={t} rows={pending.rows} onConfirm={align} onCancel={() => setPending(null)} />}
    </div>
  )
}
