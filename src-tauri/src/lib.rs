mod alarms;
mod audio;
mod blocker;
mod db;
mod hosts;
mod oauth;
mod spell;
mod titlebar;
mod winpaths;

use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, WindowEvent,
};

/// Reply channel for a pending tray "Quit" (see `request_quit`).
static QUIT_REPLY: std::sync::Mutex<Option<std::sync::mpsc::Sender<bool>>> = std::sync::Mutex::new(None);

pub fn show_main_window(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

fn build_tray(app: &AppHandle) -> tauri::Result<()> {
    let open = MenuItem::with_id(app, "open", "Open Noir", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit Noir", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open, &quit])?;
    TrayIconBuilder::with_id("main")
        .icon(app.default_window_icon().unwrap().clone())
        .tooltip("Noir")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "open" => show_main_window(app),
            "quit" => request_quit(app),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                show_main_window(tray.app_handle());
            }
        })
        .build(app)?;
    Ok(())
}

/// Tray "Quit": asks the frontend first so a strict focus session can refuse (it shows the window and
/// explains). If the webview doesn't answer within 2 s (hung), Noir quits anyway so it's never unquittable.
fn request_quit(app: &AppHandle) {
    let (tx, rx) = std::sync::mpsc::channel();
    *QUIT_REPLY.lock().unwrap_or_else(|e| e.into_inner()) = Some(tx);
    if app.emit("quit-requested", ()).is_err() {
        app.exit(0);
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || match rx.recv_timeout(std::time::Duration::from_secs(2)) {
        Ok(false) => show_main_window(&app),
        // A newer Quit click replaced this request; that one decides.
        Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => {}
        Ok(true) | Err(std::sync::mpsc::RecvTimeoutError::Timeout) => app.exit(0),
    });
}

/// The frontend's answer to "quit-requested".
#[tauri::command]
fn quit_reply(allow: bool) {
    if let Some(tx) = QUIT_REPLY.lock().unwrap_or_else(|e| e.into_inner()).take() {
        let _ = tx.send(allow);
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| show_main_window(app)))
        .plugin(
            tauri_plugin_sql::Builder::default()
                .add_migrations(db::DB_URL, db::migrations())
                .build(),
        )
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .setup(|app| {
            build_tray(app.handle())?;
            if let Some(w) = app.get_webview_window("main") {
                titlebar::apply(&w, true);
                // The window starts hidden so the WebView's default white never flashes; the frontend
                // shows it after the cached theme is painted. Fallback in case the frontend never does.
                let w2 = w.clone();
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_secs(4));
                    if !w2.is_visible().unwrap_or(true) {
                        let _ = w2.show();
                        let _ = w2.set_focus();
                    }
                });
            }
            alarms::init(app.handle());
            Ok(())
        })
        .on_window_event(|window, event| {
            // Closing the window hides Noir to the tray so alarms and timers keep running.
            if let WindowEvent::CloseRequested { api, .. } = event {
                if window.label() == "main" {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            quit_reply,
            titlebar::set_titlebar_theme,
            titlebar::set_titlebar_colors,
            alarms::alarms_sync,
            alarms::alarm_snooze,
            alarms::alarm_dismiss,
            alarms::sound_play,
            alarms::sound_stop,
            alarms::sound_import,
            spell::spell_check,
            spell::spell_suggest,
            spell::spell_add_word,
            oauth::oauth_connect,
            oauth::oauth_cancel,
            oauth::oauth_disconnect,
            oauth::oauth_adopt,
            oauth::oauth_has_account,
            oauth::oauth_has_client_secret,
            oauth::oauth_clear_client_secret,
            oauth::oauth_open_link,
            oauth::cal_api,
            blocker::blocker_status,
            blocker::blocker_start,
            blocker::blocker_stop,
            blocker::blocker_install_helper,
            blocker::list_running_apps,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Noir");
}
