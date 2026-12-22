// Boîtes de confirmation des actions qui suppriment ou réécrivent : branches fusionnées, alignement sur le serveur.
import { useEffect, useRef, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'

import type { Texts } from '../../core/i18n'
import { isRootTooBroad, normalizeRoot } from '../../core/scan'
import type { Cleanup, Row } from '../../types'

// Fenêtre modale native : Échap ou « Annuler » la ferment sans rien faire.
export const Modal = ({ title, onCancel, children }: { title: string; onCancel: () => void; children: ReactNode }) => {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = ref.current
    if (dialog && !dialog.open) dialog.showModal()
    return () => dialog?.close()
  }, [])
  return (
    <dialog
      ref={ref}
      aria-labelledby="dialog-title"
      onCancel={e => {
        e.preventDefault()
        onCancel()
      }}
    >
      <h2 id="dialog-title">{title}</h2>
      {children}
    </dialog>
  )
}

// Branches fusionnées : toutes cochées au départ ; seules les cochées sont supprimées (le cœur revérifie chacune).
export const MergedDialog = ({
  t,
  cleanup,
  onConfirm,
  onCancel,
}: {
  t: Texts
  cleanup: Cleanup[]
  onConfirm: (selected: Cleanup[]) => void
  onCancel: () => void
}) => {
  const key = (repo: Cleanup, branch: string) => `${repo.path}\n${branch}`
  const [checked, setChecked] = useState(() => new Set(cleanup.flatMap(r => r.branches.map(b => key(r, b)))))
  const toggle = (k: string) =>
    setChecked(prev => {
      const next = new Set(prev)
      if (next.has(k)) next.delete(k)
      else next.add(k)
      return next
    })
  const selected = cleanup
    .map(r => ({ ...r, branches: r.branches.filter(b => checked.has(key(r, b))) }))
    .filter(r => r.branches.length)
  const count = selected.reduce((n, r) => n + r.branches.length, 0)
  return (
    <Modal title={t.mergedFound(cleanup.reduce((n, r) => n + r.branches.length, 0))} onCancel={onCancel}>
      <p className="muted">
        Déjà intégrées à la branche par défaut du serveur. develop, main, master et la branche courante ne sont jamais
        proposées.
      </p>
      <div className="groups">
        {cleanup.map(repo => (
          <fieldset key={repo.path}>
            <legend>
              {repo.name} <span className="mono muted">→ {repo.base}</span>
            </legend>
            {repo.branches.map(b => (
              <label key={b} className="check mono">
                <input type="checkbox" checked={checked.has(key(repo, b))} onChange={() => toggle(key(repo, b))} />
                {b}
              </label>
            ))}
          </fieldset>
        ))}
      </div>
      <div className="actions">
        <button type="button" onClick={onCancel}>
          {t.cancel}
        </button>
        <button type="button" className="danger" disabled={!count} onClick={() => onConfirm(selected)}>
          {t.deleteButton(count)}
        </button>
      </div>
    </Modal>
  )
}

// Alignement : les dépôts divergents du dernier résultat ; le cœur revérifie chacun avant d'y toucher.
export const AlignDialog = ({
  t,
  rows,
  onConfirm,
  onCancel,
}: {
  t: Texts
  rows: Row[]
  onConfirm: () => void
  onCancel: () => void
}) => (
  <Modal title={t.alignOffer(rows.length).replace(/…$/, ' ?')} onCancel={onCancel}>
    <p className="warn">{t.alignWarning}</p>
    <ul className="plain">
      {rows.map(r => (
        <li key={r.path}>
          <strong>{r.name}</strong> <span className="mono">{r.text}</span>
          <div className="muted small">{r.note}</div>
        </li>
      ))}
    </ul>
    <div className="actions">
      <button type="button" onClick={onCancel}>
        {t.cancel}
      </button>
      <button type="button" className="danger" onClick={onConfirm}>
        {t.alignConfirm}
      </button>
    </div>
  </Modal>
)

// Ajout d'une racine : un dossier absolu, scanné aussitôt. Les dépôts trouvés peuvent être suivis ou non d'emblée.
export const AddRootDialog = ({
  t,
  onConfirm,
  onCancel,
}: {
  t: Texts
  onConfirm: (path: string, isTracked: boolean) => void
  onCancel: () => void
}) => {
  const [path, setPath] = useState('')
  const [isTracked, setTracked] = useState(true)
  const value = path.trim()
  const isAbsolute = value.startsWith('/')
  const isTooBroad = isAbsolute && isRootTooBroad(value)
  const isValid = isAbsolute && !isTooBroad
  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (isValid) onConfirm(value, isTracked)
  }
  return (
    <Modal title="Ajouter une racine" onCancel={onCancel}>
      <form onSubmit={submit}>
        <p className="muted">Un dossier qui contient des dépôts git, à n'importe quelle profondeur. git-mod les cherche aussitôt.</p>
        <label htmlFor="new-root" className="field-label">
          Dossier
        </label>
        <input
          id="new-root"
          className="mono field"
          placeholder="/home/remy/dev"
          value={path}
          autoFocus
          aria-invalid={!!value && !isValid}
          onChange={e => setPath(e.target.value)}
        />
        {value && !isAbsolute && <p className="error small">{t.rootInvalid}</p>}
        {isTooBroad && <p className="error small">{t.rootTooBroad(normalizeRoot(value) || '/')}</p>}
        <label className="check">
          <input type="checkbox" checked={isTracked} onChange={e => setTracked(e.target.checked)} />
          Suivre les dépôts trouvés
        </label>
        <p className="muted small">node_modules et vendor sont ignorés. Le scan interroge le serveur de chaque dépôt : il peut prendre une minute.</p>
        <div className="actions">
          <button type="button" onClick={onCancel}>
            {t.cancel}
          </button>
          <button type="submit" className="primary" disabled={!isValid}>
            Ajouter et scanner
          </button>
        </div>
      </form>
    </Modal>
  )
}

// Retrait d'une racine : seulement de la config, rien n'est supprimé sur le disque.
export const RemoveRootDialog = ({
  t,
  path,
  onConfirm,
  onCancel,
}: {
  t: Texts
  path: string
  onConfirm: () => void
  onCancel: () => void
}) => (
  <Modal title={`Retirer la racine ${path} ?`} onCancel={onCancel}>
    <p className="muted">git-mod oublie cette racine et les réglages de ses dépôts (suivi, branche corrigée, modifs gardées).</p>
    <p className="info">Rien n'est supprimé sur le disque : les dépôts et leurs branches restent intacts.</p>
    <div className="actions">
      <button type="button" onClick={onCancel}>
        {t.cancel}
      </button>
      <button type="button" className="danger" onClick={onConfirm}>
        Retirer la racine
      </button>
    </div>
  </Modal>
)
