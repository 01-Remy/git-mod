// Squelette de l'app (direction A des maquettes) : racines à gauche, action « État » et tableau des résultats.
// Les autres actions, les réglages et les boîtes de dialogue viendront ensuite sur cette base.
import { useEffect, useMemo, useState } from 'react'

import * as actions from '../../core/actions'
import type { Outcome } from '../../core/actions'
import type { Ctx } from '../../core/env'
import { texts } from '../../core/i18n'
import { trackedRepos } from '../../core/roots'
import type { AppConfig } from '../../core/roots'
import { exists, loadOrEmpty, run } from './host'

type Loaded = { config: AppConfig } | { error: string } | null

export const App = () => {
  const [loaded, setLoaded] = useState<Loaded>(null)
  // null = toutes les racines.
  const [root, setRoot] = useState<string | null>(null)
  const [outcome, setOutcome] = useState<Outcome | null>(null)
  const [isBusy, setBusy] = useState(false)

  useEffect(() => {
    loadOrEmpty().then(
      config => setLoaded({ config }),
      err => setLoaded({ error: err instanceof Error ? err.message : String(err) }),
    )
  }, [])

  const config = loaded && 'config' in loaded ? loaded.config : null
  const t = texts(config?.lang ?? 'fr')
  const ctx: Ctx = useMemo(() => ({ run, exists, t }), [t])
  const repos = config ? trackedRepos(config, root ?? undefined) : []
  const rootOf = (path: string) => config?.roots.find(r => path.startsWith(`${r.path}/`))?.path ?? ''

  const showStatus = async () => {
    setBusy(true)
    try {
      setOutcome(await actions.showStatus(ctx, repos))
    } catch (err) {
      setOutcome({ rows: [], message: t.failure(err instanceof Error ? err.message : String(err)) })
    } finally {
      setBusy(false)
    }
  }

  if (!loaded) return <p className="pad">Chargement…</p>
  if ('error' in loaded) return <p className="pad">Config illisible : {loaded.error}</p>

  const roots = config?.roots ?? []
  const total = roots.reduce((n, r) => n + r.repos.length, 0)
  const tracked = config ? trackedRepos(config).length : 0

  return (
    <div className="layout">
      <nav className="side" aria-label="Racines">
        <div className="label">Racines</div>
        <button type="button" className={root === null ? 'root on' : 'root'} aria-current={root === null} onClick={() => setRoot(null)}>
          <span className="mono">Toutes les racines</span>
          <span className="count">
            {tracked} suivis · {total} dépôts
          </span>
        </button>
        {roots.map(r => (
          <button
            key={r.path}
            type="button"
            className={root === r.path ? 'root on' : 'root'}
            aria-current={root === r.path}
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
          <p className="muted">{repos.length} dépôts suivis</p>
        </header>
        <div className="toolbar" role="toolbar" aria-label="Actions">
          <button type="button" className="primary" disabled={isBusy || !repos.length} onClick={showStatus}>
            {isBusy ? 'En cours…' : t.statusLabel}
          </button>
        </div>
        {outcome && (
          <>
            <p className="banner">{outcome.message}</p>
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
                  {outcome.rows.map(row => (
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
          </>
        )}
      </main>
    </div>
  )
}
