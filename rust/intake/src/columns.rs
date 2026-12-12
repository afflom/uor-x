//! The compiler's column layout (docs/completeness.md C11): each type's columns, derived from rustc's own layout of
//! it as the intake records it ([`crate::intake::Layout`]), with no size chosen and nothing read from text.
//!
//! An aggregate becomes columns (docs/plan.md, "aggregates become columns (array of structs to struct of arrays)"):
//! every scalar a value of the type holds is a column of its own, named by its field path, its element the scalar as
//! rustc lays it out.
//!
//! * A struct, a tuple or a closure is its fields' columns, each field's under its name (`at.x`, `0`); a scalar
//!   alone is the column `value`.
//! * An integer's element has the fewest bits that hold every value of rustc's valid range (a `bool` is 1 bit, a
//!   `char` 21); a signed one, or one whose range wraps, its full width. A float keeps its format's.
//! * A pointer is an element offset into an allocation (docs/plan.md, "pointers become element offsets"): two
//!   columns, `allocation` and `offset`, each of the pointer's width; a wide pointer's metadata is a third column
//!   (`metadata`, a length) or pair (`metadata.allocation`, `metadata.offset`, a vtable).
//! * An enum is partitioned as a coproduct: a `tag` column, the logical variant index, and the union of its
//!   variants' payload columns, each under the variant's name (`Some.0`). The plan keeps how rustc stores the tag:
//!   `direct`, the raw tag of each variant (its discriminant at the tag's width, so explicit discriminants decode),
//!   or `niche`. Every payload column holds an element for every value; a value of another variant leaves it zero,
//!   an inactive lane.
//! * An array `[T; N]` keeps N in its columns' element count.
//! * A slice or `str`, and a pointer to one (`&[T]`, `&str`, `Box<[T]>` through its pointer), is one variable-width
//!   column (B1's ends and data) of its elements: a slice's are values of its element type, laid out by that type's
//!   own plan, which the column names by type and never inlines (so a plan's size is its type's alone, however deep
//!   the sequences it reaches nest); `str`'s are its code units. A slice of an element of no bytes stays a pointer,
//!   its length the only data.
//!   An owning container whose length is a field beside a thin pointer (`Vec`, `String`) is the struct rustc lays
//!   out: its pointer's `allocation` and `offset`, its capacity and its length, the elements in the allocation the
//!   pointer names. Nothing in rustc's layout ties that length to that pointer, and no type is singled out by name.
//! * A pattern type (`NonNull`'s `(*const T) is !null`) is its base type, a lone scalar taking the pattern's own
//!   valid range.
//! * A union, whose fields overlap, stays one byte column of rustc's size, with each field's columns as a typed
//!   view. So does a type the intake gives no layout below (its bytes are opaque, not invented).
//!
//! Every number is rustc's: offsets, sizes, strides, counts, scalar widths, valid ranges, discriminants and tag
//! encodings come from the intake, a pointer's width from its target. The plan's JSON ([`Plans::json`]) gives each
//! column as `{type, count}`, the shape `app/host/blocks/channel.mjs` `layoutChannels` and
//! `app/host/blocks/content.mjs` `column` read (`type` is `{bits}` or `{variable: true}`), with `from`, where in
//! rustc's value it lies. [`Plans::check`] holds each plan to rustc's layout byte for byte.

use std::collections::{BTreeMap, BTreeSet};

use serde::Serialize;

use crate::intake::{self as ix, Intake, TypeId};
use crate::lower::types::BYTE_BITS;

/// The schema the plan's JSON names.
pub const SCHEMA: &str = "uor-x/columns/2";

/// The name of a scalar's column where it has no field path.
const VALUE: &str = "value";
/// The name of an enum's tag column.
const TAG: &str = "tag";
/// The name of a byte column (a union's, an opaque type's).
const BYTES: &str = "bytes";
/// The names of a pointer's two columns: the allocation it points into and its offset there.
const ALLOCATION: &str = "allocation";
const OFFSET: &str = "offset";
/// The name of a wide pointer's metadata.
const METADATA: &str = "metadata";

/// A number of up to 128 bits, written as its decimal digits: JSON's readers keep a number exact only to 2^53 (an
/// IEEE double's significand), and a valid range, a niche or a discriminant reaches 2^128.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Decimal(pub u128);

impl Serialize for Decimal {
    fn serialize<S: serde::Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        s.serialize_str(&self.0.to_string())
    }
}

/// A column's element type, as content.mjs reads it: `{bits}` for a fixed column, `{variable: true}` for a variable
/// one.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(untagged)]
pub enum ColumnType {
    Fixed { bits: u64 },
    Variable { variable: bool },
}

/// Which variant of an enum a column's values belong to: the enum's tag column and the variant's index.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize)]
pub struct When {
    pub tag: String,
    pub variant: usize,
}

/// How rustc stores an enum's variant in its tag (`TagEncoding`), as the plan writes it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum TagEncoding {
    /// The tag is the variant's discriminant: `values[v]` is variant `v`'s raw tag, its discriminant
    /// (`AdtDef::discriminant_for_variant`) at the tag's width.
    Direct { values: Vec<Decimal> },
    /// The variants `first..=last` are stored as `start + (v - first)`, wrapping at the tag's width; every other tag
    /// value is the `untagged` variant, whose payload holds the tag's bytes.
    Niche { untagged: usize, first: usize, last: usize, start: Decimal },
}

/// What a column holds of rustc's value.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Leaf {
    /// An integer of rustc's width, signed or not, valid in `start..=end` (wrapping past the width's last value
    /// where `start > end`).
    Int { signed: bool, start: Decimal, end: Decimal },
    /// A float.
    Float,
    /// One half of a pointer: `allocation` or `offset`.
    Pointer { part: String },
    /// An enum's tag: the logical variant index, decoded from rustc's tag of this signedness with this encoding.
    Tag { signed: bool, encoding: TagEncoding, variants: usize },
    /// Raw bytes, where fields overlap (a union) or are not known; a union's fields as views of them.
    Bytes {
        #[serde(skip_serializing_if = "BTreeMap::is_empty")]
        views: BTreeMap<String, View>,
    },
    /// The elements of a sequence.
    Sequence { element: Run },
}

/// What a sequence's elements are.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Run {
    /// Values of a type, each laid out by that type's plan (the plan of that name).
    Plan(String),
    /// `str`'s code units, unsigned integers of this many bytes.
    Units { bytes: u64 },
}

/// A field of a union seen through its bytes: its type, its offset in the union and its own columns.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct View {
    #[serde(rename = "type")]
    pub ty: String,
    pub offset: u64,
    pub columns: BTreeMap<String, Column>,
}

/// An array around a column's elements: each element `stride` bytes after the last, `count` of them.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub struct Repeat {
    pub stride: u64,
    pub count: u64,
}

/// Where a column's elements lie in rustc's value: the first one's offset, the bytes rustc gives each, the arrays
/// that repeat it (outermost first), what it is, and the variants that hold it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct From {
    pub offset: u64,
    pub bytes: u64,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub repeat: Vec<Repeat>,
    pub leaf: Leaf,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub when: Vec<When>,
}

/// One column: its element type and its elements per value (`count`), as layoutChannels reads them, and where they
/// come from.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Column {
    #[serde(rename = "type")]
    pub ty: ColumnType,
    pub count: u64,
    pub from: From,
}

/// A piece of rustc's value one or more columns are made from: a scalar, a pointer half, a tag, a sequence's holder
/// or opaque bytes. The check ([`Plans::check`]) covers the value's bytes with these.
#[derive(Clone, Debug, PartialEq, Eq)]
struct Piece {
    offset: u64,
    bytes: u64,
    repeat: Vec<Repeat>,
    when: Vec<When>,
    /// A niche tag's untagged variant: the tag's bytes are that variant's payload, so they are the tag's only under
    /// another variant.
    niche_of: Option<When>,
}

/// What a type is, for a reader of the plan.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Form {
    Scalar,
    Pointer,
    Record,
    Enum,
    Array,
    Sequence,
    Union,
    /// Bytes the intake gives no layout below.
    Opaque,
    /// No bytes: a zero-sized type.
    Empty,
    /// No values.
    Uninhabited,
    /// An unsized value whose layout only its metadata gives: the value behind a trait object, whose vtable knows it.
    Dynamic,
}

/// One type's plan: rustc's size and alignment, what it is, and its columns by name.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Plan {
    pub size: u64,
    pub align: u64,
    pub form: Form,
    pub columns: BTreeMap<String, Column>,
    #[serde(skip)]
    pieces: Vec<Piece>,
}

/// Why a value has no columns of its own: a type it holds has no layout, or its layout does not have the shape its
/// kind has, so the nearest type around it whose size rustc gives is its bytes instead.
#[derive(Debug)]
struct Unknown;

/// A place in a value being planned: its field path, its offset, the arrays around it and the variants that hold it.
#[derive(Clone, Default)]
struct Place {
    path: Vec<String>,
    offset: u64,
    repeat: Vec<Repeat>,
    when: Vec<When>,
}

impl Place {
    /// The column name of `part` at this place: the path and the part joined by `.`, or `value` for neither.
    fn name(&self, part: Option<&str>) -> String {
        let mut segments = self.path.clone();
        segments.extend(part.map(str::to_string));
        if segments.is_empty() { VALUE.to_string() } else { segments.join(".") }
    }

    /// The place of a field `name` at `offset` from this one.
    fn field(&self, name: &str, offset: u64) -> Place {
        let mut p = self.clone();
        p.path.push(name.to_string());
        p.offset += offset;
        p
    }

    /// The place `offset` bytes on, under the same name.
    fn shifted(&self, offset: u64) -> Place {
        let mut p = self.clone();
        p.offset += offset;
        p
    }

    /// The elements of a value at this place: the product of its arrays' counts.
    fn count(&self) -> u64 {
        self.repeat.iter().map(|a| a.count).product()
    }

    fn from(&self, bytes: u64, leaf: Leaf) -> From {
        From { offset: self.offset, bytes, repeat: self.repeat.clone(), leaf, when: self.when.clone() }
    }

    fn piece(&self, bytes: u64) -> Piece {
        Piece { offset: self.offset, bytes, repeat: self.repeat.clone(), when: self.when.clone(), niche_of: None }
    }
}

/// The fewest bits that hold `n`: 0 for 0.
fn bit_length(n: u128) -> u64 {
    u64::from(u128::BITS - n.leading_zeros())
}

/// The values of `bits` bits: all ones.
fn mask(bits: u64) -> u128 {
    let width = u64::from(u128::BITS);
    if bits == 0 { 0 } else { u128::MAX >> (width - bits.min(width)) }
}

/// What a type is, for planning: a pattern type's kind is its base's (its layout stays its own).
fn kind(intake: &Intake, t: TypeId) -> &ix::TypeKind {
    match &intake.types[t].kind {
        ix::TypeKind::Pattern { base } => kind(intake, *base),
        k => k,
    }
}

/// The bytes of a scalar of rustc's primitive, a pointer's from the target.
fn primitive_bytes(intake: &Intake, p: ix::Primitive) -> u64 {
    match p {
        ix::Primitive::Int { bits, .. } | ix::Primitive::Float { bits } => bits.div_ceil(BYTE_BITS),
        ix::Primitive::Pointer => intake.pointer_bytes,
    }
}

/// A field of a value: its name, type and offset.
type Field = (String, TypeId, u64);

/// A struct's, tuple's or variant's fields: each one's name, type and offset, where the layout gives as many offsets
/// as the type has fields.
fn fields(names: &[String], types: &[TypeId], offsets: &[u64]) -> Option<Vec<Field>> {
    (names.len() == types.len() && types.len() == offsets.len())
        .then(|| names.iter().zip(types).zip(offsets).map(|((n, t), o)| (n.clone(), *t, *o)).collect())
}

/// The positional names of `n` fields: `0`, `1`, ...
fn positions(n: usize) -> Vec<String> {
    (0..n).map(|i| i.to_string()).collect()
}

/// The fields of a value of `t` laid out as `l` with one list of fields (a struct, a tuple, a closure, the one
/// variant of a single-variant enum), and the variant name its fields are under, if any.
fn record_fields(intake: &Intake, t: TypeId, l: &ix::Layout) -> Option<(Option<String>, Vec<Field>)> {
    let ix::Fields::Arbitrary { offsets } = &l.fields else { return None };
    match kind(intake, t) {
        ix::TypeKind::Tuple(types) | ix::TypeKind::Closure(types) => {
            Some((None, fields(&positions(types.len()), types, offsets)?))
        }
        ix::TypeKind::Adt { kind: ix::AdtKind::Struct, variants, .. } => {
            let v = variants.first()?;
            Some((None, fields(&v.field_names, &v.fields, offsets)?))
        }
        ix::TypeKind::Adt { kind: ix::AdtKind::Enum, variants, .. } => {
            let ix::Variants::Single { index } = l.variants else { return None };
            let v = variants.get(index)?;
            Some((Some(v.name.clone()), fields(&v.field_names, &v.fields, offsets)?))
        }
        _ => None,
    }
}

/// The element of a sequence: a slice's element type, or `str`'s byte (its UTF-8 code units, as wide as its layout's
/// stride).
#[derive(Clone, Copy)]
enum Element {
    Type(TypeId),
    Byte { bytes: u64 },
}

/// The element of the sequence `t` is, if it is a slice or `str`.
fn element(intake: &Intake, t: TypeId) -> Option<Element> {
    match kind(intake, t) {
        ix::TypeKind::Slice { elem } => Some(Element::Type(*elem)),
        ix::TypeKind::Str => match intake.types[t].layout.as_ref()?.fields {
            ix::Fields::Array { stride, .. } => Some(Element::Byte { bytes: stride }),
            _ => None,
        },
        _ => None,
    }
}

/// A wide pointer's two scalars, each with its offset: rustc's `ScalarPair` at the layout's two offsets.
fn pair(l: &ix::Layout) -> Option<[(u64, ix::Scalar); 2]> {
    match (&l.abi, &l.fields) {
        (ix::ValueAbi::ScalarPair { first: a, second: b, .. }, ix::Fields::Arbitrary { offsets }) => match offsets.as_slice() {
            [first, second] => Some([(*first, *a), (*second, *b)]),
            _ => None,
        },
        _ => None,
    }
}

/// Builds one type's columns.
struct Planner<'a> {
    intake: &'a Intake,
    columns: Vec<(String, Column)>,
    pieces: Vec<Piece>,
}

impl<'a> Planner<'a> {
    fn new(intake: &'a Intake) -> Self {
        Planner { intake, columns: Vec::new(), pieces: Vec::new() }
    }

    fn push(&mut self, name: String, ty: ColumnType, count: u64, from: From) {
        self.columns.push((name, Column { ty, count, from }));
    }

    /// A scalar's columns at `at`: an integer's or a float's one, a pointer's two.
    fn scalar(&mut self, s: &ix::Scalar, at: &Place) {
        let bytes = primitive_bytes(self.intake, s.primitive);
        let count = at.count();
        // A scalar of a union has no valid range: every value of its width.
        let (start, end) = s.valid.unwrap_or((0, mask(bytes * BYTE_BITS)));
        match s.primitive {
            ix::Primitive::Int { signed, .. } => {
                let bits = if !signed && start <= end { bit_length(end) } else { bytes * BYTE_BITS };
                let leaf = Leaf::Int { signed, start: Decimal(start), end: Decimal(end) };
                self.push(at.name(None), ColumnType::Fixed { bits }, count, at.from(bytes, leaf));
            }
            ix::Primitive::Float { bits } => {
                self.push(at.name(None), ColumnType::Fixed { bits }, count, at.from(bytes, Leaf::Float));
            }
            ix::Primitive::Pointer => {
                for part in [ALLOCATION, OFFSET] {
                    let leaf = Leaf::Pointer { part: part.to_string() };
                    self.push(
                        at.name(Some(part)),
                        ColumnType::Fixed { bits: bytes * BYTE_BITS },
                        count,
                        at.from(bytes, leaf),
                    );
                }
            }
        }
        self.pieces.push(at.piece(bytes));
    }

    /// One byte column of `size` bytes at `at`, with `views`.
    fn bytes(&mut self, size: u64, at: &Place, views: BTreeMap<String, View>) {
        let count = at.count() * size;
        self.push(
            at.name(Some(BYTES)),
            ColumnType::Fixed { bits: BYTE_BITS },
            count,
            at.from(size, Leaf::Bytes { views }),
        );
        self.pieces.push(at.piece(size));
    }

    /// The columns of a value of type `t` at `at`, and what it is. Where a type it holds has no layout, or a layout
    /// not of its kind's shape, the value is its bytes.
    fn value(&mut self, t: TypeId, at: &Place) -> Result<Form, Unknown> {
        let l = self.intake.types[t].layout.as_ref().ok_or(Unknown)?;
        if matches!(l.variants, ix::Variants::Empty) {
            return Ok(Form::Uninhabited);
        }
        let (columns, pieces) = (self.columns.len(), self.pieces.len());
        match self.laid(t, l, at) {
            Ok(form) => Ok(form),
            Err(Unknown) => {
                self.columns.truncate(columns);
                self.pieces.truncate(pieces);
                if l.sized && l.size > 0 {
                    self.bytes(l.size, at, BTreeMap::new());
                    Ok(Form::Opaque)
                } else {
                    Err(Unknown)
                }
            }
        }
    }

    /// The columns of a value of `t`, laid out as `l`, at `at`.
    fn laid(&mut self, t: TypeId, l: &ix::Layout, at: &Place) -> Result<Form, Unknown> {
        let intake = self.intake;
        if let ix::TypeKind::Pattern { base } = &intake.types[t].kind {
            // A pattern type is its base, narrowed: one scalar takes the pattern's own valid range.
            return match (&l.abi, &l.fields) {
                (ix::ValueAbi::Scalar(s), _) => {
                    self.scalar(s, at);
                    Ok(scalar_form(s))
                }
                (_, ix::Fields::Arbitrary { offsets }) => match offsets.as_slice() {
                    [offset] => self.value(*base, &at.shifted(*offset)),
                    _ => Err(Unknown),
                },
                _ => Err(Unknown),
            };
        }
        if let Some(e) = element(intake, t) {
            // An unsized slice or `str` alone: the run of elements is the value, held in no bytes of its own.
            self.sequence(e, at, vec![at.piece(0)]);
            return Ok(Form::Sequence);
        }
        if l.sized && l.size == 0 {
            return Ok(Form::Empty);
        }
        match kind(intake, t) {
            ix::TypeKind::Bool
            | ix::TypeKind::Char
            | ix::TypeKind::Int { .. }
            | ix::TypeKind::Float { .. }
            | ix::TypeKind::FnPtr { .. } => {
                let ix::ValueAbi::Scalar(s) = &l.abi else { return Err(Unknown) };
                self.scalar(s, at);
                Ok(scalar_form(s))
            }
            ix::TypeKind::Pointer { pointee } => self.pointer(l, *pointee, at),
            ix::TypeKind::Array { elem, .. } => {
                let ix::Fields::Array { stride, count } = l.fields else { return Err(Unknown) };
                let mut inner = at.clone();
                inner.repeat.push(Repeat { stride, count });
                if count > 0 {
                    self.value(*elem, &inner)?;
                }
                Ok(Form::Array)
            }
            ix::TypeKind::Adt { kind: ix::AdtKind::Union, variants, .. } => {
                let v = variants.first().ok_or(Unknown)?;
                let views = self.views(&v.field_names, &v.fields)?;
                self.bytes(l.size, at, views);
                Ok(Form::Union)
            }
            ix::TypeKind::Adt { kind: ix::AdtKind::Enum, variants, .. } => match &l.variants {
                ix::Variants::Multiple { tag, encoding, tag_field, variants: offsets } => {
                    self.tagged(l, variants, (tag, encoding, *tag_field), offsets, at)?;
                    Ok(Form::Enum)
                }
                _ => {
                    self.record(t, l, at)?;
                    Ok(Form::Enum)
                }
            },
            // A record may be unsized: its last field a slice, `str` or trait object, laid out after the rest.
            ix::TypeKind::Adt { .. } | ix::TypeKind::Tuple(_) | ix::TypeKind::Closure(_) => {
                self.record(t, l, at)?;
                Ok(Form::Record)
            }
            ix::TypeKind::Dynamic if !l.sized => Ok(Form::Dynamic),
            _ => Err(Unknown),
        }
    }

    /// The columns of a value with one list of fields: each field's under its name (and its variant's, for a
    /// single-variant enum).
    fn record(&mut self, t: TypeId, l: &ix::Layout, at: &Place) -> Result<(), Unknown> {
        let (variant, fields) = record_fields(self.intake, t, l).ok_or(Unknown)?;
        let base = match &variant {
            Some(v) => at.field(v, 0),
            None => at.clone(),
        };
        for (name, ty, offset) in fields {
            self.value(ty, &base.field(&name, offset))?;
        }
        Ok(())
    }

    /// A pointer's columns: a sequence's variable columns for a pointer to a slice or `str`; otherwise its address
    /// as `allocation` and `offset`, and a wide pointer's metadata beside it.
    fn pointer(&mut self, l: &ix::Layout, pointee: TypeId, at: &Place) -> Result<Form, Unknown> {
        let held = match (&l.abi, pair(l)) {
            (ix::ValueAbi::Scalar(s), _) => vec![(0, *s)],
            (_, Some([a, b])) => vec![a, b],
            _ => return Err(Unknown),
        };
        let pieces: Vec<Piece> =
            held.iter().map(|(o, s)| at.shifted(*o).piece(primitive_bytes(self.intake, s.primitive))).collect();
        if let Some(e) = element(self.intake, pointee) {
            let columns = self.columns.len();
            self.sequence(e, at, pieces);
            if self.columns.len() > columns {
                return Ok(Form::Sequence);
            }
            // A sequence of nothing: the pointer it is.
        }
        let [(offset, data), metadata @ ..] = held.as_slice() else { return Err(Unknown) };
        self.scalar(data, &at.shifted(*offset));
        if let [(offset, m)] = metadata {
            self.scalar(m, &at.field(METADATA, *offset));
        }
        Ok(Form::Pointer)
    }

    /// A sequence's column at `at`: one variable column of its elements, and `holder` the pieces of the value that
    /// holds the run (a pointer's scalars). None where the elements have no bytes.
    fn sequence(&mut self, e: Element, at: &Place, holder: Vec<Piece>) {
        let element = match e {
            Element::Type(t) => match &self.intake.types[t].layout {
                Some(l) if l.sized && l.size == 0 => return,
                _ => Run::Plan(self.intake.types[t].name.clone()),
            },
            Element::Byte { bytes } => Run::Units { bytes },
        };
        let bytes = holder.iter().map(|p| p.bytes).sum();
        let leaf = Leaf::Sequence { element };
        self.push(at.name(None), ColumnType::Variable { variable: true }, at.count(), at.from(bytes, leaf));
        self.pieces.extend(holder);
    }

    /// A union's fields' views: each field's columns at offset 0, where rustc lays every field of a union.
    fn views(&mut self, names: &[String], types: &[TypeId]) -> Result<BTreeMap<String, View>, Unknown> {
        let mut views = BTreeMap::new();
        for (name, t) in names.iter().zip(types) {
            let mut inner = Planner::new(self.intake);
            inner.value(*t, &Place::default())?;
            let ty = self.intake.types[*t].name.clone();
            views.insert(name.clone(), View { ty, offset: 0, columns: inner.columns.into_iter().collect() });
        }
        Ok(views)
    }

    /// An enum laid out with a tag: its tag column, then each variant's fields under the variant's name, held under
    /// that variant.
    fn tagged(
        &mut self,
        l: &ix::Layout,
        variants: &[ix::Variant],
        (tag, encoding, tag_field): (&ix::Scalar, &ix::TagEncoding, usize),
        offsets: &[Vec<u64>],
        at: &Place,
    ) -> Result<(), Unknown> {
        let ix::Fields::Arbitrary { offsets: tag_offsets } = &l.fields else { return Err(Unknown) };
        let tag_offset = *tag_offsets.get(tag_field).ok_or(Unknown)?;
        if variants.len() != offsets.len() {
            return Err(Unknown);
        }
        // A niche may be a pointer's (`Option<&T>`'s null): an unsigned tag of the pointer's width.
        let signed = matches!(tag.primitive, ix::Primitive::Int { signed: true, .. });
        let bytes = primitive_bytes(self.intake, tag.primitive);
        let encoding = match *encoding {
            ix::TagEncoding::Direct => TagEncoding::Direct {
                values: variants.iter().map(|v| Decimal(v.discriminant & mask(bytes * BYTE_BITS))).collect(),
            },
            ix::TagEncoding::Niche { untagged_variant, niche_first, niche_last, niche_start } => TagEncoding::Niche {
                untagged: untagged_variant,
                first: niche_first,
                last: niche_last,
                start: Decimal(niche_start),
            },
        };
        let tag_name = at.name(Some(TAG));
        let niche_of = match encoding {
            TagEncoding::Niche { untagged, .. } => Some(When { tag: tag_name.clone(), variant: untagged }),
            TagEncoding::Direct { .. } => None,
        };
        let count = variants.len();
        let bits = bit_length(u128::try_from(count.saturating_sub(1)).map_err(|_| Unknown)?);
        let leaf = Leaf::Tag { signed, encoding, variants: count };
        let tag_at = at.shifted(tag_offset);
        self.push(tag_name.clone(), ColumnType::Fixed { bits }, at.count(), tag_at.from(bytes, leaf));
        self.pieces.push(Piece { niche_of, ..tag_at.piece(bytes) });
        for (v, (variant, offsets)) in variants.iter().zip(offsets).enumerate() {
            let fields = fields(&variant.field_names, &variant.fields, offsets).ok_or(Unknown)?;
            let mut held = at.field(&variant.name, 0);
            held.when.push(When { tag: tag_name.clone(), variant: v });
            for (name, ty, offset) in fields {
                self.value(ty, &held.field(&name, offset))?;
            }
        }
        Ok(())
    }
}

/// A lone scalar's form: a pointer's or a number's.
fn scalar_form(s: &ix::Scalar) -> Form {
    if s.primitive == ix::Primitive::Pointer { Form::Pointer } else { Form::Scalar }
}

/// Every type's plan, by the type's name.
pub struct Plans<'a> {
    intake: &'a Intake,
    /// Each planned type's id and plan, by its name.
    pub types: BTreeMap<String, (TypeId, Plan)>,
    /// Names given twice: a column name two columns of a plan share, a type name two types with different plans
    /// share.
    clashes: Vec<String>,
}

/// The plan's JSON document.
#[derive(Serialize)]
struct Document<'a> {
    schema: &'a str,
    krate: &'a str,
    target: &'a str,
    endian: &'a str,
    types: BTreeMap<&'a str, &'a Plan>,
}

impl<'a> Plans<'a> {
    /// The plan of every type the intake lays out.
    pub fn new(intake: &'a Intake) -> Plans<'a> {
        let mut types: BTreeMap<String, (TypeId, Plan)> = BTreeMap::new();
        let mut clashes = Vec::new();
        for (t, ty) in intake.types.iter().enumerate() {
            let Some(l) = &ty.layout else { continue };
            let mut p = Planner::new(intake);
            // A type whose layout rustc gives but whose kind the plan does not know is its bytes; an unsized one of
            // no known shape has none, its layout in its metadata.
            let form = p.value(t, &Place::default()).unwrap_or(Form::Dynamic);
            let planned = p.columns.len();
            let columns: BTreeMap<String, Column> = p.columns.into_iter().collect();
            if columns.len() != planned {
                clashes.push(format!("{}: two columns share a name", ty.name));
            }
            let plan = Plan { size: l.size, align: l.align, form, columns, pieces: p.pieces };
            match types.get(&ty.name) {
                Some((_, kept)) if *kept != plan => {
                    clashes.push(format!("{}: two types of this name plan differently", ty.name))
                }
                Some(_) => {}
                None => {
                    types.insert(ty.name.clone(), (t, plan));
                }
            }
        }
        Plans { intake, types, clashes }
    }

    /// The plan's JSON: `{schema, krate, target, endian, types: {type: {size, align, form, columns: {name: {type,
    /// count, from}}}}}`.
    pub fn json(&self) -> String {
        let doc = Document {
            schema: SCHEMA,
            krate: &self.intake.krate,
            target: &self.intake.target,
            endian: if self.intake.little_endian { "little" } else { "big" },
            types: self.types.iter().map(|(name, (_, plan))| (name.as_str(), plan)).collect(),
        };
        serde_json::to_string_pretty(&doc).expect("a plan serialises")
    }

    /// The plan's κ: `blake3:` and the BLAKE3 digest, in hex, of its canonical JSON (keys sorted, no whitespace, as
    /// app/host's `canonicalJson` writes a value of strings, integers, booleans, arrays and objects), the label the
    /// κ store would give it. A test compares a plan by its κ rather than by its text.
    pub fn kappa(&self) -> String {
        let doc: serde_json::Value = serde_json::from_str(&self.json()).expect("a plan's own JSON parses");
        let canonical = serde_json::to_string(&doc).expect("a plan serialises");
        format!("{KAPPA_HASH}:{}", blake3::hash(canonical.as_bytes()).to_hex())
    }
}

/// The hash a κ names, and its prefix in the label.
const KAPPA_HASH: &str = "blake3";

/// What a check of the plans found.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct Tally {
    /// Types checked.
    pub types: usize,
    /// Of them, byte columns: unions, and types whose fields are not known.
    pub unions: usize,
    pub opaque: usize,
    /// Variant selections checked (an enum's every variant; a type of no enum is one).
    pub selections: usize,
    /// Columns planned.
    pub columns: usize,
}

impl std::ops::AddAssign for Tally {
    fn add_assign(&mut self, o: Tally) {
        self.types += o.types;
        self.unions += o.unions;
        self.opaque += o.opaque;
        self.selections += o.selections;
        self.columns += o.columns;
    }
}

impl std::fmt::Display for Tally {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(
            f,
            "{} types checked ({} unions, {} opaque), {} variant selections, {} columns",
            self.types, self.unions, self.opaque, self.selections, self.columns
        )
    }
}

/// A choice of variant for each enum tag of a value that is active.
type Selection = BTreeMap<String, usize>;

/// Whether a piece or column held under `when` is present under `s`.
fn holds(when: &[When], s: &Selection) -> bool {
    when.iter().all(|w| s.get(&w.tag) == Some(&w.variant))
}

/// The byte offsets of a piece's elements: its offset, repeated by its arrays.
fn element_offsets(offset: u64, repeat: &[Repeat]) -> Vec<u64> {
    let mut at = vec![offset];
    for a in repeat {
        at = at.iter().flat_map(|o| (0..a.count).map(move |i| o + i * a.stride)).collect();
    }
    at
}

/// The variant selections a plan is checked under: every variant of every tag, each with the enclosing tags' variants
/// that make it active and every other active tag at its first variant, and the selection of every tag's first.
///
/// Not every combination: a value's enums that do not enclose one another hold their data in disjoint bytes (each
/// in its own field), so the bytes a selection's pieces cover are the union of what each tag's own choice covers, and
/// a tag's variants are checked whatever the others hold. Every combination grows as the product of the tags'
/// variant counts (a record of twenty `Option`s has a million), which a registry crate's types reach.
fn selections(plan: &Plan) -> Vec<Selection> {
    let mut tags: Vec<(&String, &Column)> =
        plan.columns.iter().filter(|(_, c)| matches!(c.from.leaf, Leaf::Tag { .. })).collect();
    tags.sort_by_key(|(_, c)| c.from.when.len());
    // A partial selection completed: each tag it makes active and leaves open at its first variant, outermost first.
    let complete = |mut s: Selection| {
        for (name, c) in &tags {
            if !s.contains_key(*name) && holds(&c.from.when, &s) {
                s.insert((*name).clone(), 0);
            }
        }
        s
    };
    let mut out = BTreeSet::from([complete(Selection::new())]);
    for (name, c) in &tags {
        let Leaf::Tag { variants, .. } = c.from.leaf else { continue };
        for v in 0..variants {
            let mut s: Selection = c.from.when.iter().map(|w| (w.tag.clone(), w.variant)).collect();
            s.insert((*name).clone(), v);
            out.insert(complete(s));
        }
    }
    out.into_iter().collect()
}

impl Plans<'_> {
    /// The bytes of a value of `t` at `base` that hold data under `s`, found from rustc's layouts alone: a scalar's
    /// or a wide pointer's scalars' bytes, a record's fields', an array's elements', an enum's tag (unless it is the
    /// niche of the selected variant) and the selected variant's fields'; a union, or a value a type it holds has no
    /// layout of, all its bytes. `None` where the value has no layout.
    fn data_bytes(&self, t: TypeId, base: u64, path: &[String], s: &Selection, out: &mut BTreeSet<u64>) -> Option<()> {
        let intake = self.intake;
        let l = intake.types[t].layout.as_ref()?;
        if matches!(l.variants, ix::Variants::Empty) || (l.sized && l.size == 0) {
            return Some(());
        }
        let scalar = |o: u64, sc: &ix::Scalar, mine: &mut BTreeSet<u64>| {
            mine.extend(base + o..base + o + primitive_bytes(intake, sc.primitive));
        };
        let at = |more: &[&str]| -> Vec<String> {
            let mut p = path.to_vec();
            p.extend(more.iter().map(|m| m.to_string()));
            p
        };
        let mut mine = BTreeSet::new();
        let laid = (|| -> Option<()> {
            match (&intake.types[t].kind, &l.abi) {
                (ix::TypeKind::Pattern { .. }, ix::ValueAbi::Scalar(sc)) => {
                    scalar(0, sc, &mut mine);
                    return Some(());
                }
                (ix::TypeKind::Pattern { base: inner }, _) => {
                    let ix::Fields::Arbitrary { offsets } = &l.fields else { return None };
                    let [o] = offsets.as_slice() else { return None };
                    return self.data_bytes(*inner, base + o, path, s, &mut mine);
                }
                _ => {}
            }
            match kind(intake, t) {
                ix::TypeKind::Bool
                | ix::TypeKind::Char
                | ix::TypeKind::Int { .. }
                | ix::TypeKind::Float { .. }
                | ix::TypeKind::FnPtr { .. }
                | ix::TypeKind::Pointer { .. } => match (&l.abi, pair(l)) {
                    (ix::ValueAbi::Scalar(sc), _) => scalar(0, sc, &mut mine),
                    (_, Some([(o1, a), (o2, b)])) => {
                        scalar(o1, &a, &mut mine);
                        scalar(o2, &b, &mut mine);
                    }
                    _ => return None,
                },
                // An unsized run's bytes are its holder's (a wide pointer's), not its own.
                ix::TypeKind::Slice { .. } | ix::TypeKind::Str | ix::TypeKind::Dynamic if !l.sized => {}
                ix::TypeKind::Array { elem, .. } => {
                    let ix::Fields::Array { stride, count } = l.fields else { return None };
                    for i in 0..count {
                        self.data_bytes(*elem, base + i * stride, path, s, &mut mine)?;
                    }
                }
                ix::TypeKind::Adt { kind: ix::AdtKind::Union, .. } => mine.extend(base..base + l.size),
                ix::TypeKind::Adt { kind: ix::AdtKind::Enum, variants, .. }
                    if matches!(l.variants, ix::Variants::Multiple { .. }) =>
                {
                    let ix::Variants::Multiple { tag, encoding, tag_field, variants: offsets } = &l.variants else {
                        return None;
                    };
                    let tag_name = Place { path: path.to_vec(), ..Place::default() }.name(Some(TAG));
                    let chosen = *s.get(&tag_name)?;
                    let niche_here = matches!(encoding, ix::TagEncoding::Niche { untagged_variant, .. } if *untagged_variant == chosen);
                    if !niche_here {
                        let ix::Fields::Arbitrary { offsets: tag_offsets } = &l.fields else { return None };
                        scalar(*tag_offsets.get(*tag_field)?, tag, &mut mine);
                    }
                    let v = variants.get(chosen)?;
                    for (f, ty, o) in fields(&v.field_names, &v.fields, offsets.get(chosen)?)? {
                        self.data_bytes(ty, base + o, &at(&[&v.name, &f]), s, &mut mine)?;
                    }
                }
                ix::TypeKind::Adt { .. } | ix::TypeKind::Tuple(_) | ix::TypeKind::Closure(_) => {
                    let (variant, fs) = record_fields(intake, t, l)?;
                    let prefix: Vec<&str> = variant.as_deref().into_iter().collect();
                    for (f, ty, o) in fs {
                        let mut p = at(&prefix);
                        p.push(f);
                        self.data_bytes(ty, base + o, &p, s, &mut mine)?;
                    }
                }
                _ => return None,
            }
            Some(())
        })();
        match laid {
            Some(()) => out.extend(mine),
            None => out.extend(base..base + l.size),
        }
        Some(())
    }

    /// Check every plan against rustc's layout of its type: under every variant selection, the pieces the columns
    /// are made of lie within rustc's size, cover each byte that holds data exactly once (their widths sum to the
    /// count of those bytes) and no other; every column comes from a piece; a sequence's elements have a plan; a
    /// column's count is its arrays' product
    /// (a byte column's, times its bytes); no name is two columns. The errors, where any fails.
    pub fn check(&self) -> Result<Tally, Vec<String>> {
        let mut tally = Tally::default();
        let mut errors = self.clashes.clone();
        for (ty, (t, plan)) in &self.types {
            tally.types += 1;
            tally.columns += plan.columns.len();
            match plan.form {
                Form::Union => tally.unions += 1,
                Form::Opaque => tally.opaque += 1,
                _ => {}
            }
            for (name, c) in &plan.columns {
                let found = plan.pieces.iter().any(|p| {
                    (p.offset, &p.repeat, &p.when) == (c.from.offset, &c.from.repeat, &c.from.when)
                        && (p.bytes == c.from.bytes || matches!(c.from.leaf, Leaf::Sequence { .. }))
                });
                if !found {
                    errors.push(format!("{ty}: column {name} comes from no piece"));
                }
                if let Leaf::Sequence { element: Run::Plan(element) } = &c.from.leaf {
                    if !self.types.contains_key(element) {
                        errors.push(format!("{ty}: column {name} is a sequence of {element}, which has no plan"));
                    }
                }
                let elements: u64 = c.from.repeat.iter().map(|a| a.count).product();
                let per = if matches!(c.from.leaf, Leaf::Bytes { .. }) { c.from.bytes } else { 1 };
                if c.count != elements * per {
                    errors.push(format!("{ty}: column {name} counts {} elements, not {}", c.count, elements * per));
                }
            }
            for s in selections(plan) {
                tally.selections += 1;
                let mut expected = BTreeSet::new();
                if self.data_bytes(*t, 0, &[], &s, &mut expected).is_none() {
                    errors.push(format!("{ty}: no layout"));
                    continue;
                }
                let mut covered = BTreeSet::new();
                let mut width = 0u64;
                for p in &plan.pieces {
                    let niche = p.niche_of.as_ref().is_some_and(|n| s.get(&n.tag) == Some(&n.variant));
                    if !holds(&p.when, &s) || niche {
                        continue;
                    }
                    for o in element_offsets(p.offset, &p.repeat) {
                        width += p.bytes;
                        covered.extend(o..o + p.bytes);
                    }
                }
                if covered.iter().any(|b| *b >= plan.size) {
                    errors.push(format!("{ty} {s:?}: a piece lies past rustc's size {}", plan.size));
                }
                if width != covered.len() as u64 {
                    errors.push(format!("{ty} {s:?}: pieces overlap ({width} bytes over {} covered)", covered.len()));
                }
                if covered != expected {
                    errors.push(format!("{ty} {s:?}: pieces cover {covered:?}, rustc's data bytes are {expected:?}"));
                }
            }
        }
        if errors.is_empty() { Ok(tally) } else { Err(errors) }
    }
}
