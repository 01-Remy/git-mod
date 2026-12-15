// Config partagée et verrou « une action à la fois », identiques à ceux de la commande en ligne (cli/config.ts) :
// même chemin, même fichier de verrou, même protocole. Une action de l'app et une commande git-mod lancée dans un
// terminal ne tournent donc jamais en même temps.

use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::thread;
use std::time::{Duration, Instant, SystemTime};

// GIT_MOD_CONFIG remplace le chemin entier ; sinon $XDG_CONFIG_HOME/git-mod/config.json ou ~/.config/git-mod/….
pub fn config_path() -> PathBuf {
    if let Some(p) = std::env::var_os("GIT_MOD_CONFIG").filter(|p| !p.is_empty()) {
        return PathBuf::from(p);
    }
    let base = std::env::var_os("XDG_CONFIG_HOME")
        .filter(|p| !p.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(std::env::var_os("HOME").unwrap_or_default()).join(".config"));
    base.join("git-mod").join("config.json")
}

pub fn read_config(file: &Path) -> Result<Option<String>, String> {
    match fs::read_to_string(file) {
        Ok(text) => Ok(Some(text)),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("lecture de {} : {e}", file.display())),
    }
}

// Écriture dans un fichier voisin puis renommage : une coupure ne laisse jamais une config à moitié écrite.
pub fn write_config(file: &Path, text: &str) -> Result<(), String> {
    let dir = file.parent().ok_or("chemin de config sans dossier")?;
    fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let tmp = file.with_extension(format!("json.{}.tmp", std::process::id()));
    fs::write(&tmp, text).map_err(|e| e.to_string())?;
    fs::rename(&tmp, file).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        e.to_string()
    })
}

// ---- verrou ----

fn lock_path(config: &Path) -> PathBuf {
    config.parent().unwrap_or(Path::new(".")).join("lock")
}

fn read_or_none(path: &Path) -> Result<Option<String>, String> {
    match fs::read_to_string(path) {
        Ok(s) => Ok(Some(s.trim().to_string())),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

// Vivant si kill(pid, 0) réussit ou est refusé (EPERM : il existe, à un autre utilisateur). Un pid vide ou ≤ 0
// viserait un groupe de processus : verrou considéré comme mort.
fn is_alive(content: &str) -> bool {
    let Ok(pid) = content.parse::<i32>() else { return false };
    if pid <= 0 {
        return false;
    }
    // SAFETY : le signal 0 ne fait que tester l'existence du processus.
    let res = unsafe { libc::kill(pid, 0) };
    res == 0 || std::io::Error::last_os_error().raw_os_error() == Some(libc::EPERM)
}

fn age(path: &Path) -> Option<Duration> {
    let modified = fs::metadata(path).and_then(|m| m.modified()).ok()?;
    Some(SystemTime::now().duration_since(modified).unwrap_or_default())
}

// Vide, un verrou n'est périmé qu'après 2 s (ancienne version : fichier créé puis pid écrit).
const EMPTY_GRACE: Duration = Duration::from_secs(2);
fn is_stale(content: &str, path: &Path) -> bool {
    if content.is_empty() {
        age(path).unwrap_or_default() >= EMPTY_GRACE
    } else {
        !is_alive(content)
    }
}

fn unique(path: &Path, tag: &str) -> PathBuf {
    let nanos = SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).unwrap_or_default().subsec_nanos();
    let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    path.with_file_name(format!("{name}.{tag}.{}.{nanos:08x}", std::process::id()))
}

// Crée le verrou d'un coup, pid compris : pid écrit dans un fichier à part, puis relié sous le nom du verrou. Le
// lien échoue si le verrou existe déjà, et un verrou n'est jamais visible vide.
fn try_create(path: &Path) -> Result<bool, String> {
    let tmp = unique(path, "new");
    fs::write(&tmp, std::process::id().to_string()).map_err(|e| e.to_string())?;
    let res = fs::hard_link(&tmp, path);
    let _ = fs::remove_file(&tmp);
    match res {
        Ok(()) => Ok(true),
        Err(e) if e.kind() == ErrorKind::AlreadyExists => Ok(false),
        Err(e) => Err(e.to_string()),
    }
}

// La reprise d'un verrou mort est réservée à un seul processus, par un dossier créé de façon atomique ; s'il traîne
// plus de 10 s (processus tué à ce moment-là), il est repris.
const RECLAIM_STALE: Duration = Duration::from_secs(10);
fn take_reclaim(guard: &Path) -> Result<bool, String> {
    match fs::create_dir(guard) {
        Ok(()) => Ok(true),
        Err(e) if e.kind() == ErrorKind::AlreadyExists => {
            if age(guard).unwrap_or_default() > RECLAIM_STALE {
                let _ = fs::remove_dir_all(guard);
            }
            Ok(false)
        }
        Err(e) => Err(e.to_string()),
    }
}

#[derive(serde::Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum Acquired {
    Taken,
    // `own` : le verrou est tenu par l'app elle-même (commandes d'une page rechargée qui finissent).
    Busy { pid: String, own: bool },
}

fn busy(pid: String) -> Acquired {
    let own = pid == std::process::id().to_string();
    Acquired::Busy { pid, own }
}

// Pose le verrou, ou rend le pid de l'action déjà en cours. Même raisonnement de sûreté que cli/config.ts : seul le
// lien pose un verrou, et un verrou mort n'est retiré que sous le verrou de reprise, après revérification.
pub fn acquire(config: &Path) -> Result<Acquired, String> {
    let path = lock_path(config);
    let guard = path.with_file_name("lock.reclaim");
    fs::create_dir_all(path.parent().unwrap_or(Path::new("."))).map_err(|e| e.to_string())?;
    let deadline = Instant::now() + Duration::from_secs(3);
    while Instant::now() < deadline {
        if try_create(&path)? {
            return Ok(Acquired::Taken);
        }
        let Some(holder) = read_or_none(&path)? else { continue };
        if !is_stale(&holder, &path) {
            return Ok(busy(if holder.is_empty() { "?".into() } else { holder }));
        }
        if !take_reclaim(&guard)? {
            thread::sleep(Duration::from_millis(20));
            continue;
        }
        let current = read_or_none(&path);
        if let Ok(Some(current)) = &current {
            if is_stale(current, &path) {
                let _ = fs::remove_file(&path);
            }
        }
        let _ = fs::remove_dir_all(&guard);
        current?;
    }
    let pid = read_or_none(&path)?.filter(|p| !p.is_empty()).unwrap_or_else(|| "?".into());
    Ok(busy(pid))
}

// Ne retire que son propre verrou, jamais celui qu'un autre processus aurait posé entre-temps.
pub fn release(config: &Path) {
    let path = lock_path(config);
    if read_or_none(&path).ok().flatten().as_deref() == Some(std::process::id().to_string().as_str()) {
        let _ = fs::remove_file(&path);
    }
}

// Ce que la fenêtre a en cours, pour ne jamais laisser le verrou pris quand elle se recharge au milieu d'une action
// (son « finally » ne s'exécute alors jamais, et le verrou porterait le pid de l'app, toujours vivante).
#[derive(Default, Debug)]
pub struct Session {
    held: bool,
    running: usize,
    release_when_idle: bool,
    // Numéro de la page chargée : change à chaque (re)chargement.
    page: u64,
}

impl Session {
    pub fn page(&self) -> u64 {
        self.page
    }

    // Verrou posé pour la page `page`. Faux si la fenêtre s'est rechargée entre-temps : la page qui l'a demandé
    // n'existe plus et ne le rendra jamais, l'appelant doit le rendre tout de suite.
    pub fn acquired(&mut self, page: u64) -> bool {
        if page != self.page {
            return false;
        }
        self.held = true;
        self.release_when_idle = false;
        true
    }

    pub fn released(&mut self) {
        self.held = false;
        self.release_when_idle = false;
    }

    pub fn command_started(&mut self) {
        self.running += 1;
    }

    // Vrai si le verrou doit être libéré maintenant : la page qui le tenait a été rechargée et sa dernière commande
    // vient de finir.
    pub fn command_finished(&mut self) -> bool {
        self.running = self.running.saturating_sub(1);
        self.held && self.release_when_idle && self.running == 0
    }

    // La fenêtre (re)charge sa page. Vrai si le verrou doit être libéré tout de suite ; sinon il le sera à la fin de
    // la dernière commande encore en cours, pour qu'aucune commande de l'ancienne page ne tourne sans verrou.
    pub fn page_loaded(&mut self) -> bool {
        self.page += 1;
        if !self.held {
            return false;
        }
        if self.running == 0 {
            return true;
        }
        self.release_when_idle = true;
        false
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dir(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("git-mod-lock-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d.join("config.json")
    }

    #[test]
    fn pose_puis_libere() {
        let config = dir("simple");
        assert_eq!(acquire(&config).unwrap(), Acquired::Taken);
        assert_eq!(fs::read_to_string(lock_path(&config)).unwrap(), std::process::id().to_string());
        release(&config);
        assert!(!lock_path(&config).exists());
    }

    #[test]
    fn verrou_vivant_d_un_autre_processus() {
        let config = dir("vivant");
        // pid 1 existe toujours (EPERM pour un utilisateur ordinaire : compté vivant).
        fs::write(lock_path(&config), "1").unwrap();
        assert_eq!(acquire(&config).unwrap(), Acquired::Busy { pid: "1".into(), own: false });
        // Ce n'est pas le nôtre : release n'y touche pas.
        release(&config);
        assert!(lock_path(&config).exists());
    }

    #[test]
    fn verrou_mort_repris() {
        let config = dir("mort");
        // Un pid très grand n'existe pas.
        fs::write(lock_path(&config), "999999999").unwrap();
        assert_eq!(acquire(&config).unwrap(), Acquired::Taken);
        release(&config);
    }

    #[test]
    fn verrou_vide_recent_respecte() {
        let config = dir("vide");
        fs::write(lock_path(&config), "").unwrap();
        assert_eq!(acquire(&config).unwrap(), Acquired::Busy { pid: "?".into(), own: false });
    }

    #[test]
    fn rechargement_sans_commande_en_cours_libere_tout_de_suite() {
        let mut session = Session::default();
        assert!(!session.page_loaded(), "premier chargement, rien de tenu");
        let page = session.page();
        assert!(session.acquired(page));
        assert!(session.page_loaded());
    }

    #[test]
    fn rechargement_pendant_des_commandes_libere_apres_la_derniere() {
        let mut session = Session::default();
        let page = session.page();
        assert!(session.acquired(page));
        session.command_started();
        session.command_started();
        assert!(!session.page_loaded());
        assert!(!session.command_finished());
        assert!(session.command_finished());
    }

    #[test]
    fn sans_rechargement_la_fin_des_commandes_ne_libere_rien() {
        let mut session = Session::default();
        let page = session.page();
        assert!(session.acquired(page));
        session.command_started();
        assert!(!session.command_finished());
        // Verrou rendu normalement par la fenêtre, puis rechargement : rien à libérer.
        session.released();
        assert!(!session.page_loaded());
    }

    #[test]
    fn verrou_pose_pour_une_page_disparue_est_refuse() {
        let mut session = Session::default();
        let page = session.page();
        // Rechargement pendant que le verrou se pose.
        assert!(!session.page_loaded());
        assert!(!session.acquired(page));
        // Rien n'est noté tenu : un rechargement suivant n'a rien à libérer.
        assert!(!session.page_loaded());
    }

    #[test]
    fn verrou_tenu_par_l_app_elle_meme() {
        let config = dir("propre");
        fs::write(lock_path(&config), std::process::id().to_string()).unwrap();
        assert_eq!(acquire(&config).unwrap(), Acquired::Busy { pid: std::process::id().to_string(), own: true });
    }

    #[test]
    fn config_absente_puis_ecrite() {
        let config = dir("config");
        assert_eq!(read_config(&config).unwrap(), None);
        write_config(&config, "{\"version\":2}\n").unwrap();
        assert_eq!(read_config(&config).unwrap().as_deref(), Some("{\"version\":2}\n"));
        let leftovers: Vec<_> = fs::read_dir(config.parent().unwrap()).unwrap().filter_map(|e| e.ok()).map(|e| e.file_name()).collect();
        assert_eq!(leftovers.len(), 1, "{leftovers:?}");
    }
}
