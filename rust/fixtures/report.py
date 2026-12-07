#!/usr/bin/env python3
"""report.py: rewrite the generated part of REPORT.md from outcomes.txt
(written by tally.sh), between the GENERATED markers."""
import collections, os, re
here = os.path.dirname(os.path.abspath(__file__))
rows = [l.rstrip('\n').split(' | ') for l in open(os.path.join(here, 'outcomes.txt'))]
kinds = ['returned', 'panicked', 'exhausted', 'ub', 'undefined', 'unlinked', 'passes', 'fails']
by = collections.OrderedDict()
detail = collections.Counter()
differs = 0
for r in rows:
    fx = r[0].split()[0]
    kind = r[1].split(':')[0]
    by.setdefault(fx, collections.Counter())[kind] += 1
    if kind not in ('returned', 'panicked', 'passes'):
        detail[(fx, r[1])] += 1
    differs += len(r) > 2
out = ['| fixture | cases | ' + ' | '.join(kinds) + ' |', '| --- ' * (len(kinds) + 2) + '|']
for fx, c in by.items():
    out.append('| %s | %d | %s |' % (fx, sum(c.values()), ' | '.join(str(c[k]) for k in kinds)))
total = sum(sum(c.values()) for c in by.values())
out += ['', '%d cases; %d differ from UORust\'s evaluator.' % (total, differs), '',
        '## Outcomes other than returned, panicked or a passing test', '']
out += ['* %s, %d: %s' % (fx, n, what) for (fx, what), n in sorted(detail.items(), key=lambda x: (x[0][0], -x[1], x[0][1]))]
p = os.path.join(here, 'REPORT.md')
s = open(p).read()
s = re.sub(r'(<!-- GENERATED -->\n).*?(<!-- END GENERATED -->)', lambda m: m.group(1) + '\n'.join(out) + '\n' + m.group(2), s, flags=re.S)
open(p, 'w').write(s)
print(total, 'cases,', differs, 'differ')
