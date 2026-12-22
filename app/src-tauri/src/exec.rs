// Lance une commande déjà vérifiée (guard.rs), comme $.process.run de Claude Code : rend le code et les sorties
// quel que soit le code de sortie ; au délai, arrête la commande et tout ce qu'elle a lancé (ssh compris), puis
// rend une erreur « still running after », le message que le cœur reconnaît comme un délai dépassé.

use std::collections::HashMap;
use std::io::Read;
use std::os::unix::process::CommandExt;
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

#[derive(serde::Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct RunOut {
    pub exit_code: i32,
    pub stdout: String,
    pub stderr: String,
}

// Lit une sortie dans un tampon partagé : on peut en prendre le contenu même si le tuyau reste ouvert (un processus
// lancé par la commande et resté en vie, comme un ssh maître ControlPersist, garde la sortie de git ouverte).
struct Drain {
    buf: Arc<Mutex<Vec<u8>>>,
    handle: thread::JoinHandle<()>,
}

// Au-delà, la sortie est lue mais plus gardée : un processus resté en vie qui écrirait sans fin n'occupe pas la
// mémoire. Les sorties du cœur font quelques kilo-octets.
pub const MAX_OUTPUT: usize = 16 * 1024 * 1024;

fn drain(mut pipe: impl Read + Send + 'static) -> Drain {
    let buf = Arc::new(Mutex::new(Vec::new()));
    let shared = Arc::clone(&buf);
    let handle = thread::spawn(move || {
        let mut chunk = [0u8; 8192];
        while let Ok(n) = pipe.read(&mut chunk) {
            if n == 0 {
                break;
            }
            if let Ok(mut b) = shared.lock() {
                let room = MAX_OUTPUT.saturating_sub(b.len());
                b.extend_from_slice(&chunk[..n.min(room)]);
            }
        }
    });
    Drain { buf, handle }
}

impl Drain {
    fn text(&self) -> String {
        self.buf.lock().map(|b| String::from_utf8_lossy(&b).into_owned()).unwrap_or_default()
    }
}

// Temps laissé à la lecture une fois la commande finie : fixe, et pas borné par le délai de la commande, sinon une
// commande finie juste avant son délai rendrait des sorties tronquées.
const DRAIN_GRACE: Duration = Duration::from_secs(2);

// Attend la fin de la lecture des deux sorties, au plus jusqu'à l'échéance.
fn wait_drained(drains: &[&Drain], deadline: Instant) {
    while drains.iter().any(|d| !d.handle.is_finished()) && Instant::now() < deadline {
        thread::sleep(Duration::from_millis(10));
    }
}

pub fn run(argv: &[String], timeout: Duration, env: &HashMap<String, String>) -> Result<RunOut, String> {
    let (program, args) = argv.split_first().ok_or("commande vide")?;
    let mut child = Command::new(program)
        .args(args)
        .envs(env)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        // Groupe de processus à part : au délai, on arrête aussi ssh et les autres enfants de git.
        .process_group(0)
        .spawn()
        .map_err(|e| format!("spawn {program}: {e}"))?;
    let out = drain(child.stdout.take().ok_or("sortie indisponible")?);
    let err = drain(child.stderr.take().ok_or("sortie d'erreur indisponible")?);
    let deadline = Instant::now() + timeout;
    let pgid = child.id() as libc::pid_t;
    // Arrête la commande et tout son groupe, puis l'attend (pas de processus zombie).
    let stop = |child: &mut std::process::Child| {
        // SAFETY : kill(2) avec un pid négatif vise le groupe créé pour cette commande ; il n'a pas encore été
        // attendu, donc son numéro ne peut pas avoir été réutilisé.
        unsafe { libc::kill(-pgid, libc::SIGKILL) };
        let _ = child.wait();
    };
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if Instant::now() >= deadline => {
                stop(&mut child);
                return Err(format!("still running after {}ms", timeout.as_millis()));
            }
            Ok(None) => thread::sleep(Duration::from_millis(20)),
            Err(e) => {
                stop(&mut child);
                return Err(format!("attente de {program} impossible : {e}"));
            }
        }
    };
    // La commande est finie : ses sorties sont lues jusqu'au bout, sauf si un processus resté en vie les garde
    // ouvertes, auquel cas on prend ce qui est arrivé au bout du temps de lecture.
    wait_drained(&[&out, &err], Instant::now() + DRAIN_GRACE);
    let (stdout, stderr) = (out.text(), err.text());
    // Tuée par un signal : pas de code ; comme Claude Code, on la lit comme un échec (1).
    Ok(RunOut { exit_code: status.code().unwrap_or(1), stdout, stderr })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn argv(a: &[&str]) -> Vec<String> {
        a.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn rend_code_et_sorties() {
        let res = run(&argv(&["sh", "-c", "echo dehors; echo erreur >&2; exit 3"]), Duration::from_secs(5), &HashMap::new()).unwrap();
        assert_eq!(res.exit_code, 3);
        assert_eq!(res.stdout, "dehors\n");
        assert_eq!(res.stderr, "erreur\n");
    }

    #[test]
    fn delai_arrete_aussi_les_enfants() {
        let marker = std::env::temp_dir().join(format!("git-mod-exec-{}", std::process::id()));
        let _ = std::fs::remove_file(&marker);
        let script = format!("(sleep 1; touch {}) & sleep 5", marker.display());
        let started = Instant::now();
        let err = run(&argv(&["sh", "-c", &script]), Duration::from_millis(300), &HashMap::new()).unwrap_err();
        assert!(err.starts_with("still running after 300ms"), "{err}");
        assert!(started.elapsed() < Duration::from_secs(2));
        // L'enfant en arrière-plan a été arrêté avec le groupe : il n'écrit jamais son fichier.
        thread::sleep(Duration::from_millis(1500));
        assert!(!marker.exists());
    }

    #[test]
    fn sortie_gardee_ouverte_par_un_processus_reste() {
        // Le shell finit tout de suite mais laisse un enfant qui garde stdout ouvert 5 s.
        let started = Instant::now();
        let res = run(&argv(&["sh", "-c", "echo fini; setsid sleep 5 & exit 0"]), Duration::from_secs(30), &HashMap::new()).unwrap();
        assert_eq!(res.exit_code, 0);
        assert_eq!(res.stdout, "fini\n");
        assert!(started.elapsed() < Duration::from_secs(4), "{:?}", started.elapsed());
    }

    #[test]
    fn sortie_plafonnee() {
        // 20 Mo écrits : seuls MAX_OUTPUT sont gardés, et la commande se termine normalement.
        let res = run(&argv(&["sh", "-c", "head -c 20971520 /dev/zero"]), Duration::from_secs(20), &HashMap::new()).unwrap();
        assert_eq!(res.exit_code, 0);
        assert_eq!(res.stdout.len(), MAX_OUTPUT);
    }

    #[test]
    fn programme_introuvable() {
        let err = run(&argv(&["git-mod-programme-absent"]), Duration::from_secs(1), &HashMap::new()).unwrap_err();
        assert!(err.contains("spawn git-mod-programme-absent"));
        assert!(!err.contains("still running"));
    }

    #[test]
    fn environnement_ajoute() {
        let env = HashMap::from([("LC_ALL".to_string(), "C".to_string())]);
        let res = run(&argv(&["sh", "-c", "printf %s \"$LC_ALL\""]), Duration::from_secs(5), &env).unwrap();
        assert_eq!(res.stdout, "C");
    }
}
