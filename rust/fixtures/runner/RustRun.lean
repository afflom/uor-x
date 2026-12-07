import Lean.Data.Json
import UorXRust.RustFixtures
open Lean UorXRust

/-! Runs every fixture of `RustFixtures.fixtures` by code (Lean's compiler, not
its kernel) and prints one JSON object per line: each case of each fixture,
then each of its unit's tests.

A case runs its body through core (`Natives.evaluate`: lowered, run by
`UorXCore.Eval` with Rust's natives) and through UORust's own evaluator
(`Mir.evaluate`), and again from the entry body alone with each `uor.load`
answered from the fixture's program, as a unit runs when its library bodies are
κ objects in the store. Its line names the outcome through core and each
evaluator that gives another.

Fuel is measured, not chosen: the least power of two from `firstFuel` at which
no evaluator stops exhausted. Fixture programs are tests that end under rustc,
so the search ends; `fixtures/fuel.json` keeps the fuel found, and the
fixtures' theorems are stated with it. -/

deriving instance BEq for Mir.Signed, Mir.AssertKind, Mir.Value

/-- An outcome's kind, and the text it carries when it carries one. -/
structure Tag where
  kind : String
  detail : Option String := none

instance : ToJson Tag where
  toJson t := Json.mkObj ([("kind", toJson t.kind)] ++ (t.detail.map fun d => ("detail", toJson d)).toList)

def tag : Mir.Outcome → Tag
  | .returned _ => { kind := "returned" }
  | .panicked _ => { kind := "panicked" }
  | .ub r => { kind := "ub", detail := r }
  | .undefined k => { kind := "undefined", detail := k }
  | .unlinked p => { kind := "unlinked", detail := p }
  | .aborted => { kind := "aborted" }
  | .exhausted => { kind := "exhausted" }
  | .running _ => { kind := "running" }

/-- Whether two outcomes are the same outcome, with the same value or reason. -/
def same : Mir.Outcome → Mir.Outcome → Bool
  | .returned a, .returned b => a == b
  | .panicked a, .panicked b => a == b
  | .ub a, .ub b => a == b
  | .undefined a, .undefined b => a == b
  | .unlinked a, .unlinked b => a == b
  | .aborted, .aborted => true
  | .exhausted, .exhausted => true
  | _, _ => false

def spent : Mir.Outcome → Bool
  | .exhausted => true
  | _ => false

/-- The least fuel a run is given: one step. -/
def firstFuel : Nat := 1

/-- The least power of two at which `ends` holds, from `fuel` up. -/
partial def settle (ends : Nat → Bool) (fuel : Nat) : Nat :=
  if ends fuel then fuel else settle ends (fuel + fuel)

/-- Run from the entry body alone, answering each uor.load from `full`: what a
unit does when the library bodies are κ objects in the store. Counts the loads. -/
partial def loading (fuel : Nat) (full mir : Mir.Program) (program : UorXCore.Syntax.Program) (loads : Nat) :
    UorXCore.Syntax.Outcome → UorXCore.Syntax.Outcome × Nat
  | o@(.effect "uor.load" [.text path] store) =>
    match full.bodies.find? (·.path == path) with
    | some b =>
      let grown := Natives.withMirBody mir b
      loading fuel full grown (UorXCore.Eval.withBody program (Lower.bodyTo grown b)) (loads + 1)
        (Natives.continueLoad fuel mir program b store)
    | none => (o, loads)
  | o => (o, loads)

def onDemand (fuel : Nat) (full : Mir.Program) (path : String) (args : List Mir.Value) : Mir.Outcome × Nat :=
  let mir := { full with bodies := full.bodies.filter (·.path == path) }
  let (o, n) := loading fuel full mir (Lower.lower mir) 0 (Natives.runRust fuel mir path (Lower.valuesTo args))
  (Natives.observe o, n)

/-- A case's line: its outcome through core, the fuel it needs, the bodies it
loads on demand, and each evaluator whose outcome differs ("mir": UORust's
evaluator; "loaded": core run on demand). -/
def identity (fixture : Testing.Fixture) (run : Testing.Case) : Json :=
  let core f := Natives.evaluate f fixture.program run.body run.arguments
  let mir f := Mir.evaluate f fixture.program run.body run.arguments
  let fuel := settle (fun f => !spent (core f) && !spent (mir f)) firstFuel
  let (loaded, loads) := onDemand fuel fixture.program run.body run.arguments
  let differs := [("mir", mir fuel), ("loaded", loaded)].filter (fun (_, o) => !same (core fuel) o)
  Json.mkObj [("fixture", toJson fixture.name), ("case", toJson run.name), ("outcome", toJson (tag (core fuel))),
    ("fuel", toJson fuel), ("loads", toJson loads),
    ("differs", Json.mkObj (differs.map fun (evaluator, o) => (evaluator, toJson (tag o))))]

/-- A unit test's line, under the name of the theorem that states it passes
(`passes<index>`): whether it passes through core (it returns, or raises a panic
exactly when it expects one) at the fuel it needs. -/
def unit (fixture : Testing.Fixture) (test : UorXCore.Structure.Test) (index : Nat) : Json :=
  let run f := Testing.runOne f fixture.program test
  let fuel := settle (fun f => match (run f).outcome with | .exhausted => false | _ => true) firstFuel
  let kind := if UorXCore.Census.passes (run fuel) then "passes" else "fails"
  Json.mkObj [("fixture", toJson fixture.name), ("case", toJson ("passes" ++ toString index)),
    ("test", toJson test.name), ("outcome", toJson ({ kind } : Tag)), ("fuel", toJson fuel)]

/-- Every line, each to be computed on its own. -/
def lines : List (Unit → Json) :=
  RustFixtures.fixtures.flatMap fun fixture =>
    fixture.runs.map (fun run _ => identity fixture run) ++
    fixture.tests.zipIdx.map (fun (test, index) _ => unit fixture test index)

def main : IO Unit := do
  let tasks := lines.map fun line => Task.spawn line
  for task in tasks do
    IO.println task.get.compress
