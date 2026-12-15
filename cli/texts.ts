// Textes propres à la commande en ligne ; ceux des actions viennent de core/i18n.
import type { Lang } from '../types'

const fr = {
  usage: `Usage : git-mod <commande> [options]

Commandes :
  status                 état des dépôts (commande par défaut)
  defaults               remet chaque dépôt sur sa branche par défaut
  pull                   met à jour la branche courante de chaque dépôt
  switch <branche>       bascule les dépôts qui ont cette branche
  merged [--delete]      liste les branches fusionnées ; --delete les supprime après confirmation
  align                  aligne les dépôts divergents sur le serveur, après confirmation
  scan [dossier]         ajoute la racine ou la rescanne ; sans dossier, rescanne toutes les racines
  roots                  liste les racines
  roots add <dossier>    ajoute une racine et la scanne
  roots remove <dossier> retire une racine de la config (rien n'est supprimé sur le disque)
  repos                  liste les dépôts et leurs réglages, par racine
  import [fichier]       reprend la config du mod Claude Code
  config                 affiche le chemin du fichier de config

Options :
  -r, --root <dossier>   n'agit que sur cette racine (par défaut : toutes)
  -y, --yes              confirme sans demander (merged --delete, align)
  -h, --help             affiche cette aide

Les réglages par dépôt (inclus, modifs gardées, branche manuelle) se changent dans le fichier de config.`,
  unknownCommand: (c: string) => `Commande inconnue : ${c}. Voir git-mod --help.`,
  missingBranch: 'Indique la branche : git-mod switch <branche>',
  noConfig: (path: string) =>
    `Aucune config dans ${path}.\nLance « git-mod import » pour reprendre celle du mod Claude Code, ou « git-mod scan <dossier> ».`,
  noRepos: 'Aucun dépôt inclus : lance « git-mod scan <dossier> » ou inclus-en dans la config.',
  badConfig: (path: string, e: string) =>
    `Config illisible (${path}) : ${e}\nCorrige le fichier, ou remplace-le avec « git-mod import --yes » ou « git-mod scan <dossier> --yes ».`,
  imported: (n: number, from: string, to: string) => `${n} dépôt(s) repris depuis ${from}\nConfig enregistrée dans ${to}`,
  importNotFound: 'Aucune config du mod Claude Code trouvée dans ~/.claude/plugins/store.',
  importExists: (path: string) => `Une config existe déjà (${path}) : ajoute --yes pour la remplacer.`,
  backedUp: (path: string) => `Ancienne config illisible copiée dans ${path}`,
  busy: (pid: string, lock: string) =>
    `Une autre action git-mod est en cours (processus ${pid}).\nSi aucune ne tourne, supprime le verrou : ${lock}`,
  confirm: 'Confirmer ? [o/N] ',
  isYes: (answer: string) => /^(o|oui|y|yes)$/i.test(answer.trim()),
  needsTty: 'Confirmation impossible sans terminal : ajoute --yes.',
  nothingDiverged: 'Aucun dépôt divergent',
  noRoots: 'Aucune racine : ajoutes-en une avec « git-mod roots add <dossier> ».',
  unknownRoot: (path: string) => `Racine inconnue : ${path}. Voir « git-mod roots ».`,
  missingRoot: 'Indique la racine : git-mod roots remove <dossier>',
  missingRootValue: 'Indique la racine après --root (ou -r) : --root <dossier>',
  missingRootToAdd: 'Indique le dossier : git-mod roots add <dossier>',
  rootRemoved: (path: string) => `Racine retirée : ${path} (rien n'a été supprimé sur le disque)`,
  rootLine: (tracked: number, total: number, scannedAt: string) =>
    `${tracked} suivi(s) sur ${total} dépôt(s)${scannedAt ? ` · scan le ${scannedAt}` : ' · jamais scannée'}`,
  repoLine: (inc: boolean, keep: boolean) => `${inc ? 'inclus' : 'exclu'}${keep ? ', modifs gardées' : ''}`,
  branchLine: (branch: string, source: string) => `branche ${branch || '?'} (${source})`,
}

const en: typeof fr = {
  usage: `Usage: git-mod <command> [options]

Commands:
  status                 repository status (default command)
  defaults               put each repository back on its default branch
  pull                   update the current branch of each repository
  switch <branch>        switch the repositories that have this branch
  merged [--delete]      list merged branches; --delete removes them after confirmation
  align                  align diverged repositories with the server, after confirmation
  scan [folder]          add the root or rescan it; without a folder, rescan every root
  roots                  list the roots
  roots add <folder>     add a root and scan it
  roots remove <folder>  remove a root from the config (nothing is deleted on disk)
  repos                  list repositories and their settings, by root
  import [file]          take over the Claude Code mod's config
  config                 print the config file path

Options:
  -r, --root <folder>    act on this root only (default: all of them)
  -y, --yes              confirm without asking (merged --delete, align)
  -h, --help             show this help

Per-repository settings (included, local changes kept, manual branch) are edited in the config file.`,
  unknownCommand: (c: string) => `Unknown command: ${c}. See git-mod --help.`,
  missingBranch: 'Give the branch: git-mod switch <branch>',
  noConfig: (path: string) =>
    `No config in ${path}.\nRun "git-mod import" to take over the Claude Code mod's config, or "git-mod scan <folder>".`,
  noRepos: 'No included repository: run "git-mod scan <folder>" or include some in the config.',
  badConfig: (path: string, e: string) =>
    `Unreadable config (${path}): ${e}\nFix the file, or replace it with "git-mod import --yes" or "git-mod scan <folder> --yes".`,
  imported: (n: number, from: string, to: string) => `${n} repository(ies) taken from ${from}\nConfig saved to ${to}`,
  importNotFound: 'No Claude Code mod config found in ~/.claude/plugins/store.',
  importExists: (path: string) => `A config already exists (${path}): add --yes to replace it.`,
  backedUp: (path: string) => `Unreadable old config copied to ${path}`,
  busy: (pid: string, lock: string) =>
    `Another git-mod action is running (process ${pid}).\nIf none is, delete the lock: ${lock}`,
  confirm: 'Confirm? [y/N] ',
  isYes: (answer: string) => /^(y|yes)$/i.test(answer.trim()),
  needsTty: 'Cannot confirm without a terminal: add --yes.',
  nothingDiverged: 'No diverged repository',
  noRoots: 'No root: add one with "git-mod roots add <folder>".',
  unknownRoot: (path: string) => `Unknown root: ${path}. See "git-mod roots".`,
  missingRoot: 'Give the root: git-mod roots remove <folder>',
  missingRootValue: 'Give the root after --root (or -r): --root <folder>',
  missingRootToAdd: 'Give the folder: git-mod roots add <folder>',
  rootRemoved: (path: string) => `Root removed: ${path} (nothing was deleted on disk)`,
  rootLine: (tracked: number, total: number, scannedAt: string) =>
    `${tracked} tracked out of ${total} repository(ies)${scannedAt ? ` · scanned ${scannedAt}` : ' · never scanned'}`,
  repoLine: (inc: boolean, keep: boolean) => `${inc ? 'included' : 'excluded'}${keep ? ', local changes kept' : ''}`,
  branchLine: (branch: string, source: string) => `branch ${branch || '?'} (${source})`,
}

export const cliTexts = (lang: Lang) => (lang === 'en' ? en : fr)
export type CliTexts = typeof fr
