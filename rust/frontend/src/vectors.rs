//! Argument vectors for the embedded bodies (uor-x's own; not from UORust).
//!
//! A body whose parameters are all integers, `bool`s or `char`s gets a
//! small set of argument tuples drawn from each parameter's boundary
//! values, as UORust's differential check draws its cases
//! (`Sample::cases` in `embed.rs`): the `i`th tuple takes each parameter
//! `j`'s `(i + j)`th value, cycling, for as many tuples as the parameter
//! with the most values has, so every value of every parameter is taken
//! once at least. An integer's widths are its type's, `usize`'s and
//! `isize`'s the target's pointer width (UORust's `int_ty`).
//!
//! The boundary values are 0, 1 and the maximum, and for a signed type
//! also the minimum and -1; a `bool`'s are `false` and `true`; a `char`'s
//! are U+0000, U+0001 and U+10FFFF. Each is written as a LexLean
//! `Mir::Value` term as the evaluator reads one: an integer is
//! `Value.int bits signed n`, `n` its two's complement bits, as UORust's
//! `Sampled::value` writes it.

use serde::{Serialize, Serializer};

use crate::embed::{int_ty, mir_ctor, Listed};

/// One boundary value: an integer (its width, signedness and two's
/// complement bits), a `bool` or a `char` (its scalar value).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Scalar {
    /// An integer of `bits`, signed or not, by its two's complement bits.
    Int { bits: u32, signed: bool, raw: u128 },
    /// A `bool`.
    Boolean(bool),
    /// A `char`, by its scalar value.
    Character(u32),
}

impl Scalar {
    /// The scalar as a term of the datatype `sort` (`Value` or `Const`),
    /// whose constructors for scalars are alike.
    fn term(self, sort: &str) -> String {
        match self {
            Scalar::Int { bits, signed, raw } => mir_ctor(
                &format!("{sort}.int"),
                &[bits.to_string(), signed.to_string(), raw.to_string()],
            ),
            Scalar::Boolean(b) => mir_ctor(&format!("{sort}.boolean"), &[b.to_string()]),
            Scalar::Character(c) => mir_ctor(&format!("{sort}.character"), &[c.to_string()]),
        }
    }

    /// The scalar as a `Mir::Value`, an argument.
    pub fn value(self) -> String {
        self.term("Value")
    }

    /// The scalar as a `Mir::Const`, an operand.
    pub fn constant(self) -> String {
        self.term("Const")
    }
}

/// A scalar is written as its `Value` term.
impl Serialize for Scalar {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        s.serialize_str(&self.value())
    }
}

/// The last scalar value, U+10FFFF.
const LAST_CHAR: u32 = char::MAX as u32;

/// A parameter type's boundary values.
fn values(printed: &str, width: u32) -> Option<Vec<Scalar>> {
    match printed {
        "bool" => return Some([false, true].into_iter().map(Scalar::Boolean).collect()),
        "char" => return Some([0, 1, LAST_CHAR].into_iter().map(Scalar::Character).collect()),
        _ => {}
    }
    let (bits, signed) = int_ty(printed, width)?;
    if bits > 128 {
        return None;
    }
    let all = if bits == 128 {
        u128::MAX
    } else {
        (1u128 << bits) - 1
    };
    let top = 1u128 << (bits - 1);
    let raw: Vec<u128> = if signed {
        // 0, 1, max, min, -1.
        vec![0, 1, top - 1, top, all]
    } else {
        vec![0, 1, all]
    };
    let mut seen = Vec::new();
    for x in raw {
        if !seen.contains(&x) {
            seen.push(x);
        }
    }
    Some(
        seen.into_iter()
            .map(|raw| Scalar::Int { bits, signed, raw })
            .collect(),
    )
}

/// One body's vectors.
#[derive(Clone, Debug, Serialize)]
pub struct Vectors {
    /// The body's path, as its dump prints it.
    pub path: String,
    /// Its LexLean declaration.
    pub name: String,
    /// Its module file.
    pub file: String,
    /// Its parameters' types, as the dump prints them.
    pub args: Vec<String>,
    /// Its result's type, as the dump prints it.
    pub result: String,
    /// The callees it leaves to a dictionary (unlinked): an evaluation
    /// that reaches one stops unless the dictionary is given.
    pub bound: Vec<String>,
    /// The argument tuples, each a `Mir::Value` term per parameter.
    pub vectors: Vec<Vec<Scalar>>,
}

/// A body given no vectors, and why.
#[derive(Clone, Debug, Serialize)]
pub struct Skipped {
    /// The body's path.
    pub path: String,
    /// Its LexLean declaration.
    pub name: String,
    /// Its parameters' types.
    pub args: Vec<String>,
    /// Why it has no vectors.
    pub reason: String,
}

/// The parameters a fixture's `Mir.Program` is built with, as its dumps
/// record them: nothing here is chosen by the embedding.
#[derive(Clone, Debug, Serialize)]
pub struct ProgramFacts {
    /// The target's pointer width, `usize`'s and `isize`'s.
    pub pointer_width: u32,
    /// Whether the target is big-endian (none: its data layout is unread).
    pub big_endian: Option<bool>,
    /// The statics the program holds as globals, by key: each one's place
    /// is its index here.
    pub globals: Vec<String>,
    /// The build's overflow checks (`-Coverflow-checks`).
    pub overflow_checks: bool,
    /// rustc's UB checks, on with debug assertions.
    pub ub_checks: bool,
    /// Contract checks, on with debug assertions.
    pub contract_checks: bool,
}

/// The vectors of a fixture.
#[derive(Clone, Debug, Serialize)]
pub struct File {
    /// The target's pointer width, `usize`'s and `isize`'s.
    pub pointer_width: u32,
    /// The program's parameters.
    pub program: Option<ProgramFacts>,
    /// How each tuple is drawn.
    pub scheme: String,
    /// The bodies with vectors.
    pub bodies: Vec<Vectors>,
    /// The bodies without.
    pub skipped: Vec<Skipped>,
}

/// The vectors of every listed body: tuples for those over integers,
/// `bool`s and `char`s, the others skipped with the reason.
pub fn vectors(bodies: &[Listed], width: u32) -> File {
    let mut with = Vec::new();
    let mut skipped = Vec::new();
    for b in bodies {
        let each: Vec<Result<Vec<Scalar>, &String>> = b
            .args
            .iter()
            .map(|t| values(t, width).ok_or(t))
            .collect();
        let others: Vec<&String> = each.iter().filter_map(|r| r.as_ref().err().copied()).collect();
        if !others.is_empty() {
            skipped.push(Skipped {
                path: b.path.clone(),
                name: b.name.clone(),
                args: b.args.clone(),
                reason: format!(
                    "a parameter is not an integer, bool or char: {}",
                    others
                        .iter()
                        .map(|t| format!("`{t}`"))
                        .collect::<Vec<_>>()
                        .join(", ")
                ),
            });
            continue;
        }
        let inputs: Vec<Vec<Scalar>> = each.into_iter().filter_map(Result::ok).collect();
        let n = inputs.iter().map(Vec::len).max().unwrap_or(0);
        let tuples: Vec<Vec<Scalar>> = if inputs.is_empty() {
            vec![Vec::new()]
        } else {
            (0..n)
                .map(|i| {
                    inputs
                        .iter()
                        .enumerate()
                        .map(|(j, v)| v[(i + j) % v.len()])
                        .collect()
                })
                .collect()
        };
        with.push(Vectors {
            path: b.path.clone(),
            name: b.name.clone(),
            file: b.file.clone(),
            args: b.args.clone(),
            result: b.result.clone(),
            bound: b.bound.clone(),
            vectors: tuples,
        });
    }
    File {
        pointer_width: width,
        program: None,
        scheme: "boundary values per parameter (integer: 0, 1, max, and for signed min and -1, \
                 as two's complement bits; bool: false, true; char: 0, 1, 0x10FFFF); tuple i \
                 takes parameter j's value (i + j) mod its count, for as many tuples as the \
                 parameter with the most values has"
            .into(),
        bodies: with,
        skipped,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_signed_byte_has_five_boundaries() {
        let v: Vec<String> = values("i8", 64).unwrap().into_iter().map(Scalar::value).collect();
        assert_eq!(
            v,
            [0, 1, 127, 128, 255]
                .iter()
                .map(|x| format!("(ctor Mir::Value.int 8 true {x})"))
                .collect::<Vec<_>>()
        );
        assert_eq!(values("usize", 32).unwrap().len(), 3);
        assert_eq!(
            values("u128", 64).unwrap()[2].constant(),
            format!("(ctor Mir::Const.int 128 false {})", u128::MAX)
        );
        assert_eq!(values("char", 64).unwrap()[2], Scalar::Character(0x10FFFF));
        assert!(values("&[u8]", 64).is_none());
    }

    #[test]
    fn tuples_cycle_each_parameters_values() {
        let b = Listed {
            path: "f".into(),
            kappa: "00".into(),
            name: "b0".into(),
            module: "crate".into(),
            args: vec!["bool".into(), "u8".into()],
            result: "u8".into(),
            file: "F.lex.tex".into(),
            blocked: vec![],
            bound: vec![],
        };
        let f = vectors(&[b], 64);
        assert_eq!(f.bodies[0].vectors.len(), 3);
        assert_eq!(f.bodies[0].vectors[0][0], Scalar::Boolean(false));
        assert!(f.bodies[0].vectors[0][1].value().ends_with(" 1)"));
    }
}
