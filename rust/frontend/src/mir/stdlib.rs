//! The std bodies' type matching: a parameter's type unified with a call
//! site's, and generic parameters substituted. Ported from UORust
//! `src/mir/stdlib.rs`, trimmed to what the link reads; std's table of
//! lifted bodies and their models are left out.

use std::collections::BTreeMap;

/// An instance of a std body: the item's key, its MIR text at the
/// call's types, and each generic parameter with the type it binds.
pub(crate) struct Instance {
    pub(crate) path: String,
    pub(crate) text: String,
    pub(crate) bound: Vec<(String, String)>,
}

const PRIMITIVES: &[&str] = &[
    "bool", "char", "str", "u8", "u16", "u32", "u64", "u128", "usize", "i8", "i16", "i32", "i64",
    "i128", "isize", "f32", "f64", "!",
];

/// A type's text without its lifetimes: `&'a T` is `&T`.
fn plain(text: &str) -> String {
    let mut out = String::new();
    let mut rest = text.trim();
    while let Some(at) = rest.find('\'') {
        out.push_str(&rest[..at]);
        let after = &rest[at + 1..];
        let end = after
            .find(|c: char| !(c.is_ascii_alphanumeric() || c == '_'))
            .unwrap_or(after.len());
        rest = after[end..].trim_start_matches([' ', ',']);
        if out.ends_with('<') && rest.starts_with('>') {
            out.pop();
            rest = &rest[1..];
        }
    }
    out.push_str(rest);
    out
}

/// Unify a std parameter's type text with a call site's: a bare name that
/// is no primitive is a generic parameter and binds the call site's text.
pub(crate) fn unify(
    pattern: &str,
    actual: &str,
    generics: &mut BTreeMap<String, String>,
) -> Option<()> {
    let (p, a) = (plain(pattern), plain(actual));
    let bare = !p.is_empty()
        && p.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
        && p.starts_with(|c: char| c.is_ascii_uppercase())
        && !PRIMITIVES.contains(&p.as_str());
    // A type printed with or without its path is one type: `Option<u16>`
    // is `option::Option<u16>`.
    let unpathed = |t: &str| -> String {
        let mut out = String::new();
        for (i, part) in t.split("::").enumerate() {
            if i > 0 {
                // The segment before `::` was a path's, not the type's.
                let keep = out
                    .rfind(|c: char| !(c.is_ascii_alphanumeric() || c == '_'))
                    .map_or(0, |at| at + 1);
                out.truncate(keep);
            }
            out.push_str(part);
        }
        out
    };
    // A projection `<X as Trait>::Assoc` names a type the link does not
    // normalize: it matches any type and binds none.
    if p.starts_with('<') && p.contains(" as ") {
        return Some(());
    }
    // An argument-position `impl Trait` is a parameter of its own, which no
    // name binds: it matches any type.
    if p.starts_with("impl ") {
        return Some(());
    }
    if bare {
        return match generics.get(&p) {
            Some(b) if unpathed(&plain(b)) != unpathed(&a) => None,
            Some(_) => Some(()),
            None => {
                generics.insert(p, a);
                Some(())
            }
        };
    }
    if let (Some(p), Some(a)) = (p.strip_prefix('&'), a.strip_prefix('&')) {
        // A shared and a mutable borrow are two types.
        let (pm, am) = (p.strip_prefix("mut "), a.strip_prefix("mut "));
        if pm.is_some() != am.is_some() {
            return None;
        }
        return unify(pm.unwrap_or(p), am.unwrap_or(a), generics);
    }
    // A raw pointer, a slice, an array or a tuple: its parts, in order.
    for k in ["*const ", "*mut "] {
        if let (Some(p), Some(a)) = (p.strip_prefix(k), a.strip_prefix(k)) {
            return unify(p, a, generics);
        }
    }
    for (open, close, sep) in [('[', ']', ';'), ('(', ')', ',')] {
        let inner = |t: &str| {
            t.strip_prefix(open)
                .and_then(|r| r.strip_suffix(close))
                .map(str::to_string)
        };
        if let (Some(p), Some(a)) = (inner(&p), inner(&a)) {
            let (ps, as_) = (
                super::parse::split_top(&p, sep),
                super::parse::split_top(&a, sep),
            );
            let ps: Vec<&str> = ps
                .iter()
                .map(|x| x.trim())
                .filter(|x| !x.is_empty())
                .collect();
            let as_: Vec<&str> = as_
                .iter()
                .map(|x| x.trim())
                .filter(|x| !x.is_empty())
                .collect();
            if ps.len() != as_.len() {
                return None;
            }
            for (x, y) in ps.iter().zip(&as_) {
                unify(x, y, generics)?;
            }
            return Some(());
        }
    }
    let split = |t: &str| -> (String, Vec<String>) {
        let segs = super::parse::split_path(t);
        let last = segs.last().copied().unwrap_or(t);
        match last.find('<') {
            Some(at) => (
                last[..at].trim_end_matches("::").to_string(),
                super::parse::split_top(last[at + 1..].strip_suffix('>').unwrap_or(""), ',')
                    .into_iter()
                    .map(str::to_string)
                    .collect(),
            ),
            None => (last.to_string(), Vec::new()),
        }
    };
    let ((pn, pa), (an, aa)) = (split(&p), split(&a));
    // MIR prints a type without the trailing arguments its defaults give
    // (`ControlFlow<B>` for `ControlFlow<B, ()>`): the arguments printed
    // are the first ones.
    if pn != an || pa.len() < aa.len() {
        return None;
    }
    for (x, y) in pa.iter().zip(&aa) {
        unify(x, y, generics)?;
    }
    Some(())
}

/// Replace each generic parameter, as a whole word that is not a path's
/// segment, by its binding.
pub(crate) fn substitute(line: &str, generics: &BTreeMap<String, String>) -> String {
    let mut out = String::new();
    let chars: Vec<char> = line.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        if c.is_ascii_alphabetic() || c == '_' {
            let start = i;
            while i < chars.len() && (chars[i].is_ascii_alphanumeric() || chars[i] == '_') {
                i += 1;
            }
            let word: String = chars[start..i].iter().collect();
            let after_path = start >= 2 && chars[start - 1] == ':' && chars[start - 2] == ':';
            let before_path = chars.get(i) == Some(&':') && chars.get(i + 1) == Some(&':');
            let local = start >= 1 && chars[start - 1] == '_';
            match generics.get(&word) {
                Some(b) if !after_path && !before_path && !local => out.push_str(b),
                _ => out.push_str(&word),
            }
        } else {
            out.push(c);
            i += 1;
        }
    }
    out
}
