//! Reference (trace) images: photos or drawings placed on a plane so the user
//! can model over them. They live in `scene_meta.referenceImages`, are embedded
//! in the `.chipcad` project, and are never treated as solid parts.

use base64::Engine as _;
use serde_json::{json, Map, Value};

pub const META_KEY: &str = "referenceImages";
pub const MAX_IMAGE_BYTES: usize = 12 * 1024 * 1024;
pub const MAX_IMAGES: usize = 32;

const MM_PER_IN: f64 = 25.4;
const MM_PER_FT: f64 = 304.8;
const MM_PER_CM: f64 = 10.0;
const MM_PER_M: f64 = 1000.0;

/// Parse a typed length into millimetres.
///
/// Accepts bare numbers (using `default_units`: `"mm"` or `"in"`), plus explicit
/// units such as `36"`, `36 in`, `2'`, `2 ft`, `2' 6"`, `914 mm`, `91.4 cm`,
/// `0.914 m`, and simple fractions (`1 1/2"`, `3/4"`).
pub fn parse_length_mm(input: &str, default_units: &str) -> Result<f64, String> {
    let raw = input.trim();
    if raw.is_empty() {
        return Err("Type a distance, for example 36\" or 2'.".into());
    }
    let s = raw.replace('′', "'").replace('″', "\"").replace('’', "'").replace('”', "\"");
    let lower = s.to_ascii_lowercase();

    if let Some(mm) = parse_feet_inches(&s, &lower) {
        return finite_positive(mm, raw);
    }

    let (num_str, unit) = split_number_unit(&s, &lower);
    let value = parse_number(num_str).ok_or_else(|| format!("Could not read a distance from \"{raw}\"."))?;
    let mm = match unit {
        Unit::Mm => value,
        Unit::Cm => value * MM_PER_CM,
        Unit::M => value * MM_PER_M,
        Unit::In => value * MM_PER_IN,
        Unit::Ft => value * MM_PER_FT,
        Unit::Default => {
            if default_units.eq_ignore_ascii_case("in") {
                value * MM_PER_IN
            } else {
                value
            }
        }
    };
    finite_positive(mm, raw)
}

fn finite_positive(mm: f64, raw: &str) -> Result<f64, String> {
    if !mm.is_finite() || mm <= 0.0 {
        return Err(format!("Distance must be greater than zero (got \"{raw}\")."));
    }
    Ok(mm)
}

#[derive(Clone, Copy)]
enum Unit {
    Mm,
    Cm,
    M,
    In,
    Ft,
    Default,
}

fn parse_feet_inches(original: &str, lower: &str) -> Option<f64> {
    // 2' 6"  |  2'6"  |  2 ft 6 in  |  2ft 6in
    let feet_marks = ["'", " ft", "ft", " feet", "feet", " foot", "foot"];
    let mut feet_end = None;
    for mark in feet_marks {
        if let Some(idx) = lower.find(mark) {
            if idx > 0 {
                feet_end = Some((idx, mark.len()));
                break;
            }
        }
    }
    let (idx, mark_len) = feet_end?;
    let feet = parse_number(original[..idx].trim())?;
    let rest = original[idx + mark_len..].trim();
    if rest.is_empty() {
        return Some(feet * MM_PER_FT);
    }
    let rest_lower = rest.to_ascii_lowercase();
    let inches_str = rest_lower
        .trim_end_matches('"')
        .trim_end_matches("inches")
        .trim_end_matches("inch")
        .trim_end_matches("in")
        .trim();
    let inches = parse_number(inches_str)?;
    Some(feet * MM_PER_FT + inches * MM_PER_IN)
}

fn split_number_unit<'a>(original: &'a str, lower: &str) -> (&'a str, Unit) {
    let suffixes: &[(&str, Unit)] = &[
        ("millimetres", Unit::Mm),
        ("millimeters", Unit::Mm),
        ("millimetre", Unit::Mm),
        ("millimeter", Unit::Mm),
        ("mm", Unit::Mm),
        ("centimetres", Unit::Cm),
        ("centimeters", Unit::Cm),
        ("centimetre", Unit::Cm),
        ("centimeter", Unit::Cm),
        ("cm", Unit::Cm),
        ("metres", Unit::M),
        ("meters", Unit::M),
        ("metre", Unit::M),
        ("meter", Unit::M),
        ("inches", Unit::In),
        ("inch", Unit::In),
        ("in", Unit::In),
        ("\"", Unit::In),
        ("feet", Unit::Ft),
        ("foot", Unit::Ft),
        ("ft", Unit::Ft),
        ("'", Unit::Ft),
        ("m", Unit::M),
    ];
    for (suf, unit) in suffixes {
        if lower.ends_with(suf) {
            let cut = original.len() - suf.len();
            return (original[..cut].trim(), *unit);
        }
    }
    (original.trim(), Unit::Default)
}

fn parse_number(s: &str) -> Option<f64> {
    let t = s.trim();
    if t.is_empty() {
        return None;
    }
    if let Some((whole, frac)) = t.split_once(' ') {
        if frac.contains('/') {
            let w: f64 = whole.trim().parse().ok()?;
            let f = parse_fraction(frac)?;
            return Some(if w < 0.0 { w - f } else { w + f });
        }
    }
    if t.contains('/') {
        return parse_fraction(t);
    }
    t.parse().ok()
}

fn parse_fraction(s: &str) -> Option<f64> {
    let (a, b) = s.trim().split_once('/')?;
    let num: f64 = a.trim().parse().ok()?;
    let den: f64 = b.trim().parse().ok()?;
    if den.abs() < 1e-12 {
        return None;
    }
    Some(num / den)
}

pub fn dist3(a: [f64; 3], b: [f64; 3]) -> f64 {
    let dx = a[0] - b[0];
    let dy = a[1] - b[1];
    let dz = a[2] - b[2];
    (dx * dx + dy * dy + dz * dz).sqrt()
}

/// Uniform scale so the world distance between `p1` and `p2` becomes `real_mm`.
pub fn scale_factor(p1: [f64; 3], p2: [f64; 3], real_mm: f64) -> Result<f64, String> {
    let current = dist3(p1, p2);
    if current < 1e-9 {
        return Err("Pick two different points on the image.".into());
    }
    if !real_mm.is_finite() || real_mm <= 0.0 {
        return Err("Type a real distance greater than zero.".into());
    }
    Ok(real_mm / current)
}

/// Scale width/height and keep `anchor` fixed in world space.
pub fn apply_uniform_scale(
    origin: [f64; 3],
    width_mm: f64,
    height_mm: f64,
    anchor: [f64; 3],
    factor: f64,
) -> ([f64; 3], f64, f64) {
    let new_origin = [
        anchor[0] + (origin[0] - anchor[0]) * factor,
        anchor[1] + (origin[1] - anchor[1]) * factor,
        anchor[2] + (origin[2] - anchor[2]) * factor,
    ];
    (new_origin, width_mm * factor, height_mm * factor)
}

pub fn allowed_mime(mime: &str) -> bool {
    matches!(
        mime.trim().to_ascii_lowercase().as_str(),
        "image/jpeg" | "image/jpg" | "image/png" | "image/webp"
    )
}

pub fn normalize_mime(mime: &str) -> String {
    match mime.trim().to_ascii_lowercase().as_str() {
        "image/jpg" => "image/jpeg".into(),
        other => other.to_string(),
    }
}

pub fn magic_matches(bytes: &[u8], mime: &str) -> bool {
    let mime = normalize_mime(mime);
    match mime.as_str() {
        "image/jpeg" => bytes.len() >= 3 && bytes[0] == 0xFF && bytes[1] == 0xD8 && bytes[2] == 0xFF,
        "image/png" => {
            bytes.len() >= 8 && bytes[..8] == [0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]
        }
        "image/webp" => {
            bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP"
        }
        _ => false,
    }
}

pub fn decode_image_payload(data: &str) -> Result<(String, Vec<u8>), String> {
    let trimmed = data.trim();
    let (mime_hint, b64) = if let Some(rest) = trimmed.strip_prefix("data:") {
        let (header, payload) = rest
            .split_once(',')
            .ok_or_else(|| "Image data URL is missing a comma.".to_string())?;
        let mime = header
            .split(';')
            .next()
            .unwrap_or("")
            .trim()
            .to_string();
        (mime, payload)
    } else {
        (String::new(), trimmed)
    };
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(b64.as_bytes())
        .or_else(|_| base64::engine::general_purpose::STANDARD_NO_PAD.decode(b64.as_bytes()))
        .map_err(|e| format!("Image data is not valid base64: {e}"))?;
    if bytes.is_empty() {
        return Err("Image data is empty.".into());
    }
    if bytes.len() > MAX_IMAGE_BYTES {
        return Err("Image is larger than 12 MB.".into());
    }
    Ok((mime_hint, bytes))
}

fn as_f64_3(v: &Value, key: &str) -> Result<[f64; 3], String> {
    let arr = v
        .get(key)
        .and_then(|x| x.as_array())
        .ok_or_else(|| format!("Reference image is missing {key}."))?;
    if arr.len() != 3 {
        return Err(format!("Reference image {key} must have 3 numbers."));
    }
    let mut out = [0.0; 3];
    for i in 0..3 {
        out[i] = arr[i]
            .as_f64()
            .ok_or_else(|| format!("Reference image {key} must be numeric."))?;
        if !out[i].is_finite() {
            return Err(format!("Reference image {key} must be finite."));
        }
    }
    Ok(out)
}

fn as_f64(v: &Value, key: &str, default: Option<f64>) -> Result<f64, String> {
    match v.get(key) {
        Some(x) => x
            .as_f64()
            .filter(|n| n.is_finite())
            .ok_or_else(|| format!("Reference image {key} must be a finite number.")),
        None => default.ok_or_else(|| format!("Reference image is missing {key}.")),
    }
}

fn as_bool(v: &Value, key: &str, default: bool) -> bool {
    v.get(key).and_then(|x| x.as_bool()).unwrap_or(default)
}

fn as_str<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    v.get(key).and_then(|x| x.as_str())
}

/// Validate and normalise one reference-image record. Image bytes stay embedded.
pub fn validate_image(raw: &Value) -> Result<Value, String> {
    let obj = raw
        .as_object()
        .ok_or_else(|| "Each reference image must be an object.".to_string())?;
    let id = as_str(raw, "id")
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "Reference image is missing an id.".to_string())?
        .to_string();
    let name = as_str(raw, "name").unwrap_or("Reference Image").trim();
    let name = if name.is_empty() { "Reference Image" } else { name };

    let data = as_str(raw, "data").ok_or_else(|| "Reference image is missing embedded data.".to_string())?;
    let (mime_hint, bytes) = decode_image_payload(data)?;
    let mime_in = as_str(raw, "mime").unwrap_or(mime_hint.as_str());
    let mime = normalize_mime(if mime_in.is_empty() { mime_hint.as_str() } else { mime_in });
    if !allowed_mime(&mime) {
        return Err("Reference images must be JPG, PNG, or WebP.".into());
    }
    if !magic_matches(&bytes, &mime) {
        return Err("File contents do not match a JPG, PNG, or WebP image.".into());
    }
    let data_url = format!(
        "data:{mime};base64,{}",
        base64::engine::general_purpose::STANDARD.encode(&bytes)
    );

    let width_px = as_f64(raw, "widthPx", None)?;
    let height_px = as_f64(raw, "heightPx", None)?;
    if width_px < 1.0 || height_px < 1.0 {
        return Err("Reference image pixel size must be at least 1×1.".into());
    }

    let origin = as_f64_3(raw, "origin")?;
    let u_axis = normalize3(as_f64_3(raw, "uAxis")?)?;
    let v_axis = normalize3(as_f64_3(raw, "vAxis")?)?;
    let normal = normalize3(as_f64_3(raw, "normal")?)?;

    let width_mm = as_f64(raw, "widthMm", None)?;
    let height_mm = as_f64(raw, "heightMm", None)?;
    if width_mm <= 0.0 || height_mm <= 0.0 {
        return Err("Reference image size must be greater than zero.".into());
    }

    let rotation_deg = as_f64(raw, "rotationDeg", Some(0.0))?;
    let mut opacity = as_f64(raw, "opacity", Some(0.55))?;
    opacity = opacity.clamp(0.05, 1.0);

    let plane = as_str(raw, "plane").unwrap_or("xy");
    let plane = match plane {
        "xy" | "xz" | "yz" | "face" => plane,
        _ => "xy",
    };

    let layer_id = match obj.get("layerId") {
        Some(Value::String(s)) if !s.trim().is_empty() => Value::String(s.trim().to_string()),
        Some(Value::Null) | None => Value::Null,
        Some(_) => Value::Null,
    };

    Ok(json!({
        "id": id,
        "name": name,
        "mime": mime,
        "data": data_url,
        "widthPx": width_px,
        "heightPx": height_px,
        "origin": origin,
        "uAxis": u_axis,
        "vAxis": v_axis,
        "normal": normal,
        "widthMm": width_mm,
        "heightMm": height_mm,
        "rotationDeg": rotation_deg,
        "opacity": opacity,
        "locked": as_bool(raw, "locked", false),
        "visible": as_bool(raw, "visible", true),
        "layerId": layer_id,
        "plane": plane,
    }))
}

fn normalize3(v: [f64; 3]) -> Result<[f64; 3], String> {
    let n = (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]).sqrt();
    if n < 1e-12 {
        return Err("Reference image axes must be non-zero.".into());
    }
    Ok([v[0] / n, v[1] / n, v[2] / n])
}

pub fn sanitize_list(raw: &Value) -> Vec<Value> {
    let Some(arr) = raw.as_array() else {
        return Vec::new();
    };
    let mut out = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for item in arr.iter().take(MAX_IMAGES) {
        if let Ok(clean) = validate_image(item) {
            let id = clean.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
            if seen.insert(id) {
                out.push(clean);
            }
        }
    }
    out
}

pub fn images_from_meta(meta: &Option<Value>) -> Vec<Value> {
    meta.as_ref()
        .and_then(|m| m.get(META_KEY))
        .map(sanitize_list)
        .unwrap_or_default()
}

pub fn sanitize_meta(meta: &mut Value) {
    let Some(obj) = meta.as_object_mut() else {
        return;
    };
    if let Some(raw) = obj.get(META_KEY).cloned() {
        let clean = sanitize_list(&raw);
        if clean.is_empty() {
            obj.remove(META_KEY);
        } else {
            obj.insert(META_KEY.to_string(), Value::Array(clean));
        }
    }
}

pub fn write_images(meta: &mut Option<Value>, images: Vec<Value>) {
    let mut obj = match meta.take() {
        Some(Value::Object(map)) => map,
        _ => Map::new(),
    };
    if images.is_empty() {
        obj.remove(META_KEY);
    } else {
        obj.insert(META_KEY.to_string(), Value::Array(images));
    }
    *meta = if obj.is_empty() { None } else { Some(Value::Object(obj)) };
}

/// True when a project JSON value contains embedded reference-image bytes.
#[cfg_attr(not(test), allow(dead_code))]
pub fn project_embeds_images(project: &Value) -> bool {
    project
        .get("scene_meta")
        .and_then(|m| m.get(META_KEY))
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter().any(|img| {
                img.get("data")
                    .and_then(|d| d.as_str())
                    .map(|s| s.starts_with("data:image/") && s.contains("base64,"))
                    .unwrap_or(false)
            })
        })
        .unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    // 1×1 PNG
    const PNG_1X1: &str = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

    fn sample_image() -> Value {
        json!({
            "id": "img_1",
            "name": "plan.png",
            "mime": "image/png",
            "data": PNG_1X1,
            "widthPx": 1,
            "heightPx": 1,
            "origin": [0.0, 0.0, 0.0],
            "uAxis": [1.0, 0.0, 0.0],
            "vAxis": [0.0, 1.0, 0.0],
            "normal": [0.0, 0.0, 1.0],
            "widthMm": 200.0,
            "heightMm": 200.0,
            "rotationDeg": 0.0,
            "opacity": 0.55,
            "locked": false,
            "visible": true,
            "layerId": null,
            "plane": "xy"
        })
    }

    #[test]
    fn parse_inches_feet_mm_and_mixed() {
        assert!((parse_length_mm("36\"", "mm").unwrap() - 914.4).abs() < 1e-9);
        assert!((parse_length_mm("2'", "mm").unwrap() - 609.6).abs() < 1e-9);
        assert!((parse_length_mm("2 ft", "mm").unwrap() - 609.6).abs() < 1e-9);
        assert!((parse_length_mm("2' 6\"", "mm").unwrap() - 762.0).abs() < 1e-9);
        assert!((parse_length_mm("914.4 mm", "in").unwrap() - 914.4).abs() < 1e-9);
        assert!((parse_length_mm("91.44 cm", "mm").unwrap() - 914.4).abs() < 1e-9);
        assert!((parse_length_mm("36", "in").unwrap() - 914.4).abs() < 1e-9);
        assert!((parse_length_mm("36", "mm").unwrap() - 36.0).abs() < 1e-9);
        assert!((parse_length_mm("1 1/2\"", "mm").unwrap() - 38.1).abs() < 1e-9);
        assert!((parse_length_mm("3/4\"", "mm").unwrap() - 19.05).abs() < 1e-9);
        assert!(parse_length_mm("0", "mm").is_err());
        assert!(parse_length_mm("", "mm").is_err());
    }

    #[test]
    fn two_point_scale_matches_typed_distance() {
        let p1 = [0.0, 0.0, 0.0];
        let p2 = [100.0, 0.0, 0.0];
        let real = parse_length_mm("36\"", "mm").unwrap();
        let factor = scale_factor(p1, p2, real).unwrap();
        assert!((factor - 9.144).abs() < 1e-9);
        let (origin, w, h) = apply_uniform_scale([0.0, 0.0, 0.0], 200.0, 100.0, p1, factor);
        assert_eq!(origin, [0.0, 0.0, 0.0]);
        assert!((w - 1828.8).abs() < 1e-9);
        assert!((h - 914.4).abs() < 1e-9);
        // Distance after scale equals the typed real length.
        let p2_scaled = [p2[0] * factor, p2[1] * factor, p2[2] * factor];
        assert!((dist3(p1, p2_scaled) - real).abs() < 1e-9);
    }

    #[test]
    fn validate_accepts_png_and_rejects_wrong_magic() {
        let ok = validate_image(&sample_image()).unwrap();
        assert_eq!(ok["mime"], "image/png");
        assert!(ok["data"].as_str().unwrap().starts_with("data:image/png;base64,"));

        let mut bad = sample_image();
        bad["mime"] = json!("image/jpeg");
        assert!(validate_image(&bad).is_err());

        let mut gif = sample_image();
        gif["mime"] = json!("image/gif");
        assert!(validate_image(&gif).is_err());
    }

    #[test]
    fn jpeg_and_webp_magic_are_recognised() {
        assert!(magic_matches(&[0xFF, 0xD8, 0xFF, 0xE0], "image/jpeg"));
        assert!(magic_matches(&[0xFF, 0xD8, 0xFF, 0xE0], "image/jpg"));
        let mut webp = b"RIFF".to_vec();
        webp.extend_from_slice(&[0, 0, 0, 0]);
        webp.extend_from_slice(b"WEBP");
        assert!(magic_matches(&webp, "image/webp"));
        assert!(!magic_matches(b"GIF89a", "image/png"));
    }

    #[test]
    fn sanitize_drops_invalid_and_keeps_layer_id() {
        let mut good = sample_image();
        good["layerId"] = json!("layer_trace");
        good["locked"] = json!(true);
        good["visible"] = json!(false);
        let mut second = sample_image();
        second["id"] = json!("img_2");
        let list = json!([good, {"id": "bad"}, second]);
        let clean = sanitize_list(&list);
        assert_eq!(clean.len(), 2);
        assert_eq!(clean[0]["layerId"], "layer_trace");
        assert_eq!(clean[0]["locked"], true);
        assert_eq!(clean[0]["visible"], false);
    }

    #[test]
    fn project_save_embeds_images_and_export_ignores_them() {
        use crate::model::AppState;

        let mut app = AppState::new_with_starter_box();
        let segs_before = app.export_2d_segments(None, "top");
        let bodies_before = app.export_bodies(None).unwrap().len();
        assert_eq!(bodies_before, 1);

        let clean = app
            .commit_reference_images(vec![sample_image()], true)
            .expect("commit image");
        assert_eq!(clean.len(), 1);
        assert!(app.state_dto().can_undo);

        let saved = serde_json::to_value(&app.project).unwrap();
        assert!(
            project_embeds_images(&saved),
            "saved .chipcad JSON must embed image bytes"
        );
        let data = saved["scene_meta"]["referenceImages"][0]["data"]
            .as_str()
            .unwrap();
        assert!(data.contains("iVBORw0KGgo"));

        // Reload from the saved JSON (same path as opening a .chipcad file).
        let loaded: crate::model::Project = serde_json::from_value(saved).unwrap();
        let mut app2 = AppState::new();
        app2.project = loaded;
        app2.sanitize_reference_images();
        app2.rebuild_all();
        let restored = images_from_meta(&app2.project.scene_meta);
        assert_eq!(restored.len(), 1);
        assert_eq!(restored[0]["id"], "img_1");
        assert!(restored[0]["data"].as_str().unwrap().starts_with("data:image/png;base64,"));

        // Export / CAM still see only the solid part.
        assert_eq!(app.export_bodies(None).unwrap().len(), 1);
        assert_eq!(app.export_2d_segments(None, "top"), segs_before);
        assert_eq!(app2.export_bodies(None).unwrap().len(), 1);
    }

    #[test]
    fn loaded_project_with_image_still_exports_only_solids() {
        use crate::model::AppState;

        let mut app = AppState::new_with_starter_box();
        app.commit_reference_images(vec![sample_image()], false).unwrap();
        let saved = serde_json::to_value(&app.project).unwrap();

        let mut app2 = AppState::new();
        app2.project = serde_json::from_value(saved).unwrap();
        app2.sanitize_reference_images();
        app2.rebuild_all();

        assert_eq!(app2.project.parts.len(), 1);
        assert_eq!(images_from_meta(&app2.project.scene_meta).len(), 1);
        assert_eq!(app2.export_bodies(None).unwrap().len(), 1);
        let drawing = app2.shop_drawing_views();
        assert!(!drawing.views.is_empty());
        // Drawing views are built from part edges only; an image-only project would have no parts.
        let mut image_only = AppState::new();
        image_only
            .commit_reference_images(vec![sample_image()], false)
            .unwrap();
        assert!(image_only.export_bodies(None).is_err());
        assert!(image_only.export_2d_segments(None, "top").is_empty());
    }

    #[test]
    fn undo_restores_previous_reference_images() {
        use crate::model::AppState;

        let mut app = AppState::new();
        app.commit_reference_images(vec![sample_image()], true).unwrap();
        assert_eq!(images_from_meta(&app.project.scene_meta).len(), 1);
        app.undo().unwrap();
        assert!(images_from_meta(&app.project.scene_meta).is_empty());
        app.redo().unwrap();
        assert_eq!(images_from_meta(&app.project.scene_meta).len(), 1);
    }
}
