//! The guest's constants of its program and state formats, made from `format.json`, which app/host/program.mjs
//! reads too, so the host writes what the guest reads from one source. Written to `$OUT_DIR/format.rs`, which
//! lib.rs includes as its module `format`: for each format (`program`, `state`) its magic, as bytes, and a module
//! for each of its lists.
//!   `words`: where each part of a table's entry is among its words (`usize`), and `WORDS`, how many it takes;
//!   `primitive`: which share of a primitive node's x each part is, and `PARTS`, how many shares it is cut into;
//!   `numbers`: each name's number, in the format's own unit (a program's word, a state's byte).
//! A name's constant is its name in upper case, a `.` as `_` (`Option.none` is `OPTION_NONE`). The output is a
//! function of `format.json` alone, written in its order, so the build stays reproducible (tools/guest.sh).
use serde_json::Value;
use std::fmt::Write as _;
use std::path::Path;

const SOURCE: &str = "format.json";
/// Each format, and the Rust type its numbers are written in: a program is words, a state is bytes.
const FORMATS: [(&str, &str); 2] = [("program", "u32"), ("state", "u8")];
/// The Rust type of a position among a table entry's words.
const POSITION: &str = "usize";

fn main() {
    println!("cargo:rerun-if-changed={SOURCE}");
    let text = std::fs::read_to_string(SOURCE).unwrap_or_else(|e| panic!("{SOURCE}: {e}"));
    let source: Value = serde_json::from_str(&text).unwrap_or_else(|e| panic!("{SOURCE}: {e}"));
    let mut out = format!("// Made by app/guest/build.rs from app/guest/{SOURCE}; edit that, not this.\n");
    for (name, number) in FORMATS {
        let format = &source[name];
        let magic = text_of(&format["magic"], "magic");
        assert!(magic.bytes().all(|b| b.is_ascii_alphanumeric()), "{SOURCE}: {name}'s magic is not ASCII letters and digits");
        writeln!(out, "pub mod {name} {{").unwrap();
        writeln!(out, "pub const MAGIC: [u8; {}] = *b\"{magic}\";", magic.len()).unwrap();
        for (table, parts) in entries(&format["words"]) {
            numbered(&mut out, table, &names(parts), POSITION, "WORDS");
        }
        if !format["primitive"].is_null() {
            numbered(&mut out, "primitive", &names(&format["primitive"]), number, "PARTS");
        }
        for (list, names_of) in entries(&format["numbers"]) {
            numbered(&mut out, list, &names(names_of), number, "COUNT");
        }
        writeln!(out, "}}").unwrap();
    }
    let path = Path::new(&std::env::var("OUT_DIR").expect("cargo sets OUT_DIR")).join("format.rs");
    std::fs::write(&path, out).unwrap_or_else(|e| panic!("{}: {e}", path.display()));
}

/// A module `module` of a constant for each of `names`, its position, of type `ty`, and `total`, how many there are.
fn numbered(out: &mut String, module: &str, names: &[&str], ty: &str, total: &str) {
    writeln!(out, "pub mod {module} {{").unwrap();
    for (i, name) in names.iter().enumerate() {
        writeln!(out, "pub const {}: {ty} = {i};", constant(name)).unwrap();
    }
    writeln!(out, "pub const {total}: {ty} = {};", names.len()).unwrap();
    writeln!(out, "}}").unwrap();
}

/// A name's constant: upper case, a `.` as `_`.
fn constant(name: &str) -> String {
    let constant = name.to_uppercase().replace('.', "_");
    assert!(constant.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_'), "{SOURCE}: {name} is not a Rust name");
    constant
}

/// The names of a list, or of a list of groups (`{ "group", "names" }`) one after another.
fn names(list: &Value) -> Vec<&str> {
    items(list).iter().flat_map(|item| match item {
        Value::Object(_) => items(&item["names"]).iter().map(|n| text_of(n, "names")).collect(),
        _ => vec![text_of(item, "a list")],
    }).collect()
}

fn entries(object: &Value) -> Vec<(&str, &Value)> {
    match object {
        Value::Object(map) => map.iter().map(|(k, v)| (k.as_str(), v)).collect(),
        Value::Null => Vec::new(),
        _ => panic!("{SOURCE}: expected an object"),
    }
}

fn items(list: &Value) -> &[Value] {
    list.as_array().unwrap_or_else(|| panic!("{SOURCE}: expected a list"))
}

fn text_of<'a>(value: &'a Value, what: &str) -> &'a str {
    value.as_str().unwrap_or_else(|| panic!("{SOURCE}: {what} is not a string"))
}
