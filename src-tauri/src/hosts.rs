#![allow(dead_code)] // shared with the noir-blocker bin; each side uses a different subset
//! Pure hosts-file logic shared by Noir (validation) and the elevated `noir-blocker` helper (rewrite).
//! No I/O beyond what callers pass in, so it is fully unit-tested.
//!
//! Security model: the helper runs elevated and reads a request written by an unprivileged process, so
//! everything here is strict. Only the block between `BEGIN`/`END` markers is ever touched, every domain is
//! validated against a tight hostname grammar, and the output contains nothing but `0.0.0.0`/`::` lines.

pub const BEGIN: &str = "# >>> noir-blocker";
pub const END: &str = "# <<< noir-blocker";
pub const MAX_DOMAINS: usize = 500;
/// Hard cap on the hosts file we are willing to process (a normal one is a few KB).
pub const MAX_HOSTS_BYTES: usize = 4 * 1024 * 1024;
/// Hard cap on the request file the helper reads.
pub const MAX_REQUEST_BYTES: usize = 64 * 1024;

/// Normalise and strictly validate one domain. Returns the canonical lowercase form (leading `www.` stripped,
/// since both variants are always written) or `None` if anything is off.
pub fn normalize_domain(raw: &str) -> Option<String> {
    let d = raw.trim().trim_end_matches('.').to_ascii_lowercase();
    let d = d.strip_prefix("www.").unwrap_or(&d).to_string();
    if d.is_empty() || d.len() > 249 /* room for "www." within 253 */ {
        return None;
    }
    if !d.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'.' || b == b'-') {
        return None;
    }
    let labels: Vec<&str> = d.split('.').collect();
    if labels.len() < 2 {
        return None; // single labels ("localhost", "com") are never blocked
    }
    for l in &labels {
        if l.is_empty() || l.len() > 63 || l.starts_with('-') || l.ends_with('-') {
            return None;
        }
    }
    // Reject anything that looks like an IPv4 address (all-numeric labels) and reserved names.
    if labels.iter().all(|l| l.bytes().all(|b| b.is_ascii_digit())) {
        return None;
    }
    if labels.last().is_some_and(|l| l.bytes().all(|b| b.is_ascii_digit())) {
        return None; // numeric TLD
    }
    if d == "localhost.localdomain" || d.ends_with(".localhost") {
        return None;
    }
    // The helper lets unprivileged code add hosts lines, so never allow blocking OS update / connectivity
    // infrastructure (stops malware from using Noir to cut off Windows Update or Defender signatures).
    if PROTECTED_SUFFIXES.iter().any(|p| d == *p || d.ends_with(&format!(".{p}"))) {
        return None;
    }
    Some(d)
}

/// Denylist of suffixes no request may sinkhole (the domain itself and every subdomain). Any user-level process
/// can ask the helper to block domains, so this keeps the obvious abuse targets out of reach: OS update and
/// connectivity checks, Microsoft account / Entra sign-in, certificate revocation (OCSP/CRL) and CA
/// infrastructure, and the update servers of common antivirus products. It is a denylist, not an allowlist —
/// it narrows the abuse surface, it cannot enumerate every important domain.
pub const PROTECTED_SUFFIXES: &[&str] = &[
    // Windows Update, Defender, connectivity checks
    "microsoft.com", "windowsupdate.com", "windows.com", "windows.net", "msftncsi.com", "msftconnecttest.com",
    "update.microsoft.com", "msocsp.com",
    // Microsoft account / Entra ID / Office sign-in
    "live.com", "login.live.com", "microsoftonline.com", "msauth.net", "msftauth.net", "office.com", "office.net",
    // Certificate authorities, OCSP/CRL
    "lencr.org", "letsencrypt.org", "pki.goog", "digicert.com", "sectigo.com", "usertrust.com", "comodoca.com",
    "globalsign.com", "globalsign.net", "entrust.net", "verisign.com", "amazontrust.com", "identrust.com",
    // Antivirus / EDR update and cloud-lookup endpoints
    "avast.com", "avg.com", "kaspersky.com", "kaspersky-labs.com", "eset.com", "bitdefender.com", "bitdefender.net",
    "norton.com", "symantec.com", "symantecliveupdate.com", "mcafee.com", "malwarebytes.com", "sophos.com",
    "sophosupd.com", "trendmicro.com", "crowdstrike.com", "sentinelone.net", "webroot.com", "f-secure.com",
];

/// Longest a single request may keep sites blocked, whatever `expires_at` it asks for.
pub const MAX_BLOCK_MS: i64 = 4 * 60 * 60 * 1000;

/// When a block request stops applying: its own `expires_at`, capped at `MAX_BLOCK_MS` after the helper first
/// saw that exact request (`first_seen_ms`, tracked by the helper in its admin-only dir) and never more than
/// `MAX_BLOCK_MS` past `now_ms`. Re-reading the same request therefore can't extend it.
pub fn effective_expiry(expires_at: i64, first_seen_ms: i64, now_ms: i64) -> i64 {
    let first_seen = first_seen_ms.min(now_ms); // a future "first seen" (clock tamper) is not trusted
    expires_at.min(first_seen.saturating_add(MAX_BLOCK_MS)).min(now_ms.saturating_add(MAX_BLOCK_MS))
}

/// Whether an opened request file is safe to read: a plain on-disk file (`GetFileType` == FILE_TYPE_DISK),
/// not a reparse point (symlink/junction/mount point) and not hard-linked elsewhere.
pub fn request_file_ok(attributes: u32, file_type: u32, links: u32) -> bool {
    const FILE_TYPE_DISK: u32 = 1;
    const ATTR_DIRECTORY: u32 = 0x10;
    const ATTR_REPARSE_POINT: u32 = 0x400;
    file_type == FILE_TYPE_DISK && attributes & (ATTR_REPARSE_POINT | ATTR_DIRECTORY) == 0 && links == 1
}

/// Check the hosts file for a marker block Noir can't safely edit (e.g. unbalanced markers).
pub fn check(contents: &[u8]) -> Result<(), String> {
    rewrite(contents, &[]).map(|_| ())
}

/// Validate + dedupe a list. Invalid entries are dropped; returns (valid, rejected).
pub fn sanitize_domains<S: AsRef<str>>(raw: &[S]) -> (Vec<String>, Vec<String>) {
    let mut ok: Vec<String> = Vec::new();
    let mut bad = Vec::new();
    for r in raw {
        match normalize_domain(r.as_ref()) {
            Some(d) if !ok.contains(&d) => {
                if ok.len() < MAX_DOMAINS {
                    ok.push(d)
                } else {
                    bad.push(r.as_ref().to_string())
                }
            }
            Some(_) => {}
            None => bad.push(r.as_ref().to_string()),
        }
    }
    (ok, bad)
}

/// Line ending for a hosts file with no line breaks yet: the platform's own.
#[cfg(target_os = "macos")]
const DEFAULT_EOL: &str = "\n";
#[cfg(not(target_os = "macos"))]
const DEFAULT_EOL: &str = "\r\n";

/// The file's dominant line ending (ties go to CRLF), or `default` when it has none.
fn line_ending(text: &str, default: &'static str) -> &'static str {
    let crlf = text.matches("\r\n").count();
    let lf_only = text.matches('\n').count() - crlf;
    if crlf == 0 && lf_only == 0 {
        default
    } else if crlf >= lf_only {
        "\r\n"
    } else {
        "\n"
    }
}

/// Rewrite hosts contents: remove any existing marker block, then (if `domains` is non-empty) append a fresh one.
/// Preserves a UTF-8 BOM and the file's dominant line ending. Errors (never panics) on input it won't touch:
/// non-UTF-8 (e.g. UTF-16) files, oversize files, or unbalanced markers.
pub fn rewrite(original: &[u8], domains: &[String]) -> Result<Vec<u8>, String> {
    if original.len() > MAX_HOSTS_BYTES {
        return Err("hosts file is unexpectedly large".into());
    }
    let (bom, body) = match original.strip_prefix(&[0xEF, 0xBB, 0xBF]) {
        Some(rest) => (true, rest),
        None => (false, original),
    };
    let text = std::str::from_utf8(body).map_err(|_| "hosts file is not UTF-8/ASCII; refusing to edit".to_string())?;
    let eol = line_ending(text, DEFAULT_EOL);

    // Strip our block (line-based; markers must be whole lines).
    let mut out_lines: Vec<&str> = Vec::new();
    let mut inside = false;
    for line in text.split_inclusive('\n') {
        let bare = line.trim_end_matches(['\r', '\n']);
        if bare.trim() == BEGIN {
            if inside {
                return Err("nested noir-blocker markers in hosts file".into());
            }
            inside = true;
            continue;
        }
        if bare.trim() == END {
            if !inside {
                return Err("unbalanced noir-blocker end marker in hosts file".into());
            }
            inside = false;
            continue;
        }
        if !inside {
            out_lines.push(line);
        }
    }
    if inside {
        // A begin marker with no end: we cannot know where our block stops, so refuse rather than eat user lines.
        return Err("unterminated noir-blocker block in hosts file".into());
    }

    let mut out = String::with_capacity(text.len() + domains.len() * 80);
    for l in &out_lines {
        out.push_str(l);
    }
    if !domains.is_empty() {
        // Defence in depth: re-validate even though callers already did.
        let (valid, _) = sanitize_domains(domains);
        if !out.is_empty() && !out.ends_with('\n') {
            out.push_str(eol);
        }
        out.push_str(BEGIN);
        out.push_str(eol);
        for d in &valid {
            for host in [d.clone(), format!("www.{d}")] {
                out.push_str(&format!("0.0.0.0 {host}{eol}:: {host}{eol}"));
            }
        }
        out.push_str(END);
        out.push_str(eol);
    }
    let mut bytes = Vec::with_capacity(out.len() + 3);
    if bom {
        bytes.extend_from_slice(&[0xEF, 0xBB, 0xBF]);
    }
    bytes.extend_from_slice(out.as_bytes());
    Ok(bytes)
}

/// Domains currently inside our marker block (used for status). Tolerant: returns empty on unreadable input.
pub fn active_domains(contents: &[u8]) -> Vec<String> {
    let text = String::from_utf8_lossy(contents);
    let mut inside = false;
    let mut out: Vec<String> = Vec::new();
    for line in text.lines() {
        let t = line.trim();
        if t == BEGIN {
            inside = true;
        } else if t == END {
            inside = false;
        } else if inside {
            if let Some(h) = t.strip_prefix("0.0.0.0 ") {
                let h = h.trim();
                if !h.starts_with("www.") && !out.iter().any(|x| x == h) {
                    out.push(h.to_string());
                }
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn s(v: &[&str]) -> Vec<String> {
        v.iter().map(|x| x.to_string()).collect()
    }

    #[test]
    fn validates_domains() {
        assert_eq!(normalize_domain("YouTube.com").as_deref(), Some("youtube.com"));
        assert_eq!(normalize_domain("www.reddit.com.").as_deref(), Some("reddit.com"));
        assert_eq!(normalize_domain(" news.ycombinator.com ").as_deref(), Some("news.ycombinator.com"));
        for bad in [
            "", "com", "localhost", "a b.com", "evil.com\n127.0.0.1 bank.com", "x.com#c", "1.2.3.4", "::1",
            "-a.com", "a-.com", "a..com", "ex_ample.com", "exämple.com", "foo.123", "http://x.com", "x.com/path",
            "a.localhost", "microsoft.com", "download.windowsupdate.com", "go.microsoft.com",
        ] {
            assert!(normalize_domain(bad).is_none(), "should reject {bad:?}");
        }
        let long_label = format!("{}.com", "a".repeat(64));
        assert!(normalize_domain(&long_label).is_none());
        let long_total = format!("{}.com", vec!["a".repeat(60); 5].join("."));
        assert!(normalize_domain(&long_total).is_none());
    }

    #[test]
    fn protected_domains_are_rejected() {
        for bad in [
            "login.live.com", "outlook.live.com", "login.microsoftonline.com", "aadcdn.msauth.net", "www.office.com",
            "r3.o.lencr.org", "ocsp.pki.goog", "ocsp.digicert.com", "crl.sectigo.com", "ocsp.globalsign.com",
            "ocsp.entrust.net", "update.microsoft.com", "definitionupdates.microsoft.com", "liveupdate.symantecliveupdate.com",
            "upd.kaspersky.com", "update.eset.com", "msftauth.net", "office.net",
        ] {
            assert!(normalize_domain(bad).is_none(), "should reject {bad:?}");
        }
        // Lookalikes that merely end with the same letters are not protected.
        for ok in ["notlive.com", "myoffice.com", "evil-microsoft.com.example", "office.community"] {
            assert!(normalize_domain(ok).is_some(), "should allow {ok:?}");
        }
    }

    #[test]
    fn expiry_is_capped() {
        let h = MAX_BLOCK_MS;
        let now = 1_000_000_000_000;
        // A short request is honoured as-is.
        assert_eq!(effective_expiry(now + 60_000, now, now), now + 60_000);
        // A far-future request is capped at 4 h after it was first seen...
        assert_eq!(effective_expiry(i64::MAX, now, now), now + h);
        // ...and re-reading the same request later doesn't extend it.
        assert_eq!(effective_expiry(i64::MAX, now, now + h), now + h);
        assert!(effective_expiry(i64::MAX, now, now + h + 1) < now + h + 1);
        // A forged future first-seen time is clamped to now.
        assert_eq!(effective_expiry(i64::MAX, now + 10 * h, now), now + h);
        // Never more than 4 h from now, even with an unknown first-seen time.
        assert_eq!(effective_expiry(i64::MAX, i64::MAX, now), now + h);
    }

    #[test]
    fn request_file_checks() {
        assert!(request_file_ok(0x20 /* archive */, 1, 1));
        assert!(request_file_ok(0x80 /* normal */, 1, 1));
        assert!(!request_file_ok(0x400, 1, 1), "reparse point");
        assert!(!request_file_ok(0x20 | 0x400, 1, 1), "symlink with other attrs");
        assert!(!request_file_ok(0x10, 1, 1), "directory");
        assert!(!request_file_ok(0x20, 3 /* pipe */, 1), "pipe");
        assert!(!request_file_ok(0x20, 2 /* char device */, 1), "device");
        assert!(!request_file_ok(0x20, 1, 2), "hard link");
    }

    #[test]
    fn check_reports_unbalanced_markers() {
        assert!(check(b"# >>> noir-blocker\r\n").is_err());
        assert!(check(b"127.0.0.1 a.test\r\n").is_ok());
    }

    #[test]
    fn caps_and_dedupes() {
        let many: Vec<String> = (0..600).map(|i| format!("site{i}.com")).collect();
        let (ok, bad) = sanitize_domains(&many);
        assert_eq!(ok.len(), MAX_DOMAINS);
        assert_eq!(bad.len(), 100);
        let (ok, _) = sanitize_domains(&s(&["a.com", "www.a.com", "A.COM"]));
        assert_eq!(ok, s(&["a.com"]));
    }

    #[test]
    fn adds_and_removes_block_crlf_with_bom() {
        let orig = b"\xEF\xBB\xBF# Copyright\r\n127.0.0.1 local.test\r\n".to_vec();
        let blocked = rewrite(&orig, &s(&["youtube.com"])).unwrap();
        let text = String::from_utf8(blocked.clone()).unwrap();
        assert!(text.starts_with('\u{feff}'));
        assert!(text.contains("# >>> noir-blocker\r\n0.0.0.0 youtube.com\r\n:: youtube.com\r\n0.0.0.0 www.youtube.com\r\n:: www.youtube.com\r\n# <<< noir-blocker\r\n"));
        assert!(!text.replace("\r\n", "").contains('\n'), "no bare LF introduced");
        assert_eq!(active_domains(&blocked), s(&["youtube.com"]));
        // Re-blocking replaces, never duplicates.
        let again = rewrite(&blocked, &s(&["x.com"])).unwrap();
        assert_eq!(String::from_utf8_lossy(&again).matches(BEGIN).count(), 1);
        assert_eq!(active_domains(&again), s(&["x.com"]));
        // Unblock restores the original byte-for-byte.
        assert_eq!(rewrite(&again, &[]).unwrap(), orig);
    }

    #[test]
    fn lf_file_without_trailing_newline() {
        let orig = b"# c\n127.0.0.1 a.test".to_vec();
        let out = rewrite(&orig, &s(&["b.com"])).unwrap();
        let t = String::from_utf8(out.clone()).unwrap();
        assert!(t.starts_with("# c\n127.0.0.1 a.test\n# >>> noir-blocker\n"));
        assert!(!t.contains('\r'));
        // Removing leaves the user's content (plus the newline we had to add) intact.
        assert_eq!(rewrite(&out, &[]).unwrap(), b"# c\n127.0.0.1 a.test\n".to_vec());
        // No line endings at all: the platform default (CRLF on Windows).
        #[cfg(not(target_os = "macos"))]
        assert!(String::from_utf8(rewrite(b"x", &s(&["b.com"])).unwrap()).unwrap().contains("x\r\n# >>> noir-blocker\r\n"));
    }

    #[test]
    fn line_endings() {
        assert_eq!(line_ending("x", "\n"), "\n", "macOS default for a single line");
        assert_eq!(line_ending("", "\r\n"), "\r\n");
        assert_eq!(line_ending("a\r\nb\n", "\n"), "\r\n", "tie goes to CRLF");
        assert_eq!(line_ending("a\nb\nc\r\n", "\r\n"), "\n");
    }

    #[test]
    fn user_lines_around_block_are_preserved() {
        let orig = "a\r\n# >>> noir-blocker\r\n0.0.0.0 old.com\r\n# <<< noir-blocker\r\nb\r\n";
        assert_eq!(rewrite(orig.as_bytes(), &[]).unwrap(), b"a\r\nb\r\n".to_vec());
    }

    #[test]
    fn refuses_unsafe_inputs() {
        assert!(rewrite(b"# >>> noir-blocker\r\nuser line\r\n", &[]).is_err());
        assert!(rewrite(b"# <<< noir-blocker\r\n", &[]).is_err());
        assert!(rewrite(&[0xFF, 0xFE, b'#', 0], &[]).is_err()); // UTF-16
        assert!(rewrite(&vec![b'#'; MAX_HOSTS_BYTES + 1], &[]).is_err());
    }

    #[test]
    fn injected_domains_never_reach_output() {
        let out = rewrite(b"", &s(&["ok.com", "bad.com\r\n0.0.0.0 bank.com", "1.1.1.1"])).unwrap();
        let t = String::from_utf8(out).unwrap();
        assert!(t.contains("ok.com"));
        assert!(!t.contains("bank.com"));
        assert!(!t.contains("1.1.1.1"));
    }
}
