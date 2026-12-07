"""Compare node's outcomes with the model's. A program whose outcomes
differ must be listed, with its explanation, in differences.tsv
(path, explanation); the comparison fails on any difference that is not.
An optional fourth table is node run on the ES5 text the model consumes;
it is shown beside each difference."""
import sys

def table(path):
    out = {}
    for line in open(path, encoding="utf-8"):
        line = line.rstrip("\n")
        if line and "\t" in line:
            k, v = line.split("\t", 1)
            out[k] = v
    return out

expected, model = table(sys.argv[1]), table(sys.argv[2])
try:
    explained = table(sys.argv[3])
except FileNotFoundError:
    explained = {}
es5 = table(sys.argv[4]) if len(sys.argv) > 4 else {}
agree = [p for p in expected if model.get(p) == expected[p]]
differ = [p for p in expected if model.get(p) != expected[p]]
unexplained = [p for p in differ if p not in explained]
stale = [p for p in explained if p not in differ]
print(f"{len(agree)}/{len(expected)} agree, {len(differ) - len(unexplained)} differ as explained, {len(unexplained)} unexplained")
for p in differ:
    tag = "explained" if p in explained else "UNEXPLAINED"
    print(f"{tag} {p}\n   node:  {expected[p][:300]}\n   model: {str(model.get(p))[:300]}")
    if p in es5:
        print(f"   node on the ES5 emit: {'same as the model' if es5[p] == model.get(p) else es5[p][:300]}")
    if p in explained:
        print(f"   why:   {explained[p]}")
for p in stale:
    print(f"note: {p} is listed in differences but now agrees")
if es5:
    same = sum(1 for p in expected if es5.get(p) == model.get(p))
    print(f"node on the ES5 emit agrees with the model on {same}/{len(expected)}")
sys.exit(1 if unexplained else 0)
