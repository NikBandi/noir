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
    AppHandle, Manager, WindowEvent,
};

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
            "quit" => app.exit(0),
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
