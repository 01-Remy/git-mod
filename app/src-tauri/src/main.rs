// Squelette Rust : la logique git vit en TypeScript (../core), lancée depuis la fenêtre via le plugin shell.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_fs::init())
        .run(tauri::generate_context!())
        .expect("impossible de lancer git-mod");
}
