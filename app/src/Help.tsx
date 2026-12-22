// Écran Aide : tous les boutons de l'app, avec une recherche qui filtre au fil de la frappe.
import { useMemo, useState } from 'react'

import type { Texts } from '../../core/i18n'
import { effectLabel, filterHelp, helpSections } from './helpContent'

export const Help = ({ t, onClose }: { t: Texts; onClose: () => void }) => {
  const [query, setQuery] = useState('')
  const sections = useMemo(() => helpSections(t), [t])
  const shown = filterHelp(sections, query)
  return (
    <>
      <button type="button" className="back" onClick={onClose}>
        ← Retour
      </button>
      <header>
        <h1>Aide</h1>
        <p className="muted">Ce que fait chaque bouton de git-mod. Tape un nom ou un mot pour filtrer.</p>
      </header>
      <label htmlFor="help-search" className="sr">
        Rechercher une fonctionnalité
      </label>
      <input
        id="help-search"
        type="search"
        className="field help-search"
        placeholder="Rechercher une fonctionnalité…"
        value={query}
        autoFocus
        onChange={e => setQuery(e.target.value)}
      />
      {shown.length === 0 && <p className="muted">Aucune fonctionnalité ne correspond à « {query.trim()} ».</p>}
      {shown.map(section => (
        <section key={section.title} className="panel">
          <h2>{section.title}</h2>
          <dl className="help-list">
            {section.entries.map(entry => (
              <div key={entry.name} className="help-entry">
                <dt>
                  <span>{entry.name}</span>
                  <span className={`tag ${entry.effect}`}>{effectLabel[entry.effect]}</span>
                </dt>
                <dd className="muted">{entry.text}</dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
    </>
  )
}
