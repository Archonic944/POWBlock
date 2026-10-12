# How much do plant offsets reveal when decoy offsets are uniform? For each readout design
# (a map from a candidate's heights to a residue vector), a bot fits a Markov model of
# real residue vectors on half the sample, then ranks each simulated puzzle's candidates
# (4 plants with real vectors, 20 decoys uniform) by likelihood ratio and evaluates in
# that order. Prints the mean evaluations to find all 4 (random order: 20.0).
# Usage: python3 readout-leak.py heights*.json
import sys, json, math, random, collections
H = [v for f in sys.argv[1:] for v in json.load(open(f))]
random.seed(1)
random.shuffle(H)
train, test = H[:len(H) // 2], H[len(H) // 2:]
def cum(h): out, y = [], 1
def cumulative(h):
    y, out = 1, []
    for x in h: y += x; out.append(y)
    return out
designs = {
  'cumulative mod 17 (now)': lambda h: [(13 * x) % 17 for x in cumulative(h)],
  'individual mod 17': lambda h: [(13 * x) % 17 for x in h],
  'cumulative mod 7': lambda h: [x % 7 for x in cumulative(h)],
  'cumulative mod 5': lambda h: [x % 5 for x in cumulative(h)],
  'cumulative mod 3': lambda h: [x % 3 for x in cumulative(h)],
}
def model(vecs, P):
    first = collections.Counter(v[0] for v in vecs)
    pair = [collections.Counter((v[j], v[j + 1]) for v in vecs) for j in range(len(vecs[0]) - 1)]
    prev = [collections.Counter(v[j] for v in vecs) for j in range(len(vecs[0]) - 1)]
    def logp(v):
        lp = math.log((first[v[0]] + 1) / (len(vecs) + P))
        for j in range(len(v) - 1): lp += math.log((pair[j][(v[j], v[j + 1])] + 1) / (prev[j][v[j]] + P))
        return lp + len(v) * math.log(P)  # log ratio against uniform
    return logp
for name, f in designs.items():
    P = {'17': 17, '7': 7, '5': 5, '3': 3}[name.split('mod ')[1].split(' ')[0]]
    tr = [f(h) for h in train]; te = [f(h) for h in test]
    logp = model(tr, P)
    evals = []
    for _ in range(2000):
        plants = random.sample(te, 4)
        decoys = [[random.randrange(P) for _ in range(4)] for _ in range(20)]
        cands = [(logp(v), 1) for v in plants] + [(logp(v), 0) for v in decoys]
        random.shuffle(cands); cands.sort(key=lambda c: -c[0])
        found = 0
        for k, (_, isp) in enumerate(cands):
            found += isp
            if found == 4: evals.append(k + 1); break
    chance = 1 / P ** 4
    print(f'{name:26s} bot needs {sum(evals) / len(evals):5.2f} of 24 evaluations (random 20.00); a decoy completes a claim by chance with p = {chance:.5f}')
