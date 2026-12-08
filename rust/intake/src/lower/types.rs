//! What the lowering reads off rustc's types and layouts: which values live in a register and as which element
//! type, field offsets, element strides, and IEEE 754 formats. Every size comes from the intake's layouts.

use crate::intake::{self as ix, Intake, TypeId};
use crate::rule::Ty;

/// IEEE 754-2019's binary interchange formats (§3.6, Table 3.5): a format's exponent field width and trailing
/// significand width, by its total width `k`. These are the standard's own parameters, not choices.
pub fn ieee_format(bits: u64) -> Option<Ty> {
    let (exponent, fraction) = match bits {
        16 => (5, 10),
        32 => (8, 23),
        64 => (11, 52),
        128 => (15, 112),
        _ => return None,
    };
    Some(Ty::Float { exponent, fraction })
}

/// Bits in a byte, as the lane model counts them (`Ops::byteBits`): the radix of a `Rule::Byte.plain`.
pub const BYTE_BITS: u64 = u8::BITS as u64;

/// Read-only views of an intake's types.
#[derive(Clone, Copy)]
pub struct Types<'a> {
    pub intake: &'a Intake,
}

impl<'a> Types<'a> {
    pub fn get(&self, t: TypeId) -> &'a ix::Type {
        &self.intake.types[t]
    }

    pub fn layout(&self, t: TypeId) -> &'a ix::Layout {
        self.intake.types[t].layout.as_ref().unwrap_or_else(|| panic!("no layout for {}", self.get(t).name))
    }

    pub fn size(&self, t: TypeId) -> u64 {
        self.layout(t).size
    }

    pub fn align(&self, t: TypeId) -> u64 {
        self.layout(t).align
    }

    /// The address type: a pointer of the target's size.
    pub fn address(&self) -> Ty {
        Ty::Address { bytes: self.intake.pointer_bytes }
    }

    /// `usize` as an element type.
    pub fn usize(&self) -> Ty {
        Ty::Integer { bits: self.intake.pointer_bytes * BYTE_BITS, signed: false }
    }

    /// `isize` as an element type.
    pub fn isize(&self) -> Ty {
        Ty::Integer { bits: self.intake.pointer_bytes * BYTE_BITS, signed: true }
    }

    /// The element type of a value that lives in a register: booleans, characters, integers, floats, thin
    /// pointers and function pointers. Every other type (ADTs, tuples, arrays, wide pointers, closures, unit)
    /// lives in memory, and a register holds its address.
    pub fn scalar(&self, t: TypeId) -> Option<Ty> {
        match &self.get(t).kind {
            ix::TypeKind::Bool => Some(Ty::Boolean),
            ix::TypeKind::Char => Some(Ty::Integer { bits: self.size(t) * BYTE_BITS, signed: false }),
            ix::TypeKind::Int { signed, bits } => Some(Ty::Integer { bits: *bits, signed: *signed }),
            ix::TypeKind::Float { bits } => ieee_format(*bits),
            ix::TypeKind::Pointer { .. } | ix::TypeKind::FnPtr => match self.layout(t).abi {
                ix::ValueAbi::Scalar(_) => Some(self.address()),
                _ => None,
            },
            _ => None,
        }
    }

    /// The element type of a scalar as rustc's layout gives it (`Primitive`).
    pub fn primitive(&self, p: ix::Primitive) -> Ty {
        match p {
            ix::Primitive::Int { bits, signed } => Ty::Integer { bits, signed },
            ix::Primitive::Float { bits } => ieee_format(bits).expect("an IEEE 754 binary format"),
            ix::Primitive::Pointer => self.address(),
        }
    }

    /// The element type a value of `t` has when its layout is one scalar (`ValueAbi::Scalar`): a newtype, a C-like
    /// enum, `Ordering`.
    pub fn abi_scalar(&self, t: TypeId) -> Option<Ty> {
        if let Some(s) = self.scalar(t) {
            return Some(s);
        }
        match &self.layout(t).abi {
            ix::ValueAbi::Scalar(s) => Some(self.primitive(s.primitive)),
            _ => None,
        }
    }

    /// A wide pointer's two parts (`ValueAbi::ScalarPair`): each part's offset and element type.
    pub fn pair(&self, t: TypeId) -> Option<[(u64, Ty); 2]> {
        let layout = self.layout(t);
        let ix::ValueAbi::ScalarPair(a, b) = &layout.abi else { return None };
        let offsets = match &layout.fields {
            ix::Fields::Arbitrary { offsets } if offsets.len() == 2 => [offsets[0], offsets[1]],
            // A pair's second part follows its first, aligned to its own size (rustc's `ScalarPair` layout).
            _ => {
                let first = self.primitive_size(a.primitive);
                let second = self.primitive_size(b.primitive);
                [0, first.div_ceil(second) * second]
            }
        };
        Some([(offsets[0], self.primitive(a.primitive)), (offsets[1], self.primitive(b.primitive))])
    }

    pub fn primitive_size(&self, p: ix::Primitive) -> u64 {
        match p {
            ix::Primitive::Int { bits, .. } | ix::Primitive::Float { bits } => bits.div_ceil(BYTE_BITS),
            ix::Primitive::Pointer => self.intake.pointer_bytes,
        }
    }

    /// The byte offset of field `index` of `t`, in `variant` when the place was downcast to one.
    pub fn field_offset(&self, t: TypeId, variant: Option<usize>, index: usize) -> u64 {
        let layout = self.layout(t);
        if let (Some(v), ix::Variants::Multiple { variants, .. }) = (variant, &layout.variants) {
            return variants[v][index];
        }
        match &layout.fields {
            ix::Fields::Arbitrary { offsets } => offsets[index],
            ix::Fields::Union(_) => 0,
            ix::Fields::Array { stride, .. } => stride * index as u64,
            ix::Fields::Primitive => 0,
        }
    }

    /// The type of field `index` of `t` (in `variant`).
    pub fn field_ty(&self, t: TypeId, variant: Option<usize>, index: usize) -> Option<TypeId> {
        match &self.get(t).kind {
            ix::TypeKind::Adt { variants, .. } => variants.get(variant.unwrap_or(0))?.fields.get(index).copied(),
            ix::TypeKind::Tuple(fields) | ix::TypeKind::Closure(fields) => fields.get(index).copied(),
            ix::TypeKind::Array { elem, .. } => Some(*elem),
            _ => None,
        }
    }

    /// An array's or slice's element type.
    pub fn elem(&self, t: TypeId) -> Option<TypeId> {
        match &self.get(t).kind {
            ix::TypeKind::Array { elem, .. } | ix::TypeKind::Slice { elem } => Some(*elem),
            _ => None,
        }
    }

    /// A pointer type's pointee.
    pub fn pointee(&self, t: TypeId) -> Option<TypeId> {
        match &self.get(t).kind {
            ix::TypeKind::Pointer { pointee } => Some(*pointee),
            _ => None,
        }
    }

    /// The size of the value a place of type `t` holds; `None` when unsized (its size is in its metadata).
    pub fn sized(&self, t: TypeId) -> bool {
        self.intake.types[t].layout.as_ref().is_some_and(|l| l.sized)
    }
}
