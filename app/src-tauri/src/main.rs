// Côté Rust : la fenêtre ne lance rien elle-même. Elle demande ici une commande (vérifiée par guard.rs, lancée
// par exec.rs), la config partagée et le verrou « une action à la fois » (lock.rs), communs avec la commande en
// ligne. La logique git reste en TypeScript (../core).
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod exec;
mod guard;
mod lock;

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::Duration;

use tauri::webview::PageLoadEvent;
use tauri::{AppHandle, Manager, State};

// Délai maximal accepté, comme $.process.run (10 min).
const MAX_TIMEOUT_MS: u64 = 600_000;

type SessionState = Mutex<lock::Session>;

// Un verrou Rust empoisonné (panique ailleurs) ne doit pas bloquer l'app : on reprend son contenu.
fn session(app: &AppHandle) -> std::sync::MutexGuard<'_, lock::Session> {
    lock_session(app.state::<SessionState>().inner())
}

// Compte une commande en cours ; à sa fin (même en erreur), libère le verrou si la page qui le tenait a été rechargée.
// Le Mutex n'est tenu que le temps de lire et retirer un petit fichier.
struct Running(AppHandle);

impl Running {
    fn start(app: AppHandle) -> Self {
        session(&app).command_started();
        Running(app)
    }
}

impl Drop for Running {
    fn drop(&mut self) {
        let mut s = session(&self.0);
        if s.command_finished() {
            lock::release(&lock::config_path());
            s.released();
        }
    }
}

#[tauri::command]
async fn run_command(app: AppHandle, argv: Vec<String>, timeout_ms: u64, env: HashMap<String, String>) -> Result<exec::RunOut, String> {
    guard::check(&argv, &env)?;
    let _running = Running::start(app);
    let timeout = Duration::from_millis(timeout_ms.clamp(1, MAX_TIMEOUT_MS));
    tauri::async_runtime::spawn_blocking(move || exec::run(&argv, timeout, &env))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
fn config_path() -> String {
    lock::config_path().display().to_string()
}

#[tauri::command]
fn read_config() -> Result<Option<String>, String> {
    lock::read_config(&lock::config_path())
}

#[tauri::command]
fn write_config(text: String) -> Result<(), String> {
    lock::write_config(&lock::config_path(), &text)
}

fn lock_session(state: &SessionState) -> std::sync::MutexGuard<'_, lock::Session> {
    state.lock().unwrap_or_else(|e| e.into_inner())
}

#[tauri::command]
async fn lock_acquire(session: State<'_, SessionState>) -> Result<lock::Acquired, String> {
    let page = lock_session(&session).page();
    let acquired = tauri::async_runtime::spawn_blocking(|| lock::acquire(&lock::config_path()))
        .await
        .map_err(|e| e.to_string())??;
    if acquired == lock::Acquired::Taken && !lock_session(&session).acquired(page) {
        // La page qui l'a demandé a été rechargée pendant la pose : elle ne le rendrait jamais.
        lock::release(&lock::config_path());
        return Err("fenêtre rechargée pendant la pose du verrou".into());
    }
    Ok(acquired)
}

#[tauri::command]
fn lock_release(session: State<'_, SessionState>) {
    lock::release(&lock::config_path());
    lock_session(&session).released();
}

fn main() {
    tauri::Builder::default()
        .manage(SessionState::default())
        // Page rechargée (F5, rechargement à chaud) au milieu d'une action : son « finally » ne rendra jamais le
        // verrou ; on le rend ici, dès que ses commandes encore en cours sont finies.
        .on_page_load(|webview, payload| {
            if payload.event() != PageLoadEvent::Started {
                return;
            }
            let mut s = session(webview.app_handle());
            if s.page_loaded() {
                lock::release(&lock::config_path());
                s.released();
            }
        })
        .invoke_handler(tauri::generate_handler![run_command, config_path, read_config, write_config, lock_acquire, lock_release])
        // Fermer l'app pendant une action ne doit pas laisser le verrou. (Après un arrêt brutal, il porte un pid mort,
        // que l'app comme la commande en ligne reprennent d'elles-mêmes.)
        .build(tauri::generate_context!())
        .expect("impossible de lancer git-mod")
        .run(|_, event| {
            if let tauri::RunEvent::Exit = event {
                lock::release(&lock::config_path());
            }
        });
}
