//! The import register (docs/completeness.md C10): how a lowered package meets each foreign item it reaches.
//!
//! The rows are generated, not listed by hand: `uorx-intake` walks every body the target's standard library has
//! and follows what it reaches through every crate of the graph to the foreign items (`src/driver/reach.rs`,
//! written as `std.imports.json`); `uorx-imports` renders them, each with its [`Effect`] here, as
//! `rust/intake/IMPORTS.md`, and `tests/imports.rs` fails when the committed register differs from what the
//! toolchain's `std` reaches. A package's own imports (its intake's [`crate::intake::Intake::imports`]) are met the
//! same way, so an import `std` does not reach is still met: by its answerer here, else refused.
//!
//! What this file chooses is the host's side of each import, the lane machine a lowered program runs on:
//!
//! * [`Effect::Lane`]: the import is the lane's own statements, with no host round trip: the allocator (`__rust_alloc`
//!   and its kin, and libc's `malloc` family, which a lane meets with `allocate` and `free`), anonymous `mmap`,
//!   `errno` (a per-lane cell), `memcpy`, `strlen`, the panic entry (a raise), spin-loop and yield hints.
//! * [`Effect::Host`]: the lane waits on `Term.effect` named by the symbol, and the host answers with the import's
//!   return value. The host reads what a call passes in the lane's memory (the lane's state is the host's channel),
//!   and what a call writes back ([`Region`]) comes as [`DATA`] answers the lane stores: stdio, the clock, randomness,
//!   the request's arguments and environment, the platform queries `std`'s start makes.
//! * [`Effect::End`]: the import does not return (`exit`, `abort`): the lane waits on it for good, and the host gives
//!   the program's outcome.
//! * [`Effect::Refused`]: every other import. The lane waits on it for good and the host reports the refusal, naming
//!   the symbol: files, sockets, processes and threads, unless a request supplies what they need.

use std::collections::BTreeSet;

use serde::{Deserialize, Serialize};

/// A foreign item the standard library reaches (written by `uorx-intake`'s walk of `std`, `src/driver/reach.rs`).
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct Reached {
    pub symbol: String,
    /// The item's own name (a Rust-ABI symbol is mangled; its name is what the register knows it by).
    pub name: String,
    /// rustc's path of the declaring item.
    pub path: String,
    /// The `extern` block's ABI.
    pub abi: String,
    pub item: ReachedItem,
    /// The pure-Rust `libm` function a C math function resolves to (rust/intake/src/driver/link.rs), by its path.
    pub libm: Option<String>,
    /// The modules of the bodies that name it (`std::sys::fs`, `alloc::alloc`, ...).
    pub families: BTreeSet<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub enum ReachedItem {
    /// A function, with its signature as rustc prints it.
    Function { signature: String },
    /// A static, with its type as rustc prints it and whether it links weakly.
    Static { ty: String, weak: bool },
}

/// The operation a lane waits on for the bytes an import writes back: its arguments are the [`Region`]'s index
/// among the import's writes, the byte offset of the chunk and the chunk's size; the answer is the chunk's bytes (at
/// most its size, fewer at the region's end) as a little-endian word. A `:` is in no C identifier and in no Rust symbol mangling, so it names no import.
pub const DATA: &str = "uorx:data";

/// The operations a binary's start waits on for its request (C10, "env/args from the request"): the count of
/// arguments (the program's name first) and of environment entries, and the byte length of one of them by index,
/// whose bytes then come as [`DATA`] answers for region 0.
pub const ARGUMENTS: &str = "uorx:arguments";
pub const ARGUMENT: &str = "uorx:argument";
pub const ENVIRONMENT: &str = "uorx:environment";
pub const VARIABLE: &str = "uorx:variable";

/// How a lowered package meets an import.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum Effect {
    Lane(Lane),
    Host { writes: Vec<Region> },
    End(End),
    Refused,
}

/// An import the lane meets with its own statements.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum Lane {
    /// `__rust_alloc(size, align)` (`zeroed`: `__rust_alloc_zeroed`): `allocate`.
    Allocate { zeroed: bool },
    /// `__rust_dealloc(ptr, size, align)`: `free`.
    Deallocate,
    /// `__rust_realloc(ptr, old_size, align, new_size)`: a new allocation, the old bytes copied, the old freed.
    Reallocate,
    /// `malloc(size)`: a chunk (a header holding its size, then the bytes) at malloc's alignment.
    Malloc,
    /// `calloc(count, size)`: a zeroed chunk, null when the product overflows.
    Calloc,
    /// `realloc(ptr, size)`: a new chunk with the old bytes, the old chunk freed.
    Realloc,
    /// `free(ptr)`: the chunk freed; nothing for null.
    Free,
    /// `posix_memalign(out, align, size)`: a chunk at `align`, written to `*out`; returns 0.
    PosixMemalign,
    /// `mmap(addr, len, prot, flags, fd, off)`: anonymous memory, zeroed, at the address type's alignment.
    Map,
    /// `munmap(addr, len)`: the mapping freed; returns 0.
    Unmap,
    /// `__errno_location()`: the lane's errno cell.
    Errno,
    /// `memcpy(dst, src, n)`: `copy`; returns `dst`.
    MemCopy,
    /// `strlen(s)`: the bytes before the first zero.
    StringLength,
    /// The panic entry (`panic_impl(&PanicInfo)`, linked as `rust_begin_unwind`): the lane raises the `&PanicInfo`, unwinding through
    /// its frames to a `catch_unwind` or out of the entry point (the lowering's panic model).
    Raise,
    /// A hint with no effect a lane can see (`llvm.x86.sse2.pause`, `sched_yield`): returns 0.
    Nothing,
}

/// A region an import writes: the pointee of argument `pointer`, `count` elements of it. A null pointer writes
/// nothing.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Region {
    pub pointer: usize,
    pub count: Count,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum Count {
    /// One element.
    One,
    /// As many elements as argument `n` says.
    Argument(usize),
    /// As many as the import returns, when it returns a positive count.
    Returned,
}

/// An import that does not return.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum End {
    /// `exit(status)`, `_exit(status)`: the program ends with the status.
    Exit,
    /// `abort()` and the allocation-error handler: the program is aborted.
    Abort,
}

const ONE_AT: fn(usize) -> Region = |pointer| Region { pointer, count: Count::One };

/// The register's choice for an import, by its symbol, or for a Rust-ABI one (whose symbol is mangled) its name.
pub fn effect(symbol: &str, name: &str, rust_abi: bool) -> Effect {
    if rust_abi {
        return match name {
            "__rust_alloc" => Effect::Lane(Lane::Allocate { zeroed: false }),
            "__rust_alloc_zeroed" => Effect::Lane(Lane::Allocate { zeroed: true }),
            "__rust_dealloc" => Effect::Lane(Lane::Deallocate),
            "__rust_realloc" => Effect::Lane(Lane::Reallocate),
            "__rust_no_alloc_shim_is_unstable_v2" => Effect::Lane(Lane::Nothing),
            "__rust_alloc_error_handler" => Effect::End(End::Abort),
            // `#[panic_handler]`'s import, linked as `rust_begin_unwind`.
            "panic_impl" => Effect::Lane(Lane::Raise),
            _ => Effect::Refused,
        };
    }
    match symbol {
        "malloc" => Effect::Lane(Lane::Malloc),
        "calloc" => Effect::Lane(Lane::Calloc),
        "realloc" => Effect::Lane(Lane::Realloc),
        "free" => Effect::Lane(Lane::Free),
        "posix_memalign" => Effect::Lane(Lane::PosixMemalign),
        "mmap" | "mmap64" => Effect::Lane(Lane::Map),
        "munmap" => Effect::Lane(Lane::Unmap),
        "__errno_location" => Effect::Lane(Lane::Errno),
        "memcpy" => Effect::Lane(Lane::MemCopy),
        "strlen" => Effect::Lane(Lane::StringLength),
        "llvm.x86.sse2.pause" | "sched_yield" => Effect::Lane(Lane::Nothing),

        // stdio, the request's stdin, the clock, randomness.
        "write" | "writev" | "isatty" | "getenv" => Effect::Host { writes: vec![] },
        "read" => Effect::Host { writes: vec![Region { pointer: 1, count: Count::Returned }] },
        "clock_gettime" => Effect::Host { writes: vec![ONE_AT(1)] },
        "getrandom" => Effect::Host { writes: vec![Region { pointer: 0, count: Count::Returned }] },
        "getentropy" | "wasi_snapshot_preview1::random_get" => {
            Effect::Host { writes: vec![Region { pointer: 0, count: Count::Argument(1) }] }
        }
        // A system call by number: `getrandom`'s fills the buffer at its first argument; `futex`'s writes nothing.
        "syscall" => Effect::Host { writes: vec![Region { pointer: 1, count: Count::Returned }] },
        // The local time zone is the request's.
        "localtime_r" => Effect::Host { writes: vec![ONE_AT(1)] },
        // What `std`'s start (`lang_start`'s `init`) asks of the platform, and its cleanup.
        "poll" => Effect::Host { writes: vec![Region { pointer: 0, count: Count::Argument(1) }] },
        "signal" | "sysconf" | "getauxval" | "mprotect" | "pthread_self" | "pthread_getattr_np" | "gettid"
        | "pthread_key_delete" | "pthread_setspecific" => Effect::Host { writes: vec![] },
        "sigaction" => Effect::Host { writes: vec![ONE_AT(2)] },
        "sigaltstack" => Effect::Host { writes: vec![ONE_AT(1)] },
        "pthread_key_create" => Effect::Host { writes: vec![ONE_AT(0)] },

        "exit" | "_exit" => Effect::End(End::Exit),
        "abort" => Effect::End(End::Abort),
        _ => Effect::Refused,
    }
}

/// Whether a weakly linked foreign static is present: a weak function the register meets is (its value is the
/// function); every other weak symbol is absent (its value is null), and `std` takes its fallback.
pub fn weak_present(symbol: &str, name: &str) -> bool {
    !matches!(effect(symbol, name, false), Effect::Refused)
}

/// The lane machine's page: the unit `mmap` maps and `sysconf(_SC_PAGESIZE)` answers. A lane's memory is
/// allocations of any size at any alignment, with no protection to manage by pages, so its unit is one byte.
pub const PAGE: u64 = 1;

/// The C library's `errno` when it is a foreign static (wasi-libc's thread-local): `__errno_location` answers its
/// address, so a program that reads either reads one cell.
pub const ERRNO: &str = "errno";

/// The foreign static that holds the process's environment (`environ`): a binary's start builds it from the
/// request.
pub const ENVIRON: &str = "environ";

/// The libc constants the host's answers read (each `pub const` of the `libc` crate, as the target defines it):
/// the intake evaluates them, so no answer holds a number of its own.
pub const CONSTANTS: &[&str] = &[
    "SIG_DFL",
    "SS_DISABLE",
    "_SC_PAGESIZE",
    "_SC_NPROCESSORS_ONLN",
    "CLOCK_REALTIME",
    "CLOCK_MONOTONIC",
    "ENOSYS",
    "SYS_getrandom",
    "SYS_futex",
    "STDIN_FILENO",
    "STDOUT_FILENO",
    "STDERR_FILENO",
];

/// How the register meets a reached item, in words: the effect of a function, or a weak static's presence.
pub fn meets(row: &Reached) -> String {
    let rust_abi = row.abi == "Rust";
    match &row.item {
        ReachedItem::Static { weak: true, .. } => {
            if weak_present(&row.symbol, &row.name) {
                "present: the host import".into()
            } else {
                "absent (null): `std` takes its fallback".into()
            }
        }
        ReachedItem::Static { .. } if row.symbol == ENVIRON => "the request's environment".into(),
        ReachedItem::Static { .. } => "zero".into(),
        ReachedItem::Function { .. } if row.libm.is_some() => {
            format!("lane: compiled from `{}`", row.libm.as_deref().unwrap_or_default())
        }
        ReachedItem::Function { .. } => match effect(&row.symbol, &row.name, rust_abi) {
            Effect::Lane(lane) => format!("lane: {lane:?}"),
            Effect::Host { writes } if writes.is_empty() => "host".into(),
            Effect::Host { writes } => {
                let regions: Vec<String> = writes
                    .iter()
                    .map(|r| match r.count {
                        Count::One => format!("*arg{}", r.pointer),
                        Count::Argument(n) => format!("arg{}[..arg{n}]", r.pointer),
                        Count::Returned => format!("arg{}[..returned]", r.pointer),
                    })
                    .collect();
                format!("host, writes {}", regions.join(", "))
            }
            Effect::End(end) => format!("ends: {end:?}"),
            Effect::Refused => "refused".into(),
        },
    }
}

/// The register as Markdown (`rust/intake/IMPORTS.md`): the rows `std` reaches on `target`, each with how it is met.
pub fn markdown(target: &str, rows: &[Reached]) -> String {
    use std::collections::BTreeMap;
    use std::fmt::Write as _;
    let mut out = String::new();
    let mut totals: BTreeMap<&'static str, usize> = BTreeMap::new();
    for row in rows {
        *totals.entry(category(row)).or_default() += 1;
    }
    let _ = writeln!(
        out,
        "<!-- Generated by `cargo run --bin uorx-imports -- STD_IMPORTS.json {target} > IMPORTS.md` in rust/intake \
         (tests/packages.rs `imports_register` checks it). Do not edit. -->\n"
    );
    let _ = writeln!(out, "# The import register\n");
    let _ = writeln!(
        out,
        "Every foreign item the standard library reaches on `{target}`, each with how a lowered package meets it \
         (docs/completeness.md C10, `rust/intake/src/imports.rs`). The rows are what `uorx-intake`'s walk of `std` \
         reaches (`src/driver/reach.rs`): every body `std` has, and what it reaches through every crate of the graph. \
         An import a package reaches that `std` does not is met by the same rules.\n"
    );
    let _ = writeln!(out, "## Totals\n\n| How | Items |\n|---|---:|");
    for (k, n) in &totals {
        let _ = writeln!(out, "| {k} | {n} |");
    }
    let _ = writeln!(out, "| **total** | **{}** |\n", rows.len());
    let _ = writeln!(out, "## Items\n\n| Symbol | Item | ABI | Declared | Named in | Met |\n|---|---|---|---|---|---|");
    for row in rows {
        let (item, declared) = match &row.item {
            ReachedItem::Function { signature } => ("fn", signature.clone()),
            ReachedItem::Static { ty, weak } => (if *weak { "weak static" } else { "static" }, ty.clone()),
        };
        let families: Vec<&str> = row.families.iter().map(String::as_str).collect();
        // A Rust-ABI symbol is mangled: the register knows it by its name.
        let key = if row.abi == "Rust" { &row.name } else { &row.symbol };
        let _ = writeln!(
            out,
            "| `{key}` | {item} `{}` | {} | `{}` | {} | {} |",
            row.path,
            row.abi,
            declared.replace('|', "\\|"),
            families.join(", "),
            meets(row)
        );
    }
    out
}

/// A row's category in the totals.
fn category(row: &Reached) -> &'static str {
    match &row.item {
        ReachedItem::Static { .. } => "static",
        ReachedItem::Function { .. } if row.libm.is_some() => "lane",
        ReachedItem::Function { .. } => match effect(&row.symbol, &row.name, row.abi == "Rust") {
            Effect::Lane(_) => "lane",
            Effect::Host { .. } => "host",
            Effect::End(_) => "ends",
            Effect::Refused => "refused",
        },
    }
}
