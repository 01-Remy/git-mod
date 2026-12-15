// Côté Rust : la fenêtre ne lance rien elle-même. Elle demande ici une commande (vérifiée par guard.rs, lancée
// par exec.rs), la config partagée et le verrou « une action à la fois » (lock.rs), communs avec la commande en
// ligne. La logique git reste en TypeScript (../core).
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod exec;
mod guard;
mod lock;

use std::collections::HashMap;
use std::time::Duration;

// Délai maximal accepté, comme $.process.run (10 min).
const MAX_TIMEOUT_MS: u64 = 600_000;

#[tauri::command]
async fn run_command(argv: Vec<String>, timeout_ms: u64, env: HashMap<String, String>) -> Result<exec::RunOut, String> {
    guard::check(&argv, &env)?;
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

#[tauri::command]
async fn lock_acquire() -> Result<lock::Acquired, String> {
    tauri::async_runtime::spawn_blocking(|| lock::acquire(&lock::config_path()))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
fn lock_release() {
    lock::release(&lock::config_path());
}

fn main() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![run_command, config_path, read_config, write_config, lock_acquire, lock_release])
        // Fermer la fenêtre pendant une action ne doit pas laisser le verrou : il porte notre pid, que la commande
        // en ligne verrait mort ensuite, mais autant le retirer tout de suite.
        .build(tauri::generate_context!())
        .expect("impossible de lancer git-mod")
        .run(|_, event| {
            if let tauri::RunEvent::Exit = event {
                lock::release(&lock::config_path());
            }
        });
}
