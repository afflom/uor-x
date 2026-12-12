//! An intake to lane rules (docs/completeness.md C3): one `Rule::Kernel` per package and the `Rule::Rule` that
//! starts it.
//!
//! The kernel holds one `Rule::Function` per instance, its MIR blocks each lowered to `Rule::Block`s ([`body`]);
//! `Term.call` and `Term.dispatch` name callees by function index. Its functions:
//!
//! * function 0, the **entry** (the kernel's `entry`): its block 0 makes the package's per-lane allocations (mutable
//!   statics and thread-locals, each initialised from a read-only image), then switches on register 0, the lane's
//!   entry point, to that entry point's **wrapper**, blocks that call the entry instance and return its result;
//! * function 1, the **raiser**, one block that raises its argument: called with the unwind action `terminate`, it
//!   ends the lane as `terminated` (`UnwindTerminate`, the `abort` intrinsic);
//! * every instance's function: a prologue block (block 0, its entry), then its MIR blocks, then the blocks the
//!   lowering adds.
//!
//! The kernel's statics (read-only, every lane points into them without a copy): one byte per address-taken
//! function, so a function pointer is a real address, the functions grouped by [`Signature`] so that a
//! `Term.dispatch` lists only those of its call's signature, its selector the pointer's distance from the group's
//! first;
//! every immutable global allocation (constants, string literals, vtables, immutable statics); the image of every
//! mutable global; each panic message rustc's codegen writes itself (the `assert_*` intrinsics'); and each constant
//! that is a value in memory. A mutable static is a per-lane allocation made by the entry
//! function, so its allocation index is the static count plus its position.
//!
//! [`Lowered::coverage`] lists every register row (rust/REGISTER.md) a lowered construct reached, with the
//! function that lowered it, or the reason it could not be.

pub mod body;
pub mod imports;
mod intrinsic;
mod simd;
pub mod types;

use std::collections::{BTreeMap, HashMap};

use crate::intake::{self as ix, GlobalId, Intake, InstanceId};
use crate::rule::{self, Block, BlockId, Byte, FunctionId, Kernel, Operand, Reg, Rule, Static, Stmt, Term, Value};
use types::{BYTE_BITS, Types};

/// What a lowered construct is, by its register path: lowered by a function, or not lowered and why.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Reach {
    Lowered(&'static str),
    Blocked(String),
}

/// A lowered package.
pub struct Lowered {
    pub kernel: Kernel,
    /// `start kernel [0]`: a lane per element of channel 0, whose cell is the lane's entry point index.
    pub rule: Rule,
    pub entries: Vec<ix::Entry>,
    /// Every register row reached, with how it was lowered.
    pub coverage: BTreeMap<String, Reach>,
    /// The `environ` static's allocation, when the package reaches it (an answer to `getenv` reads it).
    pub environ: Option<Value>,
    /// Each foreign static's allocation, by its import symbol (an answer knows a clock by its static).
    pub foreign_statics: BTreeMap<String, u64>,
    /// Each function of the function table's static, by its function (what [`Kernel::for_entry`] takes).
    pub functions: HashMap<FunctionId, u64>,
}

/// How a value crosses a call (see [`body`]'s calling convention): in a register when it is a scalar, else in memory
/// its argument points to. A caller and a callee through a function pointer agree on this, though not always on the
/// types (core's `fmt::rt::Argument` calls `fn(&T, &mut Formatter)` as `fn(NonNull<()>, &mut Formatter)`).
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct Pass {
    scalar: bool,
    size: u64,
    align: u64,
}

/// The signature a call through a function pointer or a vtable entry has: its passed arguments' and result's
/// [`Pass`] (arguments of no bytes are not passed), the first argument's left out, since a vtable entry's receiver is the data pointer of whichever type implements
/// the method (`self`, `&self`, `*mut Self` of a `VTableShim`), while the virtual call's is the trait object.
///
/// Every function a call can reach has the call's signature, so a `Term.dispatch` lists only the address-taken
/// functions of it: the functions whose address a constant or a cast takes (a vtable's entries among them) at that
/// signature.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct Signature {
    arity: usize,
    rest: Vec<Pass>,
    ret: Pass,
}

impl Signature {
    /// The signature of a function of ABI argument types `args` and result type `ret`.
    pub fn of(types: &Types, args: &[ix::TypeId], ret: ix::TypeId) -> Signature {
        let args = types.passed_args(args);
        // An argument is passed in a register when it is direct (`Types::direct`), a result when it is a primitive.
        let pass = |t: ix::TypeId, scalar: bool| match types.sized(t) {
            true => Pass { scalar, size: types.size(t), align: types.align(t) },
            // An unsized value is passed by its address (`move *b` of a `Box<dyn FnOnce>`): a pointer's.
            false => Pass { scalar: true, size: types.intake.pointer_bytes, align: types.intake.pointer_bytes },
        };
        let rest = args.iter().skip(1).map(|&t| pass(t, types.direct(t).is_some())).collect();
        Signature { arity: args.len(), rest, ret: pass(ret, types.scalar(ret).is_some()) }
    }

    /// An instance's signature.
    pub fn of_instance(types: &Types, i: &ix::Instance) -> Signature {
        Signature::of(types, &i.abi_args, i.abi_ret)
    }

    /// The signature of a function pointer's type.
    pub fn of_pointer(types: &Types, t: ix::TypeId) -> Signature {
        match &types.get(t).kind {
            ix::TypeKind::FnPtr { args, ret } => Signature::of(types, args, *ret),
            other => panic!("a called pointer has a function pointer's type, not {other:?}"),
        }
    }
}

/// An entry of the function table: an address-taken instance, or the function a present weak static names (an
/// import, by its index).
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum Entry {
    Instance(InstanceId),
    Import(usize),
}

/// The lane model's first address (`Lane::firstAddress`, one past `Lane::nullAddress`): where statics start.
pub const FIRST_ADDRESS: u64 = 1;

/// Where a global allocation lives in the lowered kernel.
#[derive(Clone, Copy, Debug)]
pub enum Home {
    /// A kernel static, by its index.
    Static(u64),
    /// A per-lane allocation the entry block makes, by its position among them.
    Lane(u64),
    /// No allocation: a pointer into it has its provenance dropped and is its offset as an address
    /// (`GlobalAlloc::TypeId`, as rustc's codegen emits it: `scalar_to_backend`).
    Address,
    /// Not lowered.
    Missing,
}

/// The package-wide state the lowering of each body reads and adds to.
pub struct Package<'a> {
    pub types: Types<'a>,
    pub intake: &'a Intake,
    /// The kernel's functions' blocks, each reserved, then filled.
    code: Vec<Vec<Option<Block>>>,
    /// The function being lowered: [`Package::reserve`] adds blocks to it.
    current: FunctionId,
    pub statics: Vec<Static>,
    /// Each global allocation's home.
    pub globals: Vec<Home>,
    /// The function table, in the order of its statics (static index = position), grouped by signature: the
    /// address-taken instances and the functions present weak statics name.
    pub functions: Vec<Entry>,
    pub function_index: HashMap<InstanceId, u64>,
    /// Each signature's functions: their positions in [`Package::functions`].
    pub signatures: HashMap<Signature, std::ops::Range<usize>>,
    /// Each instance's function.
    pub function_of: Vec<FunctionId>,
    /// Each panic message's static (the messages rustc's codegen gives `panic_nounwind`).
    pub messages: HashMap<String, u64>,
    /// Each constant image's static.
    pub constants: HashMap<ix::Memory, u64>,
    /// Per-lane allocations: (global, image static, size, align).
    pub lane_globals: Vec<(GlobalId, u64, u64, u64)>,
    pub raiser: FunctionId,
    pub coverage: BTreeMap<String, Reach>,
    /// The imports whose function only a present weak static gives, after the instances in the function table.
    pub weak_imports: Vec<usize>,
    /// Each of those imports with its function.
    pub import_functions: Vec<(usize, FunctionId)>,
    /// The lane's `errno` cell (`__errno_location`), when an import reads it: a pointer to its allocation.
    pub errno: Option<Value>,
    /// The `environ` static's allocation, when the package reaches it: a binary's start fills it.
    pub environ: Option<Value>,
    /// Each foreign static's allocation, by its import symbol.
    pub foreign_statics: BTreeMap<String, u64>,
}

impl<'a> Package<'a> {
    /// Begin a function, its entry block reserved as its block 0, and make it the one being lowered.
    fn begin(&mut self) -> FunctionId {
        self.code.push(vec![None]);
        self.current = (self.code.len() - 1) as FunctionId;
        self.current
    }

    /// Reserve a block of the function being lowered, to be filled with [`Package::set`].
    pub fn reserve(&mut self) -> BlockId {
        let blocks = &mut self.code[self.current as usize];
        blocks.push(None);
        (blocks.len() - 1) as BlockId
    }

    /// Fill a block of the function being lowered.
    pub fn set(&mut self, id: BlockId, block: Block) {
        self.code[self.current as usize][id as usize] = Some(block);
    }

    /// Record a register row reached by a construct and how it lowered: the first lowering is kept, and a
    /// blocked reach replaces a lowered one (a row is lowered only if every use of it is).
    pub fn reach(&mut self, path: &str, how: Reach) {
        match (self.coverage.get(path), &how) {
            (None, _) | (Some(Reach::Lowered(_)), Reach::Blocked(_)) => {
                self.coverage.insert(path.to_string(), how);
            }
            _ => {}
        }
    }

    /// The static count: per-lane allocation indices start here.
    pub fn static_count(&self) -> u64 {
        self.statics.len() as u64
    }

    /// The pointer value to the start of a global allocation, plus `offset`.
    pub fn global_pointer(&self, g: GlobalId, offset: u64) -> Option<Value> {
        match self.globals[g] {
            Home::Static(i) => Some(Value::Pointer { allocation: i, offset }),
            Home::Lane(k) => Some(Value::Pointer { allocation: self.static_count() + k, offset }),
            Home::Address => Some(Value::Loose(offset.into())),
            Home::Missing => None,
        }
    }

    /// A number from its bytes in the target's byte order (the intake's `little_endian`).
    pub fn number(&self, bytes: &[Option<u8>]) -> u128 {
        let bytes = bytes.iter().map(|b| b.unwrap_or(0));
        if self.intake.little_endian { little_endian(bytes) } else { little_endian(bytes.rev()) }
    }

    /// The address-taken function `i`'s pointer.
    pub fn function_pointer(&self, i: InstanceId) -> Value {
        Value::Pointer { allocation: self.function_index[&i], offset: 0 }
    }

    /// The function of an entry of the function table.
    pub fn function_of_entry(&self, e: Entry) -> FunctionId {
        match e {
            Entry::Instance(i) => self.function_of[i],
            Entry::Import(k) => {
                let found = self.import_functions.iter().find(|&&(j, _)| j == k);
                found.expect("a weak import in the function table has a function").1
            }
        }
    }

    /// The bytes of a memory image: plain bytes, pointer pieces (each pointer's provenance and offset, read in the
    /// target's byte order from its bytes) and uninitialised bytes. A pointer whose provenance codegen drops keeps its
    /// bytes, as codegen emits them.
    pub fn image(&self, memory: &ix::Memory) -> Vec<Byte> {
        let mut bytes: Vec<Byte> =
            memory.bytes.iter().map(|b| b.map_or(Byte::Uninit, Byte::Plain)).collect();
        let size = self.intake.pointer_bytes;
        for &(at, g) in &memory.pointers {
            let offset = self.number(&memory.bytes[at as usize..(at + size) as usize]) as u64;
            let allocation = match self.globals[g] {
                Home::Static(i) => i,
                Home::Lane(k) => self.static_count() + k,
                Home::Address | Home::Missing => continue,
            };
            for part in 0..size {
                bytes[(at + part) as usize] = Byte::Piece { allocation, offset, part };
            }
        }
        bytes
    }
}

/// A little-endian number from its bytes.
pub fn little_endian(bytes: impl DoubleEndedIterator<Item = u8>) -> u128 {
    bytes.rev().fold(0u128, |acc, b| (acc << BYTE_BITS) | b as u128)
}

/// Lower an intake to the package's kernel and rule.
pub fn lower(intake: &Intake) -> Lowered {
    let mut p = Package {
        types: Types { intake },
        intake,
        code: Vec::new(),
        current: 0,
        statics: Vec::new(),
        globals: Vec::new(),
        functions: Vec::new(),
        function_index: HashMap::new(),
        signatures: HashMap::new(),
        function_of: Vec::new(),
        messages: HashMap::new(),
        constants: HashMap::new(),
        lane_globals: Vec::new(),
        raiser: 0,
        coverage: BTreeMap::new(),
        weak_imports: Vec::new(),
        import_functions: Vec::new(),
        errno: None,
        environ: None,
        foreign_statics: BTreeMap::new(),
    };
    lay_out_statics(&mut p);

    let entry_function = p.begin();
    let entry: BlockId = 0;
    p.raiser = p.begin();
    p.set(0, Block { statements: vec![], terminator: Term::Raise(Operand::Register(1)) });
    p.function_of = intake.instances.iter().map(|_| p.begin()).collect();
    // The functions only an import gives, after the instances' (their indices are dispatch candidates).
    p.import_functions = p.weak_imports.clone().into_iter().map(|k| (k, p.begin())).collect();
    for i in 0..intake.instances.len() {
        p.current = p.function_of[i];
        body::lower_instance(&mut p, i);
    }
    for (k, f) in p.import_functions.clone() {
        let ix::ImportItem::Static { function: Some((inputs, _)), .. } = &intake.imports[k].item else {
            unreachable!("an import function is a weak static's function")
        };
        p.current = f;
        imports::shim(&mut p, k, 0, inputs.len());
    }
    p.current = entry_function;
    let wrappers: Vec<BlockId> = intake
        .entries
        .iter()
        .map(|e| match (&e.kind, &intake.start) {
            (ix::EntryKind::Main, Some(start)) => imports::start(&mut p, start),
            _ => wrapper(&mut p, e.instance),
        })
        .collect();

    // The entry block: per-lane allocations, then the lane's entry point.
    let mut statements = Vec::new();
    let scratch: Reg = 1;
    for &(_, image, size, align) in &p.lane_globals.clone() {
        statements.push(Stmt::Allocate(scratch, word(size), word(align)));
        statements.push(Stmt::Copy(
            Operand::Register(scratch),
            Operand::Constant(Value::Pointer { allocation: image, offset: 0 }),
            word(size),
        ));
    }
    let arms = wrappers.iter().enumerate().map(|(i, &w)| (i as u128, w)).collect();
    let nowhere = p.reserve();
    p.set(nowhere, Block { statements: vec![], terminator: Term::Unreachable });
    p.set(entry, Block { statements, terminator: Term::Switch(Operand::Register(0), arms, nowhere) });

    let functions = p.functions.iter().zip(0u64..).map(|(&e, k)| (p.function_of_entry(e), k)).collect();
    let code = p.code.into_iter().map(|blocks| rule::Function {
        blocks: blocks.into_iter().map(|b| b.expect("every reserved block is filled")).collect(),
    });
    let kernel = Kernel { functions: code.collect(), entry: entry_function, statics: p.statics };
    Lowered {
        rule: Rule::Start(kernel.clone(), vec![0]),
        kernel,
        entries: intake.entries.clone(),
        coverage: p.coverage,
        environ: p.environ,
        foreign_statics: p.foreign_statics,
        functions,
    }
}

/// A constant word operand.
pub fn word(n: impl Into<u128>) -> Operand {
    Operand::Constant(Value::Word(n.into()))
}

/// An entry point's wrapper: a return slot for the entry instance's result, the call, then the result.
fn wrapper(p: &mut Package, instance: InstanceId) -> BlockId {
    let at = p.reserve();
    let done = p.reserve();
    let ret_ty = p.intake.instances[instance].abi_ret;
    let slot: Reg = 1;
    let result: Reg = 2;
    let mut statements = Vec::new();
    let ret = if p.types.scalar(ret_ty).is_some() {
        word(0u8)
    } else {
        statements.push(Stmt::Allocate(slot, word(p.types.size(ret_ty)), word(p.types.align(ret_ty))));
        Operand::Register(slot)
    };
    p.set(
        at,
        Block {
            statements,
            terminator: Term::Call {
                callee: p.function_of[instance],
                args: vec![ret],
                result,
                next: done,
                unwind: rule::Unwind::Continue,
            },
        },
    );
    p.set(done, Block { statements: vec![], terminator: Term::Return(Operand::Register(result)) });
    at
}

/// The kernel's statics, laid out before any body is lowered so every allocation index is known: function bytes,
/// immutable globals, mutable globals' images, assertion messages.
fn lay_out_statics(p: &mut Package) {
    let intake = p.intake;
    // Address-taken functions: those a global names, and those a cast makes a pointer.
    let mut functions: Vec<InstanceId> = Vec::new();
    for g in &intake.globals {
        if let ix::Global::Function(i) = g {
            functions.push(*i);
        }
    }
    for inst in &intake.instances {
        for block in inst.body.iter().flat_map(|b| &b.blocks) {
            for s in &block.statements {
                if let ix::Statement::Assign(_, ix::Rvalue::Cast(ix::Cast::ReifyFnPointer(i) | ix::Cast::ClosureFnPointer(i), ..)) = s {
                    functions.push(*i);
                }
            }
        }
    }
    // A binary's start passes `main` to `lang_start` as a function pointer.
    functions.extend(intake.start.iter().map(|s| s.main));
    let types = p.types;
    let mut table: Vec<(Signature, Entry)> = functions
        .into_iter()
        .map(|i| (Signature::of_instance(&types, &intake.instances[i]), Entry::Instance(i)))
        .collect();
    // And the functions present weak statics name (`weak!`'s `getrandom`): each an import's entry.
    for (k, im) in intake.imports.iter().enumerate() {
        if let ix::ImportItem::Static { weak: true, function: Some((inputs, output)), .. } = &im.item {
            if crate::imports::weak_present(&im.symbol, &im.name) {
                table.push((Signature::of(&types, inputs, *output), Entry::Import(k)));
            }
        }
    }
    // Grouped by signature, each group's functions contiguous.
    table.sort_unstable();
    table.dedup();
    // A function's static is the least memory that gives it an address of its own: one uninitialised byte.
    let mut import_statics = HashMap::new();
    for (k, (signature, e)) in table.iter().enumerate() {
        let at = p.statics.len() as u64;
        match *e {
            Entry::Instance(f) => {
                p.function_index.insert(f, at);
            }
            Entry::Import(i) => {
                import_statics.insert(i, at);
                p.weak_imports.push(i);
            }
        }
        p.statics.push(Static { align: 1, bytes: vec![Byte::Uninit] });
        p.signatures.entry(signature.clone()).or_insert(k..k).end = k + 1;
    }
    p.functions = table.into_iter().map(|(_, e)| e).collect();

    // Homes first (images point at each other), then contents.
    let mut lane = 0u64;
    let functions_end = p.statics.len() as u64;
    let mut statics = functions_end;
    for g in &intake.globals {
        let home = match g {
            ix::Global::Memory { memory, .. } if !memory.mutable => {
                statics += 1;
                Home::Static(statics - 1)
            }
            ix::Global::Memory { .. } | ix::Global::ThreadLocal { .. } | ix::Global::Foreign { .. } => {
                lane += 1;
                Home::Lane(lane - 1)
            }
            ix::Global::Function(i) => Home::Static(p.function_index[i]),
            ix::Global::TypeId => Home::Address,
            ix::Global::Other(_) => Home::Missing,
        };
        p.globals.push(home);
    }
    // The lane's errno cell, when an import reads it: the C library's own `errno` when the package reaches it (a
    // foreign thread-local, as wasi-libc's is), else one more per-lane allocation, after the globals.
    let errno_static = intake.imports.iter().any(|im| {
        im.symbol == crate::imports::ERRNO && matches!(im.item, ix::ImportItem::Static { .. })
    });
    let errno = intake.imports.iter().filter(|_| !errno_static).find_map(|im| match (imports::effect_of(im), &im.item) {
        (crate::imports::Effect::Lane(crate::imports::Lane::Errno), ix::ImportItem::Function { output, .. }) => {
            p.types.pointee(*output)
        }
        _ => None,
    });
    if errno.is_some() {
        lane += 1;
    }
    // Images of the mutable globals follow the immutable ones.
    let images_from = statics;
    let lane_count = lane;
    // Messages after the images.
    let mut messages: Vec<String> = Vec::new();
    for inst in &intake.instances {
        for block in inst.body.iter().flat_map(|b| &b.blocks) {
            if let ix::Terminator::Call { decided: Some(ix::Decided::Panics { message, .. }), .. } = &block.terminator {
                if !messages.contains(message) {
                    messages.push(message.clone());
                }
            }
        }
    }
    // Constants that are values in memory (aggregates): each image once, read in place.
    let mut constants: Vec<ix::Memory> = Vec::new();
    for inst in &intake.instances {
        for block in inst.body.iter().flat_map(|b| &b.blocks) {
            for op in body::operands(block) {
                if let ix::Operand::Constant(ix::Constant { ty, value: ix::ConstValue::Bytes(m) }) = op {
                    if p.types.scalar(*ty).is_none() && !constants.contains(m) {
                        constants.push(m.clone());
                    }
                }
            }
        }
    }
    let constants_from = images_from + lane_count + messages.len() as u64;
    let total = constants_from + constants.len() as u64;
    // Contents, now that the static count (where per-lane allocations start) is fixed.
    let placeholder = Static { align: 1, bytes: vec![] };
    p.statics.resize(total as usize, placeholder);
    let mut images = Vec::new();
    let mut fixed = Vec::new();
    for (g, global) in intake.globals.iter().enumerate() {
        match (global, p.globals[g]) {
            (ix::Global::Memory { memory, .. }, Home::Static(_)) => fixed.push(memory.clone()),
            (ix::Global::Memory { memory, .. } | ix::Global::ThreadLocal { memory, .. }, Home::Lane(k)) => {
                images.push((g, k, p.image(memory), memory.align))
            }
            (ix::Global::Foreign { import }, Home::Lane(k)) => {
                // A foreign static's value: a present weak function's address, else zeros (an absent weak symbol is
                // null; `environ` is empty until a binary's start fills it).
                let im = &intake.imports[*import];
                let ix::ImportItem::Static { ty, .. } = im.item else { unreachable!("a foreign global is a static") };
                let size = p.types.size(ty);
                let bytes = match import_statics.get(import) {
                    Some(&allocation) => (0..size).map(|part| Byte::Piece { allocation, offset: 0, part }).collect(),
                    None => vec![Byte::Plain(0); size as usize],
                };
                p.foreign_statics.insert(im.symbol.clone(), total + k);
                if im.symbol == crate::imports::ENVIRON {
                    p.environ = Some(Value::Pointer { allocation: total + k, offset: 0 });
                }
                images.push((g, k, bytes, p.types.align(ty)));
            }
            _ => {}
        }
    }
    if let Some(cell) = errno {
        let k = lane_count - 1;
        p.errno = Some(Value::Pointer { allocation: total + k, offset: 0 });
        images.push((usize::MAX, k, vec![Byte::Plain(0); p.types.size(cell) as usize], p.types.align(cell)));
    }
    if let Some(&allocation) = p.foreign_statics.get(crate::imports::ERRNO) {
        p.errno = Some(Value::Pointer { allocation, offset: 0 });
    }
    let mut at = functions_end;
    for m in &fixed {
        p.statics[at as usize] = Static { align: m.align, bytes: p.image(m) };
        at += 1;
    }
    for (g, k, bytes, align) in images {
        let index = images_from + k;
        let size = bytes.len() as u64;
        p.statics[index as usize] = Static { align, bytes };
        p.lane_globals.push((g, index, size, align));
    }
    for (i, text) in messages.into_iter().enumerate() {
        let index = images_from + lane_count + i as u64;
        let bytes = text.bytes().map(Byte::Plain).collect();
        // A message is `str` bytes: byte-aligned.
        p.statics[index as usize] = Static { align: 1, bytes };
        p.messages.insert(text, index);
    }
    for (i, m) in constants.into_iter().enumerate() {
        let index = constants_from + i as u64;
        p.statics[index as usize] = Static { align: m.align, bytes: p.image(&m) };
        p.constants.insert(m, index);
    }
    p.lane_globals.sort_by_key(|&(_, image, _, _)| image);
}


