// The host's vector width and the instruction level the hot loops run at, both read from the CPU at run time.
//
// Every byte count comes from the size of the register type the CPU offers (size_of::<__m512i>() and so on) or from
// the CPU's own answer (SVE's cntb, RISC-V V's vlenb CSR). Nothing here names a width.

use std::sync::OnceLock;

#[derive(Clone, Debug)]
pub struct Width {
    pub vector_bytes: usize,
    pub source: String,
    // The level-1 data cache, when the system reports it: a strip at the host's width groups as many registers as
    // the statement's buffers can keep there.
    pub l1d_bytes: Option<usize>,
}

// The instruction set the hot loops are compiled for, picked once.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Level {
    #[cfg(target_arch = "x86_64")]
    Avx512,
    #[cfg(target_arch = "x86_64")]
    Avx2,
    #[cfg(target_arch = "aarch64")]
    Sve,
    // The target's baseline (SSE2 on x86_64, NEON on aarch64, scalar elsewhere).
    Base,
}

pub fn width() -> &'static Width {
    static WIDTH: OnceLock<Width> = OnceLock::new();
    WIDTH.get_or_init(|| {
        let (vector_bytes, source) = detect().1;
        Width { vector_bytes, source, l1d_bytes: l1d_bytes() }
    })
}

pub fn level() -> Level {
    static LEVEL: OnceLock<Level> = OnceLock::new();
    *LEVEL.get_or_init(|| detect().0)
}

#[cfg(target_arch = "x86_64")]
fn detect() -> (Level, (usize, String)) {
    use std::arch::x86_64::{__m128i, __m256i, __m512i};
    if is_x86_feature_detected!("avx512f") && is_x86_feature_detected!("avx512bw") {
        (Level::Avx512, (size_of::<__m512i>(), "x86_64 avx512f+avx512bw: __m512i".into()))
    } else if is_x86_feature_detected!("avx2") {
        (Level::Avx2, (size_of::<__m256i>(), "x86_64 avx2: __m256i".into()))
    } else if is_x86_feature_detected!("sse2") {
        (Level::Base, (size_of::<__m128i>(), "x86_64 sse2: __m128i".into()))
    } else {
        (Level::Base, (size_of::<u8>(), "x86_64 without vectors: one element".into()))
    }
}

#[cfg(target_arch = "aarch64")]
fn detect() -> (Level, (usize, String)) {
    if std::arch::is_aarch64_feature_detected!("sve") {
        // SAFETY: SVE is present, so cntb executes.
        let bytes = unsafe { sve_bytes() };
        (Level::Sve, (bytes, "aarch64 sve: cntb".into()))
    } else {
        (Level::Base, (size_of::<std::arch::aarch64::uint8x16_t>(), "aarch64 neon: uint8x16_t".into()))
    }
}

// The SVE vector length in bytes, as the CPU reports it.
#[cfg(target_arch = "aarch64")]
#[target_feature(enable = "sve")]
unsafe fn sve_bytes() -> usize {
    let bytes: usize;
    unsafe { std::arch::asm!("cntb {0}", out(reg) bytes, options(nomem, nostack, pure)) };
    bytes
}

// Stable Rust has neither is_riscv_feature_detected! nor the "v" target feature yet, so V is read from the ISA string
// Linux gives in /proc/cpuinfo ("rv64imafdcv_zicsr..." : the single-letter extensions come before the first '_'),
// and the hot loops run at the baseline there; the vector length itself still comes from the vlenb CSR.
#[cfg(target_arch = "riscv64")]
fn detect() -> (Level, (usize, String)) {
    let has_v = std::fs::read_to_string("/proc/cpuinfo").ok().is_some_and(|info| {
        info.lines().filter_map(|line| line.split_once(':')).filter(|(key, _)| key.trim() == "isa").any(|(_, isa)| {
            let isa = isa.trim();
            let letters = isa.strip_prefix("rv64").unwrap_or(isa);
            letters.split('_').next().is_some_and(|single| single.contains('v'))
        })
    });
    if has_v {
        // SAFETY: the V extension is present, so its vlenb CSR reads.
        let bytes = unsafe { vlenb() };
        (Level::Base, (bytes, "riscv64 v: vlenb".into()))
    } else {
        (Level::Base, (size_of::<u8>(), "riscv64 without V: one element".into()))
    }
}

#[cfg(target_arch = "riscv64")]
unsafe fn vlenb() -> usize {
    let bytes: usize;
    unsafe {
        std::arch::asm!(".option push", ".option arch, +v", "csrr {0}, vlenb", ".option pop", out(reg) bytes, options(nomem, nostack, pure))
    };
    bytes
}

#[cfg(not(any(target_arch = "x86_64", target_arch = "aarch64", target_arch = "riscv64")))]
fn detect() -> (Level, (usize, String)) {
    (Level::Base, (size_of::<u8>(), format!("{} with no vector query: one element", std::env::consts::ARCH)))
}

// The level-1 data cache size, read from Linux's sysfs; None where the system does not say.
fn l1d_bytes() -> Option<usize> {
    let dir = std::fs::read_dir("/sys/devices/system/cpu/cpu0/cache").ok()?;
    for entry in dir.flatten() {
        let path = entry.path();
        let read = |name: &str| std::fs::read_to_string(path.join(name)).ok().map(|s| s.trim().to_string());
        if read("level").as_deref() != Some("1") || !matches!(read("type").as_deref(), Some("Data" | "Unified")) {
            continue;
        }
        return read("size").and_then(|size| parse_size(&size));
    }
    None
}

// "48K" -> 49152. sysfs writes sizes with a binary-prefix letter.
fn parse_size(text: &str) -> Option<usize> {
    const KIBI: usize = 1 << 10;
    let (digits, unit) = match text.char_indices().find(|(_, c)| !c.is_ascii_digit()) {
        Some((at, _)) => text.split_at(at),
        None => (text, ""),
    };
    let scale = match unit {
        "" => 1,
        "K" => KIBI,
        "M" => KIBI * KIBI,
        "G" => KIBI * KIBI * KIBI,
        _ => return None,
    };
    digits.parse::<usize>().ok().map(|n| n * scale)
}
