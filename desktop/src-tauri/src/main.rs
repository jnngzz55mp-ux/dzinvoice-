#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use serde_json::Value;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;
use tauri::{AppHandle, Manager, RunEvent, State};

static TMP_SEQ: AtomicU64 = AtomicU64::new(1);

struct DebouncedWrite {
    pending: Arc<Mutex<Option<(PathBuf, Value)>>>,
}

fn data_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("app_data_dir: {e}"))?;
    fs::create_dir_all(&dir).map_err(|e| format!("create data dir: {e}"))?;
    Ok(dir)
}

fn db_path(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(data_dir(app)?.join("dzinvoice_db_v2.json"))
}

fn backup_path(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(data_dir(app)?.join("dzinvoice_db_v2.backup.json"))
}

fn migrated_marker_path(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(data_dir(app)?.join(".electron_migrated"))
}

fn atomic_write_json(path: &Path, data: &Value) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("create parent: {e}"))?;
    }
    let seq = TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let tmp = path.with_extension(format!("json.tmp-{}-{}", std::process::id(), seq));
    let text = serde_json::to_string_pretty(data).map_err(|e| format!("serialize: {e}"))?;
    fs::write(&tmp, text).map_err(|e| format!("write temp: {e}"))?;
    if let Err(err) = fs::rename(&tmp, path) {
        let _ = fs::remove_file(&tmp);
        return Err(format!("rename: {err}"));
    }
    Ok(())
}

fn flush_pending(pending: &Mutex<Option<(PathBuf, Value)>>) {
    if let Ok(mut guard) = pending.lock() {
        if let Some((path, value)) = guard.take() {
            let _ = atomic_write_json(&path, &value);
        }
    }
}

fn electron_user_data_candidates(app: &AppHandle) -> Vec<PathBuf> {
    let mut candidates = Vec::new();
    if let Ok(home) = app.path().home_dir() {
        candidates.push(home.join("Library/Application Support/DzInvoice"));
        candidates.push(home.join(".config/DzInvoice"));
        candidates.push(home.join(".config/dzinvoice"));
        candidates.push(home.join(".local/share/DzInvoice"));
    }
    if let Ok(appdata) = app.path().app_data_dir() {
        if let Some(parent) = appdata.parent() {
            candidates.push(parent.join("DzInvoice"));
        }
    }
    candidates
}

fn copy_file_if_present(source: &Path, target: &Path) {
    if source.exists() && !target.exists() {
        let _ = fs::copy(source, target);
    }
}

fn migrate_electron_data(app: &AppHandle) -> Result<bool, String> {
    let target = db_path(app)?;
    let marker = migrated_marker_path(app)?;
    if target.exists() || marker.exists() {
        return Ok(false);
    }
    let target_dir = data_dir(app)?;

    for dir in electron_user_data_candidates(app) {
        if !dir.exists() {
            continue;
        }
        let old_db = dir.join("dzinvoice_db_v2.json");
        if old_db.exists() {
            fs::copy(&old_db, &target).map_err(|e| format!("copy db: {e}"))?;

            let old_backup = dir.join("dzinvoice_db_v2.backup.json");
            let new_backup = backup_path(app)?;
            copy_file_if_present(&old_backup, &new_backup);

            for name in ["dzinvoice_lang", "dzinvoice_voicelang", "dzinvoice_unlocked"] {
                copy_file_if_present(&dir.join(name), &target_dir.join(name));
            }
            let _ = fs::write(&marker, b"1");
            return Ok(true);
        }

        let old_backup = dir.join("dzinvoice_db_v2.backup.json");
        if old_backup.exists() {
            let text = fs::read_to_string(&old_backup).map_err(|e| e.to_string())?;
            let value: Value = serde_json::from_str(&text).map_err(|e| e.to_string())?;
            let data = value.get("data").cloned().unwrap_or(value);
            atomic_write_json(&target, &data)?;
            let new_backup = backup_path(app)?;
            copy_file_if_present(&old_backup, &new_backup);
            for name in ["dzinvoice_lang", "dzinvoice_voicelang", "dzinvoice_unlocked"] {
                copy_file_if_present(&dir.join(name), &target_dir.join(name));
            }
            let _ = fs::write(&marker, b"1");
            return Ok(true);
        }
    }
    Ok(false)
}

#[tauri::command]
fn storage_read(app: AppHandle) -> Result<Value, String> {
    migrate_electron_data(&app).ok();
    let path = db_path(&app)?;
    if !path.exists() {
        return Ok(Value::Null);
    }
    let text = fs::read_to_string(&path).map_err(|e| format!("read db: {e}"))?;
    match serde_json::from_str::<Value>(&text) {
        Ok(value) => Ok(value),
        Err(_) => {
            let backup = backup_path(&app)?;
            if let Ok(text) = fs::read_to_string(&backup) {
                if let Ok(value) = serde_json::from_str::<Value>(&text) {
                    return Ok(value);
                }
            }
            Ok(Value::Null)
        }
    }
}

#[tauri::command]
fn storage_write(app: AppHandle, data: Value, state: State<'_, DebouncedWrite>) -> Result<Value, String> {
    let db = db_path(&app)?;
    let backup = backup_path(&app)?;
    atomic_write_json(&backup, &data)?;
    *state.pending.lock().map_err(|e| e.to_string())? = Some((db, data));

    let pending = state.pending.clone();
    thread::spawn(move || {
        thread::sleep(Duration::from_millis(180));
        flush_pending(&pending);
    });
    Ok(Value::Bool(true))
}

#[tauri::command]
fn storage_backup(app: AppHandle, data: Value) -> Result<Value, String> {
    atomic_write_json(&backup_path(&app)?, &data)?;
    Ok(Value::Bool(true))
}

#[tauri::command]
fn storage_restore(app: AppHandle) -> Result<Value, String> {
    let path = backup_path(&app)?;
    let text = fs::read_to_string(&path).map_err(|e| format!("read backup: {e}"))?;
    serde_json::from_str(&text).map_err(|e| format!("parse backup: {e}"))
}

#[tauri::command]
fn storage_wipe(app: AppHandle, state: State<'_, DebouncedWrite>) -> Result<Value, String> {
    if let Ok(mut guard) = state.pending.lock() {
        *guard = None;
    }
    if let Ok(db) = db_path(&app) {
        if db.exists() {
            fs::remove_file(db).map_err(|e| format!("remove db: {e}"))?;
        }
    }
    if let Ok(backup) = backup_path(&app) {
        if backup.exists() {
            fs::remove_file(backup).map_err(|e| format!("remove backup: {e}"))?;
        }
    }
    if let Ok(marker) = migrated_marker_path(&app) {
        let _ = fs::write(marker, b"1");
    }
    Ok(Value::Bool(true))
}

#[tauri::command]
fn read_selected_file(path: String) -> Result<String, String> {
    fs::read_to_string(path).map_err(|e| format!("read file: {e}"))
}

#[tauri::command]
fn read_selected_binary(path: String) -> Result<serde_json::Value, String> {
    let p = PathBuf::from(&path);
    let bytes = fs::read(p).map_err(|e| format!("read binary: {e}"))?;
    let name = Path::new(&path)
        .file_name()
        .and_then(|v| v.to_str())
        .unwrap_or("stock")
        .to_string();
    Ok(serde_json::json!({ "name": name, "buffer": bytes }))
}

#[tauri::command]
fn write_selected_file(path: String, content: String) -> Result<Value, String> {
    fs::write(path, content).map_err(|e| format!("write file: {e}"))?;
    Ok(Value::Bool(true))
}

#[tauri::command]
fn print_current(app: AppHandle) -> Result<Value, String> {
    if let Some(win) = app.get_webview_window("main") {
        win.print().map_err(|e| format!("print: {e}"))?;
    }
    Ok(Value::Bool(true))
}

#[tauri::command]
fn print_labels_pdf(app: AppHandle, html: String) -> Result<Value, String> {
    let _ = html;
    print_current(app)
}

fn main() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(DebouncedWrite {
            pending: Arc::new(Mutex::new(None)),
        })
        .invoke_handler(tauri::generate_handler![
            storage_read,
            storage_write,
            storage_backup,
            storage_restore,
            storage_wipe,
            read_selected_file,
            read_selected_binary,
            write_selected_file,
            print_current,
            print_labels_pdf
        ])
        .setup(|app| {
            migrate_electron_data(app.handle()).ok();
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building DzInvoice");

    app.run(|app_handle, event| {
        if let RunEvent::Exit = event {
            let state = app_handle.state::<DebouncedWrite>();
            flush_pending(&state.pending);
        }
    });
}
