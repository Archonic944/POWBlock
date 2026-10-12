# How much do plant offsets reveal? Setup: 1 planted among 41. The bot learns the distribution of real target
# vectors (cumulative heights mod P) from training data, ranks the 41 candidates by
# likelihood ratio against uniform, and evaluates in that order. Random order: 21.
# Usage: python3 readout-leak.py heights*.json (from height-sample.mjs)
import sys, json, math, random, collections
H = [v for f in sys.argv[1:] for v in json.load(open(f))]
random.seed(1); random.shuffle(H)
train, test = H[:len(H)//2], H[len(H)//2:]
def cum(h):
    y, out = 1, []
    for x in h: y += x; out.append(y)
    return out
def markov(vecs, P):
    first = collections.Counter(v[0] for v in vecs)
    pair = [collections.Counter((v[j], v[j+1]) for v in vecs) for j in range(3)]
    prev = [collections.Counter(v[j] for v in vecs) for j in range(3)]
    def logp(v):
        lp = math.log((first[v[0]] + 1) / (len(vecs) + P))
        for j in range(3): lp += math.log((pair[j][(v[j], v[j+1])] + 1) / (prev[j][v[j]] + P))
        return lp + 4 * math.log(P)
    return logp
def indep(vecs, P):
    m = [collections.Counter(v[j] for v in vecs) for j in range(4)]
    return lambda v: sum(math.log((m[j][v[j]] + 1) / (len(vecs) + P)) for j in range(4)) + 4 * math.log(P)
for P in [7, 11, 13, 17, 19, 23, 29, 31]:
    tr = [[x % P for x in cum(h)] for h in train]; te = [[x % P for x in cum(h)] for h in test]
    res = []
    for name, mk in [('independent', indep), ('markov', markov)]:
        logp = mk(tr, P); ev = []
        for _ in range(20000):
            cands = [(logp(random.choice(te)), 1)] + [(logp([random.randrange(P) for _ in range(4)]), 0) for _ in range(40)]
            random.shuffle(cands); cands.sort(key=lambda c: -c[0])
            ev.append(next(k + 1 for k, c in enumerate(cands) if c[1]))
        res.append(f'{name} {sum(ev)/len(ev):5.2f}')
    pages = 1 / (1 - (1 - P ** -4) ** 40)
    print(f'mod {P:2d}: bot needs {", ".join(res)} of 41 (random 21.00); a decoy fully matches on 1 page in {pages:,.0f}')
