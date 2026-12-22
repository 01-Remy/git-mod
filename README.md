# git-mod

Un mod Claude Code qui ajoute un panneau pour gérer d'un coup les branches de tous les dépôts git d'un dossier
(par exemple `/var/www`). La commande `/git-mod` ouvre le panneau.

## Ce qu'il fait

- **État des dépôts** : branche courante, commits en retard ou non poussés, modifs locales de chaque dépôt.
- **Branches par défaut** : passe chaque dépôt sur la branche par défaut annoncée par son serveur, puis récupère
  ses nouveaux commits.
- **Mettre à jour la branche courante** : pull en avance rapide dans chaque dépôt, sans changer de branche.
- **Basculer sur une branche** : passe sur une branche donnée les seuls dépôts qui l'ont, et la relie au serveur.
- **Chercher les branches fusionnées** : liste les branches locales déjà fusionnées et les supprime après
  confirmation.
- **Aligner sur le serveur** : quand une branche locale a divergé, la sauvegarde dans
  `backup/<branche>-local-<date>` puis la remet exactement sur celle du serveur, après confirmation.

## Réglages

Tout se règle dans le panneau (bouton « ⚙ Réglages ») et est gardé d'une session à l'autre :

- le dossier qui contient les dépôts, puis « Scanner » pour les trouver à tous les niveaux (sans `vendor` ni
  `node_modules`) et interroger le serveur de chacun sur sa branche par défaut ;
- pour chaque dépôt : inclus ou non, branche par défaut (corrigeable à la main), et « garder les modifs locales »
  pour un dépôt dont des fichiers versionnés sont modifiés en local (une config de dev, par exemple) : elles sont
  mises de côté puis réappliquées à chaque action, sans jamais être ajoutées à l'index ;
- la langue du panneau, français ou anglais.

## Installation

Dans une session Claude Code en terminal :

```
/plugin install git-mod --marketplace 01-Remy/git-mod
```

Depuis un shell :

```bash
claude plugin install git-mod --marketplace 01-Remy/git-mod
```

Dans l'app desktop : bouton + à côté de la zone de saisie, puis Plugins, Add marketplace avec `01-Remy/git-mod`,
puis Add plugin.

## Commande en ligne (sans Claude Code)

`bin/git-mod` fait les mêmes actions que le panneau, depuis n'importe quel terminal. Il faut Node 22.18 ou plus récent,
et aucune dépendance à installer. Pour l'avoir dans le PATH :

```bash
ln -s ~/dev/git-mod/bin/git-mod ~/.local/bin/git-mod
```

Sa config est un fichier à part, `~/.config/git-mod/config.json` (`git-mod config` affiche le chemin), qui peut
contenir plusieurs racines. Pour démarrer, reprendre celle du mod Claude Code, ou ajouter une racine :

```bash
git-mod import
```

```bash
git-mod roots add /var/www
```

Racines : `roots` les liste, `roots add <dossier>` en ajoute une et la scanne, `roots remove <dossier>` la retire de la
config (rien n'est supprimé sur le disque). `scan` sans dossier rescanne toutes les racines. Par défaut, les actions
portent sur les dépôts suivis de toutes les racines ; `--root <dossier>` (ou `-r`) les limite à une racine. Une
config à une seule racine, écrite par une version précédente, est reprise telle quelle et réécrite au nouveau format
au prochain enregistrement.

Commandes : `status` (par défaut), `defaults`, `pull`, `switch <branche>`, `merged [--delete]`, `align`, `scan`,
`roots`, `repos`, `import`, `config`. `git-mod --help` les détaille. La suppression des branches fusionnées et
l'alignement demandent une confirmation (`--yes` pour s'en passer dans un script). Une seule action qui modifie les
dépôts tourne à la fois, même depuis deux terminaux. Code de sortie : 0 si tout est en ordre, 1 si un dépôt est à
vérifier, 2 en cas d'erreur d'usage. Les réglages par dépôt (suivi, modifs gardées, branche corrigée) se changent dans
le fichier de config ; les deux configs (mod et commande) sont indépendantes après l'import.

## Développement

La logique git est dans `core/` et ne dépend pas de Claude Code : elle reçoit un exécuteur de commandes, un test
d'existence de dossier et les textes de la langue choisie (`core/env.ts`). `hooks/register.tsx` n'est que
l'adaptateur Claude Code (état affiché, verrou « une action à la fois », panneau). Une autre interface (TUI, appli de
bureau) peut réutiliser `core/` tel quel : c'est ce que fait la commande en ligne (`cli/`, lancée par `bin/git-mod`).

Les dépendances de développement (TypeScript et les types Node) ne servent qu'aux vérifications ; le mod lui-même
n'en a aucune :

```bash
npm install
```

Typage du mod, de la commande en ligne et de tous les tests :

```bash
npm run typecheck
```

Tests du cœur et de la commande en ligne contre de vrais dépôts git temporaires (Node 22.18 ou plus récent, git 2.32
ou plus récent) :

```bash
npm run test:core
```

Test du panneau tel que Claude Code le dessine (terminal et bureau), avec un git simulé :

```bash
npm run test:panel
```

Vérification du mod tel que Claude Code le charge :

```bash
claude plugin validate .
```
