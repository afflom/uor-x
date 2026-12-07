#!/usr/bin/env python3
"""tally.py MODULES TALLY: run every fixture case by code (Lean's compiler, not
its kernel), measure the fuel it needs, and print, per case, the outcome
through core and whether it is the outcome UORust's own MIR evaluator gives.

MODULES is a lexlean build's modules/ directory (UorXCore/, UorXRust/); TALLY
is a lake project with UorXCore, UorXRust and LexLeanRuntime libraries. The
copies lose their theorems (lake's compiled reflexivity checks disagree with
the kernel's), and Tally.lean gets one #eval per case, read from the fixture's
cases.json and the unit's tests.

Fuel is measured, not chosen: from 1, doubled until no evaluator stops
exhausted. Fixture programs are tests that end under rustc, so the search ends;
the fuel found is what tools-fixtures.py states each theorem with."""
import json, os, re, shutil, sys
mods, tally = sys.argv[1], sys.argv[2]
here = os.path.dirname(os.path.abspath(__file__))
for lib in ['UorXCore', 'UorXRust']:
    shutil.rmtree(os.path.join(tally, lib), ignore_errors=True)
    shutil.copytree(os.path.join(mods, lib), os.path.join(tally, lib))
FIXTURES = [('core-bool', 'CoreBool'), ('walk', 'Walk'), ('corpus', 'Corpus'), ('accept', 'Accept')]
out = ['open UorXRust',
       'deriving instance BEq for Mir.Signed, Mir.AssertKind, Mir.Value',
       'def tag : Mir.Outcome → String',
       '| .returned _ => "returned"', '| .panicked _ => "panicked"', '| .ub r => "ub: " ++ r',
       '| .undefined k => "undefined: " ++ k', '| .unlinked p => "unlinked: " ++ p',
       '| .aborted => "aborted"', '| .exhausted => "exhausted"', '| .running _ => "running"',
       'def same : Mir.Outcome → Mir.Outcome → Bool',
       '| .returned a, .returned b => a == b', '| .panicked a, .panicked b => a == b',
       '| .ub a, .ub b => a == b', '| .undefined a, .undefined b => a == b',
       '| .unlinked a, .unlinked b => a == b', '| .aborted, .aborted => true',
       '| .exhausted, .exhausted => true', '| _, _ => false',
       'def spent : Mir.Outcome → Bool', '| .exhausted => true', '| _ => false',
       '/-- The least power of two at which `ends` holds, from `fuel` up. -/',
       'partial def settle (ends : Nat → Bool) (fuel : Nat) : Nat :=',
       '  if ends fuel then fuel else settle ends (fuel + fuel)',
       '/-- Run from the entry body alone, answering each uor.load from `full`: what a',
       '    unit does when the library bodies are κ objects in the store. -/',
       'partial def loading (fuel : Nat) (full mir : Mir.Program) (program : UorXCore.Syntax.Program) (loads : Nat) : UorXCore.Syntax.Outcome → UorXCore.Syntax.Outcome × Nat',
       '  | o@(.effect "uor.load" [.text path] store) => match full.bodies.find? (·.path == path) with',
       '    | some b => loading fuel full (Natives.withMirBody mir b) (UorXCore.Eval.withBody program (Lower.bodyTo (Natives.withMirBody mir b) b)) (loads + 1) (Natives.continueLoad fuel mir program b store)',
       '    | none => (o, loads)',
       '  | o => (o, loads)',
       'def onDemand (fuel : Nat) (full : Mir.Program) (path : String) (args : List Mir.Value) : Mir.Outcome × Nat :=',
       '  let mir := { full with bodies := full.bodies.filter (·.path == path) }',
       '  let program := Lower.lower mir',
       '  let (o, n) := loading fuel full mir program 0 (Natives.runRust fuel mir path (Lower.valuesTo args))',
       '  (Natives.observe o, n)',
       'def identity (fx case : String) (core mir : Nat → Mir.Outcome) (program : Mir.Program) (path : String) (args : List Mir.Value) : IO Unit := do',
       '  let fuel := settle (fun f => !spent (core f) && !spent (mir f)) 1',
       '  let (loaded, n) := onDemand fuel program path args',
       '  IO.println ("fuel " ++ fx ++ " " ++ case ++ " " ++ toString fuel)',
       '  IO.println ("loads " ++ fx ++ " " ++ case ++ " " ++ toString n)',
       '  IO.println (fx ++ " " ++ case ++ " | " ++ tag (core fuel) ++ (if same (core fuel) (mir fuel) then "" else " | DIFFERS from Mir: " ++ tag (mir fuel)) ++ (if same (core fuel) loaded then "" else " | DIFFERS loaded on demand: " ++ tag loaded))',
       'def unit (fx case : String) (run : Nat → UorXCore.Census.TestRun) : IO Unit := do',
       '  let fuel := settle (fun f => match (run f).outcome with | .exhausted => false | _ => true) 1',
       '  IO.println ("fuel " ++ fx ++ " " ++ case ++ " " ++ toString fuel)',
       '  IO.println (fx ++ " " ++ case ++ " | " ++ (if UorXCore.Census.passes (run fuel) then "passes" else "fails"))',
       'def units (fx : String) (program : Mir.Program) (tests : List UorXCore.Structure.Test) : IO Unit :=',
       '  tests.zipIdx.forM fun (test, i) => unit fx ("passes" ++ toString i) (fun f => Testing.runOne f program test)']
imports, evals = ['import UorXRust.Natives', 'import UorXRust.Testing'], []
for fx, mod in FIXTURES:
    ident = 'UorXRust.%sIdentity' % mod
    if not os.path.exists(os.path.join(tally, 'UorXRust', '%sIdentity.lean' % mod)):
        continue
    imports.append('import ' + ident)
    for c in json.load(open(os.path.join(here, '%s-cases.json' % fx))):
        call = '%s.program %s %s.%s' % (ident, json.dumps(c['body']), ident, c['arguments'])
        evals.append('#eval identity "%s" "%s" (fun f => Natives.evaluate f %s) (fun f => Mir.evaluate f %s) %s.program %s %s.%s' % (fx, c['theorem'], call, call, ident, json.dumps(c['body']), ident, c['arguments']))
    st = os.path.join(here, fx, 'structure.json')
    if os.path.exists(st):
        imports.append('import UorXRust.%sUnit' % mod)
        evals.append('#eval units "%s" %s.program UorXRust.%sUnit.tests' % (fx, ident, mod))
strip = lambda s: re.sub(r'\npublic theorem [^\n]*\n(  [^\n]*\n)*', '\n', s)
for lib in ['UorXCore', 'UorXRust']:
    for root, _, files in os.walk(os.path.join(tally, lib)):
        for f in files:
            if f.endswith('.lean'):
                p = os.path.join(root, f); t = strip(open(p).read()); open(p, 'w').write(t)
open(os.path.join(tally, 'Tally.lean'), 'w').write('\n'.join(imports + out + evals) + '\n')
print(len(evals), 'cases')
