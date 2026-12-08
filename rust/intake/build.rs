//! The driver links the toolchain's `librustc_driver`, which lives in the toolchain's sysroot rather than on the
//! loader's path; an rpath to the sysroot's `lib` lets `uorx-intake` run as a rustc wrapper under cargo.

use std::process::Command;

fn main() {
    let rustc = std::env::var("RUSTC").expect("cargo sets RUSTC");
    let out = Command::new(rustc)
        .args(["--print", "sysroot"])
        .output()
        .expect("rustc prints its sysroot");
    let sysroot = String::from_utf8(out.stdout).expect("the sysroot is UTF-8");
    println!("cargo:rustc-link-arg=-Wl,-rpath,{}/lib", sysroot.trim_end());
    println!("cargo:rerun-if-changed=build.rs");
}
