"""Extract named definitions from Mir.lex.tex and adapt them to core's Value.

Mechanical edits only: a closure arm is added beside each function arm (same
right-hand side when it does not use the bound name), and a pointer pattern
`Value.pointer a b c` becomes `Value.pointer a b` when none of a, b, c is used.
Anything else is left for a human and reported."""
import re, sys

def defs(text):
    out = {}
    for m in re.finditer(r'^(definition|theorem)\{\n  name: (\w+),.*?^\}\n', text, re.S | re.M):
        out[m.group(2)] = m.group(0)
    return out

def balance(s):
    d = 0
    for ch in s:
        if ch == '(':
            d += 1
        elif ch == ')':
            d -= 1
    return d

ARM = re.compile(r'^(\s*)\| Value\.function (\w+) => (.*)$')
PTR = re.compile(r'\| Value\.pointer (\w+) (\w+) (\w+) => (.*)$')

def adapt(block, warn):
    lines = block.split('\n')
    out = []
    for line in lines:
        m = ARM.match(line)
        if m:
            ind, var, rhs = m.groups()
            r = rhs
            while balance(r) < 0 and r.endswith(')'):
                r = r[:-1]
            if re.search(r'\b%s\b' % var, r):
                warn.append('closure arm uses bound name: ' + line.strip()[:90])
            out.append('%s| Value.closure cp cq => %s' % (ind, r))
        p = PTR.search(line)
        if p:
            a, b, c, rhs = p.groups()
            if any(re.search(r'\b%s\b' % v, rhs) for v in (a, b, c)):
                warn.append('pointer arm uses fields: ' + line.strip()[:90])
            else:
                line = line.replace('Value.pointer %s %s %s =>' % (a, b, c), 'Value.pointer %s %s =>' % (a, b))
        out.append(line)
    return '\n'.join(out)

if __name__ == '__main__':
    src, names = sys.argv[1], sys.argv[2].split(',')
    d = defs(open(src).read())
    warn = []
    for n in names:
        if n not in d:
            warn.append('missing ' + n)
            continue
        print(adapt(d[n], warn))
    for w in warn:
        print('WARN', w, file=sys.stderr)
