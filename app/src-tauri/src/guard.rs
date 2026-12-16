// Liste blanche des commandes que la fenêtre peut faire lancer : exactement les formes qu'utilise le cœur
// (../../core). Tout le reste est refusé, même si un script malveillant arrivait dans la fenêtre : pas d'option
// qui exécute un programme (--upload-pack, -c alias…, find -exec), pas d'écriture de config git, réseau vers
// « origin » seulement. Une nouvelle commande git dans le cœur doit être ajoutée ici (et dans les tests).

use std::collections::HashMap;

// Doit rester identique à SSH dans core/repo.ts.
pub const SSH: &str = "ssh -o ConnectTimeout=15 -o BatchMode=yes";

// Variables d'environnement permises, avec leur seule valeur possible.
const ENV: [(&str, &str); 2] = [("GIT_TERMINAL_PROMPT", "0"), ("LC_ALL", "C")];

// Nom de branche ou de référence passé à git : jamais lu comme une option.
fn is_name(s: &str) -> bool {
    !s.is_empty() && !s.starts_with('-') && !s.chars().any(|c| c.is_control())
}

fn is_abs_path(s: &str) -> bool {
    s.starts_with('/') && !s.chars().any(|c| c.is_control())
}

fn is_file(s: &str) -> bool {
    !s.is_empty() && !s.chars().any(|c| c == '\0')
}

fn same(args: &[&str], expected: &[&str]) -> bool {
    args == expected
}

// Arguments après la sous-commande git.
fn git_subcommand_ok(cmd: &str, args: &[&str]) -> bool {
    match cmd {
        "config" => same(args, &["--get", "core.sshCommand"]),
        "fetch" => same(args, &["-q", "--prune", "origin"]),
        "pull" => same(args, &["-q", "--ff-only"]),
        "ls-remote" => same(args, &["--symref", "origin", "HEAD"]),
        "status" => same(args, &["--porcelain", "-uno"]),
        "rev-list" => same(args, &["--left-right", "--count", "@{u}...HEAD"]),
        "ls-files" => same(args, &["--others"]),
        "reset" => same(args, &["-q", "--hard", "@{u}"]),
        "symbolic-ref" => same(args, &["-q", "--short", "refs/remotes/origin/HEAD"]),
        "checkout" => args.len() == 1 && is_name(args[0]),
        "rev-parse" => args.len() == 3 && args[0] == "-q" && args[1] == "--verify" && is_name(args[2]),
        "diff" => same(args, &["--name-only", "HEAD", "@{u}"]) || same(args, &["--name-only", "--diff-filter=U"]),
        "restore" => args.len() > 2 && args[0] == "--staged" && args[1] == "--" && args[2..].iter().all(|f| is_file(f)),
        "stash" => {
            same(args, &["list"])
                || same(args, &["pop"])
                || same(args, &["push", "-q", "-m", "git-mod modifs locales"])
                || same(args, &["show", "--name-only", "stash@{0}"])
        }
        "branch" => match args {
            ["--show-current"] | ["--format=%(refname:short)"] => true,
            ["--format=%(refname:short)", "--merged", r] => is_name(r),
            ["-D", names @ ..] => !names.is_empty() && names.iter().all(|n| is_name(n)),
            ["-q", up, b] => up.strip_prefix("--set-upstream-to=origin/") == Some(*b) && is_name(b),
            [backup, b] => backup.starts_with("backup/") && is_name(backup) && is_name(b),
            _ => false,
        },
        _ => false,
    }
}

fn git_ok(args: &[&str]) -> bool {
    // git -C <dépôt> [-c core.sshCommand=<SSH>] <sous-commande> …
    let ["-C", repo, rest @ ..] = args else { return false };
    if !is_abs_path(repo) {
        return false;
    }
    let own_ssh = format!("core.sshCommand={SSH}");
    let rest = match rest {
        ["-c", value, after @ ..] if *value == own_ssh => after,
        _ => rest,
    };
    match rest {
        [cmd, sub @ ..] => git_subcommand_ok(cmd, sub),
        [] => false,
    }
}

// Le scan de core/scan.ts : dépôts sous une racine, sans descendre dans node_modules ni vendor.
fn find_ok(args: &[&str]) -> bool {
    match args {
        [root, rest @ ..] => {
            is_abs_path(root)
                && same(
                    rest,
                    &["(", "-name", "node_modules", "-o", "-name", "vendor", ")", "-prune", "-o", "-name", ".git", "-print", "-prune"],
                )
        }
        [] => false,
    }
}

// Rend une erreur lisible si la commande ou son environnement n'est pas permis.
pub fn check(argv: &[String], env: &HashMap<String, String>) -> Result<(), String> {
    for (key, value) in env {
        if !ENV.iter().any(|(k, v)| k == key && v == value) {
            return Err(format!("variable d'environnement refusée : {key}"));
        }
    }
    let args: Vec<&str> = argv.iter().map(String::as_str).collect();
    let ok = match args.as_slice() {
        ["git", rest @ ..] => git_ok(rest),
        ["find", rest @ ..] => find_ok(rest),
        ["test", "-e", path] => is_abs_path(path),
        _ => false,
    };
    if ok {
        Ok(())
    } else {
        Err(format!("commande refusée : {}", argv.join(" ")))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ok(argv: &[&str]) -> bool {
        check(&argv.iter().map(|s| s.to_string()).collect::<Vec<_>>(), &HashMap::new()).is_ok()
    }

    fn git(args: &[&str]) -> Vec<String> {
        let mut v = vec!["git".to_string(), "-C".to_string(), "/var/www/app".to_string()];
        v.extend(args.iter().map(|s| s.to_string()));
        v
    }

    fn ok_git(args: &[&str]) -> bool {
        check(&git(args), &HashMap::new()).is_ok()
    }

    // Toutes les commandes du cœur (core/repo.ts, core/actions.ts, core/scan.ts).
    #[test]
    fn accepte_les_commandes_du_coeur() {
        let ssh = format!("core.sshCommand={SSH}");
        let cases: Vec<Vec<&str>> = vec![
            vec!["config", "--get", "core.sshCommand"],
            vec!["-c", &ssh, "fetch", "-q", "--prune", "origin"],
            vec!["fetch", "-q", "--prune", "origin"],
            vec!["-c", &ssh, "pull", "-q", "--ff-only"],
            vec!["-c", &ssh, "ls-remote", "--symref", "origin", "HEAD"],
            vec!["branch", "--show-current"],
            vec!["status", "--porcelain", "-uno"],
            vec!["rev-list", "--left-right", "--count", "@{u}...HEAD"],
            vec!["rev-parse", "-q", "--verify", "refs/heads/1234-ticket"],
            vec!["rev-parse", "-q", "--verify", "refs/remotes/origin/main"],
            vec!["branch", "--format=%(refname:short)"],
            vec!["branch", "--format=%(refname:short)", "--merged", "origin/develop"],
            vec!["stash", "list"],
            vec!["stash", "push", "-q", "-m", "git-mod modifs locales"],
            vec!["stash", "show", "--name-only", "stash@{0}"],
            vec!["stash", "pop"],
            vec!["diff", "--name-only", "--diff-filter=U"],
            vec!["restore", "--staged", "--", "a.php", "-dossier/b.txt"],
            vec!["checkout", "main"],
            vec!["branch", "-q", "--set-upstream-to=origin/1234-ticket", "1234-ticket"],
            vec!["branch", "-D", "old-1", "feature/old-2"],
            vec!["diff", "--name-only", "HEAD", "@{u}"],
            vec!["ls-files", "--others"],
            vec!["branch", "backup/main-local-20261215-104200", "main"],
            vec!["reset", "-q", "--hard", "@{u}"],
            vec!["symbolic-ref", "-q", "--short", "refs/remotes/origin/HEAD"],
        ];
        for case in cases {
            assert!(ok_git(&case), "refusée à tort : {case:?}");
        }
        assert!(ok(&["find", "/var/www", "(", "-name", "node_modules", "-o", "-name", "vendor", ")", "-prune", "-o", "-name", ".git", "-print", "-prune"]));
        assert!(ok(&["test", "-e", "/var/www/app"]));
    }

    #[test]
    fn refuse_ce_qui_peut_executer_ou_ecrire() {
        let refused: Vec<Vec<&str>> = vec![
            vec!["fetch", "--upload-pack=touch /tmp/x", "origin"],
            vec!["fetch", "-q", "ext::sh -c touch% /tmp/x"],
            vec!["ls-remote", "-u", "touch /tmp/x", "origin"],
            vec!["-c", "core.sshCommand=touch /tmp/x", "fetch", "-q", "--prune", "origin"],
            vec!["-c", "alias.x=!touch /tmp/x", "x"],
            vec!["config", "core.sshCommand", "touch /tmp/x"],
            vec!["config", "--global", "--get", "core.sshCommand"],
            vec!["checkout", "--orphan", "x"],
            vec!["branch", "-D", "--", "x"],
            vec!["branch", "-D"],
            vec!["branch", "main-copie", "main"],
            vec!["rev-parse", "-q", "--verify", "--git-dir=/tmp"],
            vec!["diff", "--output=/tmp/x", "HEAD"],
            vec!["clone", "https://example.com/x"],
            vec!["push", "origin", "main"],
        ];
        for case in refused {
            assert!(!ok_git(&case), "acceptée à tort : {case:?}");
        }
        // -C relatif, sans -C, programme non permis, find avec -exec.
        assert!(!ok(&["git", "-C", "app", "status", "--porcelain", "-uno"]));
        assert!(!ok(&["git", "status", "--porcelain", "-uno"]));
        assert!(!ok(&["sh", "-c", "true"]));
        assert!(!ok(&["find", "/", "-exec", "rm", "{}", ";"]));
        assert!(!ok(&["test", "-e", "relatif"]));
        assert!(!ok(&[]));
    }

    #[test]
    fn environnement_limite() {
        let argv = git(&["status", "--porcelain", "-uno"]);
        let env = |k: &str, v: &str| HashMap::from([(k.to_string(), v.to_string())]);
        assert!(check(&argv, &env("GIT_TERMINAL_PROMPT", "0")).is_ok());
        assert!(check(&argv, &env("LC_ALL", "C")).is_ok());
        assert!(check(&argv, &env("GIT_SSH_COMMAND", "touch /tmp/x")).is_err());
        assert!(check(&argv, &env("LC_ALL", "fr_FR.UTF-8")).is_err());
    }
}
