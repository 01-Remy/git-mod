// Ce que le cœur attend de son hôte. Le mod Claude Code le fournit avec `$.process.run` et `$.fs.exists` ;
// une autre interface (TUI, appli de bureau, tests) avec child_process et fs.
import type { Texts } from './i18n'

export type RunResult = { exitCode: number; stdout: string; stderr: string }

// Lance une commande par son vecteur d'arguments, sans shell, et rend son résultat quel que soit le code de sortie.
// Ne rejette que si la commande ne peut pas démarrer ou dépasse le délai (elle est alors arrêtée).
// `env` : variables posées par-dessus l'environnement de l'hôte.
export type Runner = (argv: readonly string[], init?: { timeoutMs?: number; env?: Record<string, string> }) => Promise<RunResult>

export type Ctx = {
  run: Runner
  exists: (path: string) => Promise<boolean>
  // Textes dans la langue choisie : les notes des lignes de résultat en viennent.
  t: Texts
}
