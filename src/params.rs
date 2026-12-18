use std::collections::HashMap;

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
