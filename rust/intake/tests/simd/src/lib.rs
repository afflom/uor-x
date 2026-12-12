//! SIMD vectors for the lowering's width-1 check (rust/intake/tests/packages.rs). Every test checks its result with
//! [`check`], which divides by zero on a wrong answer, so a test passes, or panics, through MIR alone.
#![cfg_attr(not(test), no_std)]
#![cfg_attr(test, feature(portable_simd, core_intrinsics, repr_simd))]
#![cfg_attr(test, allow(internal_features))]

/// Panics (an `Assert` on division by zero) unless `ok`.
pub fn check(ok: bool) {
    if !ok {
        fail(0);
    }
}

fn fail(zero: u32) -> u32 {
    1 / zero
}

#[cfg(test)]
mod portable {
    use super::*;
    use core::hint::black_box;
    use core::simd::prelude::*;
    use core::simd::simd_swizzle;
    use std::simd::StdFloat;

    #[test]
    fn arithmetic() {
        let a = black_box(i32x4::from_array([1, -2, 3, i32::MAX]));
        let b = black_box(i32x4::splat(2));
        check((a + b).to_array() == [3, 0, 5, i32::MIN + 1]);
        check((a - b).to_array() == [-1, -4, 1, i32::MAX - 2]);
        check((a * b).to_array() == [2, -4, 6, -2]);
        check((a / b).to_array() == [0, -1, 1, i32::MAX / 2]);
        check((a % b).to_array() == [1, 0, 1, 1]);
        check((a << b).to_array() == [4, -8, 12, -4]);
        check((a >> b).to_array() == [0, -1, 0, i32::MAX >> 2]);
        check((a & b).to_array() == [0, 2, 2, 2] && (a | b).to_array() == [3, -2, 3, i32::MAX]);
        check((a ^ b).to_array() == [3, -4, 1, i32::MAX - 2]);
        check((-a).to_array() == [-1, 2, -3, -i32::MAX]);
        check(a.saturating_add(b).to_array() == [3, 0, 5, i32::MAX]);
        check(a.saturating_sub(b).to_array() == [-1, -4, 1, i32::MAX - 2]);
        let u = black_box(u8x8::from_array([0, 1, 2, 3, 250, 251, 254, 255]));
        check(u.saturating_add(u8x8::splat(3)).to_array() == [3, 4, 5, 6, 253, 254, 255, 255]);
        check(u.saturating_sub(u8x8::splat(3)).to_array() == [0, 0, 0, 0, 247, 248, 251, 252]);
    }

    #[test]
    fn floats() {
        let x = black_box(f32x4::from_array([1.5, -2.5, 0.25, 9.0]));
        check((x * f32x4::splat(2.0)).to_array() == [3.0, -5.0, 0.5, 18.0]);
        check(x.abs().to_array() == [1.5, 2.5, 0.25, 9.0]);
        check(x.floor().to_array() == [1.0, -3.0, 0.0, 9.0] && x.ceil().to_array() == [2.0, -2.0, 1.0, 9.0]);
        check(x.trunc().to_array() == [1.0, -2.0, 0.0, 9.0] && x.round().to_array() == [2.0, -3.0, 0.0, 9.0]);
        check(x.sqrt().to_array()[3] == 3.0);
        check(x.mul_add(f32x4::splat(2.0), f32x4::splat(1.0)).to_array() == [4.0, -4.0, 1.5, 19.0]);
        let nan = f32x4::from_array([f32::NAN, 1.0, f32::NAN, -0.0]);
        check(x.simd_min(nan).to_array()[..2] == [1.5, -2.5] && x.simd_max(nan).to_array()[1] == 1.0);
        check(x.reduce_sum() == 8.25 && x.reduce_product() == -8.4375);
        check(x.reduce_max() == 9.0 && x.reduce_min() == -2.5);
        let d = black_box(f64x2::from_array([2.5, -0.5]));
        check(d.round().to_array() == [3.0, -1.0] && d.signum().to_array() == [1.0, -1.0]);
    }

    #[test]
    fn masks() {
        let a = black_box(u16x8::from_array([1, 5, 3, 7, 2, 8, 4, 6]));
        let b = u16x8::splat(4);
        let lt = a.simd_lt(b);
        check(lt.to_array() == [true, false, true, false, true, false, false, false]);
        check(a.simd_le(b).to_bitmask() == 0b0101_0101);
        check(a.simd_eq(b).to_bitmask() == 0b0100_0000 && a.simd_ne(b).to_bitmask() == 0b1011_1111);
        check(a.simd_gt(b).to_bitmask() == 0b1010_1010 && a.simd_ge(b).to_bitmask() == 0b1110_1010);
        check(lt.any() && !lt.all() && (lt | !lt).all());
        check(lt.select(a, b).to_array() == [1, 4, 3, 4, 2, 4, 4, 4]);
        let from_bits = mask16x8::from_bitmask(0b1000_0001);
        check(from_bits.select(a, b).to_array() == [1, 4, 4, 4, 4, 4, 4, 6]);
        check(a.reduce_max() == 8 && a.reduce_min() == 1 && a.reduce_sum() == 36);
        check(a.reduce_and() == 0 && a.reduce_or() == 15 && a.reduce_xor() == 8);
    }

    #[test]
    fn shuffles_and_casts() {
        let a = black_box(u32x4::from_array([10, 11, 12, 13]));
        let b = u32x4::from_array([20, 21, 22, 23]);
        check(simd_swizzle!(a, [3, 0, 0, 2]).to_array() == [13, 10, 10, 12]);
        check(simd_swizzle!(a, b, [0, 4, 7, 3]).to_array() == [10, 20, 23, 13]);
        check(a.reverse().to_array() == [13, 12, 11, 10]);
        check(a.rotate_elements_left::<1>().to_array() == [11, 12, 13, 10]);
        let (lo, hi) = a.interleave(b);
        check(lo.to_array() == [10, 20, 11, 21] && hi.to_array() == [12, 22, 13, 23]);
        let f: f32x4 = a.cast();
        check(f.to_array() == [10.0, 11.0, 12.0, 13.0]);
        let back: i8x4 = (f * f32x4::splat(20.0)).cast();
        check(back.to_array() == [127, 127, 127, 127]);
        let wide: u64x4 = a.cast();
        check(wide.reduce_sum() == 46);
        check(a.swap_bytes().to_array()[0] == 10 << 24 && a.reverse_bits().to_array()[0] == 0x5000_0000);
        check(a.count_ones().to_array() == [2, 3, 2, 3] && a.leading_zeros().to_array()[0] == 28);
        check(a.trailing_zeros().to_array() == [1, 0, 2, 0]);
    }

    #[test]
    fn memory() {
        let data = black_box([5u32, 6, 7, 8, 9]);
        let idx = usizex4::from_array([4, 0, 9, 2]);
        let got = u32x4::gather_or(&data, idx, u32x4::splat(99));
        check(got.to_array() == [9, 5, 99, 7]);
        let mut out = [0u32; 5];
        u32x4::from_array([1, 2, 3, 4]).scatter(&mut out, idx);
        check(out == [2, 0, 4, 0, 1]);
        let partial = u32x4::load_or_default(&data[3..]);
        check(partial.to_array() == [8, 9, 0, 0]);
        let mut dst = [0u32; 2];
        u32x4::from_array([1, 2, 3, 4]).store_select(&mut dst, mask32x4::splat(true));
        check(dst == [1, 2]);
        let ptrs = Simd::<*const u32, 2>::from_array([data.as_ptr(), data.as_ptr()]);
        let moved = ptrs.wrapping_add(usizex2::from_array([1, 3]));
        check(unsafe { *moved.to_array()[0] == 6 && *moved.to_array()[1] == 8 });
        let addrs = moved.expose_provenance();
        check(addrs[1] - addrs[0] == 8);
    }
}

#[cfg(test)]
mod direct {
    use super::*;
    use core::hint::black_box;
    use core::intrinsics::simd as s;

    /// A vector of its own, `#[repr(simd)]`, for the intrinsics core::simd does not wrap. MIR may not project into
    /// a SIMD type (MCP#838), so its elements are reached by transmuting from and to an array.
    #[repr(simd)]
    #[derive(Clone, Copy)]
    struct U8x4([u8; 4]);

    fn v(a: [u8; 4]) -> U8x4 {
        unsafe { core::mem::transmute(a) }
    }

    fn a(v: U8x4) -> [u8; 4] {
        unsafe { core::mem::transmute(v) }
    }

    #[test]
    fn element_access() {
        let v = black_box(v([1, 2, 3, 4]));
        unsafe {
            check(s::simd_extract::<_, u8>(v, 2) == 3);
            let w: U8x4 = s::simd_insert(v, 1, 9u8);
            check(a(w) == [1, 9, 3, 4]);
            check(s::simd_extract_dyn::<_, u8>(w, black_box(3)) == 4);
            let x: U8x4 = s::simd_insert_dyn(w, black_box(0), 7u8);
            check(a(x) == [7, 9, 3, 4]);
            let y: U8x4 = s::simd_splat(5u8);
            check(a(y) == [5; 4]);
        }
    }

    #[test]
    fn funnel_and_carryless() {
        let x = black_box(v([0x12, 0xff, 0x80, 0x01]));
        let y = v([0x34, 0x00, 0x01, 0x80]);
        let by = v([4, 3, 1, 0]);
        unsafe {
            let l: U8x4 = s::simd_funnel_shl(x, y, by);
            check(a(l) == [0x23, 0xf8, 0x00, 0x01]);
            let r: U8x4 = s::simd_funnel_shr(x, y, by);
            check(a(r) == [0x23, 0xe0, 0x00, 0x80]);
            // On a whole 128-bit vector: LLVM's wasm32 backend (the intake's target) crashes legalizing a carry-less
            // multiply of a narrower one (`llvm.clmul.v4i8`).
            type U64x2 = core::simd::Simd<u64, 2>;
            let c: U64x2 = s::simd_carryless_mul(U64x2::from_array([3, 0x80]), black_box(U64x2::from_array([5, 2])));
            check(c.to_array() == [15, 0x100]);
        }
    }

    #[test]
    fn ordered_reductions() {
        let v = black_box(core::simd::f32x4::from_array([1.0, 1e8, -1e8, 1.0]));
        unsafe {
            // In order from the accumulator: ((0 + 1) + 1e8) - 1e8) + 1 = 1 in f32.
            check(s::simd_reduce_add_ordered(v, 0.0f32) == 1.0);
            check(s::simd_reduce_mul_ordered(v, 2.0f32) == -2e16);
        }
    }

    #[test]
    fn unordered_rounding_and_pointers() {
        use core::simd::{Simd, f32x4, u32x4, usizex4};
        let ints = black_box(u32x4::from_array([1, 2, 3, 4]));
        let halves = black_box(f32x4::from_array([0.5, 1.5, 2.5, -0.5]));
        let words = [10u32, 20, 30, 40];
        unsafe {
            // An integer reduction is exact in any order.
            check(s::simd_reduce_add_unordered::<_, u32>(ints) == 10);
            check(s::simd_reduce_mul_unordered::<_, u32>(ints) == 24);
            let even: f32x4 = s::simd_round_ties_even(halves);
            check(even.to_array() == [0.0, 2.0, 2.0, -0.0]);
            // Every product here is exact, so fused or not gives one answer.
            let fused: f32x4 = s::simd_relaxed_fma(halves, f32x4::splat(2.0), f32x4::splat(1.0));
            check(fused.to_array() == [2.0, 4.0, 6.0, 0.0]);
            let at = Simd::<*const u32, 4>::from_array([&words[0], &words[1], &words[2], &words[3]]);
            let bytes: Simd<*const u8, 4> = s::simd_cast_ptr(at);
            let addresses: usizex4 = s::simd_expose_provenance(bytes);
            let back: Simd<*const u32, 4> = s::simd_with_exposed_provenance(addresses);
            check(*back.to_array()[2] == 30);
        }
    }
}
