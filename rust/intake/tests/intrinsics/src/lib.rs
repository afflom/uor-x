//! core's intrinsics for the lowering's width-1 check (rust/intake/tests/packages.rs). Every test checks its result
//! with [`check`], which divides by zero on a wrong answer, so a test passes, or panics, through MIR alone. Operands
//! pass through [`black_box`] so no value is known before the run.
#![cfg_attr(not(test), no_std)]
#![cfg_attr(test, feature(core_intrinsics, f16, f128, ptr_metadata, contracts_internals, funnel_shifts, uint_carryless_mul))]
#![allow(internal_features)]

#[cfg(test)]
use core::hint::black_box;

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
mod integers {
    use super::*;
    use core::intrinsics as i;

    #[test]
    fn counts() {
        let x = black_box(0b0110_1000u32);
        check(i::ctpop(x) == 3);
        check(i::ctlz(x) == 25);
        check(i::cttz(x) == 3);
        check(unsafe { i::ctlz_nonzero(x) } == 25);
        check(unsafe { i::cttz_nonzero(x) } == 3);
        check(i::ctlz(black_box(0u8)) == 8);
        check(i::cttz(black_box(0u64)) == 64);
        check(i::ctpop(black_box(-1i128)) == 128);
    }

    #[test]
    fn bytes_and_bits() {
        check(i::bswap(black_box(0x1234_5678u32)) == 0x7856_3412);
        check(i::bitreverse(black_box(0b0000_0110u8)) == 0b0110_0000);
        check(i::bswap(black_box(0x0102i16)) == 0x0201);
        check(i::rotate_left(black_box(0x8000_0001u32), 4) == 0x0000_0018);
        check(i::rotate_right(black_box(0x8000_0001u32), 4) == 0x1800_0000);
        check(unsafe { i::disjoint_bitor(black_box(0b1010u8), 0b0101) } == 0b1111);
        check(unsafe { i::unchecked_funnel_shl(black_box(0x12u8), 0x34, 4) } == 0x23);
        check(unsafe { i::unchecked_funnel_shr(black_box(0x12u8), 0x34, 4) } == 0x23);
        check(i::carryless_mul(black_box(0b11u8), 0b11) == 0b101);
    }

    #[test]
    fn arithmetic() {
        check(unsafe { i::exact_div(black_box(42i32), -6) } == -7);
        check(i::saturating_add(black_box(250u8), 10) == 255);
        check(i::saturating_sub(black_box(5u8), 10) == 0);
        check(i::saturating_add(black_box(120i8), 10) == 127);
        check(i::saturating_sub(black_box(-120i8), 10) == -128);
        check(i::saturating_add(black_box(-120i8), -10) == -128);
        check(i::saturating_sub(black_box(120i8), -10) == 127);
        check(i::saturating_add(black_box(1i8), 2) == 3);
        let (low, high) = i::carrying_mul_add(black_box(u8::MAX), u8::MAX, u8::MAX, u8::MAX);
        check(low == u8::MAX && high == u8::MAX);
        check(i::select_unpredictable(black_box(true), 1u16, 2) == 1);
        check(i::select_unpredictable(black_box(false), 1u16, 2) == 2);
    }

    #[test]
    fn hints() {
        let x = black_box(7u32);
        i::cold_path();
        i::prefetch_read_data::<u32, 3>(&x);
        i::prefetch_write_data::<u32, 0>(&x);
        i::prefetch_read_instruction::<u32, 1>(&x);
        i::prefetch_write_instruction::<u32, 2>(&x);
        // Whether a value is known before the run, and the caller's return address, are the implementation's to
        // say: any answer is allowed, so the test only runs them.
        black_box(i::is_val_statically_known(x));
        black_box(i::return_address());
        check(black_box(x) == 7);
    }
}

#[cfg(test)]
mod floats {
    use super::*;
    use core::intrinsics as i;

    /// One test per float format, over that format's intrinsics.
    macro_rules! float_tests {
        ($name:ident, $t:ty, $sqrt:ident, $floor:ident, $ceil:ident, $trunc:ident, $even:ident, $round:ident,
         $copysign:ident, $fma:ident, $fmuladd:ident, $minimum:ident, $maximum:ident) => {
            #[test]
            fn $name() {
                let x: $t = black_box(2.5);
                let nan = black_box(<$t>::NAN);
                check(i::$sqrt(black_box(6.25 as $t)) == 2.5);
                check(i::$floor(x) == 2.0 && i::$floor(-x) == -3.0);
                check(i::$ceil(x) == 3.0 && i::$ceil(-x) == -2.0);
                check(i::$trunc(x) == 2.0 && i::$trunc(-x) == -2.0);
                check(i::$even(x) == 2.0 && i::$even(black_box(3.5 as $t)) == 4.0);
                check(i::$round(x) == 3.0 && i::$round(-x) == -3.0 && i::$round(black_box(2.4 as $t)) == 2.0);
                check(i::$round(black_box(0.5 as $t)) == 1.0 && i::$round(black_box(-0.25 as $t)) == 0.0);
                check(i::$round(nan) != i::$round(nan));
                check(i::$copysign(x, -1.0) == -2.5 && i::$copysign(-x, 0.0) == 2.5);
                check(i::fabs(-x) == 2.5);
                check(i::$fma(x, 2.0, 1.0) == 6.0);
                check(i::$fmuladd(x, 2.0, 1.0) == 6.0);
                check(i::$minimum(x, -x) == -x && i::$maximum(x, -x) == x);
                check(i::$minimum(x, nan) != i::$minimum(x, nan));
                check(i::$maximum(nan, x) != i::$maximum(nan, x));
                check(i::$minimum(black_box(0.0 as $t), -0.0).is_sign_negative());
                check(i::$maximum(black_box(-0.0 as $t), 0.0).is_sign_positive());
                check(i::fadd_algebraic(x, 1.0) == 3.5 && i::fsub_algebraic(x, 1.0) == 1.5);
                check(i::fmul_algebraic(x, 2.0) == 5.0 && i::fdiv_algebraic(x, 2.0) == 1.25);
                check(i::frem_algebraic(x, 2.0) == 0.5);
                unsafe {
                    check(i::fadd_fast(x, 1.0) == 3.5 && i::fsub_fast(x, 1.0) == 1.5);
                    check(i::fmul_fast(x, 2.0) == 5.0 && i::fdiv_fast(x, 2.0) == 1.25);
                    check(i::frem_fast(x, 2.0) == 0.5);
                    check(i::float_to_int_unchecked::<$t, i32>(-x) == -2);
                    check(i::float_to_int_unchecked::<$t, u8>(x) == 2);
                }
            }
        };
    }

    float_tests!(f16s, f16, sqrtf16, floorf16, ceilf16, truncf16, round_ties_even_f16, roundf16, copysignf16, fmaf16,
        fmuladdf16, minimumf16, maximumf16);
    float_tests!(f32s, f32, sqrtf32, floorf32, ceilf32, truncf32, round_ties_even_f32, roundf32, copysignf32, fmaf32,
        fmuladdf32, minimumf32, maximumf32);
    float_tests!(f64s, f64, sqrtf64, floorf64, ceilf64, truncf64, round_ties_even_f64, roundf64, copysignf64, fmaf64,
        fmuladdf64, minimumf64, maximumf64);
    float_tests!(f128s, f128, sqrtf128, floorf128, ceilf128, truncf128, round_ties_even_f128, roundf128, copysignf128,
        fmaf128, fmuladdf128, minimumf128, maximumf128);

    /// The number-preferring minimum and maximum (a NaN operand gives the other), one test per format. Not for
    /// `f128`: LLVM's wasm32 backend (the intake's target) crashes selecting `llvm.minimumnum.f128` and
    /// `llvm.maximumnum.f128`, so `minimum_number_nsz_f128` and `maximum_number_nsz_f128` cannot be built there.
    macro_rules! number_tests {
        ($name:ident, $t:ty, $min_number:ident, $max_number:ident) => {
            #[test]
            fn $name() {
                let x: $t = black_box(2.5);
                let nan = black_box(<$t>::NAN);
                check(i::$min_number(x, nan) == x && i::$max_number(nan, x) == x);
                check(i::$min_number(x, 1.0) == 1.0 && i::$max_number(x, 1.0) == x);
            }
        };
    }

    number_tests!(f16_numbers, f16, minimum_number_nsz_f16, maximum_number_nsz_f16);
    number_tests!(f32_numbers, f32, minimum_number_nsz_f32, maximum_number_nsz_f32);
    number_tests!(f64_numbers, f64, minimum_number_nsz_f64, maximum_number_nsz_f64);

    /// The transcendental intrinsics of `f32` and `f64`, which lower to calls of the `libm` functions the target
    /// calls for them (`sin`, `sinf`, ...): exact values where the function has one, identities to a tolerance
    /// elsewhere. Any bits libm gives are the lanes' too, since the lanes run the same libm.
    macro_rules! transcendental_tests {
        ($name:ident, $t:ty, $sin:ident, $cos:ident, $exp:ident, $exp2:ident, $log:ident, $log10:ident, $log2:ident,
         $pow:ident, $close:expr) => {
            #[test]
            fn $name() {
                let zero: $t = black_box(0.0);
                let x: $t = black_box(0.7);
                check(i::$sin(zero) == 0.0 && i::$cos(zero) == 1.0 && i::$exp(zero) == 1.0);
                check(i::$exp2(black_box(10.0 as $t)) == 1024.0 && i::$log2(black_box(8.0 as $t)) == 3.0);
                check(i::$log(black_box(1.0 as $t)) == 0.0 && i::$log10(black_box(1000.0 as $t)) == 3.0);
                check(i::$pow(black_box(2.0 as $t), 10.0) == 1024.0);
                let s = i::$sin(x);
                let c = i::$cos(x);
                check((s * s + c * c - 1.0).abs() < $close);
                check((i::$log(i::$exp(x)) - x).abs() < $close);
            }
        };
    }

    transcendental_tests!(f32_transcendentals, f32, sinf32, cosf32, expf32, exp2f32, logf32, log10f32, log2f32, powf32, 1e-6);
    transcendental_tests!(f64_transcendentals, f64, sinf64, cosf64, expf64, exp2f64, logf64, log10f64, log2f64, powf64, 1e-15);

    /// Integer powers, by compiler-rt's square-and-multiply, in every format.
    macro_rules! powi_tests {
        ($name:ident, $t:ty, $powi:ident) => {
            #[test]
            fn $name() {
                let x: $t = black_box(1.5);
                check(i::$powi(x, 0) == 1.0 && i::$powi(x, 1) == 1.5 && i::$powi(x, 3) == 3.375);
                check(i::$powi(black_box(2.0 as $t), -2) == 0.25 && i::$powi(black_box(-2.0 as $t), 5) == -32.0);
            }
        };
    }

    powi_tests!(f16_powi, f16, powif16);
    powi_tests!(f32_powi, f32, powif32);
    powi_tests!(f64_powi, f64, powif64);
    powi_tests!(f128_powi, f128, powif128);

    #[test]
    fn fused() {
        // One rounding: 0.1 * 10 - 1 is exactly the rounding error of 0.1 * 10, not 0.
        let tenth = black_box(0.1f64);
        check(i::fmaf64(tenth, 10.0, -1.0) != 0.0);
        check(i::sqrtf64(black_box(-1.0)) != i::sqrtf64(black_box(-1.0)));
    }
}

#[cfg(test)]
mod memory {
    use super::*;
    use core::intrinsics as i;

    #[test]
    fn copies_and_fills() {
        let mut xs = black_box([1u16, 2, 3, 4, 5]);
        unsafe {
            // Overlapping: a memmove.
            i::copy(xs.as_ptr(), xs.as_mut_ptr().add(1), 3);
        }
        check(xs == [1, 1, 2, 3, 5]);
        unsafe { i::write_bytes(xs.as_mut_ptr().add(3), 0xff, 2) };
        check(xs == [1, 1, 2, 0xffff, 0xffff]);
        let mut ys = [0u32; 3];
        unsafe {
            i::volatile_copy_nonoverlapping_memory(ys.as_mut_ptr(), [7u32, 8, 9].as_ptr(), 3);
            i::volatile_copy_memory(ys.as_mut_ptr(), ys.as_ptr().add(1), 2);
            check(ys == [8, 9, 9]);
            i::volatile_set_memory(ys.as_mut_ptr(), 0, 1);
            check(ys == [0, 9, 9]);
        }
    }

    #[test]
    fn volatile_and_unaligned() {
        let mut x = black_box(5u64);
        unsafe {
            i::volatile_store(&mut x, 9);
            check(i::volatile_load(&x) == 9);
            let bytes = black_box([0u8, 1, 0, 0, 0, 2]);
            let p = bytes.as_ptr().add(1) as *const u32;
            check(i::unaligned_volatile_load(p) == u32::from_le_bytes([1, 0, 0, 0]));
            let mut out = [0u8; 6];
            i::unaligned_volatile_store(out.as_mut_ptr().add(1) as *mut u32, 0x0403_0201u32.to_le());
            check(out == [0, 1, 2, 3, 4, 0]);
            i::nontemporal_store(&mut x, 11);
            check(x == 11);
            // A struct through a volatile read and write.
            let mut pair = (1u8, 2u32);
            i::volatile_store(&mut pair, (3, 4));
            let read = i::volatile_load(&pair);
            check(read.0 == 3 && read.1 == 4);
        }
    }

    #[test]
    fn comparisons() {
        let a = black_box([1u8, 2, 3]);
        let b = black_box([1u8, 2, 4]);
        unsafe {
            check(i::raw_eq(&a, &a) && !i::raw_eq(&a, &b));
            check(i::compare_bytes(a.as_ptr(), b.as_ptr(), 3) < 0);
            check(i::compare_bytes(b.as_ptr(), a.as_ptr(), 3) > 0);
            check(i::compare_bytes(a.as_ptr(), b.as_ptr(), 2) == 0);
        }
        check(a[..] < b[..]);
    }

    #[test]
    fn pointers() {
        let xs = black_box([10u32, 20, 30, 40]);
        let p = xs.as_ptr();
        unsafe {
            let q = i::arith_offset(p, 3);
            check(*q == 40);
            check(i::ptr_offset_from(q, p) == 3 && i::ptr_offset_from(p, q) == -3);
            check(i::ptr_offset_from_unsigned(q, p) == 3);
            check(*i::arith_offset(q, -2) == 20);
        }
        let aligned = i::ptr_mask(p.wrapping_add(1), !0b11);
        check(aligned == p.wrapping_add(1));
        check(i::ptr_guaranteed_cmp(p, p) == 1);
        let mut a = black_box([1u8, 2]);
        let mut b = black_box([3u8, 4]);
        unsafe { i::typed_swap_nonoverlapping(&mut a, &mut b) };
        check(a == [3, 4] && b == [1, 2]);
    }

    trait Shape {
        fn area(&self) -> u32;
    }
    struct Square(u32);
    impl Shape for Square {
        fn area(&self) -> u32 {
            self.0 * self.0
        }
    }
    struct Tail<T: ?Sized> {
        tag: u8,
        rest: T,
    }

    #[test]
    fn sizes() {
        let s: &dyn Shape = &Square(black_box(3));
        check(s.area() == 9);
        check(core::mem::size_of_val(s) == 4 && core::mem::align_of_val(s) == 4);
        let xs: &[u16] = &black_box([1u16, 2, 3]);
        check(core::mem::size_of_val(xs) == 6 && core::mem::align_of_val(xs) == 2);
        check(core::mem::size_of_val(black_box("héllo")) == 6);
        let t: &Tail<[u32]> = &Tail { tag: 1, rest: [1u32, 2, 3] };
        check(t.tag == 1 && t.rest.len() == 3);
        check(core::mem::size_of_val(t) == 16 && core::mem::align_of_val(t) == 4);
        let d: &Tail<dyn Shape> = &Tail { tag: 2, rest: Square(5) };
        check(d.rest.area() == 25);
        check(core::mem::size_of_val(d) == 8);
        let meta = core::ptr::metadata(s as *const dyn Shape);
        check(meta.size_of() == 4 && meta.align_of() == 4);
        unsafe {
            let vtable = core::mem::transmute::<_, *const ()>(meta);
            check(i::vtable_size(vtable) == 4 && i::vtable_align(vtable) == 4);
        }
    }

    #[test]
    fn caught() {
        fn boom(data: *mut u8) {
            unsafe { *data = 1 };
            fail(0);
        }
        fn quiet(data: *mut u8) {
            unsafe { *data = 2 };
        }
        fn catch(data: *mut u8, _payload: *mut u8) {
            unsafe { *data += 10 };
        }
        let mut state = 0u8;
        let r = unsafe { i::catch_unwind(boom, &mut state, catch) };
        check(r == 1 && state == 11);
        let r = unsafe { i::catch_unwind(quiet, &mut state, catch) };
        check(r == 0 && state == 2);
    }

    #[test]
    fn validity_assertions() {
        // `zeroed` and `uninitialized` assert their type allows the bytes they give (`assert_zero_valid`,
        // `assert_mem_uninitialized_valid`); for an integer neither panics, and `uninitialized` fills it with 0x01s.
        let zero: u64 = unsafe { core::mem::zeroed() };
        check(black_box(zero) == 0);
        #[allow(deprecated, invalid_value)]
        let filled: u8 = unsafe { core::mem::uninitialized() };
        check(black_box(filled) == 1);
    }
}

#[cfg(test)]
mod fallbacks {
    use super::*;
    use core::any::TypeId;
    use core::intrinsics as i;

    #[test]
    fn compile_time_helpers_at_run_time() {
        // At run time const_allocate gives null and the others do nothing.
        unsafe {
            let p = i::const_allocate(black_box(8), 8);
            check(p.is_null());
            i::const_deallocate(p, 8, 8);
            check(i::const_make_global(p).is_null());
        }
        i::contract_check_requires(|| black_box(true));
        let r = i::contract_check_ensures(Some(|x: &u32| *x == 3), black_box(3u32));
        check(r == 3);
    }

    #[test]
    fn type_ids() {
        let a = TypeId::of::<u32>();
        let b = TypeId::of::<i32>();
        check(i::type_id_eq(black_box(a), a) && !i::type_id_eq(black_box(a), b));
        check(a == TypeId::of::<u32>() && a != b);
    }

    #[test]
    #[should_panic]
    fn type_id_size_needs_compile_time() {
        i::size_of_type_id(black_box(TypeId::of::<u32>()));
    }

    #[test]
    #[should_panic]
    fn type_of_needs_compile_time() {
        i::type_of(black_box(TypeId::of::<u32>()));
    }

    #[test]
    #[should_panic]
    fn type_id_vtable_needs_compile_time() {
        i::type_id_vtable(black_box(TypeId::of::<u32>()), TypeId::of::<u32>());
    }
}
