//! Native title bar colouring (Windows 11 DWM): pure black caption in dark mode, white in light,
//! while keeping the real OS title bar (snap layouts, drag, double-click maximise).
use tauri::WebviewWindow;

#[cfg(windows)]
pub fn apply(window: &WebviewWindow, dark: bool) {
    use windows_sys::Win32::Graphics::Dwm::{
        DwmSetWindowAttribute, DWMWA_BORDER_COLOR, DWMWA_CAPTION_COLOR, DWMWA_TEXT_COLOR,
        DWMWA_USE_IMMERSIVE_DARK_MODE,
    };
    let Ok(h) = window.hwnd() else { return };
    let hwnd = h.0 as _;
    // COLORREF is 0x00BBGGRR.
    let (caption, text): (u32, u32) = if dark { (0x000000, 0xFFFFFF) } else { (0xFFFFFF, 0x000000) };
    let border: u32 = if dark { 0x262626 } else { 0xE6E6E6 };
    let immersive: i32 = dark as i32;
    unsafe {
        DwmSetWindowAttribute(hwnd, DWMWA_USE_IMMERSIVE_DARK_MODE as u32, &immersive as *const _ as _, 4);
        DwmSetWindowAttribute(hwnd, DWMWA_CAPTION_COLOR as u32, &caption as *const _ as _, 4);
        DwmSetWindowAttribute(hwnd, DWMWA_TEXT_COLOR as u32, &text as *const _ as _, 4);
        DwmSetWindowAttribute(hwnd, DWMWA_BORDER_COLOR as u32, &border as *const _ as _, 4);
    }
}

#[cfg(not(windows))]
pub fn apply(_window: &WebviewWindow, _dark: bool) {}

/// Called by the frontend whenever the resolved theme changes.
#[tauri::command]
pub fn set_titlebar_theme(window: WebviewWindow, dark: bool) {
    apply(&window, dark);
}
