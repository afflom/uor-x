"""Write what the fixtures prove and the rust package's three proof scopes.

    python3 rust/authoring/fixtures.py

The front end (`uorx-mir embed`, run by fixtures/link.sh) writes each fixture's
modules into src/ and its data into fixtures/<fx>/: fixture.json (its name and
module prefix), cases.json (each identity case: theorem, body path, argument
definition), structure.json (the unit's tests, when it is one). From that data
alone, never from module text, this writes:

- src/<Mod>Theorems.lex.tex: per case, core's evaluation of the case equals
  UORust's (`same<i>x<j>`), and per unit test, the test passes (`passes<i>`),
  each at the fuel fixtures/tally.sh measured (fixtures/fuel.json). A case not
  yet measured gets no theorem: run tally.sh, then this again. More fuel keeps
  core's outcome (core's Laws, and RustLaws for Rust), so the measured fuel is
  enough.
- src/RustFixtures.lex.tex: `fixtures`, one Testing::Fixture per fixture (its
  program, its cases and its unit tests), the one module the tally's runner
  reads. Units never carry it: a unit ships its Identity module, not this.
- lexlean.toml (the model), laws.lexlean.toml (the model and RustLaws) and
  fixtures.lexlean.toml (every module but the laws), by tools/project.py.
"""
import json, pathlib, sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
SRC, FIX = ROOT / 'src', ROOT / 'fixtures'
sys.path.insert(0, str(ROOT.parent / 'tools'))
from project import write  # noqa: E402

HEAD = ('\\begin{lexlean}{%s}\n\\useglossary{lexlean.std.bool@1.2.0}\n\\useglossary{lexlean.std.nat@1.2.0}\n'
        '%s\\title{Natural number addition}\n\\begin{semanticmodule}\n')
TAIL = '\\end{semanticmodule}\n\\end{lexlean}\n'
STRUCTURE = 'UorXCore.Structure::'
MODEL = ['src/Lower.lex.tex', 'src/Mir.lex.tex', 'src/Natives.lex.tex', 'src/Prelude.lex.tex', 'src/Smoke.lex.tex', 'src/Testing.lex.tex']
LAWS = 'src/RustLaws.lex.tex'
CORE = [('core', 'core')]


def module(name, imports, declarations):
    """A LexLean module of these declarations; imports sorted, as LexLean wants them."""
    used = ''.join('\\importmodule{%s}\n' % m for m in sorted(set(imports)))
    return HEAD % (name, used) + '\n\n'.join(declarations) + ('\n' if declarations else '') + TAIL


def boolean(value):
    return 'true' if value else 'false'


def theorem(name, statement):
    return 'theorem{\n  name: %s,\n  parameters: [],\n  statement: %s,\n  proof: reflexivity{}\n}' % (name, statement)


def fixtures():
    """Every fixture the front end wrote, in name order."""
    found = [json.loads(p.read_text()) for p in FIX.glob('*/fixture.json')]
    return sorted(found, key=lambda f: f['name'])


def cons(items, ty):
    return ''.join('(cons %s ' % i for i in items) + '(nil %s)' % ty + ')' * len(items)


def tests_of(fixture):
    """The unit's tests (structure.json), as Structure.Test records; none when it is no unit."""
    structure = FIX / fixture['name'] / 'structure.json'
    tests = json.loads(structure.read_text())['tests'] if structure.exists() else []
    return ['(record %sTest {name := %s, body := %s, expectsPanic := %s})' % (
        STRUCTURE, json.dumps(t['name']), json.dumps(t['body']), boolean(t['expectsPanic'])) for t in tests]


def cases_of(fixture):
    return json.loads((FIX / fixture['name'] / 'cases.json').read_text())


def theorems(fixture, fuels, unmeasured):
    """The fixture's theorems module, from its cases, its unit tests and the measured fuel."""
    fx, identity = fixture['name'], fixture['module'] + 'Identity'
    program = '(%s::program)' % identity
    measured = fuels.get(fx, {})
    declarations = []
    for case in cases_of(fixture):
        fuel = measured.get(case['theorem'])
        if fuel is None:
            unmeasured.append('%s %s' % (fx, case['theorem']))
            continue
        path, args = json.dumps(case['body']), '(%s::%s)' % (identity, case['arguments'])
        declarations.append(theorem(case['theorem'], '((Natives::evaluate %d %s %s %s) = (Mir::evaluate %d %s %s %s))' % (
            fuel, program, path, args, fuel, program, path, args)))
    tests = tests_of(fixture)
    for i, test in enumerate(tests):
        fuel = measured.get('passes%d' % i)
        if fuel is None:
            unmeasured.append('%s passes%d' % (fx, i))
            continue
        declarations.append(theorem('passes%d' % i, '((UorXCore.Census::passes (Testing::runOne %d %s %s)) = true)' % (
            fuel, program, test)))
    imports = [identity, 'Mir', 'Natives'] + (['Testing', 'UorXCore.Census', 'UorXCore.Structure'] if tests else [])
    return module(fixture['module'] + 'Theorems', imports, declarations)


def record(fixture):
    """The fixture as a Testing::Fixture: its program, one Case per identity case, its unit tests."""
    identity = fixture['module'] + 'Identity'
    runs = ['(record Testing::Case {name := %s, body := %s, arguments := (%s::%s)})' % (
        json.dumps(c['theorem']), json.dumps(c['body']), identity, c['arguments']) for c in cases_of(fixture)]
    return '(record Testing::Fixture {name := %s, program := (%s::program), runs := %s, tests := %s})' % (
        json.dumps(fixture['name']), identity, cons(runs, 'Testing::Case'), cons(tests_of(fixture), STRUCTURE + 'Test'))


def main():
    fuels = json.loads((FIX / 'fuel.json').read_text()) if (FIX / 'fuel.json').exists() else {}
    found, unmeasured = fixtures(), []
    for fixture in found:
        (SRC / (fixture['module'] + 'Theorems.lex.tex')).write_text(theorems(fixture, fuels, unmeasured))
    listed = cons([record(f) for f in found], 'Testing::Fixture')
    (SRC / 'RustFixtures.lex.tex').write_text(module('RustFixtures', ['Testing', 'UorXCore.Structure'] + [f['module'] + 'Identity' for f in found], [
        'definition{\n  name: fixtures,\n  parameters: [],\n  result: (List Testing::Fixture),\n  body: %s\n}' % listed]))
    write(ROOT / 'lexlean.toml', 'uor-x-rust', 'UorXRust', MODEL, CORE)
    write(ROOT / 'laws.lexlean.toml', 'uor-x-rust-laws', 'UorXRust', MODEL + [LAWS], CORE, '.lexlean-laws', 'laws.lexlean.lock')
    every = [str(p.relative_to(ROOT)) for p in SRC.rglob('*.lex.tex')]
    write(ROOT / 'fixtures.lexlean.toml', 'uor-x-rust-fixtures', 'UorXRust', [e for e in every if e != LAWS], CORE, '.lexlean-fixtures', 'fixtures.lexlean.lock')
    for fixture in found:
        print(fixture['name'], 'theorems written')
    if unmeasured:
        print(len(unmeasured), 'cases not yet measured, so without theorems: run fixtures/tally.sh, then this again')


main()
