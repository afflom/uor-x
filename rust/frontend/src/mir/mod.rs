//! The MIR path: rustc's MIR dumps, read and linked (ported from UORust
//! `src/mir/`).

pub(crate) mod core;
pub(crate) mod float;
pub(crate) mod ir;
pub(crate) mod layout;
pub(crate) mod link;
pub(crate) mod lower;
pub(crate) mod parse;
pub(crate) mod prelude_eval;
pub(crate) mod site;
// Generated: its layout is the generator's.
#[rustfmt::skip]
#[allow(dead_code)]
pub(crate) mod spec;
pub(crate) mod stdlib;
pub(crate) mod trips;

use std::path::Path;

/// `m::<impl at src/x.rs:3:1: 3:9>::f` with the impl named by the type it
/// implements, `m::X::f`; `None` for a closure, a promoted constant or an
/// impl whose source does not read.
pub(crate) fn resolve_impls(root: &Path, path: &str) -> Option<String> {
    if path.contains("{closure") || path.contains("promoted[") || path.contains("{constant") {
        return None;
    }
    let mut out = String::new();
    let mut rest = path;
    while let Some(at) = rest.find("<impl at ") {
        out.push_str(&rest[..at]);
        let after = &rest[at + "<impl at ".len()..];
        let end = after.find('>')?;
        out.push_str(&impl_type(root, &after[..end])?);
        rest = &after[end + 1..];
    }
    out.push_str(rest);
    Some(out)
}

/// The type an impl at `file:l1:c1: l2:c2` implements, read from its source.
pub(super) fn impl_type(root: &Path, span: &str) -> Option<String> {
    let src = impl_header(root, span)?;
    let head = src.trim().strip_prefix("impl")?;
    // `impl<'a, T: X>`: skip the impl's own generics.
    let head = if head.starts_with('<') {
        let mut depth = 0i64;
        let mut end = 0;
        for (i, c) in head.char_indices() {
            match c {
                '<' => depth += 1,
                '>' => {
                    depth -= 1;
                    if depth == 0 {
                        end = i + 1;
                        break;
                    }
                }
                _ => {}
            }
        }
        &head[end..]
    } else {
        head
    };
    let ty = head.rsplit(" for ").next()?.trim();
    let ty = ty.split(" where").next()?.trim();
    let ty = ty.split('<').next()?.trim();
    let last = ty.rsplit("::").next()?.trim();
    (!last.is_empty() && last.chars().all(|c| c.is_alphanumeric() || c == '_'))
        .then(|| last.to_string())
}

/// The text of the impl header at `file:l1:c1: l2:c2`, read from its
/// source.
pub(super) fn impl_header(root: &Path, span: &str) -> Option<String> {
    let (file, range) = span.split_once(':')?;
    let (from, to) = range.split_once(": ")?;
    let (l1, c1) = from.split_once(':')?;
    let (l2, c2) = to.split_once(':')?;
    let (l1, c1, l2, c2): (usize, usize, usize, usize) = (
        l1.parse().ok()?,
        c1.parse().ok()?,
        l2.parse().ok()?,
        c2.parse().ok()?,
    );
    let text = std::fs::read_to_string(root.join(file)).ok()?;
    let lines: Vec<&str> = text.lines().collect();
    let mut src = String::new();
    for l in l1..=l2 {
        let line = lines.get(l - 1)?;
        let chars: Vec<char> = line.chars().collect();
        let from = if l == l1 { c1 - 1 } else { 0 };
        let to = if l == l2 {
            (c2 - 1).min(chars.len())
        } else {
            chars.len()
        };
        src.extend(chars.get(from..to)?);
        src.push(' ');
    }
    Some(src)
}

