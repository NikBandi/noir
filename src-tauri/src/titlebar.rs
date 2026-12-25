//! Native title bar colouring (Windows 11 DWM): pure black caption in dark mode, white in light,
//! while keeping the real OS title bar (snap layouts, drag, double-click maximise). The caption draws
//! no icon and no title text; the title still names the window in the taskbar and Alt+Tab.
use tauri::WebviewWindow;

#[cfg(windows)]
pub fn apply(window: &WebviewWindow, dark: bool) {
    // COLORREF is 0x00BBGGRR.
    let (caption, text): (u32, u32) = if dark { (0x000000, 0xFFFFFF) } else { (0xFFFFFF, 0x000000) };
    let border: u32 = if dark { 0x262626 } else { 0xE6E6E6 };
    apply_colors(window, dark, caption, text, border);
}

/// Parse "#rrggbb" / "rrggbb" / "#rgb" into a COLORREF (0x00BBGGRR).
fn hex_to_colorref(hex: &str) -> Option<u32> {
    let h = hex.trim().trim_start_matches('#');
    let full: String = match h.len() {
        3 => h.chars().flat_map(|c| [c, c]).collect(),
        6 => h.to_string(),
        _ => return None,
    };
    let rgb = u32::from_str_radix(&full, 16).ok()?;
    let (r, g, b) = ((rgb >> 16) & 0xFF, (rgb >> 8) & 0xFF, rgb & 0xFF);
    Some((b << 16) | (g << 8) | r)
}

#[cfg(windows)]
fn apply_colors(window: &WebviewWindow, dark: bool, caption: u32, text: u32, border: u32) {
    use windows_sys::Win32::Graphics::Dwm::{
        DwmSetWindowAttribute, DWMWA_BORDER_COLOR, DWMWA_CAPTION_COLOR, DWMWA_TEXT_COLOR,
        DWMWA_USE_IMMERSIVE_DARK_MODE,
    };
    let Ok(h) = window.hwnd() else { return };
    let hwnd = h.0 as _;
    let immersive: i32 = dark as i32;
    hide_caption(hwnd);
    unsafe {
        DwmSetWindowAttribute(hwnd, DWMWA_USE_IMMERSIVE_DARK_MODE as u32, &immersive as *const _ as _, 4);
        DwmSetWindowAttribute(hwnd, DWMWA_CAPTION_COLOR as u32, &caption as *const _ as _, 4);
        DwmSetWindowAttribute(hwnd, DWMWA_TEXT_COLOR as u32, &text as *const _ as _, 4);
        DwmSetWindowAttribute(hwnd, DWMWA_BORDER_COLOR as u32, &border as *const _ as _, 4);
    }
}

/// Stop the title bar drawing the window icon and title. The system menu (Alt+Space) keeps working.
#[cfg(windows)]
fn hide_caption(hwnd: windows_sys::Win32::Foundation::HWND) {
    use windows_sys::Win32::UI::Controls::{
        SetWindowThemeAttribute, WTA_NONCLIENT, WTA_OPTIONS, WTNCA_NODRAWCAPTION, WTNCA_NODRAWICON,
    };
    let flags = WTNCA_NODRAWCAPTION | WTNCA_NODRAWICON;
    let opts = WTA_OPTIONS { dwFlags: flags, dwMask: flags };
    // SAFETY: `opts` is a live, correctly sized WTA_OPTIONS for the duration of the call; a bad HWND
    // only makes the call fail (ignored: the caption then just keeps its icon and title).
    unsafe {
        SetWindowThemeAttribute(hwnd, WTA_NONCLIENT, &opts as *const WTA_OPTIONS as _, std::mem::size_of::<WTA_OPTIONS>() as u32);
    }
}

#[cfg(not(windows))]
pub fn apply(_window: &WebviewWindow, _dark: bool) {}

#[cfg(not(windows))]
fn apply_colors(_window: &WebviewWindow, _dark: bool, _caption: u32, _text: u32, _border: u32) {}

/// Called by the frontend whenever the resolved theme changes.
#[tauri::command]
pub fn set_titlebar_theme(window: WebviewWindow, dark: bool) {
    apply(&window, dark);
}

/// Theme-coloured caption: caption = theme bg, caption text = theme fg (hex strings from the frontend).
/// The window border uses the caption colour so it blends in. Falls back to plain dark/light on bad input.
#[tauri::command]
pub fn set_titlebar_colors(window: WebviewWindow, bg: String, fg: String, dark: bool) {
    // Paint the window and the webview in the theme's background too. Without this the engine's default
    // white shows for a frame whenever the window grows faster than the page repaints (leaving full screen).
    if let Some(c) = hex_to_colorref(&bg) {
        let (r, g, b) = ((c & 0xFF) as u8, ((c >> 8) & 0xFF) as u8, ((c >> 16) & 0xFF) as u8);
        let _ = window.set_background_color(Some(tauri::window::Color(r, g, b, 255)));
    }
    match (hex_to_colorref(&bg), hex_to_colorref(&fg)) {
        (Some(caption), Some(text)) => apply_colors(&window, dark, caption, text, caption),
        _ => apply(&window, dark),
    }
}

#[cfg(test)]
mod tests {
    use super::hex_to_colorref;
    #[test]
    fn bgr_order() {
        assert_eq!(hex_to_colorref("#112233"), Some(0x332211));
        assert_eq!(hex_to_colorref("fff"), Some(0xFFFFFF));
        assert_eq!(hex_to_colorref("nope"), None);
    }
}
