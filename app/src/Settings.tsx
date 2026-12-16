// Écran de réglages (maquette A2). Sans racine choisie : réglages généraux et liste des racines. Avec une racine :
// ses dépôts, chacun avec sa case « Suivi », sa branche par défaut (corrigible) et ce qu'il faut faire de ses modifs
// non commitées. Chaque changement est enregistré tout de suite, sous le verrou partagé (App → onChange).
import { useState } from 'react'
import type { FormEvent } from 'react'

import type { Texts } from '../../core/i18n'
import { findRoot, updateRepo } from '../../core/roots'
import type { AppConfig } from '../../core/roots'
import { withManualBranch } from '../../core/scan'
import { baseOf } from '../../core/util'
import type { Lang, RepoConf } from '../../types'

// Rend vrai si le changement est enregistré (faux : verrou pris ou erreur, dit dans le message de l'écran).
type Change = (label: string, change: (config: AppConfig) => AppConfig) => Promise<boolean>

type Props = {
  t: Texts
  config: AppConfig
  root: string | null
  isBusy: boolean
  configFile: string
  onChange: Change
  onScan: (path: string) => void
  onAddRoot: () => void
  onRemoveRoot: (path: string) => void
  onPickRoot: (path: string) => void
  // Retour aux réglages généraux (liste des racines).
  onBack: () => void
}

const sourceOf = (t: Texts, repo: RepoConf) =>
  repo.manualBranch
    ? t.srcManual
    : repo.detectSource === 'server'
      ? t.srcServer
      : repo.detectSource === 'local'
        ? t.srcLocal
        : t.srcUnknown

// Tous les dépôts d'une racine suivis, ou aucun (dans toutes les racines qui les contiennent, comme une case).
const trackAll = (config: AppConfig, root: string, isIncluded: boolean) =>
  (findRoot(config, root)?.repos ?? []).reduce((c, repo) => updateRepo(c, repo.path, r => ({ ...r, isIncluded })), config)

const General = ({ t, config, isBusy, configFile, onChange, onAddRoot, onPickRoot }: Props) => (
  <>
    <header>
      <h1>Réglages</h1>
      <p className="muted">
        Config partagée avec la commande en ligne : <span className="mono">{configFile}</span>
      </p>
    </header>
    <section className="panel">
      <label htmlFor="lang" className="field-label">
        Langue
      </label>
      <select
        id="lang"
        className="field narrow"
        value={config.lang}
        disabled={isBusy}
        onChange={e => onChange('Langue', c => ({ ...c, lang: e.target.value as Lang }))}
      >
        <option value="fr">Français</option>
        <option value="en">English</option>
      </select>
    </section>
    <section className="panel">
      <h2>Racines</h2>
      {config.roots.length ? (
        <ul className="plain">
          {config.roots.map(r => (
            <li key={r.path} className="root-line">
              <button type="button" className="link mono" onClick={() => onPickRoot(r.path)}>
                {r.path}
              </button>
              <span className="muted small">
                {r.repos.filter(x => x.isIncluded).length} suivis sur {r.repos.length} ·{' '}
                {r.scannedAt ? `scan le ${r.scannedAt}` : 'jamais scannée'}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted">Aucune racine pour l'instant.</p>
      )}
      <div>
        <button type="button" className="primary" disabled={isBusy} onClick={onAddRoot}>
          Ajouter une racine…
        </button>
      </div>
    </section>
  </>
)

// Branche par défaut d'un dépôt : affichée avec sa source, corrigible sur place (vide = celle du serveur).
const BranchCell = ({ t, repo, isBusy, onChange }: { t: Texts; repo: RepoConf; isBusy: boolean; onChange: Change }) => {
  const [draft, setDraft] = useState<string | null>(null)
  const isInvalid = draft !== null && withManualBranch(repo, draft) === null
  // Le champ ne se ferme qu'une fois la branche enregistrée : refusée, la saisie reste. La comparaison avec la branche
  // détectée se fait sur la config relue au moment d'écrire.
  const save = async (e: FormEvent) => {
    e.preventDefault()
    if (draft === null || isInvalid) return
    const isSaved = await onChange(`Branche de ${repo.name}`, c => updateRepo(c, repo.path, r => withManualBranch(r, draft) ?? r))
    if (isSaved) setDraft(null)
  }
  if (draft === null)
    return (
      <button type="button" className="branch" disabled={isBusy} onClick={() => setDraft(repo.manualBranch || repo.detectedBranch)}>
        <span className="mono">{baseOf(repo) || '?'}</span>
        <span className={repo.detectSource === 'unknown' && !repo.manualBranch ? 'small warn-text' : 'small muted'}>{sourceOf(t, repo)}</span>
        <span className="small link">modifier</span>
      </button>
    )
  return (
    <form className="branch-edit" onSubmit={save}>
      <label htmlFor={`branch-${repo.path}`} className="sr">
        Branche par défaut de {repo.name}
      </label>
      <input
        id={`branch-${repo.path}`}
        className="mono"
        value={draft}
        autoFocus
        aria-invalid={isInvalid}
        onChange={e => setDraft(e.target.value)}
        onKeyDown={e => e.key === 'Escape' && setDraft(null)}
      />
      <button type="submit" className="primary" disabled={isBusy || isInvalid}>
        OK
      </button>
      <button type="button" onClick={() => setDraft(null)}>
        {t.cancel}
      </button>
      <span className="small muted">{isInvalid ? t.invalidBranch : `vide = branche du serveur (${repo.detectedBranch || '?'})`}</span>
    </form>
  )
}

const RootSettings = (props: Props & { root: string }) => {
  const { t, config, root, isBusy, onChange, onScan, onRemoveRoot, onBack } = props
  const [filter, setFilter] = useState('')
  const conf = findRoot(config, root)
  const back = (
    <button type="button" className="back" onClick={onBack}>
      ← Tous les réglages
    </button>
  )
  if (!conf)
    return (
      <>
        {back}
        <p className="muted">Cette racine n'est plus dans la config.</p>
      </>
    )
  const needle = filter.trim().toLowerCase()
  const repos = needle ? conf.repos.filter(r => r.name.toLowerCase().includes(needle)) : conf.repos
  const tracked = conf.repos.filter(r => r.isIncluded).length
  return (
    <>
      {back}
      <header className="split">
        <div>
          <h1 className="mono">{root}</h1>
          <p className="muted">
            {conf.repos.length} dépôts trouvés · {tracked} suivis · {conf.scannedAt ? `dernier scan le ${conf.scannedAt}` : 'jamais scannée'}
          </p>
        </div>
        <div className="row">
          <button type="button" className="primary" disabled={isBusy} onClick={() => onScan(root)}>
            {conf.scannedAt ? 'Scanner à nouveau' : t.scan}
          </button>
          <button type="button" className="danger-outline" disabled={isBusy} onClick={() => onRemoveRoot(root)}>
            Retirer la racine…
          </button>
        </div>
      </header>

      <div className="row">
        <label htmlFor="filter" className="sr">
          Filtrer les dépôts
        </label>
        <input id="filter" className="field grow" placeholder="Filtrer les dépôts…" value={filter} onChange={e => setFilter(e.target.value)} />
        <button type="button" disabled={isBusy || tracked === conf.repos.length} onClick={() => onChange('Tout suivre', c => trackAll(c, root, true))}>
          Tout suivre
        </button>
        <button type="button" disabled={isBusy || tracked === 0} onClick={() => onChange('Ne rien suivre', c => trackAll(c, root, false))}>
          Ne rien suivre
        </button>
      </div>

      {conf.repos.length === 0 ? (
        <p className="muted">Aucun dépôt connu : lance un scan.</p>
      ) : (
        <div className="table">
          <table>
            <thead>
              <tr>
                <th scope="col">Suivi</th>
                <th scope="col">Dépôt</th>
                <th scope="col">Branche par défaut</th>
                <th scope="col">Modifs non commitées</th>
              </tr>
            </thead>
            <tbody>
              {repos.map(repo => (
                <tr key={repo.path} className={repo.isIncluded ? '' : 'off'}>
                  <td>
                    <input
                      type="checkbox"
                      className="big"
                      id={`track-${repo.path}`}
                      checked={repo.isIncluded}
                      disabled={isBusy}
                      onChange={e => {
                        const isIncluded = e.target.checked
                        onChange(`Suivi de ${repo.name}`, c => updateRepo(c, repo.path, r => ({ ...r, isIncluded })))
                      }}
                    />
                  </td>
                  <td>
                    <label htmlFor={`track-${repo.path}`}>{repo.name}</label>
                  </td>
                  <td>
                    <BranchCell t={t} repo={repo} isBusy={isBusy} onChange={onChange} />
                  </td>
                  <td>
                    <label htmlFor={`keep-${repo.path}`} className="sr">
                      Modifs non commitées de {repo.name}
                    </label>
                    <select
                      id={`keep-${repo.path}`}
                      className="field"
                      value={repo.keepsLocal ? 'keep' : 'skip'}
                      disabled={isBusy}
                      onChange={e => {
                        const keepsLocal = e.target.value === 'keep'
                        onChange(`Modifs locales de ${repo.name}`, c => updateRepo(c, repo.path, r => ({ ...r, keepsLocal })))
                      }}
                    >
                      <option value="skip">Ne pas toucher au dépôt</option>
                      <option value="keep">Mettre de côté puis réappliquer</option>
                    </select>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="muted small">
        Chaque changement est enregistré tout de suite. Les dépôts non suivis restent dans la liste, grisés. {t.localHelp}
      </p>
    </>
  )
}

export const Settings = (props: Props) => (props.root ? <RootSettings {...props} root={props.root} /> : <General {...props} />)
