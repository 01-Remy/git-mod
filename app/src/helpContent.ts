// Contenu de l'écran Aide : chaque bouton de l'app, rangé par zone, avec ce qu'il fait et ce qu'il peut changer.
// Les libellés et les explications qui existent dans le cœur (core/i18n) sont repris, pour n'avoir qu'une version.
import type { Texts } from '../../core/i18n'

// Ce qu'un bouton peut changer : rien, les dépôts git, ou seulement la config de git-mod.
export type Effect = 'none' | 'repos' | 'config'
export type HelpEntry = { name: string; text: string; effect: Effect }
export type HelpSection = { title: string; entries: HelpEntry[] }

export const effectLabel: Record<Effect, string> = {
  none: 'Ne change rien',
  repos: 'Modifie les dépôts',
  config: 'Modifie la config de git-mod',
}

export const helpSections = (t: Texts): HelpSection[] => [
  {
    title: 'Barre de gauche',
    entries: [
      {
        name: 'Toutes les racines',
        text: 'Les actions portent sur les dépôts suivis de toutes les racines. Le compteur indique les dépôts suivis et le total trouvé.',
        effect: 'none',
      },
      {
        name: 'Une racine (ex. /var/www)',
        text: "Limite les actions aux dépôts de cette racine. Dans les réglages, ouvre la liste de ses dépôts.",
        effect: 'none',
      },
      {
        name: '+ Ajouter une racine',
        text: 'Ouvre une fenêtre pour indiquer un dossier qui contient des dépôts git. Il est scanné aussitôt.',
        effect: 'config',
      },
      {
        name: `${t.settingsTitle} / ← Actions`,
        text: "Toujours en bas à gauche : passe de l'écran des actions à celui des réglages, et inversement.",
        effect: 'none',
      },
      {
        name: 'Aide',
        text: "En haut à droite : ouvre cette aide. « ← Retour » ou un nouveau clic ramène à l'écran précédent.",
        effect: 'none',
      },
    ],
  },
  {
    title: 'Actions',
    entries: [
      { name: t.defaultsLabel, text: t.defaultsHelp, effect: 'repos' },
      { name: t.statusLabel, text: t.statusHelp, effect: 'none' },
      { name: t.pullLabel, text: t.pullHelp, effect: 'repos' },
      { name: t.mergedAction, text: t.mergedHelp, effect: 'none' },
      {
        name: `${t.switchLabel.trim()} · ${t.switchSubmit}`,
        text: `Tape le nom de la branche, puis « ${t.switchSubmit} ». ${t.switchHelp}`,
        effect: 'repos',
      },
      { name: 'Modifs non commitées pendant une action', text: t.localHelp, effect: 'none' },
      {
        name: 'Aligner N dépôt(s) divergent(s) sur le serveur…',
        text: `Apparaît quand la dernière action trouve des branches qui ont à la fois des commits locaux et des commits du serveur. Demande une confirmation. ${t.alignWarning}`,
        effect: 'repos',
      },
      {
        name: 'Tout · À vérifier',
        text: "Filtre le tableau du résultat : toutes les lignes, ou seulement les dépôts marqués « ! » qui demandent ton attention.",
        effect: 'none',
      },
      {
        name: 'Une seule action à la fois',
        text: "Pendant qu'une action tourne, les autres boutons sont grisés. La commande en ligne git-mod attend aussi la fin de l'action en cours.",
        effect: 'none',
      },
    ],
  },
  {
    title: 'Réglages',
    entries: [
      {
        name: 'Langue',
        text: 'Français ou English, pour les textes des actions et de leurs résultats.',
        effect: 'config',
      },
      {
        name: 'Racines (liste) · Ajouter une racine…',
        text: "Clique sur une racine pour régler ses dépôts, ou ajoute-en une nouvelle : le dossier est scanné aussitôt.",
        effect: 'config',
      },
      { name: '← Tous les réglages', text: 'Revient aux réglages généraux et à la liste des racines.', effect: 'none' },
      { name: `${t.scan} · Scanner à nouveau`, text: t.scanHelp, effect: 'config' },
      {
        name: 'Retirer la racine…',
        text: "Après confirmation, git-mod oublie cette racine et les réglages de ses dépôts. Rien n'est supprimé sur le disque.",
        effect: 'config',
      },
      { name: 'Filtrer les dépôts…', text: 'Réduit la liste aux dépôts dont le nom contient le texte tapé.', effect: 'none' },
      {
        name: 'Tout suivre · Ne rien suivre',
        text: 'Coche ou décoche la case « Suivi » de tous les dépôts de la racine.',
        effect: 'config',
      },
      {
        name: 'Suivi (case)',
        text: 'Un dépôt suivi est concerné par les actions. Un dépôt non suivi reste dans la liste, grisé, et les actions ne le touchent pas.',
        effect: 'config',
      },
      {
        name: 'Branche par défaut · modifier',
        text: `Corrige la branche par défaut détectée. « OK » enregistre ; Échap ou « ${t.cancel} » referme sans changer. Vide = branche du serveur. La source affichée dit d'où vient la branche : ${t.srcServer}, ${t.srcLocal}, ${t.srcUnknown} ou ${t.srcManual}.`,
        effect: 'config',
      },
      {
        name: 'Modifs non commitées',
        text: "« Ne pas toucher au dépôt » : un dépôt modifié est laissé tel quel par les actions. « Mettre de côté puis réappliquer » : les modifs sont mises de côté le temps de l'action, puis remises.",
        effect: 'config',
      },
    ],
  },
  {
    title: 'Confirmations',
    entries: [
      {
        name: 'Supprimer ces N branche(s)',
        text: "Après « Branches fusionnées » : toutes les branches trouvées sont cochées, décoche celles à garder. Seules les branches cochées et toujours fusionnées au moment du clic sont supprimées. Ne sont jamais proposées : la branche courante, la branche par défaut, develop, main et master.",
        effect: 'repos',
      },
      { name: t.alignConfirm, text: t.alignWarning, effect: 'repos' },
      {
        name: 'Ajouter et scanner',
        text: "Le dossier doit être un chemin absolu et assez précis (pas / ni /home). « Suivre les dépôts trouvés » décide si les nouveaux dépôts sont suivis d'office.",
        effect: 'config',
      },
      {
        name: 'Retirer la racine',
        text: "Retire la racine de la config. Les dépôts et leurs branches restent intacts sur le disque.",
        effect: 'config',
      },
      { name: t.cancel, text: 'Ferme la fenêtre sans rien faire. Échap fait de même.', effect: 'none' },
    ],
  },
]

// Minuscules et sans accents : « fusion » trouve « Branches fusionnées », « etat » trouve « État ».
const fold = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()

// Garde les entrées dont le nom ou l'explication contient le texte cherché ; les sections vides disparaissent.
export const filterHelp = (sections: HelpSection[], query: string): HelpSection[] => {
  const needle = fold(query.trim())
  if (!needle) return sections
  return sections
    .map(s => ({ ...s, entries: s.entries.filter(e => fold(`${e.name} ${e.text}`).includes(needle)) }))
    .filter(s => s.entries.length > 0)
}
