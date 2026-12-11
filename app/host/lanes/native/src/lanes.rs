// Element types and the buffers that hold a strip (or a whole column) of elements.
//
// Every element type is stored in the smallest machine word that holds its bits (u8, u16, u32, u64), or, above the
// widest machine word, in a whole number of u64 limbs. Values are kept canonical: the type's bits, zero-extended,
// every higher bit zero. Signedness never changes the stored bits; it only changes how an op reads them.

use crate::nat::{LIMB_BITS, Nat};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Ty {
    Int { bits: u32, signed: bool },
    Float { exponent: u32, fraction: u32 },
    Boolean,
}

impl Ty {
    pub fn bits(&self) -> u32 {
        match *self {
            Ty::Int { bits, .. } => bits,
            Ty::Float { exponent, fraction } => 1 + exponent + fraction,
            Ty::Boolean => 1,
        }
    }
    pub fn storage(&self) -> Storage {
        Storage::for_bits(self.bits())
    }
    // Bytes per element in canonical content: the bits rounded up to whole bytes.
    pub fn canonical_bytes(&self) -> usize {
        self.bits().div_ceil(u8::BITS) as usize
    }
    // A boolean reads as an unsigned one-bit integer (Ops.lex.tex: intBinary on bitsOf boolean, unsigned).
    pub fn as_int(&self) -> Option<(u32, bool)> {
        match *self {
            Ty::Int { bits, signed } => Some((bits, signed)),
            Ty::Boolean => Some((1, false)),
            Ty::Float { .. } => None,
        }
    }
    pub fn key(&self) -> String {
        match *self {
            Ty::Int { bits, signed } => format!("{}{bits}", if signed { "i" } else { "u" }),
            Ty::Float { exponent, fraction } => format!("f{exponent}.{fraction}"),
            Ty::Boolean => "boolean".into(),
        }
    }
}

// Where an element type lives.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Storage {
    W8,
    W16,
    W32,
    W64,
    // This many u64 limbs per element.
    Wide(usize),
}

impl Storage {
    pub fn for_bits(bits: u32) -> Storage {
        if bits <= u8::BITS {
            Storage::W8
        } else if bits <= u16::BITS {
            Storage::W16
        } else if bits <= u32::BITS {
            Storage::W32
        } else if bits <= u64::BITS {
            Storage::W64
        } else {
            Storage::Wide(bits.div_ceil(LIMB_BITS) as usize)
        }
    }
    // Bytes one element takes in a register.
    pub fn bytes(&self) -> usize {
        match *self {
            Storage::W8 => size_of::<u8>(),
            Storage::W16 => size_of::<u16>(),
            Storage::W32 => size_of::<u32>(),
            Storage::W64 => size_of::<u64>(),
            Storage::Wide(limbs) => limbs * size_of::<u64>(),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Lanes {
    W8(Vec<u8>),
    W16(Vec<u16>),
    W32(Vec<u32>),
    W64(Vec<u64>),
    // Limbs per element, then the elements' limbs one after another.
    Wide(usize, Vec<u64>),
}

// Run `$body` with `$v` bound to the machine-word vector of `$lanes`, whichever word it is; `$wide` handles limbs.
#[macro_export]
macro_rules! each_word {
    ($lanes:expr, $v:ident => $body:expr, $limbs:ident, $w:ident => $wide:expr) => {
        match $lanes {
            $crate::lanes::Lanes::W8($v) => $body,
            $crate::lanes::Lanes::W16($v) => $body,
            $crate::lanes::Lanes::W32($v) => $body,
            $crate::lanes::Lanes::W64($v) => $body,
            $crate::lanes::Lanes::Wide($limbs, $w) => $wide,
        }
    };
}

// The same, rebuilding a Lanes of the same word from a vector the body gives.
#[macro_export]
macro_rules! map_word {
    ($lanes:expr, $v:ident => $body:expr, $limbs:ident, $w:ident => $wide:expr) => {
        match $lanes {
            $crate::lanes::Lanes::W8($v) => $crate::lanes::Lanes::W8($body),
            $crate::lanes::Lanes::W16($v) => $crate::lanes::Lanes::W16($body),
            $crate::lanes::Lanes::W32($v) => $crate::lanes::Lanes::W32($body),
            $crate::lanes::Lanes::W64($v) => $crate::lanes::Lanes::W64($body),
            $crate::lanes::Lanes::Wide($limbs, $w) => $crate::lanes::Lanes::Wide(*$limbs, $wide),
        }
    };
}

impl Lanes {
    pub fn empty(storage: Storage) -> Lanes {
        match storage {
            Storage::W8 => Lanes::W8(Vec::new()),
            Storage::W16 => Lanes::W16(Vec::new()),
            Storage::W32 => Lanes::W32(Vec::new()),
            Storage::W64 => Lanes::W64(Vec::new()),
            Storage::Wide(limbs) => Lanes::Wide(limbs, Vec::new()),
        }
    }
    pub fn storage(&self) -> Storage {
        match self {
            Lanes::W8(_) => Storage::W8,
            Lanes::W16(_) => Storage::W16,
            Lanes::W32(_) => Storage::W32,
            Lanes::W64(_) => Storage::W64,
            Lanes::Wide(limbs, _) => Storage::Wide(*limbs),
        }
    }
    pub fn len(&self) -> usize {
        each_word!(self, v => v.len(), limbs, w => w.len() / limbs)
    }
    // Element i as a natural number (its canonical bits).
    pub fn get(&self, i: usize) -> Nat {
        each_word!(self, v => Nat::from_u64(v[i].into()), limbs, w => Nat::from_limbs(w[i * limbs..(i + 1) * limbs].to_vec()))
    }
    // Build `count` elements from their bits, one at a time (the slow paths: wide integers, soft floats).
    pub fn from_fn(storage: Storage, count: usize, mut f: impl FnMut(usize) -> Nat) -> Lanes {
        match storage {
            Storage::W8 => Lanes::W8((0..count).map(|i| f(i).low_u64() as u8).collect()),
            Storage::W16 => Lanes::W16((0..count).map(|i| f(i).low_u64() as u16).collect()),
            Storage::W32 => Lanes::W32((0..count).map(|i| f(i).low_u64() as u32).collect()),
            Storage::W64 => Lanes::W64((0..count).map(|i| f(i).low_u64()).collect()),
            Storage::Wide(limbs) => Lanes::Wide(limbs, (0..count).flat_map(|i| f(i).to_limbs(limbs)).collect()),
        }
    }
    pub fn filled(storage: Storage, count: usize, value: &Nat) -> Lanes {
        match storage {
            Storage::W8 => Lanes::W8(vec![value.low_u64() as u8; count]),
            Storage::W16 => Lanes::W16(vec![value.low_u64() as u16; count]),
            Storage::W32 => Lanes::W32(vec![value.low_u64() as u32; count]),
            Storage::W64 => Lanes::W64(vec![value.low_u64(); count]),
            Storage::Wide(limbs) => Lanes::Wide(limbs, value.to_limbs(limbs).repeat(count)),
        }
    }
    pub fn slice(&self, from: usize, count: usize) -> Lanes {
        map_word!(self, v => v[from..from + count].to_vec(), limbs, w => w[from * limbs..(from + count) * *limbs].to_vec())
    }
    // The elements at `indices`, each below the length. Machine words go through the multiversioned gather loop
    // (AVX-512's vpgather where the CPU has it).
    pub fn gather(&self, indices: &[usize]) -> Lanes {
        map_word!(self, v => crate::machine::gather(v, indices), limbs, w => indices.iter().flat_map(|&i| w[i * *limbs..(i + 1) * *limbs].iter().copied()).collect())
    }
    pub fn append(&mut self, other: &Lanes) {
        match (self, other) {
            (Lanes::W8(a), Lanes::W8(b)) => a.extend_from_slice(b),
            (Lanes::W16(a), Lanes::W16(b)) => a.extend_from_slice(b),
            (Lanes::W32(a), Lanes::W32(b)) => a.extend_from_slice(b),
            (Lanes::W64(a), Lanes::W64(b)) => a.extend_from_slice(b),
            (Lanes::Wide(la, a), Lanes::Wide(lb, b)) if la == lb => a.extend_from_slice(b),
            _ => panic!("appending lanes of different storage"),
        }
    }
    // The same words in a storage at least as wide: a word has no type, so a narrower operand read as a wider type is
    // its bit pattern zero-extended.
    pub fn extend(&self, storage: Storage) -> Lanes {
        if self.storage() == storage {
            return self.clone();
        }
        Lanes::from_fn(storage, self.len(), |i| self.get(i))
    }

    // The even-indexed and the odd-indexed elements: one level of a pairwise reduction.
    pub fn deinterleave(&self) -> (Lanes, Lanes) {
        let n = self.len();
        let evens: Vec<usize> = (0..n).step_by(2).collect();
        let odds: Vec<usize> = (1..n).step_by(2).collect();
        (self.gather(&evens), self.gather(&odds))
    }

    // Canonical content: elements in index order, each in `ty.canonical_bytes()` little-endian bytes. Bits above the
    // type's are refused: content with them is not canonical.
    pub fn from_canonical(ty: Ty, bytes: &[u8]) -> Result<Lanes, String> {
        let size = ty.canonical_bytes();
        if !bytes.len().is_multiple_of(size) {
            return Err(format!("{} bytes are not whole {} elements", bytes.len(), ty.key()));
        }
        let count = bytes.len() / size;
        let bits = u64::from(ty.bits());
        let mut bad = None;
        let lanes = Lanes::from_fn(ty.storage(), count, |i| {
            let element = &bytes[i * size..(i + 1) * size];
            let limbs = element
                .chunks(size_of::<u64>())
                .map(|chunk| {
                    let mut word = [0u8; size_of::<u64>()];
                    word[..chunk.len()].copy_from_slice(chunk);
                    u64::from_le_bytes(word)
                })
                .collect();
            let value = Nat::from_limbs(limbs);
            if value.bit_length() > bits {
                bad.get_or_insert(i);
            }
            value
        });
        match bad {
            Some(i) => Err(format!("element {i} of a {} column has bits above the type's {bits}", ty.key())),
            None => Ok(lanes),
        }
    }
    pub fn to_canonical(&self, ty: Ty) -> Vec<u8> {
        let size = ty.canonical_bytes();
        let mut out = Vec::with_capacity(self.len() * size);
        each_word!(self,
            v => for x in v { out.extend_from_slice(&u64::from(*x).to_le_bytes()[..size]) },
            limbs, w => for element in w.chunks(*limbs) {
                let bytes: Vec<u8> = element.iter().flat_map(|l| l.to_le_bytes()).collect();
                out.extend_from_slice(&bytes[..size]);
            });
        out
    }
}
