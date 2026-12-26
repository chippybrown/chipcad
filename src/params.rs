use std::collections::HashMap;

/// Parse `name = expr` typed on a dimension. Returns the new name and the expression.
pub fn parse_inline_assignment(input: &str) -> Option<(String, String)> {
    let s = input.trim();
    let (name, expr) = s.split_once('=')?;
    let name = name.trim();
    let expr = expr.trim();
    if name.is_empty() || expr.is_empty() {
        return None;
    }
    if !name.chars().next().is_some_and(|c| c.is_ascii_alphabetic() || c == '_') {
        return None;
    }
    if !name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') {
        return None;
    }
    Some((name.to_string(), expr.to_string()))
}

/// Rewrite identifier `from` to `to` inside an expression without touching longer names.
pub fn rename_in_expr(expr: &str, from: &str, to: &str) -> String {
    if from.is_empty() || from == to {
        return expr.to_string();
    }
    let chars: Vec<char> = expr.chars().collect();
    let mut out = String::new();
    let mut i = 0;
    while i < chars.len() {
        if chars[i].is_ascii_alphabetic() || chars[i] == '_' {
            let start = i;
            i += 1;
            while i < chars.len() && (chars[i].is_ascii_alphanumeric() || chars[i] == '_') {
                i += 1;
            }
            let ident: String = chars[start..i].iter().collect();
            if ident == from {
                out.push_str(to);
            } else {
                out.push_str(&ident);
            }
        } else {
            out.push(chars[i]);
            i += 1;
        }
    }
    out
}

/// Named parameters sort above auto-numbered `d1`, `d2`, ...
pub fn sort_parameters_named_first(names: &[String]) -> Vec<String> {
    let mut named = Vec::new();
    let mut auto = Vec::new();
    for n in names {
        if is_auto_dim_name(n) {
            auto.push(n.clone());
        } else {
            named.push(n.clone());
        }
    }
    named.sort();
    auto.sort_by_key(|n| n[1..].parse::<u32>().unwrap_or(u32::MAX));
    named.extend(auto);
    named
}

fn is_auto_dim_name(name: &str) -> bool {
    let b = name.as_bytes();
    b.len() >= 2 && (b[0] == b'd' || b[0] == b'D') && b[1..].iter().all(|c| c.is_ascii_digit())
}

/// Evaluate a parametric length/numeric expression in millimeters.
/// Supports +, -, *, /, ^, parentheses, functions (min, max, abs, sqrt, sin, cos, tan, round, floor, ceil),
/// constants (pi), unit suffixes (mm, cm, m, in, ", ft, '), and named variables (already in mm).
pub fn eval_expr(input: &str, vars: &HashMap<String, f64>) -> Result<f64, String> {
    let tokens = tokenize(input)?;
    if tokens.is_empty() {
        return Err("Empty expression".into());
    }
    let mut parser = Parser { tokens, pos: 0, vars };
    let val = parser.parse_expr()?;
    if parser.pos < parser.tokens.len() {
        return Err(format!("Unexpected token at position {}", parser.pos));
    }
    if !val.is_finite() {
        return Err("Expression evaluated to non-finite value".into());
    }
    Ok(val)
}

#[derive(Debug, Clone, PartialEq)]
enum Tok {
    Num(f64),
    Ident(String),
    Plus,
    Minus,
    Star,
    Slash,
    Caret,
    LParen,
    RParen,
    Comma,
}

fn tokenize(s: &str) -> Result<Vec<Tok>, String> {
    let mut out = Vec::new();
    let chars: Vec<char> = s.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        if c.is_whitespace() {
            i += 1;
            continue;
        }
        match c {
            '+' => { out.push(Tok::Plus); i += 1; }
            '-' => { out.push(Tok::Minus); i += 1; }
            '*' => { out.push(Tok::Star); i += 1; }
            '/' => { out.push(Tok::Slash); i += 1; }
            '^' => { out.push(Tok::Caret); i += 1; }
            '(' => { out.push(Tok::LParen); i += 1; }
            ')' => { out.push(Tok::RParen); i += 1; }
            ',' => { out.push(Tok::Comma); i += 1; }
            '"' => {
                if let Some(Tok::Num(v)) = out.last_mut() {
                    *v *= 25.4;
                } else {
                    return Err("Unexpected double quote".into());
                }
                i += 1;
            }
            '\'' => {
                if let Some(Tok::Num(v)) = out.last_mut() {
                    *v *= 304.8;
                } else {
                    return Err("Unexpected '\''".into());
                }
                i += 1;
            }
            c if c.is_ascii_digit() || c == '.' => {
                let start = i;
                while i < chars.len() && (chars[i].is_ascii_digit() || chars[i] == '.') {
                    i += 1;
                }
                if i < chars.len() && (chars[i] == 'e' || chars[i] == 'E') {
                    i += 1;
                    if i < chars.len() && (chars[i] == '+' || chars[i] == '-') {
                        i += 1;
                    }
                    while i < chars.len() && chars[i].is_ascii_digit() {
                        i += 1;
                    }
                }
                let num_str: String = chars[start..i].iter().collect();
                let mut val: f64 = num_str.parse().map_err(|_| format!("Invalid number: {num_str}"))?;
                let u_start = i;
                while i < chars.len() && chars[i].is_ascii_alphabetic() {
                    i += 1;
                }
                if i > u_start {
                    let unit: String = chars[u_start..i].iter().collect::<String>().to_ascii_lowercase();
                    match unit.as_str() {
                        "mm" => {}
                        "cm" => val *= 10.0,
                        "m" => val *= 1000.0,
                        "in" | "inch" | "inches" => val *= 25.4,
                        "ft" | "feet" => val *= 304.8,
                        _ => {
                            out.push(Tok::Num(val));
                            out.push(Tok::Star);
                            out.push(Tok::Ident(chars[u_start..i].iter().collect()));
                            continue;
                        }
                    }
                }
                out.push(Tok::Num(val));
            }
            c if c.is_ascii_alphabetic() || c == '_' => {
                let start = i;
                while i < chars.len() && (chars[i].is_ascii_alphanumeric() || chars[i] == '_') {
                    i += 1;
                }
                let name: String = chars[start..i].iter().collect();
                let lower = name.to_ascii_lowercase();
                if matches!(out.last(), Some(Tok::Num(_))) {
                    let mult = match lower.as_str() {
                        "mm" => Some(1.0),
                        "cm" => Some(10.0),
                        "m" => Some(1000.0),
                        "in" | "inch" | "inches" => Some(25.4),
                        "ft" | "feet" => Some(304.8),
                        _ => None,
                    };
                    if let Some(m) = mult {
                        if let Some(Tok::Num(v)) = out.last_mut() {
                            *v *= m;
                        }
                        continue;
                    }
                }
                out.push(Tok::Ident(name));
            }
            other => return Err(format!("Unexpected character '{other}'")),
        }
    }
    Ok(out)
}

struct Parser<'a> {
    tokens: Vec<Tok>,
    pos: usize,
    vars: &'a HashMap<String, f64>,
}

impl<'a> Parser<'a> {
    fn peek(&self) -> Option<&Tok> {
        self.tokens.get(self.pos)
    }

    fn next(&mut self) -> Option<Tok> {
        if self.pos < self.tokens.len() {
            let t = self.tokens[self.pos].clone();
            self.pos += 1;
            Some(t)
        } else {
            None
        }
    }

    fn parse_expr(&mut self) -> Result<f64, String> {
        let mut lhs = self.parse_term()?;
        loop {
            match self.peek() {
                Some(Tok::Plus) => {
                    self.next();
                    lhs += self.parse_term()?;
                }
                Some(Tok::Minus) => {
                    self.next();
                    lhs -= self.parse_term()?;
                }
                _ => break,
            }
        }
        Ok(lhs)
    }

    fn parse_term(&mut self) -> Result<f64, String> {
        let mut lhs = self.parse_pow()?;
        loop {
            match self.peek() {
                Some(Tok::Star) => {
                    self.next();
                    lhs *= self.parse_pow()?;
                }
                Some(Tok::Slash) => {
                    self.next();
                    let rhs = self.parse_pow()?;
                    if rhs.abs() < 1e-12 {
                        return Err("Division by zero".into());
                    }
                    lhs /= rhs;
                }
                _ => break,
            }
        }
        Ok(lhs)
    }

    fn parse_pow(&mut self) -> Result<f64, String> {
        let base = self.parse_unary()?;
        if matches!(self.peek(), Some(Tok::Caret)) {
            self.next();
            let exp = self.parse_pow()?;
            Ok(base.powf(exp))
        } else {
            Ok(base)
        }
    }

    fn parse_unary(&mut self) -> Result<f64, String> {
        match self.peek() {
            Some(Tok::Plus) => {
                self.next();
                self.parse_unary()
            }
            Some(Tok::Minus) => {
                self.next();
                Ok(-self.parse_unary()?)
            }
            _ => self.parse_primary(),
        }
    }

    fn parse_primary(&mut self) -> Result<f64, String> {
        match self.next() {
            Some(Tok::Num(v)) => Ok(v),
            Some(Tok::LParen) => {
                let v = self.parse_expr()?;
                match self.next() {
                    Some(Tok::RParen) => Ok(v),
                    _ => Err("Missing closing ')'".into()),
                }
            }
            Some(Tok::Ident(name)) => {
                if matches!(self.peek(), Some(Tok::LParen)) {
                    self.next();
                    let mut args = Vec::new();
                    if !matches!(self.peek(), Some(Tok::RParen)) {
                        loop {
                            args.push(self.parse_expr()?);
                            if matches!(self.peek(), Some(Tok::Comma)) {
                                self.next();
                            } else {
                                break;
                            }
                        }
                    }
                    if !matches!(self.next(), Some(Tok::RParen)) {
                        return Err(format!("Missing ')' in call to {name}"));
                    }
                    eval_fn(&name.to_ascii_lowercase(), &args)
                } else if name.eq_ignore_ascii_case("pi") {
                    Ok(std::f64::consts::PI)
                } else if let Some(&v) = self.vars.get(&name) {
                    Ok(v)
                } else if let Some((_, &v)) = self.vars.iter().find(|(k, _)| k.eq_ignore_ascii_case(&name)) {
                    Ok(v)
                } else {
                    Err(format!("Unknown parameter '{name}'"))
                }
            }
            _ => Err("Expected number, parameter, or '('".into()),
        }
    }
}

/// Optional slider bounds stored on a named parameter in `.chipcad` / scene_meta.
#[cfg(test)]
#[derive(Clone, Debug, Default, PartialEq)]
pub struct ParamSlider {
    pub min: Option<f64>,
    pub max: Option<f64>,
    pub step: Option<f64>,
}

#[cfg(test)]
fn finite_opt(v: Option<f64>) -> Option<f64> {
    v.filter(|n| n.is_finite())
}

/// Read optional min / max / step from a parameter JSON object.
/// Missing, null, or non-numeric fields stay unset so older files keep loading.
#[cfg(test)]
pub fn slider_from_json(p: &serde_json::Value) -> ParamSlider {
    let num = |key: &str| -> Option<f64> {
        match p.get(key) {
            Some(serde_json::Value::Number(n)) => finite_opt(n.as_f64()),
            Some(serde_json::Value::String(s)) => {
                let t = s.trim();
                if t.is_empty() {
                    None
                } else {
                    finite_opt(t.parse::<f64>().ok())
                }
            }
            _ => None,
        }
    };
    ParamSlider {
        min: num("min"),
        max: num("max"),
        step: num("step").filter(|s| *s > 0.0),
    }
}

/// Write optional slider fields onto a parameter object. Unset fields are removed
/// so older readers still see `{ name, expr, value }`.
#[cfg(test)]
pub fn write_slider_json(p: &mut serde_json::Value, slider: &ParamSlider) {
    let Some(obj) = p.as_object_mut() else { return };
    let put = |obj: &mut serde_json::Map<String, serde_json::Value>, key: &str, v: Option<f64>| {
        match finite_opt(v) {
            Some(n) if key != "step" || n > 0.0 => {
                obj.insert(key.to_string(), serde_json::json!(n));
            }
            _ => {
                obj.remove(key);
            }
        }
    };
    put(obj, "min", slider.min);
    put(obj, "max", slider.max);
    put(obj, "step", slider.step);
}

/// Range used by the Parameters panel slider. Unset min/max fall back to a span
/// around the current value so every parameter still gets a usable slider.
#[cfg(test)]
pub fn resolved_slider_range(value: f64, slider: &ParamSlider) -> (f64, f64) {
    let v = if value.is_finite() { value } else { 0.0 };
    let mut lo = slider.min.unwrap_or_else(|| if v < 0.0 { v * 2.0 } else { 0.0 });
    let mut hi = slider.max.unwrap_or_else(|| (v.abs() * 2.0).max(lo + 10.0).max(v + 1.0));
    if !lo.is_finite() {
        lo = 0.0;
    }
    if !hi.is_finite() {
        hi = lo + 10.0;
    }
    if hi <= lo {
        hi = lo + slider.step.filter(|s| *s > 0.0).unwrap_or(1.0);
    }
    // Keep the thumb on the track even if the stored value sits outside min/max.
    if v < lo {
        lo = v;
    }
    if v > hi {
        hi = v;
    }
    (lo, hi)
}

#[cfg(test)]
pub fn default_slider_step(value: f64, slider: &ParamSlider) -> f64 {
    if let Some(s) = slider.step.filter(|s| *s > 0.0 && s.is_finite()) {
        return s;
    }
    let a = value.abs();
    if a > 0.0 && a < 2.0 {
        0.1
    } else {
        1.0
    }
}

/// Clamp to min/max when those are set, then snap to step when step is set.
#[cfg(test)]
pub fn snap_param_value(value: f64, slider: &ParamSlider) -> f64 {
    if !value.is_finite() {
        return value;
    }
    let mut v = value;
    if let Some(lo) = slider.min {
        if v < lo {
            v = lo;
        }
    }
    if let Some(hi) = slider.max {
        if v > hi {
            v = hi;
        }
    }
    if let Some(step) = slider.step.filter(|s| *s > 0.0) {
        let origin = slider.min.unwrap_or(0.0);
        v = origin + ((v - origin) / step).round() * step;
        if let Some(lo) = slider.min {
            if v < lo {
                v = lo;
            }
        }
        if let Some(hi) = slider.max {
            if v > hi {
                v = hi;
            }
        }
    }
    v
}

/// Apply a configuration's expression overrides. Slider min/max/step stay on the parameter.
#[cfg(test)]
pub fn apply_configuration_overrides(
    parameters: &mut [serde_json::Value],
    overrides: &serde_json::Map<String, serde_json::Value>,
) {
    for p in parameters.iter_mut() {
        let Some(name) = p.get("name").and_then(|n| n.as_str()).map(|s| s.to_string()) else {
            continue;
        };
        let Some(expr) = overrides.get(&name) else { continue };
        if let Some(obj) = p.as_object_mut() {
            obj.insert("expr".to_string(), expr.clone());
        }
    }
}

fn eval_fn(name: &str, args: &[f64]) -> Result<f64, String> {
    match (name, args) {
        ("abs", [a]) => Ok(a.abs()),
        ("sqrt", [a]) => {
            if *a < 0.0 { return Err("sqrt of negative number".into()); }
            Ok(a.sqrt())
        }
        ("sin", [a]) => Ok(a.to_radians().sin()),
        ("cos", [a]) => Ok(a.to_radians().cos()),
        ("tan", [a]) => Ok(a.to_radians().tan()),
        ("round", [a]) => Ok(a.round()),
        ("floor", [a]) => Ok(a.floor()),
        ("ceil", [a]) => Ok(a.ceil()),
        ("min", [a, b]) => Ok(a.min(*b)),
        ("max", [a, b]) => Ok(a.max(*b)),
        _ => Err(format!("Unsupported function or arity: {name}({})", args.len())),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{AppState, Project};

    #[test]
    fn inline_assignment_and_rename_and_sort() {
        let (name, expr) = parse_inline_assignment("height = 36\"").unwrap();
        assert_eq!(name, "height");
        assert_eq!(expr, "36\"");
        let mut vars = HashMap::new();
        vars.insert("height".into(), eval_expr(&expr, &HashMap::new()).unwrap());
        let v = eval_expr("height + 6\"", &vars).unwrap();
        assert!((v - (36.0 + 6.0) * 25.4).abs() < 1e-6);
        assert_eq!(rename_in_expr("hieght + 6\"", "hieght", "height"), "height + 6\"");
        assert_eq!(rename_in_expr("height2 + height", "height", "tall"), "height2 + tall");
        let sorted = sort_parameters_named_first(&["d2".into(), "width".into(), "d1".into(), "ply".into()]);
        assert_eq!(sorted, vec!["ply", "width", "d1", "d2"]);
    }

    fn legacy_project_json() -> &'static str {
        r#"{
            "name": "Legacy Params",
            "next_id": 2,
            "parts": [],
            "scene_meta": {
                "v014": {
                    "parameters": [
                        { "name": "width", "expr": "600mm", "value": 600.0 },
                        { "name": "depth", "expr": "300mm", "value": 300.0 }
                    ],
                    "configurations": [
                        { "name": "Standard", "overrides": { "width": "600mm", "depth": "300mm" } },
                        { "name": "Wide", "overrides": { "width": "900mm", "depth": "300mm" } }
                    ],
                    "activeConfig": "Standard"
                }
            }
        }"#
    }

    fn slider_project_json() -> &'static str {
        r#"{
            "name": "Slider Params",
            "next_id": 2,
            "parts": [],
            "scene_meta": {
                "v014": {
                    "parameters": [
                        { "name": "width", "expr": "600mm", "value": 600.0, "min": 300.0, "max": 1200.0, "step": 10.0 },
                        { "name": "depth", "expr": "300mm", "value": 300.0, "min": 200.0, "max": 800.0, "step": 5.0 }
                    ],
                    "configurations": [
                        { "name": "Standard", "overrides": { "width": "600mm", "depth": "300mm" } },
                        { "name": "Wide", "overrides": { "width": "900mm" } }
                    ],
                    "activeConfig": "Standard"
                }
            }
        }"#
    }

    #[test]
    fn older_chipcad_without_slider_fields_still_loads() {
        let proj: Project = serde_json::from_str(legacy_project_json()).expect("legacy project");
        let params = proj.scene_meta.as_ref().unwrap()["v014"]["parameters"].as_array().unwrap();
        assert_eq!(params.len(), 2);
        let s = slider_from_json(&params[0]);
        assert_eq!(s, ParamSlider::default());
        assert_eq!(params[0]["expr"], "600mm");
        let (lo, hi) = resolved_slider_range(600.0, &s);
        assert!(lo <= 600.0 && hi >= 600.0);
        assert_eq!(default_slider_step(600.0, &s), 1.0);
        assert_eq!(default_slider_step(1.0, &s), 0.1);
    }

    #[test]
    fn min_max_step_roundtrip_in_chipcad_json() {
        let proj: Project = serde_json::from_str(slider_project_json()).expect("slider project");
        let saved = serde_json::to_value(&proj).unwrap();
        let back: Project = serde_json::from_value(saved.clone()).unwrap();
        let p = &back.scene_meta.as_ref().unwrap()["v014"]["parameters"][0];
        let s = slider_from_json(p);
        assert_eq!(s.min, Some(300.0));
        assert_eq!(s.max, Some(1200.0));
        assert_eq!(s.step, Some(10.0));
        assert_eq!(saved["scene_meta"]["v014"]["parameters"][0]["step"], 10.0);
    }

    #[test]
    fn snap_clamps_and_steps() {
        let s = ParamSlider { min: Some(10.0), max: Some(40.0), step: Some(5.0) };
        assert_eq!(snap_param_value(12.0, &s), 10.0);
        assert_eq!(snap_param_value(13.0, &s), 15.0);
        assert_eq!(snap_param_value(100.0, &s), 40.0);
        assert_eq!(snap_param_value(-4.0, &s), 10.0);
        let open = ParamSlider::default();
        assert_eq!(snap_param_value(17.3, &open), 17.3);
    }

    #[test]
    fn configurations_keep_slider_fields() {
        let mut proj: Project = serde_json::from_str(slider_project_json()).unwrap();
        let v014 = proj.scene_meta.as_mut().unwrap().get_mut("v014").unwrap();
        let overrides = v014["configurations"][1]["overrides"].as_object().unwrap().clone();
        {
            let params = v014["parameters"].as_array_mut().unwrap();
            apply_configuration_overrides(params, &overrides);
        }
        v014["activeConfig"] = serde_json::json!("Wide");
        let width = &proj.scene_meta.as_ref().unwrap()["v014"]["parameters"][0];
        assert_eq!(width["expr"], "900mm");
        let s = slider_from_json(width);
        assert_eq!(s.min, Some(300.0));
        assert_eq!(s.max, Some(1200.0));
        assert_eq!(s.step, Some(10.0));
        let depth = &proj.scene_meta.as_ref().unwrap()["v014"]["parameters"][1];
        assert_eq!(depth["expr"], "300mm");
        assert_eq!(slider_from_json(depth).step, Some(5.0));
    }

    #[test]
    fn preview_does_not_touch_project_or_undo_commit_is_one_step() {
        let mut app = AppState::new();
        app.project = serde_json::from_str(slider_project_json()).unwrap();
        app.rebuild_all();
        let before = serde_json::to_value(&app.project).unwrap();
        assert!(app.undo_stack.is_empty());

        let mut preview_proj = app.project.clone();
        preview_proj.scene_meta.as_mut().unwrap()["v014"]["parameters"][0]["expr"] = serde_json::json!("900mm");
        preview_proj.scene_meta.as_mut().unwrap()["v014"]["parameters"][0]["value"] = serde_json::json!(900.0);
        let dto = AppState::preview_project(preview_proj.clone());
        assert_eq!(dto.scene_meta.as_ref().unwrap()["v014"]["parameters"][0]["value"], 900.0);
        assert_eq!(serde_json::to_value(&app.project).unwrap(), before);
        assert!(app.undo_stack.is_empty());
        assert!(!dto.can_undo);

        app.load_project(preview_proj);
        assert_eq!(app.undo_stack.len(), 1);
        assert_eq!(app.project.scene_meta.as_ref().unwrap()["v014"]["parameters"][0]["value"], 900.0);
        app.undo().unwrap();
        assert_eq!(app.project.scene_meta.as_ref().unwrap()["v014"]["parameters"][0]["value"], 600.0);
        assert_eq!(slider_from_json(&app.project.scene_meta.as_ref().unwrap()["v014"]["parameters"][0]).step, Some(10.0));
    }

    #[test]
    fn write_slider_json_omits_unset_fields() {
        let mut p = serde_json::json!({ "name": "width", "expr": "600mm", "value": 600.0, "min": 1.0 });
        write_slider_json(&mut p, &ParamSlider { min: Some(300.0), max: None, step: Some(10.0) });
        assert_eq!(p["min"], 300.0);
        assert!(p.get("max").is_none());
        assert_eq!(p["step"], 10.0);
        write_slider_json(&mut p, &ParamSlider::default());
        assert!(p.get("min").is_none());
        assert!(p.get("step").is_none());
        assert_eq!(p["name"], "width");
    }
}
