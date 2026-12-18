//! Spellcheck for the notes editor: a pure-Rust Hunspell-compatible checker (`spellbook`) with the
//! en_US dictionary compiled into the binary (SCOWL-derived, via wooorm/dictionaries; license in
//! `src-tauri/dict/LICENSE`).
//!
//! Contract (see src/features/notes/spell.ts):
//!   spell_check(words: Vec<String>) -> Vec<bool>   (true = correctly spelled; batched)
//!   spell_suggest(word: String) -> Vec<String>     (top 5)
//!   spell_add_word(word: String)                   (persists to <app data>/user_dictionary.txt)
//!
//! The dictionary is parsed lazily on the first call, on a blocking worker thread, never on the
//! main thread; concurrent first callers wait for the same load.
use std::fs;
use std::io::Write;
use std::path::PathBuf;
use std::sync::{OnceLock, RwLock};

use spellbook::Dictionary;
use tauri::{AppHandle, Manager};

const AFF: &str = include_str!("../dict/en_US.aff");
const DIC: &str = include_str!("../dict/en_US.dic");
const USER_FILE: &str = "user_dictionary.txt";
const MAX_SUGGESTIONS: usize = 5;
const MAX_WORD_LEN: usize = 64;

static DICT: OnceLock<RwLock<Dictionary>> = OnceLock::new();

fn user_path(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_data_dir().ok().map(|d| d.join(USER_FILE))
}

/// A word a user may add: one token, no Hunspell flag separator.
fn valid_user_word(w: &str) -> bool {
    !w.is_empty() && w.len() <= MAX_WORD_LEN && !w.contains(['/', '\\']) && !w.chars().any(char::is_whitespace)
}

fn dict(app: &AppHandle) -> &'static RwLock<Dictionary> {
    DICT.get_or_init(|| {
        let mut d = Dictionary::new(AFF, DIC).expect("bundled en_US dictionary parses");
        if let Some(text) = user_path(app).and_then(|p| fs::read_to_string(p).ok()) {
            for w in text.lines().map(str::trim).filter(|w| valid_user_word(w)) {
                let _ = d.add(w);
            }
        }
        RwLock::new(d)
    })
}

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> T + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn spell_check(app: AppHandle, words: Vec<String>) -> Result<Vec<bool>, String> {
    blocking(move || {
        let d = dict(&app).read().unwrap_or_else(|e| e.into_inner());
        words.iter().map(|w| w.len() > MAX_WORD_LEN || d.check(w)).collect()
    })
    .await
}

#[tauri::command]
pub async fn spell_suggest(app: AppHandle, word: String) -> Result<Vec<String>, String> {
    if word.is_empty() || word.len() > MAX_WORD_LEN {
        return Ok(Vec::new());
    }
    blocking(move || {
        let d = dict(&app).read().unwrap_or_else(|e| e.into_inner());
        let mut out = Vec::new();
        d.suggest(&word, &mut out);
        out.dedup();
        out.truncate(MAX_SUGGESTIONS);
        out
    })
    .await
}

#[tauri::command]
pub async fn spell_add_word(app: AppHandle, word: String) -> Result<(), String> {
    let word = word.trim().to_string();
    if !valid_user_word(&word) {
        return Err("not a single word".into());
    }
    blocking(move || -> Result<(), String> {
        dict(&app).write().unwrap_or_else(|e| e.into_inner()).add(&word).map_err(|e| e.to_string())?;
        let path = user_path(&app).ok_or("no app data directory")?;
        if let Some(dir) = path.parent() {
            fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        }
        let mut f = fs::OpenOptions::new().create(true).append(true).open(&path).map_err(|e| e.to_string())?;
        writeln!(f, "{word}").map_err(|e| e.to_string())
    })
    .await?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bundled_dictionary_checks_and_suggests() {
        let d = Dictionary::new(AFF, DIC).unwrap();
        assert!(d.check("receive"));
        assert!(d.check("don't"));
        assert!(!d.check("recieve"));
        let mut out = Vec::new();
        d.suggest("recieve", &mut out);
        assert_eq!(out.first().map(String::as_str), Some("receive"));
    }
}
