"""Turn the front end's fixture embeddings into rust package modules plus identity theorems."""
import json, os, re, subprocess, sys
ROOT = os.path.dirname(os.path.abspath(__file__))
if os.path.basename(ROOT) == 'authoring':
    ROOT = os.path.dirname(ROOT)
FIX = ROOT + '/fixtures'
# Each case's fuel is measured, never chosen: fixtures/tally.sh runs every case
# by code, doubling from 1 until no evaluator is exhausted, and writes the
# fuel each needed to fixtures/fuel.json. A case not yet measured gets no
# theorem (run tally.sh, then this again). More fuel keeps core's outcome
# (core's Laws.steppedMoreFuelKeepsTheOutcome), so the measured fuel is enough.
FUELS = json.load(open(FIX + '/fuel.json')) if os.path.exists(FIX + '/fuel.json') else {}
unmeasured = []
out_entries = []

def hexbytes(text):
    return '0x' + text.encode().hex()

def strs(items, ty='String'):
    return ''.join('(cons %s ' % i for i in items) + '(nil %s)' % ty + ')' * len(items)

def unit_module(fx, mod, bodies, tests):
    """The unit's Structure (from the front end's structure.json: packages,
    targets, modules, tests; effects are Census.hostCalls of the lowered
    program) and one theorem per test: it passes through core."""
    S = 'UorXCore.Structure::'
    st = json.load(open(FIX + '/' + fx + '/structure.json'))
    def checksum(c):
        if c['kind'] == 'none':
            return '(ctor %sChecksum.none)' % S
        return '(ctor %sChecksum.%s 0x%s)' % (S, c['kind'], c['hex'])
    packages = ['(record %sPackage {name := %s, version := %s, ecosystem := (ctor %sEcosystem.%s), source := %s, checksum := %s, license := %s, dependencies := %s, local := %s})' % (
        S, hexbytes(p['name']), hexbytes(p['version']), S, p['ecosystem'], hexbytes(p['source']), checksum(p['checksum']),
        hexbytes(p['license'] or ''), strs([str(d) for d in p['dependencies']], 'Nat'), 'true' if p['local'] else 'false') for p in st['packages']]
    targets = ['(record %sTarget {name := %s, kind := %s, roots := %s, settings := %s})' % (
        S, hexbytes(t['name']), hexbytes(t['kind']), strs([hexbytes(r) for r in t['roots']], 'Bytes'),
        strs(['(record %sSetting {key := %s, value := %s})' % (S, hexbytes(x['key']), hexbytes(x['value'])) for x in t['settings']], S + 'Setting')) for t in st['targets']]
    mods = ['(record %sModule {path := %s, package := %d, target := %d, bodies := %s})' % (
        S, hexbytes(m['path']), m['package'], m['target'], strs([json.dumps(b) for b in m['bodies']])) for m in st['modules']]
    tests = st['tests']
    name, version = st['name'], st['version']
    package, target = None, None
    tlist = ['(record %sTest {name := %s, body := %s, expectsPanic := %s})' % (S, json.dumps(t['name']), json.dumps(t['body']), 'true' if t['expectsPanic'] else 'false') for t in tests]
    decls = []
    decls.append('definition{\n  name: tests,\n  parameters: [],\n  result: (List %sTest),\n  body: %s\n}' % (S, strs(tlist, S + 'Test')))
    decls.append('definition{\n  name: structure,\n  parameters: [],\n  result: %sStructure,\n  body: (record %sStructure {name := %s, version := %s, namespace := %s, created := %s, root := 0, packages := %s, targets := %s, modules := %s, effects := (UorXCore.Census::hostCalls (Lower::lower (%sIdentity::program))), tests := (tests)})\n}' % (
        S, S, hexbytes(name), hexbytes(version), hexbytes(st['namespace']), hexbytes(st['created']),
        strs(packages, S + 'Package'), strs(targets, S + 'Target'), strs(mods, S + 'Module'), mod))
    for i, t in enumerate(tests):
        fuel = FUELS.get(fx, {}).get('passes%d' % i)
        if fuel is None:
            unmeasured.append('%s passes%d' % (fx, i))
            continue
        decls.append('theorem{\n  name: passes%d,\n  parameters: [],\n  statement: ((UorXCore.Census::passes (Testing::runOne %d (%sIdentity::program) (record %sTest {name := %s, body := %s, expectsPanic := %s}))) = true),\n  proof: reflexivity{}\n}' % (
            i, fuel, mod, S, json.dumps(t['name']), json.dumps(t['body']), 'true' if t['expectsPanic'] else 'false'))
    head = '\\begin{lexlean}{%sUnit}\n\\useglossary{lexlean.std.bool@1.2.0}\n\\useglossary{lexlean.std.nat@1.2.0}\n\\importmodule{%sIdentity}\n\\importmodule{Lower}\n\\importmodule{Testing}\n\\importmodule{UorXCore.Census}\n\\importmodule{UorXCore.Structure}\n\\title{Natural number addition}\n\\begin{semanticmodule}\n' % (mod, mod)
    open(ROOT + '/src/%sUnit.lex.tex' % mod, 'w').write(head + '\n\n'.join(decls) + '\n\\end{semanticmodule}\n\\end{lexlean}\n')
    return 'src/%sUnit.lex.tex' % mod
# The module names the front end gives the bodies `--link` brings in: a linked
# library crate's (core) and the link's own (constants such as i32::MIN).
LINKED = ('core', 'linked')
LIBRARY = {}
def library_module(part, b):
    """Write b's definition, from its part file, as module RustLibrary.<Name>."""
    text = fix_module(open(part).read())
    block = re.search(r'(?ms)^definition\{\n  name: %s,\n.*?^\}\n' % re.escape(b['name']), text).group(0)
    head = text[:text.index('\\begin{semanticmodule}\n') + len('\\begin{semanticmodule}\n')]
    lib_name = 'RustLibrary.' + b['name'][0].upper() + b['name'][1:]
    head = re.sub(r'\\begin\{lexlean\}\{[^}]*\}', lambda m: '\\begin{lexlean}{%s}' % lib_name, head)
    rel = 'src/RustLibrary/%s.lex.tex' % lib_name.split('.')[1]
    os.makedirs(ROOT + '/src/RustLibrary', exist_ok=True)
    open(ROOT + '/' + rel, 'w').write(head + block + '\\end{semanticmodule}\n\\end{lexlean}\n')
    return lib_name, rel
# A case as a body of no arguments: it calls the case's body on the case's
# arguments (constants: the vectors are integers, booleans and characters)
# and returns what that returns. Its path is CASE and the case's theorem.
CASE = 'uorx-case '
def balanced(items, ty):
    """A (List ty) term of items whose nesting grows with log(len(items)), not
    len(items): LexLean reads a module as JSON, which bounds its nesting."""
    if not items:
        return '(nil %s)' % ty
    if len(items) == 1:
        return '(cons %s (nil %s))' % (items[0], ty)
    half = len(items) // 2
    return '(prim append %s %s : (List %s))' % (balanced(items[:half], ty), balanced(items[half:], ty), ty)
def first_term(text, at):
    """The balanced term that starts at text[at] ('(')."""
    depth, k, quoted = 0, at, False
    while True:
        ch = text[k]
        if quoted:
            if ch == '\\': k += 1
            elif ch == '"': quoted = False
        elif ch == '"': quoted = True
        elif ch == '(': depth += 1
        elif ch == ')':
            depth -= 1
            if depth == 0: return text[at:k + 1]
        k += 1
def case_body(name, path, part, b, args):
    text = fix_module(open(part).read())
    block = re.search(r'(?ms)^definition\{\n  name: %s,\n.*?^\}\n' % re.escape(b['name']), text).group(0)
    locals = block.index('locals := ')
    returns = first_term(block, block.index('(cons ', locals) + len('(cons '))
    constants = [a.replace('UorXRust.Mir::', 'Mir::').replace('Mir::Value.', 'Mir::Const.') for a in args]
    operands = ''.join('(cons (ctor Mir::Operand.constant %s) ' % c for c in constants) + '(nil Mir::Operand)' + ')' * len(constants)
    call = '(ctor Mir::Terminator.call (record Mir::Place {base := 0, projection := (nil Mir::Proj)}) (ctor Mir::Callee.body %s) %s (ctor Option.some [Nat] 1) (ctor Option.none [Mir::Span]))' % (json.dumps(b['path']), operands)
    blocks = '(cons (record Mir::Block {statements := (nil Mir::Statement), terminator := %s}) (cons (record Mir::Block {statements := (nil Mir::Statement), terminator := (ctor Mir::Terminator.exit)}) (nil Mir::Block)))' % call
    return 'definition{\n  name: %s,\n  parameters: [],\n  result: Mir::Body,\n  body: (record Mir::Body {path := %s, arity := 0, locals := (cons %s (nil Mir::Ty)), blocks := %s, entry := 0, tracked := (ctor Option.none [Bool])})\n}' % (name, json.dumps(path), returns, blocks)
def fix_module(text):
    text = text.replace('\\useglossary{uorust.mir@1.0.0}\n', '')
    text = re.sub(r'\\title\{[^}]*\}', r'\\title{Natural number addition}', text)
    text = text.replace('\\importmodule{UorXRust.Mir}', '\\importmodule{Mir}')
    text = text.replace('\\importmodule{UorXRust.Prelude}', '\\importmodule{Prelude}')
    return text.replace('UorXRust.Mir::', 'Mir::')
for fx, mod in [('core-bool', 'CoreBool'), ('walk', 'Walk'), ('corpus', 'Corpus'), ('accept', 'Accept')]:
    d = FIX + '/' + fx
    bodies = json.load(open(d + '/bodies.json'))
    if isinstance(bodies, dict):
        bodies = bodies.get('bodies', bodies)
    embedded = json.load(open(d + '/vectors.json'))
    vectors = {b['path']: b for b in embedded['bodies']}
    # The program's target and checks are the dump's own facts (target.toml,
    # carried by the front end): never assumed here.
    facts = embedded.get('program')
    if not facts or facts.get('big_endian') is None:
        sys.exit('%s: vectors.json has no program facts (run fixtures/link.sh)' % fx)
    flag = lambda key: 'true' if facts[key] else 'false'
    # Library bodies (those --link brought in) are not the unit's: each is its
    # own module of RustLibrary, named by the body's κ, written once however
    # many units reach it. A unit ships its own bodies (`own`) and loads the
    # rest by uor.load; `program` is the whole, for the identity cases.
    library = [b for b in bodies if b['module'] in LINKED]
    for b in library:
        lib_name, src = library_module(d + '/' + b['file'], b)
        out_entries.append(src)
        LIBRARY[b['path']] = {'path': b['path'], 'kappa': b['kappa'], 'module': lib_name, 'name': b['name']}
    own = [b for b in bodies if b['module'] not in LINKED]
    files = sorted({b['file'] for b in own})
    imports = sorted({LIBRARY[b['path']]['module'] for b in library})
    for f in files:
        src = fix_module(open(d + '/' + f).read())
        name = re.search(r'\\begin\{lexlean\}\{([^}]*)\}', src).group(1)
        dst = ROOT + '/src/' + f
        os.makedirs(os.path.dirname(dst), exist_ok=True)
        open(dst, 'w').write(src)
        out_entries.append('src/' + f)
        imports.append(name)
    def qual(b):
        if b['module'] in LINKED:
            return LIBRARY[b['path']]['module'] + '::' + b['name']
        mod_name = re.search(r'\\begin\{lexlean\}\{([^}]*)\}', fix_module(open(d + '/' + b['file']).read())).group(1)
        return mod_name + '::' + b['name']
    def program_of(name, bs, extra=()):
        return 'definition{\n  name: %s,\n  parameters: [],\n  result: Mir::Program,\n  body: %s\n}' % (name, '(record Mir::Program {bodies := %s, dictionary := (nil Mir::Binding), ubChecks := %s, contractChecks := %s, overflowChecks := %s, pointerWidth := %d, bigEndian := %s, globals := %d})' % (
            balanced(['(%s)' % qual(b) for b in bs] + ['(%s)' % w for w in extra], 'Mir::Body'),
            flag('ub_checks'), flag('contract_checks'), flag('overflow_checks'),
            facts['pointer_width'], flag('big_endian'), facts['globals']))
    decls = [program_of('program', bodies), program_of('own', own)]
    cases, wrappers = [], []
    for i, b in enumerate(bodies):
        v = vectors.get(b['path'])
        runs = v['vectors'] if v and v.get('vectors') else [None]
        for j, args in enumerate(runs):
            if args is None:
                lst = '(nil Mir::Value)'
            else:
                lst = ''.join('(cons %s ' % a.replace('UorXRust.Mir::', 'Mir::') for a in args) + '(nil Mir::Value)' + ')' * len(args)
            t, a, c = 'same%dx%d' % (i, j), 'args%dx%d' % (i, j), 'case%dx%d' % (i, j)
            cases.append({'theorem': t, 'arguments': a, 'body': b['path'], 'args': args or [], 'case': CASE + t})
            decls.append('definition{\n  name: %s,\n  parameters: [],\n  result: (List Mir::Value),\n  body: %s\n}' % (a, lst))
            decls.append(case_body(c, CASE + t, d + '/' + b['file'], b, args or []))
            wrappers.append(c)
            fuel = FUELS.get(fx, {}).get(t)
            if fuel is None:
                unmeasured.append('%s %s' % (fx, t))
                continue
            decls.append('theorem{\n  name: %s,\n  parameters: [],\n  statement: ((Natives::evaluate %d (program) %s (%s)) = (Mir::evaluate %d (program) %s (%s))),\n  proof: reflexivity{}\n}' % (
                t, fuel, json.dumps(b['path']), a, fuel, json.dumps(b['path']), a))
    # `cases`: the unit's own bodies and one case body per case, so a host runs
    # every case as a test of no arguments (library bodies load on demand).
    decls.append(program_of('cases', own, wrappers))
    head = '\\begin{lexlean}{%sIdentity}\n\\useglossary{lexlean.std.bool@1.2.0}\n\\useglossary{lexlean.std.nat@1.2.0}\n\\importmodule{Mir}\n\\importmodule{Natives}\n%s\\title{Natural number addition}\n\\begin{semanticmodule}\n' % (mod, ''.join('\\importmodule{%s}\n' % m for m in sorted(imports)))
    open(ROOT + '/src/%sIdentity.lex.tex' % mod, 'w').write(head + '\n\n'.join(decls) + '\n\\end{semanticmodule}\n\\end{lexlean}\n')
    out_entries.append('src/%sIdentity.lex.tex' % mod)
    json.dump(cases, open(FIX + '/%s-cases.json' % fx, 'w'), indent=1)
    if os.path.exists(d + '/structure.json'):
        out_entries.append(unit_module(fx, mod, bodies, None))
    print(fx, len(bodies), 'bodies', len(cases), 'cases')
# The library index: each library body's path, κ and module, for the host to
# answer uor.load by path.
json.dump(sorted(LIBRARY.values(), key=lambda e: e['path']), open(FIX + '/library.json', 'w'), indent=1)
# Two proof scopes, as Verdant splits its own: lexlean.toml is the model
# (Mir, Prelude, Lower, Natives, Testing, Smoke) and verifies fast;
# fixtures.lexlean.toml holds the fixture programs, their identity cases and
# their units, with its own build root and lock.
MODEL = ['src/Lower.lex.tex', 'src/Mir.lex.tex', 'src/Natives.lex.tex', 'src/Prelude.lex.tex', 'src/Smoke.lex.tex', 'src/Testing.lex.tex']
def scope(text, name, entries, root, lock):
    text = re.sub(r'(?m)^name = .*$', 'name = "%s"' % name, text)
    text = re.sub(r'(?ms)^entrypoints = \[.*?\]', 'entrypoints = [' + ', '.join('"%s"' % e for e in entries) + ']', text)
    text = re.sub(r'(?m)^build_root = .*$', 'build_root = "%s"' % root, text)
    return re.sub(r'(?m)^lockfile = .*$', 'lockfile = "%s"' % lock, text)
base = open(ROOT + '/lexlean.toml').read()
open(ROOT + '/lexlean.toml', 'w').write(scope(base, 'uor-x-rust', MODEL, '.lexlean', 'lexlean.lock'))
# laws.lexlean.toml: the model and the laws Rust's evaluation keeps (RustLaws).
open(ROOT + '/laws.lexlean.toml', 'w').write(scope(base, 'uor-x-rust-laws', sorted(MODEL + ['src/RustLaws.lex.tex']), '.lexlean-laws', 'laws.lexlean.lock'))
open(ROOT + '/fixtures.lexlean.toml', 'w').write(scope(base, 'uor-x-rust-fixtures', sorted(set(out_entries)), '.lexlean-fixtures', 'fixtures.lexlean.lock'))
# Each scope's [limits] come from the sources it reads (rust's and core's).
for toml in ('lexlean.toml', 'laws.lexlean.toml', 'fixtures.lexlean.toml'):
    subprocess.run([sys.executable, ROOT + '/../tools/withlimits.py', ROOT + '/' + toml, ROOT + '/src', ROOT + '/../core/src'], check=True)
print(json.dumps(sorted(out_entries)))
if unmeasured:
    print(len(unmeasured), 'cases not yet measured, so without theorems: run fixtures/tally.sh, then this again')
