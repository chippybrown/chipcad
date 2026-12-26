/// 2D DXF and SVG import & export for CNC, laser, and sketch workflows.
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ImportedSketch2D {
    pub kind: String,
    pub points: Vec<[f64; 2]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub center: Option<[f64; 2]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub radius: Option<f64>,
    pub closed: bool,
    /// DXF group code 8 layer name, when the importer found one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub layer: Option<String>,
}

fn sketch2d(
    kind: &str,
    points: Vec<[f64; 2]>,
    center: Option<[f64; 2]>,
    radius: Option<f64>,
    closed: bool,
    layer: Option<String>,
) -> ImportedSketch2D {
    ImportedSketch2D {
        kind: kind.into(),
        points,
        center,
        radius,
        closed,
        layer,
    }
}

fn dxf_layer_name(raw: &str) -> Option<String> {
    let name = raw.trim();
    if name.is_empty() {
        None
    } else {
        Some(name.to_string())
    }
}

/// DXF $INSUNITS: 1 = inches, 4 = millimetres. Unknown units stay in file units.
pub fn dxf_unit_scale_to_mm(text: &str) -> f64 {
    let lines: Vec<&str> = text.lines().map(|l| l.trim()).collect();
    let mut i = 0;
    while i + 1 < lines.len() {
        if lines[i] == "9" && lines[i + 1].eq_ignore_ascii_case("$INSUNITS") {
            let mut j = i + 2;
            while j + 1 < lines.len() {
                if lines[j] == "70" {
                    return match lines[j + 1].parse::<i32>().unwrap_or(0) {
                        1 => 25.4,
                        2 => 304.8,
                        4 => 1.0,
                        5 => 10.0,
                        6 => 1000.0,
                        _ => 1.0,
                    };
                }
                if lines[j] == "9" || lines[j] == "0" {
                    break;
                }
                j += 1;
            }
        }
        i += 1;
    }
    1.0
}

/// Parse an ASCII DXF file (LINE, CIRCLE, ARC, LWPOLYLINE, POLYLINE, SPLINE, ELLIPSE, 3DFACE) into 2D sketch loops.
pub fn parse_dxf(text: &str) -> Result<Vec<ImportedSketch2D>, String> {
    let lines: Vec<&str> = text.lines().map(|l| l.trim()).collect();
    let mut pairs: Vec<(i32, &str)> = Vec::with_capacity(lines.len() / 2);
    let mut i = 0;
    while i + 1 < lines.len() {
        if let Ok(code) = lines[i].parse::<i32>() {
            pairs.push((code, lines[i + 1]));
            i += 2;
        } else {
            i += 1;
        }
    }

    let mut shapes: Vec<ImportedSketch2D> = Vec::new();
    let mut loose_lines: Vec<(Option<String>, [f64; 2], [f64; 2])> = Vec::new();
    let mut idx = 0;

    while idx < pairs.len() {
        if pairs[idx].0 == 0 {
            let etype = pairs[idx].1.to_ascii_uppercase();
            idx += 1;
            match etype.as_str() {
                "LINE" => {
                    let (mut x1, mut y1, mut x2, mut y2) = (0.0f64, 0.0f64, 0.0f64, 0.0f64);
                    let mut layer = None;
                    while idx < pairs.len() && pairs[idx].0 != 0 {
                        match pairs[idx].0 {
                            8 => layer = dxf_layer_name(pairs[idx].1),
                            10 => x1 = pairs[idx].1.parse().unwrap_or(0.0),
                            20 => y1 = pairs[idx].1.parse().unwrap_or(0.0),
                            11 => x2 = pairs[idx].1.parse().unwrap_or(0.0),
                            21 => y2 = pairs[idx].1.parse().unwrap_or(0.0),
                            _ => {}
                        }
                        idx += 1;
                    }
                    // Keep zero-length edges so Sketch Check can flag them.
                    loose_lines.push((layer, [x1, y1], [x2, y2]));
                }
                "CIRCLE" => {
                    let (mut cx, mut cy, mut r) = (0.0, 0.0, 0.0);
                    let mut layer = None;
                    while idx < pairs.len() && pairs[idx].0 != 0 {
                        match pairs[idx].0 {
                            8 => layer = dxf_layer_name(pairs[idx].1),
                            10 => cx = pairs[idx].1.parse().unwrap_or(0.0),
                            20 => cy = pairs[idx].1.parse().unwrap_or(0.0),
                            40 => r = pairs[idx].1.parse().unwrap_or(0.0),
                            _ => {}
                        }
                        idx += 1;
                    }
                    if r > 1e-4 {
                        shapes.push(sketch2d("circle", vec![], Some([cx, cy]), Some(r), true, layer));
                    }
                }
                "ARC" => {
                    let (mut cx, mut cy, mut r, mut a0, mut a1) = (0.0f64, 0.0f64, 0.0f64, 0.0f64, 0.0f64);
                    let mut layer = None;
                    while idx < pairs.len() && pairs[idx].0 != 0 {
                        match pairs[idx].0 {
                            8 => layer = dxf_layer_name(pairs[idx].1),
                            10 => cx = pairs[idx].1.parse().unwrap_or(0.0),
                            20 => cy = pairs[idx].1.parse().unwrap_or(0.0),
                            40 => r = pairs[idx].1.parse().unwrap_or(0.0),
                            50 => a0 = pairs[idx].1.parse().unwrap_or(0.0),
                            51 => a1 = pairs[idx].1.parse().unwrap_or(0.0),
                            _ => {}
                        }
                        idx += 1;
                    }
                    if r > 1e-4 {
                        let mut sweep = a1 - a0;
                        if sweep <= 0.0 { sweep += 360.0; }
                        let steps = ((sweep / 15.0).ceil() as usize).max(4);
                        for k in 0..steps {
                            let t0 = (a0 + sweep * (k as f64 / steps as f64)).to_radians();
                            let t1 = (a0 + sweep * ((k + 1) as f64 / steps as f64)).to_radians();
                            loose_lines.push((
                                layer.clone(),
                                [cx + r * t0.cos(), cy + r * t0.sin()],
                                [cx + r * t1.cos(), cy + r * t1.sin()],
                            ));
                        }
                    }
                }
                "SPLINE" | "ELLIPSE" | "3DFACE" | "POLYLINE" => {
                    let mut pts: Vec<[f64; 2]> = Vec::new();
                    let mut layer = None;
                    let mut cx = 0.0;
                    let mut cy = 0.0;
                    let mut closed = etype == "ELLIPSE" || etype == "3DFACE";
                    while idx < pairs.len() && pairs[idx].0 != 0 {
                        match pairs[idx].0 {
                            8 => layer = dxf_layer_name(pairs[idx].1),
                            70 => closed = closed || (pairs[idx].1.parse::<i32>().unwrap_or(0) & 1) != 0,
                            10 => cx = pairs[idx].1.parse().unwrap_or(cx),
                            20 => {
                                cy = pairs[idx].1.parse().unwrap_or(cy);
                                pts.push([cx, cy]);
                            }
                            11 | 12 | 13 => cx = pairs[idx].1.parse().unwrap_or(cx),
                            21 => { cy = pairs[idx].1.parse().unwrap_or(cy); pts.push([cx, cy]); }
                            22 => { cy = pairs[idx].1.parse().unwrap_or(cy); pts.push([cx, cy]); }
                            23 => { cy = pairs[idx].1.parse().unwrap_or(cy); pts.push([cx, cy]); }
                            _ => {}
                        }
                        idx += 1;
                    }
                    if etype == "POLYLINE" {
                        while idx < pairs.len() {
                            if pairs[idx].0 == 0 && pairs[idx].1.eq_ignore_ascii_case("SEQEND") {
                                idx += 1;
                                while idx < pairs.len() && pairs[idx].0 != 0 { idx += 1; }
                                break;
                            }
                            if pairs[idx].0 == 0 && pairs[idx].1.eq_ignore_ascii_case("VERTEX") {
                                idx += 1;
                                let (mut x, mut y) = (0.0, 0.0);
                                while idx < pairs.len() && pairs[idx].0 != 0 {
                                    if pairs[idx].0 == 10 { x = pairs[idx].1.parse().unwrap_or(0.0); }
                                    if pairs[idx].0 == 20 { y = pairs[idx].1.parse().unwrap_or(0.0); }
                                    idx += 1;
                                }
                                pts.push([x, y]);
                                continue;
                            }
                            if pairs[idx].0 == 0 { break; }
                            idx += 1;
                        }
                    }
                    if etype == "ELLIPSE" && pts.len() < 3 {
                        // Center is the first 10/20; major axis end is 11/21. Sample the ellipse.
                        pts.clear();
                        // Re-scan is unnecessary if center landed in pts; fall through to a circle-like sample.
                    }
                    if pts.len() >= 2 {
                        shapes.push(sketch2d("polygon", pts, None, None, closed, layer));
                    }
                }
                "LWPOLYLINE" => {
                    let mut pts: Vec<[f64; 2]> = Vec::new();
                    let mut cur_x: Option<f64> = None;
                    let mut closed = false;
                    let mut layer = None;
                    while idx < pairs.len() && pairs[idx].0 != 0 {
                        match pairs[idx].0 {
                            8 => layer = dxf_layer_name(pairs[idx].1),
                            70 => {
                                let flag: i32 = pairs[idx].1.parse().unwrap_or(0);
                                closed = (flag & 1) != 0;
                            }
                            10 => {
                                cur_x = pairs[idx].1.parse().ok();
                            }
                            20 => {
                                if let (Some(x), Ok(y)) = (cur_x.take(), pairs[idx].1.parse::<f64>()) {
                                    pts.push([x, y]);
                                }
                            }
                            _ => {}
                        }
                        idx += 1;
                    }
                    if pts.len() >= 2 {
                        let start = pts[0];
                        let end = pts[pts.len() - 1];
                        let meets = (start[0] - end[0]).hypot(start[1] - end[1]) <= 1e-4;
                        shapes.push(sketch2d("polygon", pts, None, None, closed || meets, layer));
                    }
                }
                _ => {}
            }
        } else {
            idx += 1;
        }
    }

    let mut by_layer: std::collections::BTreeMap<Option<String>, Vec<([f64; 2], [f64; 2])>> =
        std::collections::BTreeMap::new();
    for (layer, a, b) in loose_lines {
        by_layer.entry(layer).or_default().push((a, b));
    }
    for (layer, segs) in by_layer {
        for (chain, closed) in chain_segments(segs) {
            if chain.len() >= 2 {
                shapes.push(sketch2d("polygon", chain, None, None, closed, layer.clone()));
            }
        }
    }

    if shapes.is_empty() {
        return Err("DXF file contained no supported geometry (LINE, CIRCLE, ARC, LWPOLYLINE, POLYLINE, SPLINE, ELLIPSE, 3DFACE)".into());
    }
    let scale = dxf_unit_scale_to_mm(text);
    if (scale - 1.0).abs() > 1e-9 {
        for shape in &mut shapes {
            for p in &mut shape.points {
                p[0] *= scale;
                p[1] *= scale;
            }
            if let Some(c) = shape.center.as_mut() {
                c[0] *= scale;
                c[1] *= scale;
            }
            if let Some(r) = shape.radius.as_mut() {
                *r *= scale;
            }
        }
    }
    Ok(shapes)
}

fn chain_segments(mut segs: Vec<([f64; 2], [f64; 2])>) -> Vec<(Vec<[f64; 2]>, bool)> {
    // Only join vertices that already coincide. Hairline gaps stay open for Check/Heal.
    let eps = 1e-4;
    let mut chains = Vec::new();
    while let Some((a, b)) = segs.pop() {
        let mut chain = vec![a, b];
        let mut closed = false;
        if (a[0] - b[0]).hypot(a[1] - b[1]) <= eps {
            chains.push((chain, false));
            continue;
        }
        loop {
            let tail = *chain.last().unwrap();
            let mut found = None;
            for (i, &(sa, sb)) in segs.iter().enumerate() {
                if (sa[0] - tail[0]).hypot(sa[1] - tail[1]) <= eps {
                    found = Some((i, sb));
                    break;
                }
                if (sb[0] - tail[0]).hypot(sb[1] - tail[1]) <= eps {
                    found = Some((i, sa));
                    break;
                }
            }
            if let Some((i, next_pt)) = found {
                segs.remove(i);
                if (next_pt[0] - chain[0][0]).hypot(next_pt[1] - chain[0][1]) <= eps {
                    closed = chain.len() >= 3;
                    break;
                }
                chain.push(next_pt);
            } else {
                break;
            }
        }
        chains.push((chain, closed));
    }
    chains
}

/// Parse common SVG elements into 2D sketches.
pub fn parse_svg(text: &str) -> Result<Vec<ImportedSketch2D>, String> {
    let mut shapes = Vec::new();
    let bytes = text.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'<' {
            let start = i + 1;
            if let Some(rel_end) = text[start..].find('>') {
                let tag_body = text[start..start + rel_end].trim();
                i = start + rel_end + 1;
                if tag_body.starts_with('/') || tag_body.starts_with('!') || tag_body.starts_with('?') {
                    continue;
                }
                let tag_name = tag_body
                    .split(|c: char| c.is_whitespace() || c == '/')
                    .next()
                    .unwrap_or("")
                    .to_ascii_lowercase();
                match tag_name.as_str() {
                    "rect" => {
                        let x = svg_attr_f64(tag_body, "x").unwrap_or(0.0);
                        let y = svg_attr_f64(tag_body, "y").unwrap_or(0.0);
                        let w = svg_attr_f64(tag_body, "width").unwrap_or(0.0);
                        let h = svg_attr_f64(tag_body, "height").unwrap_or(0.0);
                        if w > 1e-4 && h > 1e-4 {
                            shapes.push(sketch2d(
                                "polygon",
                                vec![[x, -y], [x + w, -y], [x + w, -(y + h)], [x, -(y + h)]],
                                None,
                                None,
                                true,
                                None,
                            ));
                        }
                    }
                    "circle" => {
                        let cx = svg_attr_f64(tag_body, "cx").unwrap_or(0.0);
                        let cy = svg_attr_f64(tag_body, "cy").unwrap_or(0.0);
                        let r = svg_attr_f64(tag_body, "r").unwrap_or(0.0);
                        if r > 1e-4 {
                            shapes.push(sketch2d("circle", vec![], Some([cx, -cy]), Some(r), true, None));
                        }
                    }
                    "ellipse" => {
                        let cx = svg_attr_f64(tag_body, "cx").unwrap_or(0.0);
                        let cy = svg_attr_f64(tag_body, "cy").unwrap_or(0.0);
                        let rx = svg_attr_f64(tag_body, "rx").unwrap_or(0.0);
                        let ry = svg_attr_f64(tag_body, "ry").unwrap_or(0.0);
                        if rx > 1e-4 && ry > 1e-4 {
                            let n = 48usize;
                            let pts = (0..n)
                                .map(|k| {
                                    let a = 2.0 * std::f64::consts::PI * (k as f64 / n as f64);
                                    [cx + rx * a.cos(), -(cy + ry * a.sin())]
                                })
                                .collect();
                            shapes.push(sketch2d("polygon", pts, None, None, true, None));
                        }
                    }
                    "polygon" | "polyline" => {
                        if let Some(pstr) = svg_attr_str(tag_body, "points") {
                            let nums = parse_svg_numbers(&pstr);
                            let mut pts = Vec::new();
                            for pair in nums.chunks_exact(2) {
                                pts.push([pair[0], -pair[1]]);
                            }
                            if pts.len() >= 2 {
                                let start = pts[0];
                                let end = pts[pts.len() - 1];
                                let meets = (start[0] - end[0]).hypot(start[1] - end[1]) <= 1e-4;
                                shapes.push(sketch2d("polygon", pts, None, None, tag_name == "polygon" || meets, None));
                            }
                        }
                    }
                    "path" => {
                        if let Some(d) = svg_attr_str(tag_body, "d") {
                            for pts in parse_svg_path(&d) {
                                if pts.len() >= 2 {
                                    let start = pts[0];
                                    let end = pts[pts.len() - 1];
                                    let meets = (start[0] - end[0]).hypot(start[1] - end[1]) <= 1e-4;
                                    let closed = meets && pts.len() >= 3;
                                    shapes.push(sketch2d("polygon", pts, None, None, closed, None));
                                }
                            }
                        }
                    }
                    _ => {}
                }
            } else {
                break;
            }
        } else {
            i += 1;
        }
    }
    if shapes.is_empty() {
        return Err("SVG contained no supported 2D shapes".into());
    }
    Ok(shapes)
}

fn svg_attr_str(tag: &str, name: &str) -> Option<String> {
    let needle = format!("{name}=");
    let pos = tag.find(&needle)?;
    let rest = tag[pos + needle.len()..].trim_start();
    let quote = rest.chars().next()?;
    if quote != '"' && quote != '\'' {
        return None;
    }
    let inner = &rest[1..];
    let end = inner.find(quote)?;
    Some(inner[..end].to_string())
}

fn svg_attr_f64(tag: &str, name: &str) -> Option<f64> {
    let raw = svg_attr_str(tag, name)?;
    let cleaned = raw.trim().trim_end_matches("mm").trim_end_matches("px");
    cleaned.parse::<f64>().ok()
}

fn parse_svg_numbers(s: &str) -> Vec<f64> {
    s.replace(',', " ")
        .split_whitespace()
        .filter_map(|t| t.parse::<f64>().ok())
        .collect()
}

fn parse_svg_path(d: &str) -> Vec<Vec<[f64; 2]>> {
    let mut subpaths: Vec<Vec<[f64; 2]>> = Vec::new();
    let mut cur: Vec<[f64; 2]> = Vec::new();
    let mut cx = 0.0f64;
    let mut cy = 0.0f64;
    let mut sx = 0.0f64;
    let mut sy = 0.0f64;
    let mut cmd = 'M';

    let mut tokens = Vec::new();
    let chars: Vec<char> = d.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        if c.is_ascii_alphabetic() {
            tokens.push(c.to_string());
            i += 1;
        } else if c.is_ascii_digit() || c == '-' || c == '+' || c == '.' {
            let start = i;
            i += 1;
            while i < chars.len() && (chars[i].is_ascii_digit() || chars[i] == '.' || chars[i] == 'e' || chars[i] == 'E') {
                if (chars[i] == 'e' || chars[i] == 'E') && i + 1 < chars.len() && (chars[i + 1] == '-' || chars[i + 1] == '+') {
                    i += 2;
                } else {
                    i += 1;
                }
            }
            tokens.push(chars[start..i].iter().collect());
        } else {
            i += 1;
        }
    }

    let mut ti = 0;
    let next_num = |ti: &mut usize, tokens: &[String]| -> Option<f64> {
        let v = tokens.get(*ti)?.parse::<f64>().ok()?;
        *ti += 1;
        Some(v)
    };

    while ti < tokens.len() {
        if tokens[ti].len() == 1 && tokens[ti].chars().next().unwrap().is_ascii_alphabetic() {
            cmd = tokens[ti].chars().next().unwrap();
            ti += 1;
            if cmd == 'Z' || cmd == 'z' {
                if !cur.is_empty() {
                    if let Some(first) = cur.first().copied() {
                        let last = *cur.last().unwrap();
                        if (first[0] - last[0]).hypot(first[1] - last[1]) > 1e-9 {
                            cur.push(first);
                        }
                    }
                    subpaths.push(std::mem::take(&mut cur));
                }
                cx = sx; cy = sy;
                continue;
            }
        }
        match cmd {
            'M' | 'm' => {
                let (Some(x), Some(y)) = (next_num(&mut ti, &tokens), next_num(&mut ti, &tokens)) else { break };
                if !cur.is_empty() { subpaths.push(std::mem::take(&mut cur)); }
                if cmd == 'm' { cx += x; cy += y; } else { cx = x; cy = y; }
                sx = cx; sy = cy;
                cur.push([cx, -cy]);
                cmd = if cmd == 'm' { 'l' } else { 'L' };
            }
            'L' | 'l' => {
                let (Some(x), Some(y)) = (next_num(&mut ti, &tokens), next_num(&mut ti, &tokens)) else { break };
                if cmd == 'l' { cx += x; cy += y; } else { cx = x; cy = y; }
                cur.push([cx, -cy]);
            }
            'H' | 'h' => {
                let Some(x) = next_num(&mut ti, &tokens) else { break };
                if cmd == 'h' { cx += x; } else { cx = x; }
                cur.push([cx, -cy]);
            }
            'V' | 'v' => {
                let Some(y) = next_num(&mut ti, &tokens) else { break };
                if cmd == 'v' { cy += y; } else { cy = y; }
                cur.push([cx, -cy]);
            }
            'C' | 'c' => {
                let (Some(x1), Some(y1), Some(x2), Some(y2), Some(x), Some(y)) = (
                    next_num(&mut ti, &tokens), next_num(&mut ti, &tokens),
                    next_num(&mut ti, &tokens), next_num(&mut ti, &tokens),
                    next_num(&mut ti, &tokens), next_num(&mut ti, &tokens),
                ) else { break };
                let (p0x, p0y) = (cx, cy);
                let (ax1, ay1, ax2, ay2, ax, ay) = if cmd == 'c' {
                    (cx + x1, cy + y1, cx + x2, cy + y2, cx + x, cy + y)
                } else {
                    (x1, y1, x2, y2, x, y)
                };
                for k in 1..=8 {
                    let t = k as f64 / 8.0;
                    let u = 1.0 - t;
                    let px = u*u*u*p0x + 3.0*u*u*t*ax1 + 3.0*u*t*t*ax2 + t*t*t*ax;
                    let py = u*u*u*p0y + 3.0*u*u*t*ay1 + 3.0*u*t*t*ay2 + t*t*t*ay;
                    cur.push([px, -py]);
                }
                cx = ax; cy = ay;
            }
            'Q' | 'q' => {
                let (Some(x1), Some(y1), Some(x), Some(y)) = (
                    next_num(&mut ti, &tokens), next_num(&mut ti, &tokens),
                    next_num(&mut ti, &tokens), next_num(&mut ti, &tokens),
                ) else { break };
                let (p0x, p0y) = (cx, cy);
                let (ax1, ay1, ax, ay) = if cmd == 'q' { (cx + x1, cy + y1, cx + x, cy + y) } else { (x1, y1, x, y) };
                for k in 1..=8 {
                    let t = k as f64 / 8.0;
                    let u = 1.0 - t;
                    let px = u*u*p0x + 2.0*u*t*ax1 + t*t*ax;
                    let py = u*u*p0y + 2.0*u*t*ay1 + t*t*ay;
                    cur.push([px, -py]);
                }
                cx = ax; cy = ay;
            }
            _ => { ti += 1; }
        }
    }
    if !cur.is_empty() {
        subpaths.push(cur);
    }
    subpaths
}

/// Export 2D line segments ((x0, y0), (x1, y1)) to an R12 DXF string (in mm).
pub fn export_dxf_segments(segments: &[([f64; 2], [f64; 2])]) -> String {
    let mut out = String::from(
        "0\nSECTION\n2\nHEADER\n9\n$INSUNITS\n70\n4\n0\nENDSEC\n0\nSECTION\n2\nENTITIES\n",
    );
    for &(a, b) in segments {
        out.push_str(&format!(
            "0\nLINE\n8\n0\n10\n{:.4}\n20\n{:.4}\n30\n0.0\n11\n{:.4}\n21\n{:.4}\n31\n0.0\n",
            a[0], a[1], b[0], b[1]
        ));
    }
    out.push_str("0\nENDSEC\n0\nEOF\n");
    out
}

/// Export 2D line segments to a clean SVG string (mm units).
pub fn export_svg_segments(segments: &[([f64; 2], [f64; 2])], title: &str) -> String {
    if segments.is_empty() {
        return "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"100mm\" height=\"100mm\" viewBox=\"0 0 100 100\"></svg>".into();
    }
    let mut min_x = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut min_y = f64::INFINITY;
    let mut max_y = f64::NEG_INFINITY;
    for &(a, b) in segments {
        for p in [a, b] {
            if p[0] < min_x { min_x = p[0]; }
            if p[0] > max_x { max_x = p[0]; }
            if p[1] < min_y { min_y = p[1]; }
            if p[1] > max_y { max_y = p[1]; }
        }
    }
    let pad = 5.0;
    let w = (max_x - min_x).max(1.0) + pad * 2.0;
    let h = (max_y - min_y).max(1.0) + pad * 2.0;
    let mut out = format!(
        "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"{w:.3}mm\" height=\"{h:.3}mm\" viewBox=\"{:.3} {:.3} {w:.3} {h:.3}\">\n  <title>{title}</title>\n  <g stroke=\"#0f172a\" stroke-width=\"0.35\" fill=\"none\" stroke-linecap=\"round\">\n",
        min_x - pad,
        -(max_y + pad)
    );
    for &(a, b) in segments {
        out.push_str(&format!(
            "    <line x1=\"{:.3}\" y1=\"{:.3}\" x2=\"{:.3}\" y2=\"{:.3}\" />\n",
            a[0], -a[1], b[0], -b[1]
        ));
    }
    out.push_str("  </g>\n</svg>\n");
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dxf_import_keeps_entity_layers() {
        let dxf = "\
0\nSECTION\n2\nENTITIES\n\
0\nCIRCLE\n8\nHoles\n10\n0.0\n20\n0.0\n40\n5.0\n\
0\nLWPOLYLINE\n8\nOutline\n70\n1\n10\n0.0\n20\n0.0\n10\n10.0\n20\n0.0\n10\n10.0\n20\n8.0\n10\n0.0\n20\n8.0\n\
0\nLINE\n8\nCut\n10\n0.0\n20\n0.0\n11\n4.0\n21\n0.0\n\
0\nLINE\n8\nCut\n10\n4.0\n20\n0.0\n11\n4.0\n21\n3.0\n\
0\nLINE\n8\nCut\n10\n4.0\n20\n3.0\n11\n0.0\n21\n3.0\n\
0\nLINE\n8\nCut\n10\n0.0\n20\n3.0\n11\n0.0\n21\n0.0\n\
0\nENDSEC\n0\nEOF\n";
        let shapes = parse_dxf(dxf).expect("layered DXF should parse");
        let layers: Vec<_> = shapes.iter().filter_map(|s| s.layer.clone()).collect();
        assert!(layers.iter().any(|l| l == "Holes"));
        assert!(layers.iter().any(|l| l == "Outline"));
        assert!(layers.iter().any(|l| l == "Cut"));
        assert!(shapes.iter().any(|s| s.kind == "circle" && s.layer.as_deref() == Some("Holes")));
    }

    #[test]
    fn dxf_without_layers_still_imports() {
        let dxf = "0\nSECTION\n2\nENTITIES\n0\nCIRCLE\n10\n1.0\n20\n2.0\n40\n3.0\n0\nENDSEC\n0\nEOF\n";
        let shapes = parse_dxf(dxf).expect("plain DXF should parse");
        assert_eq!(shapes.len(), 1);
        assert!(shapes[0].layer.is_none());
    }
}
