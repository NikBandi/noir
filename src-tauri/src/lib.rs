mod alarms;
mod audio;
mod backup;
mod blocker;
mod db;
mod export;
mod hosts;
mod note_media;
mod oauth;
mod spell;
mod titlebar;
mod winpaths;

use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, WindowEvent,
};
#[cfg(target_os = "macos")]
use tauri::menu::{PredefinedMenuItem, Submenu};

/// Reply channel for a pending tray "Quit" (see `request_quit`).
static QUIT_REPLY: std::sync::Mutex<Option<std::sync::mpsc::Sender<QuitMsg>>> = std::sync::Mutex::new(None);

enum QuitMsg {
    Answer(bool),
    /// The frontend is asking the user (e.g. "alarms won't ring while Noir is closed"); wait for the answer.
    Defer,
}

/// Arg passed by the "Start Noir with Windows" / macOS login item: start hidden in the tray.
pub const MINIMIZED_ARG: &str = "--minimized";

/// This process was launched at sign-in with `--minimized`, so the window stays hidden until the user opens it.
fn launched_minimized_flag() -> bool {
    static FLAG: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *FLAG.get_or_init(|| std::env::args().skip(1).any(|a| a == MINIMIZED_ARG))
}

#[tauri::command]
fn launched_minimized() -> bool {
    launched_minimized_flag()
}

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

/// The macOS menu bar. Without an Edit menu, Cmd+C/V/X/A/Z do nothing in text fields. "Quit Noir" (Cmd+Q) is a
/// custom item so it goes through `request_quit` like the tray Quit.
#[cfg(target_os = "macos")]
fn build_app_menu(app: &AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    let quit = MenuItem::with_id(app, "app-quit", "Quit Noir", true, Some("CmdOrCtrl+Q"))?;
    let noir = Submenu::with_items(
        app,
        "Noir",
        true,
        &[
            &PredefinedMenuItem::about(app, Some("About Noir"), None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::hide(app, None)?,
            &PredefinedMenuItem::hide_others(app, None)?,
            &PredefinedMenuItem::show_all(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &quit,
        ],
    )?;
    let edit = Submenu::with_items(
        app,
        "Edit",
        true,
        &[
            &PredefinedMenuItem::undo(app, None)?,
            &PredefinedMenuItem::redo(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::cut(app, None)?,
            &PredefinedMenuItem::copy(app, None)?,
            &PredefinedMenuItem::paste(app, None)?,
            &PredefinedMenuItem::select_all(app, None)?,
        ],
    )?;
    let window = Submenu::with_items(
        app,
        "Window",
        true,
        &[
            &PredefinedMenuItem::minimize(app, None)?,
            &PredefinedMenuItem::maximize(app, None)?,
            &PredefinedMenuItem::fullscreen(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::close_window(app, None)?,
        ],
    )?;
    Menu::with_items(app, &[&noir, &edit, &window])
}

/// Tray "Quit" and window close: ask the frontend first so a strict focus session can refuse (it shows the window and
/// explains). If the webview doesn't answer within 2 s (hung), Noir quits anyway so it's never unquittable.
fn request_quit(app: &AppHandle) {
    let (tx, rx) = std::sync::mpsc::channel();
    *QUIT_REPLY.lock().unwrap_or_else(|e| e.into_inner()) = Some(tx);
    if app.emit("quit-requested", ()).is_err() {
        app.exit(0);
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        use std::sync::mpsc::RecvTimeoutError;
        let mut answer = rx.recv_timeout(std::time::Duration::from_secs(2));
        if let Ok(QuitMsg::Defer) = answer {
            // The user is looking at a confirm dialog: no timeout, they decide.
            answer = loop {
                match rx.recv() {
                    Ok(QuitMsg::Defer) => continue,
                    Ok(m) => break Ok(m),
                    Err(_) => break Err(RecvTimeoutError::Disconnected),
                }
            };
        }
        match answer {
            Ok(QuitMsg::Answer(false)) => show_main_window(&app),
            Ok(QuitMsg::Defer) => {}
            // A newer Quit click replaced this request; that one decides.
            Err(RecvTimeoutError::Disconnected) => {}
            Ok(QuitMsg::Answer(true)) | Err(RecvTimeoutError::Timeout) => {
                alarms::save_heartbeat();
                app.exit(0)
            }
        }
    });
}

/// The frontend's answer to "quit-requested".
#[tauri::command]
fn quit_reply(allow: bool) {
    if let Some(tx) = QUIT_REPLY.lock().unwrap_or_else(|e| e.into_inner()).take() {
        let _ = tx.send(QuitMsg::Answer(allow));
    }
}

/// The frontend needs longer than the 2 s timeout to answer "quit-requested" (it's asking the user).
#[tauri::command]
fn quit_defer() {
    if let Some(tx) = QUIT_REPLY.lock().unwrap_or_else(|e| e.into_inner()).as_ref() {
        let _ = tx.send(QuitMsg::Defer);
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();
    #[cfg(target_os = "macos")]
    let builder = builder.menu(build_app_menu).on_menu_event(|app, event| {
        if event.id.as_ref() == "app-quit" {
            request_quit(app);
        }
    });
    builder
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
        // Reopen the way the user left it (maximized / size / position). VISIBLE is excluded: the window stays
        // hidden until the frontend paints (no white flash) and a --minimized launch stays in the tray. FULLSCREEN
        // is excluded so quitting mid focus-session never relaunches in full screen.
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_state_flags(tauri_plugin_window_state::StateFlags::all() - tauri_plugin_window_state::StateFlags::VISIBLE - tauri_plugin_window_state::StateFlags::FULLSCREEN)
                .build(),
        )
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            Some(vec![MINIMIZED_ARG]),
        ))
        .setup(|app| {
            // A restore picked in Settings is staged as noir.db.restore and swapped in here, before the SQL plugin
            // opens the database (the frontend loads it after setup).
            if let Ok(dir) = app.path().app_config_dir() {
                if let Err(e) = backup::apply_pending_restore(&dir) { eprintln!("restore failed: {e}"); }
            }
            build_tray(app.handle())?;
            if let Some(w) = app.get_webview_window("main") {
                titlebar::apply(&w, true);
                // The window starts hidden so the WebView's default white never flashes; the frontend
                // shows it after the cached theme is painted. Fallback in case the frontend never does.
                // A sign-in launch (--minimized) stays in the tray until the user opens it.
                let w2 = w.clone();
                if !launched_minimized_flag() {
                    std::thread::spawn(move || {
                        std::thread::sleep(std::time::Duration::from_secs(4));
                        if !w2.is_visible().unwrap_or(true) {
                            let _ = w2.show();
                            let _ = w2.set_focus();
                        }
                    });
                }
            }
            alarms::init(app.handle());
            Ok(())
        })
        .on_window_event(|window, event| {
            // Closing the window quits Noir, through the same path as tray Quit so the strict-focus
            // refusal and the "alarms won't ring" confirm apply (the exit itself happens in request_quit).
            // On macOS the red button only hides the window (the Mac convention): Noir keeps running in the
            // menu bar and Dock, and Cmd+Q / tray Quit go through request_quit.
            if let WindowEvent::CloseRequested { api, .. } = event {
                if window.label() == "main" {
                    api.prevent_close();
                    #[cfg(target_os = "macos")]
                    let _ = window.hide();
                    #[cfg(not(target_os = "macos"))]
                    request_quit(window.app_handle());
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            backup::backup_now,
            backup::backup_list,
            backup::backup_default_dir,
            backup::backup_restore,
            backup::backup_open_dir,
            backup::backup_restore_result,
            backup::backup_cancel_restore,
            export::export_save_file,
            export::export_save_zip,
            export::export_save_folder,
            quit_reply,
            quit_defer,
            launched_minimized,
            titlebar::set_titlebar_theme,
            titlebar::set_titlebar_colors,
            alarms::alarms_sync,
            alarms::alarm_snooze,
            alarms::alarm_dismiss,
            alarms::alarms_snoozed,
            alarms::alarms_missed,
            alarms::alarms_missed_clear,
            alarms::sound_play,
            alarms::sound_stop,
            alarms::sound_import,
            spell::spell_check,
            spell::spell_suggest,
            spell::spell_add_word,
            note_media::note_media_save_bytes,
            note_media::note_media_pick_import,
            note_media::note_media_prune,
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
            blocker::blocker_uninstall_helper,
            blocker::list_running_apps,
        ])
        .build(tauri::generate_context!())
        .expect("error while running Noir")
        .run(|_app, _event| {
            // Clicking the Dock icon while the window is hidden brings it back.
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen { .. } = _event {
                show_main_window(_app);
            }
            // Cmd+Q from the Dock menu or at logout asks to exit: route it through the quit guard. request_quit
            // ends with app.exit(0), which arrives here with a code and is let through.
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::ExitRequested { api, code: None, .. } = _event {
                api.prevent_exit();
                request_quit(_app);
            }
        });
}
