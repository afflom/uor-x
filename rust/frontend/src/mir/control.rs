//! A MIR body's control flow, for [`crate::control`]: each terminator's
//! edges, with what guards each, unwinding included.

use super::ir::{IrBody, IrOperand, IrTerminator, IrUnwind};
use super::spec::MirTerminatorKind as K;
use crate::control::{analyze, Cfg, Control, Edge, ExitKind, Guard, Node, Target};

/// The control-flow graph of `body`. Every terminator the parser reads
/// has its edges, and unwinding its own:
///
/// * `switchInt` decides on its operand: an edge per value, and
///   `otherwise`;
/// * `goto`, `drop`, a call's return, an assert's success and the real
///   edge of `falseEdge` and `falseUnwind` are the normal way on (the
///   imaginary edges and a `falseUnwind`'s unwind edge are never taken);
/// * a call, a drop and inline assembly that may unwind, and an assert
///   that fails, take an unwind edge: to a cleanup block, or out of the
///   body to the caller (`unwind continue`) or to an abort (`unwind
///   terminate`). An assert that cannot unwind aborts when it fails;
/// * `return`, a tail call and `coroutine_drop` return; `unreachable`,
///   `resume` and `terminate` leave as they say;
/// * a `yield` resumes or is dropped, and `asm goto` chooses a label: their
///   edges are chosen by position;
/// * a terminator with no way on (a call that never returns and cannot
///   unwind) leaves as unreachable, and one the parser keeps as text with
///   no edge it reads leaves opaquely.
#[cfg_attr(
    not(test),
    expect(dead_code, reason = "the Rust lowering (C3) consumes it")
)]
pub(crate) fn graph(body: &IrBody) -> Cfg<IrOperand> {
    let normal = |b| Edge {
        guard: Guard::Normal,
        target: Target::Block(b),
    };
    let leave = |kind| Edge {
        guard: Guard::Normal,
        target: Target::Exit(kind),
    };
    let nodes = body
        .blocks
        .iter()
        .map(|block| {
            let mut decision = None;
            let mut edges = Vec::new();
            // Whether the terminator may unwind along the edge rustc prints,
            // and whether it fails, so aborts, when it cannot.
            let mut unwinds = false;
            let mut fails = false;
            match &block.terminator {
                IrTerminator::Goto(b) | IrTerminator::False(_, b) => edges.push(normal(*b)),
                IrTerminator::Switch(operand, arms, otherwise) => {
                    decision = Some(operand.clone());
                    edges.extend(arms.iter().map(|(value, b)| Edge {
                        guard: Guard::Equals(*value),
                        target: Target::Block(*b),
                    }));
                    edges.push(Edge {
                        guard: Guard::Otherwise,
                        target: Target::Block(*otherwise),
                    });
                }
                IrTerminator::Return => edges.push(leave(ExitKind::Return)),
                IrTerminator::Unreachable => edges.push(leave(ExitKind::Unreachable)),
                IrTerminator::Drop(b) => {
                    edges.push(normal(*b));
                    unwinds = true;
                }
                IrTerminator::Call { target, .. } => {
                    edges.extend(target.map(normal));
                    unwinds = true;
                }
                IrTerminator::Assert {
                    condition, target, ..
                } => {
                    decision = Some(condition.clone());
                    edges.push(normal(*target));
                    unwinds = true;
                    fails = true;
                }
                IrTerminator::Other(kind, _) => match kind {
                    K::Return | K::TailCall | K::CoroutineDrop => {
                        edges.push(leave(ExitKind::Return));
                    }
                    K::Unreachable => edges.push(leave(ExitKind::Unreachable)),
                    K::UnwindResume => edges.push(leave(ExitKind::Resume)),
                    K::UnwindTerminate => edges.push(leave(ExitKind::Terminate)),
                    _ => {
                        let targets = &block.opaque_targets;
                        edges.extend(targets.iter().enumerate().map(|(i, b)| Edge {
                            guard: if targets.len() > 1 {
                                Guard::Chosen(i)
                            } else {
                                Guard::Normal
                            },
                            target: Target::Block(*b),
                        }));
                        unwinds = matches!(kind, K::InlineAsm | K::Call | K::Drop | K::Assert);
                        if targets.is_empty() && !unwinds {
                            edges.push(leave(ExitKind::Opaque));
                        }
                    }
                },
            }
            let unwind_target = match (unwinds, block.unwind) {
                (false, _) => None,
                (true, Some(IrUnwind::Cleanup(b))) => Some(Target::Block(b)),
                (true, Some(IrUnwind::Continue)) => Some(Target::Exit(ExitKind::Resume)),
                (true, Some(IrUnwind::Terminate)) => Some(Target::Exit(ExitKind::Terminate)),
                (true, Some(IrUnwind::Unreachable) | None) => {
                    fails.then_some(Target::Exit(ExitKind::Terminate))
                }
            };
            edges.extend(unwind_target.map(|target| Edge {
                guard: Guard::Unwinds,
                target,
            }));
            if edges.is_empty() {
                edges.push(leave(ExitKind::Unreachable));
            }
            Node {
                decision,
                edges,
                cleanup: block.cleanup,
            }
        })
        .collect();
    Cfg { nodes }
}

/// The control flow of `body`: its graph's dominators, post-dominators and
/// region tree.
#[cfg_attr(
    not(test),
    expect(dead_code, reason = "the Rust lowering (C3) consumes it")
)]
pub(crate) fn control(body: &IrBody) -> Control<IrOperand> {
    analyze(&graph(body))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::control::check::{invariants, simulate};
    use crate::control::{Region, Target};
    use std::path::{Path, PathBuf};

    /// Where the repository keeps MIR dumps, from the crate.
    const DUMPS: [&str; 2] = ["../fixtures", "../examples"];
    /// What a dump's file name ends with.
    const DUMPED: &str = "mir";
    /// Lanes each simulation runs.
    const LANES: usize = 32;
    /// Seeds each simulation runs with.
    const SEEDS: u64 = 4;
    /// Blocks a lane may run, per block of the body.
    const ROUNDS: usize = 4;

    /// Every dump file under `dir`.
    fn dumps(dir: &Path, out: &mut Vec<PathBuf>) {
        let Ok(entries) = std::fs::read_dir(dir) else {
            return;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_dir() {
                dumps(&path, out);
            } else if path.extension().is_some_and(|e| e == DUMPED) {
                out.push(path);
            }
        }
    }

    fn checked(body: &IrBody) -> Control<IrOperand> {
        let cfg = graph(body);
        let control = analyze(&cfg);
        invariants(&cfg, &control);
        for seed in 0..SEEDS {
            simulate(&cfg, &control, LANES, body.blocks.len() * ROUNDS, seed);
        }
        control
    }

    #[test]
    fn every_committed_body_gets_a_checked_region_tree() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR"));
        let mut files = Vec::new();
        for dir in DUMPS {
            dumps(&root.join(dir), &mut files);
        }
        files.sort();
        assert!(!files.is_empty(), "the repository has MIR dumps");
        let (mut bodies, mut blocks, mut loops, mut unwinding) = (0usize, 0usize, 0usize, 0usize);
        for file in &files {
            let text = std::fs::read_to_string(file).expect("a dump reads");
            for body in super::super::parse::bodies(&text) {
                let control = checked(&body);
                bodies += 1;
                blocks += body.blocks.len();
                loops += count_loops(&control.region);
                unwinding += usize::from(has_unwind(&control.region));
            }
        }
        // The dumps have loops and cleanup blocks, so both are exercised.
        assert!(
            loops > 0 && unwinding > 0,
            "loops {loops}, unwinding {unwinding}"
        );
        println!(
            "{} dump files, {bodies} bodies, {blocks} blocks, {loops} loops, {unwinding} with cleanup",
            files.len()
        );
    }

    fn count_loops(region: &Region<IrOperand>) -> usize {
        match region {
            Region::Loop(l) => 1 + count_loops(&l.body),
            Region::Seq(parts) => parts.iter().map(count_loops).sum(),
            Region::If(b) => count_loops(&b.head) + b.arms.iter().map(count_loops).sum::<usize>(),
            Region::Unwind(r) => count_loops(r),
            Region::Block(_) | Region::Dead(_) => 0,
        }
    }

    fn has_unwind(region: &Region<IrOperand>) -> bool {
        match region {
            Region::Unwind(_) => true,
            Region::Seq(parts) => parts.iter().any(has_unwind),
            _ => false,
        }
    }

    #[test]
    fn opaque_terminators_keep_their_edges() {
        use super::super::ir::ir_tests::{PAUSE, TAIL, ZEROS};
        for text in [PAUSE, TAIL, ZEROS] {
            for body in super::super::parse::bodies(text) {
                checked(&body);
            }
        }
        let pause = &super::super::parse::bodies(PAUSE)[0];
        // `asm!(...) -> [return: bb1, unwind unreachable]` goes on to bb1.
        assert_eq!(graph(pause).nodes[0].edges[0].target, Target::Block(1));
        assert_eq!(control(pause).region.blocks(), vec![0, 1]);
    }

    #[test]
    fn cleanup_blocks_and_unwind_edges_are_read() {
        let text = "// MIR for `f` before ElaborateBoxDerefs

fn f() -> () {
    let mut _0: ();

    bb0: {
        _0 = g() -> [return: bb1, unwind: bb2];
    }

    bb1: {
        return;
    }

    bb2 (cleanup): {
        resume;
    }
}
";
        let body = &super::super::parse::bodies(text)[0];
        assert!(body.blocks[2].cleanup && !body.blocks[0].cleanup);
        assert_eq!(body.blocks[0].unwind, Some(IrUnwind::Cleanup(2)));
        let control = checked(body);
        assert_eq!(
            control.region,
            Region::Seq(vec![
                Region::Block(0),
                Region::Block(1),
                Region::Unwind(Box::new(Region::Block(2))),
            ])
        );
    }
}
