//! Control flow as predicates: a body's control-flow graph, from any front
//! end, made into a region tree that a lowering to lane rules runs under
//! per-lane predicates (plan.md, pipeline step 2; completeness.md L5, C3).
//!
//! The analysis is language-neutral. A front end describes a body as a
//! [`Cfg`]: blocks, each with its out-edges and what guards each edge.
//! [`analyze`] answers with the dominators and post-dominators of every
//! block and a [`Region`] tree in which every block appears exactly once.
//!
//! # What the tree means
//!
//! Every lane carries a predicate per edge: whether it took that edge.
//!
//! * The function's entry is a virtual edge into block 0, taken by every
//!   lane of the call.
//! * [`Region::Block`] runs its block for the lanes on any edge into it
//!   (the block's *reach*: the disjunction of its in-edges' predicates),
//!   then sets each out-edge's predicate, for every lane, to the block's
//!   reach and the edge's [`Guard`]. Lanes outside the reach keep their
//!   values.
//! * [`Region::Seq`] runs its parts in order. The order puts every edge's
//!   source before its target, except a loop's continue edges, so a block
//!   reads only predicates already written.
//! * [`Region::If`] runs its head, then its arms in order. Its join is the
//!   head's immediate post-dominator: there its lanes are together again.
//!   An arm no lane enters may be skipped.
//! * [`Region::Loop`] is a masked loop. On the first iteration a header's
//!   reach is its in-edges from outside the loop; the body runs; the lanes
//!   on a continue edge go round again, with a header's reach now the
//!   continue edges into it. Each exit edge's predicate is the disjunction
//!   over all iterations (a lane takes an exit once, then is inactive in
//!   the loop). The loop runs while any lane is on a continue edge;
//!   inactive lanes keep their values.
//! * [`Region::Unwind`] holds the blocks that only unwinding reaches. It
//!   runs after the normal flow; its blocks are entered only through
//!   [`Guard::Unwinds`] edges, so they run exactly for the lanes whose
//!   unwinding predicate is set.
//! * [`Region::Dead`] holds the blocks no path from the entry reaches: they
//!   never run.
//!
//! # How the tree is made
//!
//! The blocks reached from the entry without unwinding make the normal
//! flow; the rest of the reached blocks the unwinding flow. (If a block
//! only unwinding reaches has an edge back into the normal flow, which MIR
//! never has, the two are one flow.) Each flow is structured alike:
//!
//! 1. Its loops are its strongly connected components (Tarjan). A
//!    component's entries are the blocks entered from outside it. With one
//!    entry it is a natural loop: the entry, its header, dominates it, and
//!    its back edges are the edges into the header from inside. With more
//!    it is irreducible, and becomes a dispatch loop whose headers are all
//!    its entries: the continue edges into each header are a per-lane
//!    "next block" column, and the loop is a masked loop over a switch on
//!    it. Both are [`Loop`]; with its continue edges cut, a loop's body is
//!    structured again, so inner loops nest. This is total: every cycle
//!    passes a header, so each cut leaves a smaller graph.
//! 2. With each loop one node, the flow is acyclic. Its dominator tree
//!    (Cooper, Harvey and Kennedy's iterative algorithm, over a virtual
//!    root when the flow has several entries) orders it: a node, then its
//!    dominator children in reverse postorder. Any edge into a subtree
//!    enters at the subtree's root, so this order puts every edge's source
//!    first. A node that branches becomes an [`If`] whose arms are its
//!    children, but for its immediate post-dominator, which follows it.
//!
//! Post-dominance, for joins, leaves out unwind edges: a call that may
//! unwind does not split the normal flow, and its lanes that unwind leave
//! for the unwinding flow. A block from which no path leaves (an endless
//! loop) is given a virtual edge to the exit, so every block has an
//! immediate post-dominator.

/// A block: its index in [`Cfg::nodes`]. Block 0 is the entry.
pub type BlockId = usize;

/// Where an edge goes.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum Target {
    /// A block of the body. One the body does not have is read as
    /// [`ExitKind::Opaque`].
    Block(BlockId),
    /// Out of the body: the virtual exit.
    Exit(ExitKind),
}

/// How control leaves the body.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum ExitKind {
    /// The body returns (a tail call returns its callee's result).
    Return,
    /// Control cannot get here.
    Unreachable,
    /// Unwinding goes on in the caller.
    Resume,
    /// The process aborts.
    Terminate,
    /// A way out the front end does not read, or a block the body does not
    /// have: the lowering reports it.
    Opaque,
}

/// Which lanes of a block's reach take an edge.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Guard {
    /// Every lane that does not unwind: the block's one way on.
    Normal,
    /// The lanes whose decision equals the value: a switch's arm.
    Equals(i128),
    /// The lanes whose decision equals none of the switch's values.
    Otherwise,
    /// The lanes that unwind in the block's terminator (a call or drop that
    /// panics, an assert that fails).
    Unwinds,
    /// The lanes for which a terminator the front end keeps opaque chooses
    /// its `n`th edge (a yield's resume or drop, an `asm goto` label).
    Chosen(usize),
}

impl Guard {
    /// Whether the edge is taken by unwinding.
    pub fn unwinds(self) -> bool {
        self == Self::Unwinds
    }
}

/// An edge: which lanes take it, and where it goes.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct Edge {
    pub guard: Guard,
    pub target: Target,
}

/// A block as control flow sees it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Node<C> {
    /// What the block's edges decide on: a switch's operand, or an
    /// assert's condition (whose failing lanes unwind).
    pub decision: Option<C>,
    /// The block's out-edges, in the terminator's order.
    pub edges: Vec<Edge>,
    /// Whether the front end marks the block as cleanup.
    pub cleanup: bool,
}

/// A body's control-flow graph. Block 0 is the entry.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Cfg<C> {
    pub nodes: Vec<Node<C>>,
}

/// An edge: its source block and its index among the block's edges.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct EdgeId {
    pub from: BlockId,
    pub index: usize,
}

impl<C> Cfg<C> {
    /// The edge an id names.
    pub fn edge(&self, id: EdgeId) -> &Edge {
        &self.nodes[id.from].edges[id.index]
    }

    /// Every edge, with its id, in block order.
    pub fn edges(&self) -> impl Iterator<Item = (EdgeId, &Edge)> {
        self.nodes.iter().enumerate().flat_map(|(from, node)| {
            node.edges
                .iter()
                .enumerate()
                .map(move |(index, edge)| (EdgeId { from, index }, edge))
        })
    }

    /// The block an edge goes to, if it goes to a block the body has.
    pub fn block(&self, target: Target) -> Option<BlockId> {
        match target {
            Target::Block(b) if b < self.nodes.len() => Some(b),
            _ => None,
        }
    }

    /// The edges into each block.
    pub fn predecessors(&self) -> Vec<Vec<EdgeId>> {
        let mut preds = vec![Vec::new(); self.nodes.len()];
        for (id, edge) in self.edges() {
            if let Some(to) = self.block(edge.target) {
                preds[to].push(id);
            }
        }
        preds
    }
}

/// A part of a body, as the lanes run it (see the module's documentation).
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Region<C> {
    /// One block.
    Block(BlockId),
    /// Parts in order.
    Seq(Vec<Region<C>>),
    /// A branch and what runs before its lanes reconverge.
    If(Box<If<C>>),
    /// A masked loop.
    Loop(Box<Loop<C>>),
    /// The blocks that run only while unwinding.
    Unwind(Box<Region<C>>),
    /// Blocks that never run.
    Dead(Vec<BlockId>),
}

/// A branch: the head, whose lanes part, and the arms they part into.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct If<C> {
    /// The block or loop whose edges part the lanes.
    pub head: Region<C>,
    /// What parts them.
    pub condition: Condition<C>,
    /// The head's dominator children that do not post-dominate it, in an
    /// order that puts every edge's source first. Each is entered through
    /// the edges into its first block, from the head or an earlier arm.
    pub arms: Vec<Region<C>>,
    /// Where the lanes reconverge: the head's immediate post-dominator.
    pub join: Join,
}

/// What parts an [`If`]'s lanes.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Condition<C> {
    /// The value of the head block's decision.
    Value(C),
    /// The choice of a terminator the front end keeps opaque.
    Chosen,
    /// Which exit of the head loop a lane left by: each exit's predicate.
    LoopExit,
    /// Whether a lane unwinds.
    Unwinding,
}

/// Where an [`If`]'s lanes reconverge.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Join {
    /// At a block, the next part of the enclosing sequence when the head
    /// dominates it.
    Block(BlockId),
    /// At a loop, entered by its headers.
    Loop(Vec<BlockId>),
    /// Only where the enclosing region ends: at the next iteration of the
    /// loop it is in, or out of the body.
    End,
}

/// A masked loop.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Loop<C> {
    /// The blocks a lane enters the loop at, ascending. One for a natural
    /// loop; several for an irreducible one, run as a dispatch loop.
    pub headers: Vec<BlockId>,
    /// The loop's blocks, its continue edges cut: each header before the
    /// blocks it reaches.
    pub body: Region<C>,
    /// The edges from inside the loop to a header: the back edges.
    pub continues: Vec<EdgeId>,
    /// The edges from inside the loop to anywhere outside it.
    pub exits: Vec<LoopExit>,
}

/// An edge out of a loop.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct LoopExit {
    pub edge: EdgeId,
    pub target: Target,
}

/// A block's immediate post-dominator.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PostDominator {
    Block(BlockId),
    /// The virtual exit, which every way out of the body joins.
    Exit,
}

/// The control flow of a body.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Control<C> {
    /// The body as the lanes run it.
    pub region: Region<C>,
    /// Each block's immediate dominator, over every edge; `None` for the
    /// entry and for a block no path reaches.
    pub dominators: Vec<Option<BlockId>>,
    /// Each block's immediate post-dominator, over every edge, with every
    /// way out joined at the virtual exit; `None` for a block no path
    /// reaches.
    pub post_dominators: Vec<Option<PostDominator>>,
}

impl<C> Region<C> {
    /// The region's blocks, in the order it runs them.
    pub fn blocks(&self) -> Vec<BlockId> {
        let mut out = Vec::new();
        self.collect(&mut out);
        out
    }

    fn collect(&self, out: &mut Vec<BlockId>) {
        match self {
            Self::Block(b) => out.push(*b),
            Self::Seq(parts) => parts.iter().for_each(|p| p.collect(out)),
            Self::If(branch) => {
                branch.head.collect(out);
                branch.arms.iter().for_each(|a| a.collect(out));
            }
            Self::Loop(l) => l.body.collect(out),
            Self::Unwind(r) => r.collect(out),
            Self::Dead(blocks) => out.extend(blocks),
        }
    }
}

/// The parts made one sequence: nested sequences flattened, and one part
/// alone itself.
fn seq<C>(parts: Vec<Region<C>>) -> Region<C> {
    let mut flat = Vec::new();
    for part in parts {
        match part {
            Region::Seq(inner) => flat.extend(inner),
            other => flat.push(other),
        }
    }
    if flat.len() == 1 {
        flat.remove(0)
    } else {
        Region::Seq(flat)
    }
}

/// The control flow of `cfg`: its dominators, post-dominators and region
/// tree. Total: every graph has one, and every block is in the tree once.
pub fn analyze<C: Clone>(cfg: &Cfg<C>) -> Control<C> {
    let n = cfg.nodes.len();
    if n == 0 {
        return Control {
            region: Region::Seq(Vec::new()),
            dominators: Vec::new(),
            post_dominators: Vec::new(),
        };
    }
    let entry = [0];
    let reachable = reach(cfg, &entry, |_| true);
    let normal = reach(cfg, &entry, |e| !e.guard.unwinds());
    let unwinding: Vec<bool> = (0..n).map(|b| reachable[b] && !normal[b]).collect();
    // The unwinding flow runs after the normal flow, so it may not lead
    // back into it.
    let layered = !cfg
        .edges()
        .any(|(id, e)| unwinding[id.from] && cfg.block(e.target).is_some_and(|to| normal[to]));
    let first = if layered { normal } else { reachable.clone() };
    let members = |set: &[bool]| (0..n).filter(|b| set[*b]).collect::<Vec<_>>();
    let builder = Builder { cfg };
    let mut parts = vec![builder.structure(&members(&first), &entry, false)];
    if layered {
        let rest = members(&unwinding);
        if !rest.is_empty() {
            let preds = cfg.predecessors();
            let roots: Vec<BlockId> = rest
                .iter()
                .copied()
                .filter(|&b| preds[b].iter().any(|p| first[p.from]))
                .collect();
            parts.push(Region::Unwind(Box::new(
                builder.structure(&rest, &roots, false),
            )));
        }
    }
    let dead: Vec<BlockId> = (0..n).filter(|b| !reachable[*b]).collect();
    if !dead.is_empty() {
        parts.push(Region::Dead(dead));
    }
    let (dominators, post_dominators) = dominance(cfg);
    Control {
        region: seq(parts),
        dominators,
        post_dominators,
    }
}

/// The blocks reached from `roots` along the edges `follow` keeps.
fn reach<C>(cfg: &Cfg<C>, roots: &[BlockId], follow: impl Fn(&Edge) -> bool) -> Vec<bool> {
    let mut seen = vec![false; cfg.nodes.len()];
    let mut work: Vec<BlockId> = roots.to_vec();
    while let Some(b) = work.pop() {
        if std::mem::replace(&mut seen[b], true) {
            continue;
        }
        for e in cfg.nodes[b].edges.iter().filter(|e| follow(e)) {
            if let Some(to) = cfg.block(e.target) {
                if !seen[to] {
                    work.push(to);
                }
            }
        }
    }
    seen
}

/// The immediate dominators and post-dominators of every block, over every
/// edge.
fn dominance<C>(cfg: &Cfg<C>) -> (Vec<Option<BlockId>>, Vec<Option<PostDominator>>) {
    let n = cfg.nodes.len();
    let succ: Vec<Vec<usize>> = cfg
        .nodes
        .iter()
        .map(|node| {
            node.edges
                .iter()
                .filter_map(|e| cfg.block(e.target))
                .collect()
        })
        .collect();
    let dominators = immediate_dominators(&succ, 0);
    // The virtual exit is node `n`; every way out of the body joins it.
    let exit = n;
    let mut to_exit: Vec<Vec<usize>> = cfg
        .nodes
        .iter()
        .enumerate()
        .map(|(b, node)| {
            let mut out = succ[b].clone();
            if node.edges.iter().any(|e| cfg.block(e.target).is_none()) || node.edges.is_empty() {
                out.push(exit);
            }
            out
        })
        .collect();
    to_exit.push(Vec::new());
    let order = reverse_postorder(&succ, &[0]);
    connect_to_exit(&mut to_exit, exit, &order);
    let ipdom = immediate_dominators(&reverse(&to_exit), exit);
    let reachable = reach(cfg, &[0], |_| true);
    let post_dominators = (0..n)
        .map(|b| {
            reachable[b].then(|| match ipdom[b] {
                Some(p) if p != exit => PostDominator::Block(p),
                _ => PostDominator::Exit,
            })
        })
        .collect();
    (dominators, post_dominators)
}

/// Gives every node of `order` from which no path reaches `exit` a virtual
/// edge to it: the latest such node in `order`, again until none is left,
/// so that an endless loop leaves from its latest block.
fn connect_to_exit(succ: &mut [Vec<usize>], exit: usize, order: &[usize]) {
    let preds = reverse(succ);
    let mut reaches = vec![false; succ.len()];
    let mark = |from: usize, reaches: &mut Vec<bool>| {
        let mut work = vec![from];
        while let Some(v) = work.pop() {
            if std::mem::replace(&mut reaches[v], true) {
                continue;
            }
            work.extend(preds[v].iter().copied().filter(|p| !reaches[*p]));
        }
    };
    mark(exit, &mut reaches);
    for &v in order.iter().rev() {
        if !reaches[v] {
            succ[v].push(exit);
            mark(v, &mut reaches);
        }
    }
}

/// The graph with every edge turned round.
fn reverse(succ: &[Vec<usize>]) -> Vec<Vec<usize>> {
    let mut preds = vec![Vec::new(); succ.len()];
    for (v, out) in succ.iter().enumerate() {
        for &w in out {
            preds[w].push(v);
        }
    }
    preds
}

/// The nodes reached from `roots`, in reverse postorder of a depth-first
/// search that follows each node's successors last first, so that the
/// order keeps the successors' own order where the edges allow.
fn reverse_postorder(succ: &[Vec<usize>], roots: &[usize]) -> Vec<usize> {
    let mut seen = vec![false; succ.len()];
    let mut post = Vec::new();
    for &root in roots {
        if std::mem::replace(&mut seen[root], true) {
            continue;
        }
        let mut stack = vec![(root, 0usize)];
        while let Some((v, next)) = stack.last_mut() {
            match succ[*v].iter().rev().nth(*next) {
                Some(&w) => {
                    *next += 1;
                    if !std::mem::replace(&mut seen[w], true) {
                        stack.push((w, 0));
                    }
                }
                None => {
                    post.push(*v);
                    stack.pop();
                }
            }
        }
    }
    post.reverse();
    post
}

/// Each node's immediate dominator from `root` (Cooper, Harvey and
/// Kennedy, "A Simple, Fast Dominance Algorithm"): `None` for the root and
/// for a node `root` does not reach.
fn immediate_dominators(succ: &[Vec<usize>], root: usize) -> Vec<Option<usize>> {
    let order = reverse_postorder(succ, &[root]);
    let mut index = vec![None; succ.len()];
    for (i, &v) in order.iter().enumerate() {
        index[v] = Some(i);
    }
    let preds = reverse(succ);
    let mut idom: Vec<Option<usize>> = vec![None; succ.len()];
    idom[root] = Some(root);
    let intersect = |idom: &[Option<usize>], mut a: usize, mut b: usize| {
        while a != b {
            while index[a] > index[b] {
                a = idom[a].expect("a processed node has a dominator");
            }
            while index[b] > index[a] {
                b = idom[b].expect("a processed node has a dominator");
            }
        }
        a
    };
    let mut changed = true;
    while changed {
        changed = false;
        for &v in order.iter().skip(1) {
            let mut new = None;
            for &p in &preds[v] {
                if idom[p].is_some() {
                    new = Some(match new {
                        None => p,
                        Some(q) => intersect(&idom, p, q),
                    });
                }
            }
            if new != idom[v] {
                idom[v] = new;
                changed = true;
            }
        }
    }
    idom[root] = None;
    idom
}

/// The strongly connected components (Tarjan, without recursion): each
/// node's component, and the components' count.
fn components(succ: &[Vec<usize>]) -> (Vec<usize>, usize) {
    let n = succ.len();
    let mut index: Vec<Option<usize>> = vec![None; n];
    let mut low = vec![0usize; n];
    let mut on_stack = vec![false; n];
    let mut stack = Vec::new();
    let mut comp = vec![0usize; n];
    let (mut next, mut count) = (0usize, 0usize);
    for start in 0..n {
        if index[start].is_some() {
            continue;
        }
        let mut work = vec![(start, 0usize)];
        index[start] = Some(next);
        low[start] = next;
        next += 1;
        stack.push(start);
        on_stack[start] = true;
        while let Some(&mut (v, ref mut i)) = work.last_mut() {
            if let Some(&w) = succ[v].get(*i) {
                *i += 1;
                match index[w] {
                    None => {
                        index[w] = Some(next);
                        low[w] = next;
                        next += 1;
                        stack.push(w);
                        on_stack[w] = true;
                        work.push((w, 0));
                    }
                    Some(iw) if on_stack[w] => low[v] = low[v].min(iw),
                    Some(_) => {}
                }
                continue;
            }
            work.pop();
            if let Some(&(u, _)) = work.last() {
                low[u] = low[u].min(low[v]);
            }
            if Some(low[v]) == index[v] {
                while let Some(w) = stack.pop() {
                    on_stack[w] = false;
                    comp[w] = count;
                    if w == v {
                        break;
                    }
                }
                count += 1;
            }
        }
    }
    (comp, count)
}

/// Makes region trees from one graph.
struct Builder<'a, C> {
    cfg: &'a Cfg<C>,
}

/// One region being structured: its members, made acyclic by taking each
/// loop as one node, with the dominator and post-dominator trees of that.
struct Flow {
    /// Each condensed node's blocks, ascending.
    members: Vec<Vec<BlockId>>,
    /// Whether a node is a loop.
    looping: Vec<bool>,
    /// Each loop node's headers, ascending.
    headers: Vec<Vec<BlockId>>,
    /// Each node's dominator children, in reverse postorder.
    children: Vec<Vec<usize>>,
    /// Each node's immediate post-dominator; `None` for the region's end.
    ipdom: Vec<Option<usize>>,
    /// The region's root nodes.
    roots: Vec<usize>,
    /// The condensed node of each block, where the block is a member.
    node_of: Vec<Option<usize>>,
}

impl<C: Clone> Builder<'_, C> {
    /// The region of `blocks`, entered at `roots`. In a loop's body
    /// (`body`) the edges into the roots are its continue edges, and are
    /// cut.
    fn structure(&self, blocks: &[BlockId], roots: &[BlockId], body: bool) -> Region<C> {
        let cfg = self.cfg;
        let n = cfg.nodes.len();
        let mut local: Vec<Option<usize>> = vec![None; n];
        for (i, &b) in blocks.iter().enumerate() {
            local[b] = Some(i);
        }
        let mut is_root = vec![false; n];
        for &r in roots {
            is_root[r] = true;
        }
        // An edge inside the region: to a member, and not a cut edge.
        let inside = |e: &Edge| {
            cfg.block(e.target)
                .filter(|to| !(body && is_root[*to]))
                .and_then(|to| local[to])
        };
        let succ: Vec<Vec<usize>> = blocks
            .iter()
            .map(|&b| cfg.nodes[b].edges.iter().filter_map(inside).collect())
            .collect();
        let (comp, count) = components(&succ);
        let mut members = vec![Vec::new(); count];
        // A component loops when it has two blocks, or one with an edge to
        // itself.
        let mut looping = vec![false; count];
        for (i, &b) in blocks.iter().enumerate() {
            members[comp[i]].push(b);
            looping[comp[i]] |= succ[i].contains(&i);
        }
        for (c, m) in members.iter().enumerate() {
            looping[c] |= m.len() > 1;
        }
        let mut node_of = vec![None; n];
        for (i, &b) in blocks.iter().enumerate() {
            node_of[b] = Some(comp[i]);
        }
        // A loop's entries: its region roots, and its blocks with an edge
        // from elsewhere.
        let preds = cfg.predecessors();
        let headers: Vec<Vec<BlockId>> = (0..count)
            .map(|c| {
                if !looping[c] {
                    return Vec::new();
                }
                members[c]
                    .iter()
                    .copied()
                    .filter(|&b| is_root[b] || preds[b].iter().any(|p| node_of[p.from] != Some(c)))
                    .collect()
            })
            .collect();
        // The condensed graph, with a virtual root after the nodes when the
        // region has several.
        let mut csucc: Vec<Vec<usize>> = vec![Vec::new(); count];
        for (i, out) in succ.iter().enumerate() {
            for &w in out {
                let (c, d) = (comp[i], comp[w]);
                if c != d && !csucc[c].contains(&d) {
                    csucc[c].push(d);
                }
            }
        }
        let mut root_nodes: Vec<usize> = Vec::new();
        for &r in roots {
            if let Some(c) = node_of[r] {
                if !root_nodes.contains(&c) {
                    root_nodes.push(c);
                }
            }
        }
        // A node the roots do not reach is a root too, so the tree is total.
        let reached = reverse_postorder(&csucc, &root_nodes);
        let mut seen = vec![false; count];
        reached.iter().for_each(|&c| seen[c] = true);
        root_nodes.extend((0..count).filter(|c| !seen[*c]));
        let virtual_root = (root_nodes.len() != 1).then_some(count);
        let mut graph = csucc.clone();
        let top = match virtual_root {
            Some(v) => {
                graph.push(root_nodes.clone());
                v
            }
            None => root_nodes[0],
        };
        let order = reverse_postorder(&graph, &[top]);
        let mut rank = vec![0usize; graph.len()];
        order.iter().enumerate().for_each(|(i, &v)| rank[v] = i);
        let idom = immediate_dominators(&graph, top);
        let mut children = vec![Vec::new(); graph.len()];
        for &v in &order {
            if let Some(d) = idom[v] {
                children[d].push(v);
            }
        }
        // Post-dominance over the edges that do not unwind; every edge out
        // of the region, and every cut edge, goes to the region's end.
        let end = count;
        let mut pdom: Vec<Vec<usize>> = vec![Vec::new(); count + 1];
        for (c, out) in pdom.iter_mut().enumerate().take(count) {
            for &b in &members[c] {
                for e in cfg.nodes[b].edges.iter().filter(|e| !e.guard.unwinds()) {
                    let to = match inside(e) {
                        Some(w) if comp[w] == c => continue,
                        Some(w) => comp[w],
                        None => end,
                    };
                    if !out.contains(&to) {
                        out.push(to);
                    }
                }
            }
        }
        let corder: Vec<usize> = order.iter().copied().filter(|&v| v < count).collect();
        connect_to_exit(&mut pdom, end, &corder);
        let post = immediate_dominators(&reverse(&pdom), end);
        let ipdom = (0..count).map(|c| post[c].filter(|&p| p != end)).collect();
        let flow = Flow {
            members,
            looping,
            headers,
            children,
            ipdom,
            roots: root_nodes,
            node_of,
        };
        match virtual_root {
            Some(v) => seq(flow.children[v]
                .iter()
                .map(|&c| self.emit(&flow, c))
                .collect()),
            None => self.emit(&flow, flow.roots[0]),
        }
    }

    /// The region from node `start` down its dominator subtree: the node,
    /// a branch into its other children, then its immediate post-dominator
    /// when that is its last child, and so on along the post-dominators.
    fn emit(&self, flow: &Flow, start: usize) -> Region<C> {
        let mut parts = Vec::new();
        let mut current = start;
        loop {
            let head = self.node(flow, current);
            let children = &flow.children[current];
            let join = children
                .last()
                .copied()
                .filter(|&j| flow.ipdom[current] == Some(j));
            let arms: Vec<usize> = children
                .iter()
                .copied()
                .filter(|&c| Some(c) != join)
                .collect();
            if arms.is_empty() && !self.branches(flow, current) {
                parts.push(head);
            } else {
                parts.push(Region::If(Box::new(If {
                    head,
                    condition: self.condition(flow, current),
                    arms: arms.iter().map(|&a| self.emit(flow, a)).collect(),
                    join: match flow.ipdom[current] {
                        None => Join::End,
                        Some(j) if flow.looping[j] => Join::Loop(flow.headers[j].clone()),
                        Some(j) => Join::Block(flow.members[j][0]),
                    },
                })));
            }
            match join {
                Some(j) => current = j,
                None => break,
            }
        }
        seq(parts)
    }

    /// A condensed node alone: its block, or its loop.
    fn node(&self, flow: &Flow, c: usize) -> Region<C> {
        if !flow.looping[c] {
            return Region::Block(flow.members[c][0]);
        }
        let headers = flow.headers[c].clone();
        let mut continues = Vec::new();
        let mut exits = Vec::new();
        for &b in &flow.members[c] {
            for (index, e) in self.cfg.nodes[b].edges.iter().enumerate() {
                let edge = EdgeId { from: b, index };
                match self.cfg.block(e.target) {
                    Some(to) if flow.node_of[to] == Some(c) => {
                        if headers.contains(&to) {
                            continues.push(edge);
                        }
                    }
                    _ => exits.push(LoopExit {
                        edge,
                        target: e.target,
                    }),
                }
            }
        }
        Region::Loop(Box::new(Loop {
            body: self.structure(&flow.members[c], &headers, true),
            headers,
            continues,
            exits,
        }))
    }

    /// The ways on from a node that do not unwind, once each.
    fn ways(&self, flow: &Flow, c: usize) -> Vec<Target> {
        let mut out: Vec<Target> = Vec::new();
        for &b in &flow.members[c] {
            for e in self.cfg.nodes[b]
                .edges
                .iter()
                .filter(|e| !e.guard.unwinds())
            {
                let inner = self.cfg.block(e.target).and_then(|to| flow.node_of[to]) == Some(c);
                if !(flow.looping[c] && inner) && !out.contains(&e.target) {
                    out.push(e.target);
                }
            }
        }
        out
    }

    /// Whether a node parts its lanes without unwinding.
    fn branches(&self, flow: &Flow, c: usize) -> bool {
        self.ways(flow, c).len() > 1
    }

    /// What parts a branching node's lanes.
    fn condition(&self, flow: &Flow, c: usize) -> Condition<C> {
        if flow.looping[c] {
            return Condition::LoopExit;
        }
        let node = &self.cfg.nodes[flow.members[c][0]];
        match &node.decision {
            Some(d) => Condition::Value(d.clone()),
            None if self.branches(flow, c) => Condition::Chosen,
            None => Condition::Unwinding,
        }
    }
}

/// Checks of a region tree against its graph, for this module's tests and
/// the front ends'.
#[cfg(test)]
pub(crate) mod check {
    use super::*;
    use std::collections::HashMap;
    use std::hash::{DefaultHasher, Hash, Hasher};

    /// A loop of the tree, with its blocks.
    struct Seen {
        members: Vec<bool>,
        headers: Vec<BlockId>,
        continues: Vec<EdgeId>,
        exits: Vec<EdgeId>,
    }

    fn loops<C>(region: &Region<C>, n: usize, out: &mut Vec<Seen>) {
        match region {
            Region::Block(_) | Region::Dead(_) => {}
            Region::Seq(parts) => parts.iter().for_each(|p| loops(p, n, out)),
            Region::If(branch) => {
                loops(&branch.head, n, out);
                branch.arms.iter().for_each(|a| loops(a, n, out));
            }
            Region::Unwind(r) => loops(r, n, out),
            Region::Loop(l) => {
                let mut members = vec![false; n];
                l.body.blocks().into_iter().for_each(|b| members[b] = true);
                out.push(Seen {
                    members,
                    headers: l.headers.clone(),
                    continues: l.continues.clone(),
                    exits: l.exits.iter().map(|x| x.edge).collect(),
                });
                loops(&l.body, n, out);
            }
        }
    }

    /// Marks the blocks of every `Unwind` and every `Dead` region.
    fn marked<C>(region: &Region<C>, unwind: &mut [bool], dead: &mut [bool], inside: bool) {
        match region {
            Region::Block(b) => unwind[*b] |= inside,
            Region::Dead(blocks) => blocks.iter().for_each(|b| dead[*b] = true),
            Region::Seq(parts) => parts.iter().for_each(|p| marked(p, unwind, dead, inside)),
            Region::If(branch) => {
                marked(&branch.head, unwind, dead, inside);
                branch
                    .arms
                    .iter()
                    .for_each(|a| marked(a, unwind, dead, inside));
            }
            Region::Unwind(r) => marked(r, unwind, dead, true),
            Region::Loop(l) => marked(&l.body, unwind, dead, inside),
        }
    }

    /// Panics unless every block is in the tree once and every edge is
    /// accounted for: a continue edge of exactly the loop it goes round, an
    /// exit of exactly the loops it leaves, and otherwise from an earlier
    /// block to a later one; no edge enters a loop but at a header, and
    /// only unwind edges enter the unwinding flow.
    pub(crate) fn invariants<C>(cfg: &Cfg<C>, control: &Control<C>) {
        let n = cfg.nodes.len();
        let order = control.region.blocks();
        let mut sorted = order.clone();
        sorted.sort_unstable();
        assert_eq!(sorted, (0..n).collect::<Vec<_>>(), "every block once");
        let mut pos = vec![0usize; n];
        order.iter().enumerate().for_each(|(i, &b)| pos[b] = i);
        let mut seen = Vec::new();
        loops(&control.region, n, &mut seen);
        let (mut unwind, mut dead) = (vec![false; n], vec![false; n]);
        marked(&control.region, &mut unwind, &mut dead, false);
        let mut counts = vec![(0usize, 0usize); seen.len()];
        for (id, e) in cfg.edges() {
            if dead[id.from] {
                continue;
            }
            let to = cfg.block(e.target);
            let mut continues = false;
            for (l, count) in seen.iter().zip(counts.iter_mut()) {
                let inside = l.members[id.from];
                let round = inside && to.is_some_and(|t| l.headers.contains(&t));
                assert_eq!(l.continues.contains(&id), round, "continue {id:?}");
                let leaves = inside && !to.is_some_and(|t| l.members[t]);
                assert_eq!(l.exits.contains(&id), leaves, "exit {id:?}");
                if let Some(t) = to {
                    if l.members[t] && !l.headers.contains(&t) {
                        assert!(inside, "edge {id:?} enters a loop at a header");
                    }
                }
                count.0 += usize::from(round);
                count.1 += usize::from(leaves);
                continues |= round;
            }
            if let Some(t) = to {
                assert!(!dead[t], "a live edge into a dead block");
                if !continues {
                    assert!(pos[id.from] < pos[t], "edge {id:?} runs forward");
                }
                if unwind[t] && !unwind[id.from] {
                    assert!(e.guard.unwinds(), "only unwinding enters cleanup");
                }
            }
        }
        for (l, count) in seen.iter().zip(&counts) {
            assert_eq!((l.continues.len(), l.exits.len()), *count, "each edge once");
        }
    }

    /// Which edge lane `lane` takes on its `visit`th run of `block`.
    fn choose(seed: u64, lane: usize, block: BlockId, visit: usize, ways: usize) -> usize {
        let mut h = DefaultHasher::new();
        (seed, lane, block, visit).hash(&mut h);
        usize::try_from(h.finish() % u64::try_from(ways).expect("fits")).expect("fits")
    }

    /// The blocks one lane runs on its own, at most `fuel` of them.
    fn scalar<C>(cfg: &Cfg<C>, seed: u64, lane: usize, mut fuel: usize) -> Vec<BlockId> {
        let mut visits = vec![0usize; cfg.nodes.len()];
        let mut out = Vec::new();
        let mut current = (!cfg.nodes.is_empty()).then_some(0);
        while let Some(b) = current {
            if fuel == 0 {
                break;
            }
            fuel -= 1;
            out.push(b);
            let edges = &cfg.nodes[b].edges;
            if edges.is_empty() {
                break;
            }
            let i = choose(seed, lane, b, visits[b], edges.len());
            visits[b] += 1;
            current = cfg.block(edges[i].target);
        }
        out
    }

    /// Lanes running a region tree under predicates, as the module's
    /// documentation says. Every region runs, even with no lane active.
    struct Lanes<'a, C> {
        cfg: &'a Cfg<C>,
        seed: u64,
        preds: Vec<Vec<EdgeId>>,
        fuel: Vec<usize>,
        visits: Vec<Vec<usize>>,
        trace: Vec<Vec<BlockId>>,
        /// Each edge's predicate, per lane.
        taken: HashMap<EdgeId, Vec<bool>>,
        /// The virtual edge into block 0.
        start: Vec<bool>,
        /// The reach of each header of a running loop, this iteration.
        headers: HashMap<BlockId, Vec<bool>>,
    }

    impl<C> Lanes<'_, C> {
        /// The lanes on any of `edges` into `to`.
        fn any(&self, edges: &[EdgeId], to: BlockId) -> Vec<bool> {
            let mut out = if to == 0 {
                self.start.clone()
            } else {
                vec![false; self.fuel.len()]
            };
            for e in edges {
                if let Some(t) = self.taken.get(e) {
                    out.iter_mut().zip(t).for_each(|(o, t)| *o |= t);
                }
            }
            out
        }

        fn run(&mut self, region: &Region<C>) {
            match region {
                Region::Block(b) => self.block(*b),
                Region::Seq(parts) => parts.iter().for_each(|p| self.run(p)),
                Region::If(branch) => {
                    self.run(&branch.head);
                    branch.arms.iter().for_each(|a| self.run(a));
                }
                Region::Unwind(r) => self.run(r),
                Region::Dead(_) => {}
                Region::Loop(l) => self.repeat(l),
            }
        }

        fn block(&mut self, b: BlockId) {
            let reach = match self.headers.get(&b) {
                Some(r) => r.clone(),
                None => self.any(&self.preds[b], b),
            };
            let edges = &self.cfg.nodes[b].edges;
            let mut out = vec![vec![false; reach.len()]; edges.len()];
            for (lane, &on) in reach.iter().enumerate() {
                if !on || self.fuel[lane] == 0 {
                    continue;
                }
                self.fuel[lane] -= 1;
                self.trace[lane].push(b);
                if edges.is_empty() {
                    continue;
                }
                let i = choose(self.seed, lane, b, self.visits[lane][b], edges.len());
                self.visits[lane][b] += 1;
                out[i][lane] = true;
            }
            for (index, t) in out.into_iter().enumerate() {
                self.taken.insert(EdgeId { from: b, index }, t);
            }
        }

        fn repeat(&mut self, l: &Loop<C>) {
            let preds = self.preds.clone();
            let into = |h: BlockId, continuing: bool| -> Vec<EdgeId> {
                preds[h]
                    .iter()
                    .copied()
                    .filter(|e| l.continues.contains(e) == continuing)
                    .collect()
            };
            let mut current: Vec<Vec<bool>> = l
                .headers
                .iter()
                .map(|&h| self.any(&into(h, false), h))
                .collect();
            let lanes = self.fuel.len();
            let mut exits: Vec<Vec<bool>> = vec![vec![false; lanes]; l.exits.len()];
            loop {
                for (&h, r) in l.headers.iter().zip(&current) {
                    self.headers.insert(h, r.clone());
                }
                self.run(&l.body);
                for h in &l.headers {
                    self.headers.remove(h);
                }
                for (acc, x) in exits.iter_mut().zip(&l.exits) {
                    if let Some(t) = self.taken.get(&x.edge) {
                        acc.iter_mut().zip(t).for_each(|(a, t)| *a |= t);
                    }
                }
                current = l
                    .headers
                    .iter()
                    .map(|&h| {
                        let mut r = vec![false; lanes];
                        for e in into(h, true) {
                            if let Some(t) = self.taken.get(&e) {
                                r.iter_mut().zip(t).for_each(|(r, t)| *r |= t);
                            }
                        }
                        r
                    })
                    .collect();
                if !current.iter().flatten().any(|&on| on) {
                    break;
                }
            }
            for (acc, x) in exits.into_iter().zip(&l.exits) {
                self.taken.insert(x.edge, acc);
            }
        }
    }

    /// Panics unless `lanes` lanes running the tree under predicates each
    /// run exactly the blocks they run on their own, at most `fuel` each,
    /// taking pseudo-random edges seeded by `seed`.
    pub(crate) fn simulate<C>(
        cfg: &Cfg<C>,
        control: &Control<C>,
        lanes: usize,
        fuel: usize,
        seed: u64,
    ) {
        let n = cfg.nodes.len();
        let mut run = Lanes {
            cfg,
            seed,
            preds: cfg.predecessors(),
            fuel: vec![fuel; lanes],
            visits: vec![vec![0; n]; lanes],
            trace: vec![Vec::new(); lanes],
            taken: HashMap::new(),
            start: vec![true; lanes],
            headers: HashMap::new(),
        };
        run.run(&control.region);
        for (lane, trace) in run.trace.iter().enumerate() {
            assert_eq!(trace, &scalar(cfg, seed, lane, fuel), "lane {lane}");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::check::{invariants, simulate};
    use super::*;
    use std::hash::{DefaultHasher, Hash, Hasher};

    /// Lanes each simulation runs.
    const LANES: usize = 64;
    /// Seeds each simulation runs with.
    const SEEDS: u64 = 8;
    /// Blocks a lane may run, per block of the body: enough to go round
    /// each loop a few times.
    const ROUNDS: usize = 4;

    /// The decision every test branch makes.
    const COND: &str = "c";

    fn to(b: BlockId) -> Edge {
        Edge {
            guard: Guard::Normal,
            target: Target::Block(b),
        }
    }

    fn goto(b: BlockId) -> Node<&'static str> {
        Node {
            decision: None,
            edges: vec![to(b)],
            cleanup: false,
        }
    }

    /// A switch on `COND`: the first targets on values, the last otherwise.
    fn switch(targets: &[BlockId]) -> Node<&'static str> {
        let (last, values) = targets.split_last().expect("a target");
        let mut edges: Vec<Edge> = values
            .iter()
            .enumerate()
            .map(|(v, &b)| Edge {
                guard: Guard::Equals(i128::try_from(v).expect("fits")),
                target: Target::Block(b),
            })
            .collect();
        edges.push(Edge {
            guard: Guard::Otherwise,
            target: Target::Block(*last),
        });
        Node {
            decision: Some(COND),
            edges,
            cleanup: false,
        }
    }

    fn exit(kind: ExitKind) -> Node<&'static str> {
        Node {
            decision: None,
            edges: vec![Edge {
                guard: Guard::Normal,
                target: Target::Exit(kind),
            }],
            cleanup: false,
        }
    }

    fn ret() -> Node<&'static str> {
        exit(ExitKind::Return)
    }

    /// A call that returns to `next` or unwinds to `cleanup`.
    fn call(next: BlockId, cleanup: BlockId) -> Node<&'static str> {
        Node {
            decision: None,
            edges: vec![
                to(next),
                Edge {
                    guard: Guard::Unwinds,
                    target: Target::Block(cleanup),
                },
            ],
            cleanup: false,
        }
    }

    /// The analysis of `nodes`, checked and simulated.
    fn checked(nodes: Vec<Node<&'static str>>) -> Control<&'static str> {
        let cfg = Cfg { nodes };
        let control = analyze(&cfg);
        invariants(&cfg, &control);
        for seed in 0..SEEDS {
            simulate(&cfg, &control, LANES, cfg.nodes.len() * ROUNDS, seed);
        }
        control
    }

    fn block(b: BlockId) -> Region<&'static str> {
        Region::Block(b)
    }

    fn parts(region: &Region<&'static str>) -> Vec<Region<&'static str>> {
        match region {
            Region::Seq(parts) => parts.clone(),
            other => panic!("not a sequence: {other:?}"),
        }
    }

    /// The loop `region` is, or heads.
    fn as_loop(region: &Region<&'static str>) -> Loop<&'static str> {
        match region {
            Region::Loop(l) => (**l).clone(),
            Region::If(branch) => as_loop(&branch.head),
            other => panic!("not a loop: {other:?}"),
        }
    }

    /// Every loop in `region`, outermost first.
    fn loops(region: &Region<&'static str>, out: &mut Vec<Loop<&'static str>>) {
        match region {
            Region::Loop(l) => {
                out.push((**l).clone());
                loops(&l.body, out);
            }
            Region::Seq(p) => p.iter().for_each(|p| loops(p, out)),
            Region::If(b) => {
                loops(&b.head, out);
                b.arms.iter().for_each(|a| loops(a, out));
            }
            Region::Unwind(r) => loops(r, out),
            Region::Block(_) | Region::Dead(_) => {}
        }
    }

    #[test]
    fn a_diamond_is_an_if_that_joins_where_its_arms_meet() {
        let control = checked(vec![switch(&[1, 2]), goto(3), goto(3), ret()]);
        assert_eq!(
            control.region,
            Region::Seq(vec![
                Region::If(Box::new(If {
                    head: block(0),
                    condition: Condition::Value(COND),
                    arms: vec![block(1), block(2)],
                    join: Join::Block(3),
                })),
                block(3),
            ])
        );
        assert_eq!(control.dominators, vec![None, Some(0), Some(0), Some(0)]);
        let at = |b| Some(PostDominator::Block(b));
        assert_eq!(
            control.post_dominators,
            vec![at(3), at(3), at(3), Some(PostDominator::Exit)]
        );
    }

    #[test]
    fn a_nested_if_nests_in_its_arm() {
        // 0 ? (1 ? 2 : 3; 4) : 5; 6
        let control = checked(vec![
            switch(&[1, 5]),
            switch(&[2, 3]),
            goto(4),
            goto(4),
            goto(6),
            goto(6),
            ret(),
        ]);
        let inner = Region::Seq(vec![
            Region::If(Box::new(If {
                head: block(1),
                condition: Condition::Value(COND),
                arms: vec![block(2), block(3)],
                join: Join::Block(4),
            })),
            block(4),
        ]);
        assert_eq!(
            control.region,
            Region::Seq(vec![
                Region::If(Box::new(If {
                    head: block(0),
                    condition: Condition::Value(COND),
                    arms: vec![inner, block(5)],
                    join: Join::Block(6),
                })),
                block(6),
            ])
        );
    }

    #[test]
    fn a_short_circuit_shares_an_arm_without_copying_it() {
        // if a && b { 2 } else { 3 }: 3 is reached from 0 and from 1.
        let control = checked(vec![
            switch(&[3, 1]),
            switch(&[3, 2]),
            goto(4),
            goto(4),
            ret(),
        ]);
        assert_eq!(control.region.blocks(), vec![0, 1, 2, 3, 4]);
    }

    #[test]
    fn a_while_loop_is_a_masked_loop_with_one_header() {
        // 0; while 1 { 2 }; 3
        let control = checked(vec![goto(1), switch(&[3, 2]), goto(1), ret()]);
        let l = as_loop(&parts(&control.region)[1]);
        assert_eq!(l.headers, vec![1]);
        assert_eq!(l.continues, vec![EdgeId { from: 2, index: 0 }]);
        assert_eq!(
            l.exits,
            vec![LoopExit {
                edge: EdgeId { from: 1, index: 0 },
                target: Target::Block(3),
            }]
        );
        assert_eq!(
            l.body,
            Region::If(Box::new(If {
                head: block(1),
                condition: Condition::Value(COND),
                arms: vec![block(2)],
                join: Join::End,
            }))
        );
    }

    #[test]
    fn break_and_continue_are_exits_and_continue_edges() {
        // loop 1 { if 2 { continue (3) }; if 4 { break (5) } else { continue } }; 6
        let control = checked(vec![
            goto(1),
            switch(&[6, 2]),
            switch(&[3, 4]),
            goto(1),
            switch(&[5, 1]),
            goto(6),
            ret(),
        ]);
        let mut all = Vec::new();
        loops(&control.region, &mut all);
        assert_eq!(all.len(), 1);
        let l = &all[0];
        assert_eq!(l.headers, vec![1]);
        assert_eq!(
            l.continues,
            vec![EdgeId { from: 3, index: 0 }, EdgeId { from: 4, index: 1 }]
        );
        let exits: Vec<Target> = l.exits.iter().map(|x| x.target).collect();
        assert_eq!(exits, vec![Target::Block(6), Target::Block(5)]);
    }

    #[test]
    fn a_loop_with_two_exits_branches_on_its_exit() {
        // loop { if 1 { break to 3 }; if 2 { break to 4 } }; then 5
        let control = checked(vec![
            goto(1),
            switch(&[3, 2]),
            switch(&[4, 1]),
            goto(5),
            goto(5),
            ret(),
        ]);
        let Region::If(branch) = &parts(&control.region)[1] else {
            panic!("the loop branches: {:?}", control.region);
        };
        assert_eq!(branch.condition, Condition::LoopExit);
        assert_eq!(branch.arms, vec![block(3), block(4)]);
        assert_eq!(branch.join, Join::Block(5));
    }

    #[test]
    fn nested_loops_nest() {
        // loop 1 { loop 2 { 3 }; 4 }; 5
        let control = checked(vec![
            goto(1),
            switch(&[5, 2]),
            switch(&[4, 3]),
            goto(2),
            goto(1),
            ret(),
        ]);
        let mut all = Vec::new();
        loops(&control.region, &mut all);
        let headers: Vec<Vec<BlockId>> = all.iter().map(|l| l.headers.clone()).collect();
        assert_eq!(headers, vec![vec![1], vec![2]]);
        assert_eq!(all[0].body.blocks(), vec![1, 2, 3, 4]);
        assert_eq!(all[1].body.blocks(), vec![2, 3]);
    }

    #[test]
    fn an_irreducible_loop_dispatches_on_its_entries() {
        // 0 enters the cycle 1 <-> 2 at either block.
        let control = checked(vec![
            switch(&[1, 2]),
            switch(&[2, 3]),
            switch(&[1, 3]),
            ret(),
        ]);
        let mut all = Vec::new();
        loops(&control.region, &mut all);
        assert_eq!(all.len(), 1);
        assert_eq!(all[0].headers, vec![1, 2]);
        assert_eq!(
            all[0].continues,
            vec![EdgeId { from: 1, index: 0 }, EdgeId { from: 2, index: 0 }]
        );
    }

    #[test]
    fn cleanup_runs_after_the_normal_flow_for_unwinding_lanes() {
        // 0 and 1 call, unwinding to the cleanup 3, which resumes (4).
        let mut cleanup = goto(4);
        cleanup.cleanup = true;
        let mut resume = exit(ExitKind::Resume);
        resume.cleanup = true;
        let control = checked(vec![call(1, 3), call(2, 3), ret(), cleanup, resume]);
        assert_eq!(
            control.region,
            Region::Seq(vec![
                block(0),
                block(1),
                block(2),
                Region::Unwind(Box::new(Region::Seq(vec![block(3), block(4)]))),
            ])
        );
        assert_eq!(control.post_dominators[0], Some(PostDominator::Exit));
    }

    #[test]
    fn an_unwind_in_a_loop_leaves_the_loop() {
        // while 1 { call 2 (unwind 4) }; 3
        let control = checked(vec![
            goto(1),
            switch(&[3, 2]),
            call(1, 4),
            ret(),
            exit(ExitKind::Resume),
        ]);
        let mut all = Vec::new();
        loops(&control.region, &mut all);
        assert!(all[0].exits.iter().any(|x| x.target == Target::Block(4)));
    }

    #[test]
    fn endless_loops_dead_blocks_and_empty_bodies_are_total() {
        let control = checked(vec![goto(1), goto(1), goto(0)]);
        assert_eq!(control.dominators, vec![None, Some(0), None]);
        assert_eq!(control.post_dominators[2], None);
        assert!(control.post_dominators[1].is_some());
        assert_eq!(parts(&control.region).last(), Some(&Region::Dead(vec![2])));
        // The entry itself a header.
        checked(vec![switch(&[0, 1]), ret()]);
        // An edge to a block the body does not have leaves it.
        checked(vec![goto(1), goto(2)]);
        assert_eq!(
            analyze::<()>(&Cfg { nodes: Vec::new() }).region,
            Region::Seq(Vec::new())
        );
    }

    /// Graphs the next test makes.
    const GRAPHS: u64 = 500;
    /// The most blocks a made graph has.
    const SIZE: u64 = 12;
    /// The most edges a made block has.
    const FANOUT: u64 = 3;

    /// A number below `below`, drawn from `key`.
    fn draw(key: (u64, u64, u64, u64), below: u64) -> u64 {
        let mut h = DefaultHasher::new();
        key.hash(&mut h);
        h.finish() % below
    }

    #[test]
    fn every_graph_gets_a_tree_that_runs_as_its_lanes_do() {
        let index = |v: u64| usize::try_from(v).expect("fits");
        for g in 0..GRAPHS {
            let n = draw((g, 0, 0, 0), SIZE) + 1;
            let nodes = (0..n)
                .map(|b| {
                    let ways = draw((g, b, 0, 1), FANOUT + 1);
                    let edges = (0..ways)
                        .map(|w| {
                            // Now and then a way leaves the body, and now
                            // and then one unwinds.
                            let pick = draw((g, b, w, 2), n + 2);
                            let guard = if draw((g, b, w, 3), n + 1) == 0 {
                                Guard::Unwinds
                            } else {
                                Guard::Chosen(index(w))
                            };
                            let target = if pick < n {
                                Target::Block(index(pick))
                            } else if pick == n {
                                Target::Exit(ExitKind::Return)
                            } else {
                                Target::Exit(ExitKind::Resume)
                            };
                            Edge { guard, target }
                        })
                        .collect();
                    Node {
                        decision: None,
                        edges,
                        cleanup: false,
                    }
                })
                .collect();
            checked(nodes);
        }
    }
}
