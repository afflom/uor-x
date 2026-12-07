import UorXJs.Js.Driver
import JsLibrary
open UorXJs.Js.Syntax

/-! Decodes the wire form written by `frontend/emit-wire.mjs` and runs each
script through the model as the host does: it answers each `uor.load` with
the library object of that path (`JsLibrary`, the host's index), keeps the
store of the first "js.prelude" stop as the prelude's checkpoint, and starts
every later script there (`Js.Driver.fromCheckpoint`). -/

abbrev D := StateT (List Nat) (Except String)

def tok : D Nat := do
  match (← get) with
  | [] => throw "unexpected end of input"
  | x :: rest => set rest; pure x

def many {α} (f : D α) : D (List α) := do
  let n ← tok
  let mut acc := #[]
  for _ in [0:n] do acc := acc.push (← f)
  pure acc.toList

def str : D String := do
  let cs ← many tok
  pure (String.ofList (cs.map Char.ofNat))

def opt {α} (f : D α) : D (Option α) := do
  match (← tok) with
  | 0 => pure none
  | _ => some <$> f

def nats := many tok
def flag : D Bool := (· != 0) <$> tok

def unop : D UnaryOp := do
  match (← tok) with
  | 0 => pure .neg | 1 => pure .plus | 2 => pure .logicalNot | 3 => pure .bitNot
  | 4 => pure .typeOf | 5 => pure .void | n => throw s!"unary {n}"

def binops : Array BinaryOp := #[.add, .sub, .mul, .div, .rem, .exp, .looseEq, .looseNe, .strictEq,
  .strictNe, .lt, .le, .gt, .ge, .bitAnd, .bitOr, .bitXor, .shl, .shr, .ushr, .instanceOf, .hasIn]
def binop : D BinaryOp := do
  let n ← tok
  match binops[n]? with | some o => pure o | none => throw s!"binary {n}"

def logop : D LogicalOp := do
  match (← tok) with
  | 0 => pure .conjunction | 1 => pure .disjunction | 2 => pure .coalesce | n => throw s!"logical {n}"

def ref : D Ref := do
  match (← tok) with
  | 0 => .local <$> tok | 1 => .capture <$> tok | 2 => .global <$> str | n => throw s!"ref {n}"

def target : D Target := do
  match (← tok) with
  | 0 => .binding <$> ref
  | 1 => do let o ← tok; let k ← nats; pure (.member o k)
  | 2 => do let o ← tok; let k ← tok; pure (.index o k)
  | 3 => .unsupported <$> str
  | n => throw s!"target {n}"

def node : D Node := do
  match (← tok) with
  | 0 => .numberLit <$> tok
  | 1 => .textLit <$> nats
  | 2 => .boolLit <$> flag
  | 3 => pure .nullLit
  | 4 => pure .thisLit
  | 5 => .read <$> ref
  | 6 => .typeofGlobal <$> str
  | 7 => .arrayLit <$> nats
  | 8 => .objectLit <$> many (do let k ← nats; let v ← tok; pure { key := k, value := v })
  | 9 => .functionLit <$> tok
  | 10 => do let o ← unop; let a ← tok; pure (.unary o a)
  | 11 => do let o ← binop; let a ← tok; let b ← tok; pure (.binary o a b)
  | 12 => do let o ← logop; let a ← tok; let b ← tok; pure (.logical o a b)
  | 13 => do let a ← tok; let b ← tok; let c ← tok; pure (.conditional a b c)
  | 14 => do let o ← opt binop; let t ← target; let v ← tok; pure (.assign o t v)
  | 15 => do
      let o : UpdateOp := if (← tok) == 0 then .increment else .decrement
      let p ← flag; let t ← target; pure (.update o p t)
  | 16 => .deleteProp <$> target
  | 17 => do let o ← tok; let k ← nats; pure (.member o k)
  | 18 => do let o ← tok; let k ← tok; pure (.index o k)
  | 19 => do let c ← tok; let a ← nats; pure (.call c a)
  | 20 => do
      let o ← tok
      let k ← (do match (← tok) with | 0 => Key.static <$> nats | _ => Key.computed <$> tok)
      let a ← nats; pure (.callMember o k a)
  | 21 => do let c ← tok; let a ← nats; pure (.construct c a)
  | 22 => .sequence <$> nats
  | 23 => .exprStmt <$> tok
  | 24 => .blockStmt <$> nats
  | 25 => pure .emptyStmt
  | 26 => do let t ← tok; let a ← tok; let b ← opt tok; pure (.ifStmt t a b)
  | 27 => do let t ← tok; let b ← tok; pure (.whileStmt t b)
  | 28 => do let b ← tok; let t ← tok; pure (.doWhileStmt b t)
  | 29 => do let i ← opt tok; let t ← opt tok; let u ← opt tok; let b ← tok; pure (.forStmt i t u b)
  | 30 => do let t ← target; let o ← tok; let b ← tok; pure (.forInStmt t o b)
  | 31 => .returnStmt <$> opt tok
  | 32 => .breakStmt <$> opt str
  | 33 => .continueStmt <$> opt str
  | 34 => .throwStmt <$> tok
  | 35 => do
      let b ← nats; let p ← opt tok; let h ← opt nats; let f ← opt nats; pure (.tryStmt b p h f)
  | 36 => do
      let d ← tok
      let cs ← many (do let t ← opt tok; let b ← nats; pure ({ test := t, body := b } : Case))
      pure (.switchStmt d cs)
  | 37 => do let l ← str; let b ← tok; pure (.labeledStmt l b)
  | 38 => .unsupported <$> str
  | n => throw s!"node {n}"

def function : D Function := do
  let name ← str
  let params ← nats
  let bindings ← many (do let n ← str; let c ← flag; pure ({ name := n, captured := c } : Binding))
  let captures ← many (do
    let k ← tok; let i ← tok; pure (if k == 0 then Capture.fromSlot i else Capture.fromCapture i))
  let selfSlot ← opt tok
  let argumentsSlot ← opt tok
  let hoisted ← many (do let s ← tok; let f ← tok; pure ({ slot := s, function := f } : Hoisted))
  let body ← nats
  let line ← tok
  let refused ← opt str
  pure { name, params, bindings, captures, selfSlot, argumentsSlot, hoisted, body, line, refused }

def script : D Script := do
  let nodes ← many node
  let lines ← nats
  let functions ← many function
  let entry ← tok
  let resultSlot ← opt tok
  pure { nodes, lines, functions, entry, resultSlot }

def decode (text : String) : Except String Script :=
  let toks := (text.splitOn " ").filterMap (fun t => t.toNat?)
  (·.1) <$> script.run toks


open UorXCore.Syntax in
/-- what the host keeps between runs: the bodies loaded so far and the
prelude's checkpoint -/
structure Host where
  loaded : List UorXCore.Syntax.Body := []
  checkpoint : Option Store := none
  preludeLoads : Nat := 0

open UorXCore.Syntax in
partial def answer (fuel : Nat) (host : Host) (prog : Program) : Outcome → Host × Outcome
  | o@(.effect "uor.load" [.text p] st) =>
    match libraryTable.get? p with
    | some body =>
      let prog' := UorXCore.Eval.withBody prog body
      answer fuel { host with loaded := body :: host.loaded } prog' (UorXJs.Js.Driver.continueLoad fuel prog' st)
    | none => (host, o)
  | .effect "js.prelude" _ st =>
    answer fuel { host with checkpoint := host.checkpoint <|> some st,
                            preludeLoads := if host.checkpoint.isSome then host.preludeLoads else host.loaded.length } prog
      (UorXJs.Js.Driver.resumeHost fuel prog st .unit)
  | o => (host, o)

open UorXCore.Syntax in
def runScript (fuel : Nat) (host : Host) (s : Script) : Host × Outcome :=
  let prog := host.loaded.foldl UorXCore.Eval.withBody (UorXJs.Js.Lower.lowerScript s)
  match host.checkpoint with
  | some st => answer fuel host prog (UorXJs.Js.Driver.fromCheckpoint fuel prog st s)
  | none => answer fuel host prog (UorXJs.Js.Driver.runScript fuel s)

open UorXCore.Syntax in
/-- the app's driver (app App.Drive::drive for JavaScript): each native call
and each host call takes one of the rounds, and a host call resumes with the
rounds left as its fuel -/
def appDrive : Nat → Program → Outcome → Outcome
  | 0, _, o => o
  | more + 1, prog, .native r call =>
    appDrive more prog (UorXCore.Eval.resumeNative call.fuel prog r call (UorXJs.Js.Runtime.step call))
  | more + 1, prog, o@(.effect op _ st) =>
    if op == "js.prelude" then appDrive more prog (UorXCore.Eval.resumeEffect more prog st .unit) else o
  | _, _, o => o

open UorXCore.Syntax in
/-- The fuel a script needs on Verdant: the least power of two with which
the app's run of it (one request, every library body it reaches sent with
it, as the host sends a closure) neither exhausts its fuel nor its rounds. -/
partial def fuelNeeded (s : Script) : Nat :=
  let prog := libraryTable.fold (fun p _ b => UorXCore.Eval.withBody p b) (UorXJs.Js.Lower.lowerScript s)
  let rec go (fuel : Nat) : Nat :=
    match appDrive fuel prog (UorXCore.Eval.run fuel prog "js/main" []) with
    | .exhausted | .native _ _ => go (2 * fuel)
    | _ => fuel
  go 1

-- jsrun <fuel> <file.wire>... : prints `<source path>\t<outcome>` per file
-- jsrun --measure <file.wire>... : prints `<source path>\t<fuel>` per file
def main (args : List String) : IO Unit := do
  match args with
  | "--measure" :: files =>
    for f in files do
      let text ← IO.FS.readFile f
      let (path, body) := match text.splitOn "\n" with
        | p :: b :: _ => (p, b) | _ => ("?", "")
      match decode body with
      | .error e => IO.println s!"{path}\tdecode error {e}"
      | .ok s => IO.println s!"{path}\t{fuelNeeded s}"
  | fuel :: files =>
    let mut host : Host := {}
    for f in files do
      let text ← IO.FS.readFile f
      let (path, body) := match text.splitOn "\n" with
        | p :: b :: _ => (p, b) | _ => ("?", "")
      match decode body with
      | .error e => IO.println s!"{path}\tdecode error {e}"
      | .ok s =>
        let t0 ← IO.monoMsNow
        let (host', o) := runScript fuel.toNat! host s
        host := host'
        let r := UorXJs.Js.Driver.outcomeText o
        let esc := (r.replace "\\" "\\\\").replace "\t" "\\t" |>.replace "\n" "\\n"
        IO.println s!"{path}\t{esc}"
        IO.eprintln s!"{path} {(← IO.monoMsNow) - t0}ms, {host.loaded.length} bodies loaded ({host.preludeLoads} by the prelude's top level)"
  | _ => IO.println "usage: jsrun <fuel> <file.wire>..."
