//! Filename version suffixes for My Library and Open Project stacking.

/// Split a CAD filename into `(base_stem, version_number)`.
/// Accepts `clamp-v1`, `clamp v15`, `clamp_V3`, `clamp-v2.chipcad.json`.
pub fn parse_version_name(filename: &str) -> Option<(String, u32)> {
    let stem = strip_cad_ext(filename);
    let bytes = stem.as_bytes();
    if bytes.is_empty() {
        return None;
    }
    let mut i = bytes.len();
    while i > 0 && bytes[i - 1].is_ascii_digit() {
        i -= 1;
    }
    if i == bytes.len() || i == 0 {
        return None;
    }
    let num: u32 = stem[i..].parse().ok()?;
    let mut j = i;
    if j > 0 && (bytes[j - 1] == b'v' || bytes[j - 1] == b'V') {
        j -= 1;
    } else {
        return None;
    }
    if j > 0 && matches!(bytes[j - 1], b'-' | b'_' | b' ') {
        j -= 1;
    }
    if j == 0 {
        return None;
    }
    Some((stem[..j].to_string(), num))
}

pub fn strip_cad_ext(filename: &str) -> String {
    let lower = filename.to_ascii_lowercase();
    for ext in [
        ".chipcad.json",
        ".chipcad",
        ".chipcam.json",
        ".chipcam",
        ".json",
        ".sc",
        ".skp",
        ".step",
        ".stp",
        ".stl",
        ".3mf",
        ".dxf",
    ] {
        if lower.ends_with(ext) {
            return filename[..filename.len() - ext.len()].to_string();
        }
    }
    filename.to_string()
}

pub fn next_version_filename(filename: &str) -> Option<String> {
    let (base, n) = parse_version_name(filename)?;
    let lower = filename.to_ascii_lowercase();
    let ext = if lower.ends_with(".chipcad.json") {
        ".chipcad.json"
    } else if lower.ends_with(".chipcad") {
        ".chipcad"
    } else {
        return None;
    };
    let sep = if filename.contains("_V") || filename.contains("_v") {
        "_v"
    } else if filename.to_ascii_lowercase().contains(" v") {
        " v"
    } else {
        "-v"
    };
    Some(format!("{base}{sep}{}{ext}", n + 1))
}

pub fn version_badge(latest: u32, count: usize) -> String {
    if count > 1 {
        format!("v{latest} • {count} versions")
    } else {
        format!("v{latest}")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_common_version_suffixes() {
        assert_eq!(parse_version_name("clamp-v1.chipcad.json"), Some(("clamp".into(), 1)));
        assert_eq!(parse_version_name("clamp-v15.chipcad"), Some(("clamp".into(), 15)));
        assert_eq!(parse_version_name("clamp v3.step"), Some(("clamp".into(), 3)));
        assert_eq!(parse_version_name("clamp_V2.skp"), Some(("clamp".into(), 2)));
        assert_eq!(parse_version_name("clamp.chipcad.json"), None);
        assert_eq!(parse_version_name("v12.chipcad.json"), None);
    }

    #[test]
    fn next_version_increments_suffix() {
        assert_eq!(
            next_version_filename("clamp-v3.chipcad.json").as_deref(),
            Some("clamp-v4.chipcad.json")
        );
        assert_eq!(version_badge(15, 3), "v15 • 3 versions");
        assert_eq!(version_badge(3, 1), "v3");
    }
}
