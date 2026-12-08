//! uor-x's jets of core's step in a frame's own locals (core/src/Eval.lex.tex assignLocal and jumpLocal,
//! app/host/program.mjs JETS): an assignment of a value or an aggregate, and a switch, kind test or check, whose
//! operands and place lie in the top frame's locals. Each gives the frame after the step, or none when the step needs
//! more than the frame's locals (a place it does not hold, a deref out of it, any undefined or error outcome), which
//! the model then takes on its general path (stepFrame, evalTerminator). Each function here is the model's definition
//! of the same name read term for term: what it reads and builds, it reads and builds as the model does.
//!
//! The constructors it matches and builds come from core's localForms, one value of each, in the order its
//! LocalForms lists them (`Forms`); the record fields it reads and writes are passed by name (`Names`, JETS `extra`).

use crate::{
    cells_get, cells_put, ctor, equal, field, float, item, items, list, look, minus, monus, option, order, plus, small,
    size, trap, truth, Fields, Wanted, V, LIST_CONS, LIST_NIL, OPTION_NONE, OPTION_SOME,
};
use alloc::rc::Rc;
use alloc::vec::Vec;
use core::cmp::Ordering;

/// LocalForms' fields, in the order core's LocalForms declares them and localForms writes them.
mod forms {
    pub const VALUES: usize = 0;
    pub const KINDS: usize = 1;
    pub const OPERANDS: usize = 2;
    pub const RVALUES: usize = 3;
    pub const AGGREGATES: usize = 4;
    pub const PROJECTIONS: usize = 5;
    pub const TERMINATORS: usize = 6;
}

/// The places of localForms' `values`, one of each `Syntax::Value` constructor; `kinds` holds each one's kind there.
mod value {
    pub const INT: usize = 0;
    pub const BOOLEAN: usize = 1;
    pub const CHARACTER: usize = 2;
    pub const TUPLE: usize = 4;
    pub const ADT: usize = 5;
    pub const POINTER: usize = 6;
    pub const FUNCTION: usize = 8;
    pub const CLOSURE: usize = 9;
    pub const UNINIT: usize = 11;
}

/// The places of localForms' `operands`.
mod operand {
    pub const COPY: usize = 0;
    pub const MOVE: usize = 1;
    pub const LOCAL: usize = 2;
    pub const VALUE: usize = 3;
    pub const CONSTANT: usize = 4;
    pub const CONTEXT: usize = 5;
}

/// The places of localForms' `rvalues`, `aggregates`, `projections` and `terminators`.
mod rvalue {
    pub const VALUE: usize = 0;
    pub const AGGREGATE: usize = 1;
}
mod aggregate {
    pub const TUPLE: usize = 0;
    pub const ADT: usize = 1;
    pub const CLOSURE: usize = 2;
}
mod projection {
    pub const DEREF: usize = 0;
    pub const FIELD: usize = 1;
    pub const INDEX: usize = 2;
    pub const CONSTANT_INDEX: usize = 3;
    pub const DOWNCAST: usize = 4;
}
mod terminator {
    pub const SWITCH: usize = 0;
    pub const WHEN_KIND: usize = 1;
    pub const CHECK: usize = 2;
}

/// What a step gives, or the value held elsewhere it looks into first.
type Step<T> = Result<T, Wanted>;

/// The constructor and items of a value the model built with a constructor, looked into.
fn parts(v: &V) -> Step<(u32, &[V])> {
    match look(v)? {
        V::Ctor(tag, items) => Ok((*tag, items)),
        _ => trap(),
    }
}

/// The tags of a list of one value of each constructor.
fn tags(samples: &V) -> Step<Vec<u32>> {
    items(samples)?.iter().map(|s| Ok(parts(s)?.0)).collect()
}

/// The constructors localForms gives one value of, each its tag, and the kind of each `Syntax::Value` constructor.
struct Forms {
    values: Vec<u32>,
    kinds: Vec<V>,
    operands: Vec<u32>,
    function: u32,
    local_root: u32,
    rvalues: Vec<u32>,
    aggregates: Vec<u32>,
    projections: Vec<u32>,
    terminators: Vec<u32>,
}

impl Forms {
    fn of(forms: &V) -> Step<Forms> {
        let fields = match look(forms)? {
            V::Rec(fields) => fields,
            _ => trap(),
        };
        let at = |i: usize| match fields.get(i) {
            Some((_, v)) => v,
            None => trap(),
        };
        let values = items(at(forms::VALUES))?;
        let operands = items(at(forms::OPERANDS))?;
        Ok(Forms {
            values: tags(at(forms::VALUES))?,
            kinds: items(at(forms::KINDS))?,
            // Operand.constant's sample holds Const.function's; Value.pointer's, Root.local's.
            function: parts(&parts(&operands[operand::CONSTANT])?.1[0])?.0,
            local_root: parts(&parts(&values[value::POINTER])?.1[0])?.0,
            operands: tags(at(forms::OPERANDS))?,
            rvalues: tags(at(forms::RVALUES))?,
            aggregates: tags(at(forms::AGGREGATES))?,
            projections: tags(at(forms::PROJECTIONS))?,
            terminators: tags(at(forms::TERMINATORS))?,
        })
    }

    fn value(&self, place: usize, items: impl Into<Rc<[V]>>) -> V {
        ctor(self.values[place], items)
    }

    /// Syntax valueKind: the kind localForms gives the value's constructor.
    fn kind(&self, v: &V) -> Step<V> {
        let tag = parts(v)?.0;
        match self.values.iter().position(|t| *t == tag) {
            Some(i) => Ok(self.kinds[i].clone()),
            None => trap(),
        }
    }
}

/// The numbers the program gives the record fields a step reads and writes, passed by name after localForms (JETS
/// `extra`): Frame's, in the order the model writes a frame, then Activation's `context` and Place's.
struct Names {
    block: u32,
    statement: u32,
    locals: u32,
    activation: u32,
    context: u32,
    base: u32,
    projection: u32,
}

/// How many of a jet's names `Names` reads; each jet's own follow them.
const NAMES: usize = 7;

impl Names {
    fn of(names: &[V]) -> Names {
        let id = |i: usize| crate::tag(&crate::given(names, i));
        Names { block: id(0), statement: id(1), locals: id(2), activation: id(3), context: id(4), base: id(5), projection: id(6) }
    }

    /// A frame as the model writes one: its block, statement, locals and activation.
    fn frame(&self, block: V, statement: V, locals: V, activation: V) -> V {
        let fields: Rc<[(u32, V)]> = Rc::new([(self.block, block), (self.statement, statement), (self.locals, locals), (self.activation, activation)]);
        V::Rec(Fields::of(fields))
    }

    /// moveTo: the frame at the first statement of `block`.
    fn move_to(&self, frame: &V, block: V) -> Step<V> {
        Ok(self.frame(block, V::Num(0), field(frame, self.locals)?, field(frame, self.activation)?))
    }

    /// advanceWith: the frame at its next statement, with `locals`.
    fn advance_with(&self, frame: &V, locals: V) -> Step<V> {
        Ok(self.frame(field(frame, self.block)?, plus(&field(frame, self.statement)?, &V::Num(1)), locals, field(frame, self.activation)?))
    }
}

/// An option the model built, as one.
fn some(v: V) -> Step<Option<V>> {
    Ok(match look(&v)? {
        V::Ctor(OPTION_SOME, items) => Some(items[0].clone()),
        V::Ctor(OPTION_NONE, _) => None,
        _ => trap(),
    })
}

/// `prim index` of a list at a natural.
fn nth(values: &V, index: &V) -> Step<Option<V>> {
    match small(index).and_then(|i| usize::try_from(i).ok()) {
        Some(i) => item(values, i),
        None => Ok(None),
    }
}

/// A natural as a count the guest can hold; past memory is a trap, as the model's own list would be.
fn count_of(n: &V) -> usize {
    match small(n).and_then(size) {
        Some(n) => n,
        None => trap(),
    }
}

/// The model's step definitions, on localForms and the field names.
struct Local {
    f: &'static Forms,
    n: Names,
}

/// The value of an option a step reads, or none from the step that reads it.
macro_rules! found {
    ($option:expr) => {
        match $option {
            Some(v) => v,
            None => return Ok(None),
        }
    };
}

impl Local {
    /// fieldAt.
    fn field_at(&self, values: &V, index: &V) -> Step<V> {
        Ok(nth(values, index)?.unwrap_or_else(|| self.f.value(value::UNINIT, [])))
    }

    /// fieldsOf.
    fn fields_of(&self, v: &V) -> Step<Option<V>> {
        let (tag, items) = parts(v)?;
        Ok(if tag == self.f.values[value::TUPLE] {
            Some(items[0].clone())
        } else if tag == self.f.values[value::ADT] {
            Some(items[2].clone())
        } else {
            None
        })
    }

    /// Bits signedOf, as scalarOf reads an integer: its sign and magnitude.
    fn scalar_of(&self, v: &V) -> Step<Option<(bool, V)>> {
        let (tag, items) = parts(v)?;
        Ok(if tag == self.f.values[value::INT] {
            let (bits, repr) = (&items[0], &items[2]);
            if !truth(&items[1]) {
                return Ok(Some((false, repr.clone())));
            }
            // signBit: 1 for no bits, else pow2 (bits - 1).
            let sign = if crate::is_zero(bits) { V::Num(1) } else { float::pow2(&minus(bits, &V::Num(1))) };
            let negative = order(&sign, repr) != Ordering::Greater;
            Some((negative, if negative { monus(&float::pow2(bits), repr) } else { repr.clone() }))
        } else if tag == self.f.values[value::BOOLEAN] {
            Some((false, V::Num(i64::from(truth(&items[0])))))
        } else if tag == self.f.values[value::CHARACTER] {
            Some((false, items[0].clone()))
        } else {
            None
        })
    }

    /// reprOfValue, of a value scalarOf reads.
    fn repr_of(&self, v: &V) -> Step<V> {
        let (tag, items) = parts(v)?;
        Ok(if tag == self.f.values[value::INT] {
            items[2].clone()
        } else if tag == self.f.values[value::BOOLEAN] {
            V::Num(i64::from(truth(&items[0])))
        } else {
            items[0].clone()
        })
    }

    /// stepsHere: the steps of a projection within the frame's locals.
    fn steps_here(&self, projection: &V, locals: &V) -> Step<Option<Vec<V>>> {
        let p = &self.f.projections;
        let mut steps = Vec::new();
        for step in items(projection)? {
            let (tag, items) = parts(&step)?;
            if tag == p[projection::FIELD] {
                steps.push(items[0].clone());
            } else if tag == p[projection::DOWNCAST] {
            } else if tag == p[projection::INDEX] {
                let index = found!(some(cells_get(locals, &items[0])?)?);
                let (_, magnitude) = found!(self.scalar_of(&index)?);
                steps.push(magnitude);
            } else if tag == p[projection::CONSTANT_INDEX] && !truth(&items[1]) {
                steps.push(items[0].clone());
            } else {
                return Ok(None);
            }
        }
        Ok(Some(steps))
    }

    /// readSteps.
    fn read_steps(&self, steps: &[V], whole: V) -> Step<Option<V>> {
        let mut value = whole;
        for step in steps {
            value = found!(nth(&found!(self.fields_of(&value)?), step)?);
        }
        Ok(Some(value))
    }

    /// uninits.
    fn uninits(&self, count: usize) -> Vec<V> {
        (0..count).map(|_| self.f.value(value::UNINIT, [])).collect()
    }

    /// writeSteps: setValue (padValues fields (step + 1)) step, or a tuple of uninits for an uninit value.
    fn write_steps(&self, steps: &[V], value: &V, replacement: &V) -> Step<Option<V>> {
        let Some((step, rest)) = steps.split_first() else { return Ok(Some(replacement.clone())) };
        match self.fields_of(value)? {
            None if parts(value)?.0 == self.f.values[value::UNINIT] => {
                let inner = found!(self.write_steps(rest, value, replacement)?);
                let at = count_of(step);
                let mut fields = self.uninits(at + 1);
                fields[at] = inner;
                Ok(Some(self.f.value(value::TUPLE, [list(&fields)])))
            }
            None => Ok(None),
            Some(fields) => {
                let updated = found!(self.write_steps(rest, &self.field_at(&fields, step)?, replacement)?);
                let at = count_of(step);
                let mut fields = items(&fields)?;
                if fields.len() <= at {
                    let more = at + 1 - fields.len();
                    fields.extend(self.uninits(more));
                }
                fields[at] = updated;
                let (tag, items) = parts(value)?;
                Ok(Some(if tag == self.f.values[value::ADT] {
                    self.f.value(value::ADT, [items[0].clone(), items[1].clone(), list(&fields)])
                } else {
                    self.f.value(value::TUPLE, [list(&fields)])
                }))
            }
        }
    }

    /// cellsSet of a local the cells hold.
    fn replaced(locals: &V, base: &V, value: &V) -> Step<V> {
        Ok(some(cells_put(locals, base, value)?)?.unwrap_or_else(|| trap()))
    }

    /// writeProjected.
    fn write_projected(&self, locals: &V, target: &V, result: &V) -> Step<Landing> {
        let Some(steps) = self.steps_here(&field(target, self.n.projection)?, locals)? else { return Ok(Landing::Elsewhere) };
        let base = field(target, self.n.base)?;
        let updated = match some(cells_get(locals, &base)?)? {
            Some(whole) => self.write_steps(&steps, &whole, result)?,
            None => None,
        };
        Ok(match updated {
            Some(updated) => Landing::Written(Self::replaced(locals, &base, &updated)?),
            None => Landing::Missing,
        })
    }

    /// writeDeref and writeThrough: a write through a pointer the top frame holds to a place in its own locals.
    fn write_deref(&self, locals: &V, depth: &V, target: &V, result: &V) -> Step<Option<V>> {
        let projection = field(target, self.n.projection)?;
        let rest = match look(&projection)? {
            V::Ctor(LIST_CONS, cell) if parts(&cell[0])?.0 == self.f.projections[projection::DEREF] => cell[1].clone(),
            V::Ctor(LIST_CONS | LIST_NIL, _) => return Ok(None),
            _ => trap(),
        };
        let pointer = found!(some(cells_get(locals, &field(target, self.n.base)?)?)?);
        let (tag, items) = parts(&pointer)?;
        if tag != self.f.values[value::POINTER] {
            return Ok(None);
        }
        let (root, place) = parts(&items[0])?;
        if root != self.f.local_root || !equal(&place[0], depth)? {
            return Ok(None);
        }
        let tail = found!(self.steps_here(&rest, locals)?);
        let whole = found!(some(cells_get(locals, &place[1])?)?);
        let mut steps = crate::items(&items[1])?;
        steps.extend(tail);
        let updated = found!(self.write_steps(&steps, &whole, result)?);
        Ok(Some(Self::replaced(locals, &place[1], &updated)?))
    }

    /// placeLocal.
    fn place_local(&self, locals: &V, source: &V) -> Step<Option<V>> {
        let steps = found!(self.steps_here(&field(source, self.n.projection)?, locals)?);
        let whole = found!(some(cells_get(locals, &field(source, self.n.base)?)?)?);
        self.read_steps(&steps, whole)
    }

    /// operandLocal.
    fn operand(&self, frame: &V, op: &V) -> Step<Option<V>> {
        let o = &self.f.operands;
        let (tag, items) = parts(op)?;
        let locals = field(frame, self.n.locals)?;
        if tag == o[operand::COPY] || tag == o[operand::MOVE] {
            self.place_local(&locals, &items[0])
        } else if tag == o[operand::LOCAL] {
            some(cells_get(&locals, &items[0])?)
        } else if tag == o[operand::VALUE] {
            Ok(Some(items[0].clone()))
        } else if tag == o[operand::CONSTANT] {
            let (constant, path) = parts(&items[0])?;
            Ok(if constant == self.f.function { Some(self.f.value(value::FUNCTION, [path[0].clone()])) } else { None })
        } else if tag == o[operand::CONTEXT] {
            Ok(Some(self.field_at(&field(&field(frame, self.n.activation)?, self.n.context)?, &items[0])?))
        } else {
            trap()
        }
    }

    /// rvalueLocal.
    fn rvalue(&self, frame: &V, rvalue: &V) -> Step<Option<V>> {
        let (tag, items) = parts(rvalue)?;
        if tag == self.f.rvalues[rvalue::VALUE] {
            return self.operand(frame, &items[0]);
        }
        if tag != self.f.rvalues[rvalue::AGGREGATE] {
            return Ok(None);
        }
        let mut values = Vec::new();
        for op in crate::items(&items[1])? {
            values.push(found!(self.operand(frame, &op)?));
        }
        let (kind, fields) = parts(&items[0])?;
        let a = &self.f.aggregates;
        Ok(if kind == a[aggregate::TUPLE] {
            Some(self.f.value(value::TUPLE, [list(&values)]))
        } else if kind == a[aggregate::ADT] {
            Some(self.f.value(value::ADT, [fields[0].clone(), fields[1].clone(), list(&values)]))
        } else if kind == a[aggregate::CLOSURE] {
            Some(self.f.value(value::CLOSURE, [fields[0].clone(), list(&values)]))
        } else {
            None
        })
    }

    /// assignLocal.
    fn assign(&self, store: &V, frame: &V, target: &V, rvalue: &V, height: u32) -> Step<Option<V>> {
        let result = found!(self.rvalue(frame, rvalue)?);
        let locals = field(frame, self.n.locals)?;
        let projection = field(target, self.n.projection)?;
        let written = match look(&projection)? {
            V::Ctor(LIST_NIL, _) => found!(some(cells_put(&locals, &field(target, self.n.base)?, &result)?)?),
            V::Ctor(LIST_CONS, _) => match self.write_projected(&locals, target, &result)? {
                Landing::Written(cells) => cells,
                Landing::Missing => return Ok(None),
                // depthOf: the store's height less one.
                Landing::Elsewhere => {
                    found!(self.write_deref(&locals, &monus(&field(store, height)?, &V::Num(1)), target, &result)?)
                }
            },
            _ => trap(),
        };
        Ok(Some(self.n.advance_with(frame, written)?))
    }

    /// jumpLocal (and kindsLocal, switchTarget).
    fn jump(&self, frame: &V, terminator: &V, arm_value: u32, arm_target: u32) -> Step<Option<V>> {
        let t = &self.f.terminators;
        let (tag, items) = parts(terminator)?;
        if tag == t[terminator::SWITCH] {
            let value = found!(self.operand(frame, &items[0])?);
            let (negative, magnitude) = found!(self.scalar_of(&value)?);
            let repr = self.repr_of(&value)?;
            let mut target = items[2].clone();
            for arm in crate::items(&items[1])? {
                let at = field(&arm, arm_value)?;
                if equal(&at, &repr)? || (!negative && equal(&at, &magnitude)?) {
                    target = field(&arm, arm_target)?;
                    break;
                }
            }
            Ok(Some(self.n.move_to(frame, target)?))
        } else if tag == t[terminator::WHEN_KIND] {
            for op in crate::items(&items[0])? {
                let value = found!(self.operand(frame, &op)?);
                if !equal(&self.f.kind(&value)?, &items[1])? {
                    return Ok(Some(self.n.move_to(frame, items[3].clone())?));
                }
            }
            Ok(Some(self.n.move_to(frame, items[2].clone())?))
        } else if tag == t[terminator::CHECK] {
            let condition = found!(self.operand(frame, &items[0])?);
            let (kind, value) = parts(&condition)?;
            Ok(if kind == self.f.values[value::BOOLEAN] && truth(&value[0]) == truth(&items[1]) {
                Some(self.n.move_to(frame, items[3].clone())?)
            } else {
                None
            })
        } else {
            Ok(None)
        }
    }
}

/// Where a write through a projection lands (Eval Landing).
enum Landing {
    Written(V),
    Missing,
    Elsewhere,
}

/// The forms last read, with the value they were read from, which the cache holds so it is that value while it is
/// held: localForms is kept once a request, so every step after the first reads its forms here.
static mut FORMS: Option<(V, Forms)> = None;

#[allow(static_mut_refs)]
fn local(forms: &V, names: &[V]) -> Step<Local> {
    let forms = look(forms)?;
    // SAFETY: a guest is single-threaded, and the cache is replaced only here, before any reference to it is taken.
    let cached = unsafe { &mut FORMS };
    let same = matches!((cached.as_ref(), forms), (Some((V::Rec(held), _)), V::Rec(given)) if Rc::ptr_eq(held, given));
    if !same {
        *cached = Some((forms.clone(), Forms::of(forms)?));
    }
    match cached {
        Some((_, f)) => Ok(Local { f, n: Names::of(names) }),
        None => trap(),
    }
}

/// `assign_local` (core's Eval.assignLocal): (store, frame, target, rvalue, localForms, the names, Store's `height`).
pub fn assign(v: &[V]) -> Step<V> {
    let [store, frame, target, rvalue, forms, names @ ..] = v else { trap() };
    let step = local(forms, names)?;
    Ok(option(step.assign(store, frame, target, rvalue, crate::tag(&crate::given(names, NAMES)))?))
}

/// `jump_local` (core's Eval.jumpLocal): (frame, terminator, localForms, the names, Arm's `value` and `target`).
pub fn jump(v: &[V]) -> Step<V> {
    let [frame, terminator, forms, names @ ..] = v else { trap() };
    let step = local(forms, names)?;
    let arm = |i: usize| crate::tag(&crate::given(names, NAMES + i));
    Ok(option(step.jump(frame, terminator, arm(0), arm(1))?))
}
