// Path-following bot against the digest. Each pixel of V depends on one pixel per round,
// along its displacement path, so a bot can compute any pixel of V from the source alone,
// without intermediate images. Before the digest, the readout depended
// only on the rightmost selected pixel of the rows it reaches, so a bot scanned those rows
// from the right and stopped at the first selected pixel. With the digest every interior
// pixel of V enters every pixel of the shape, so the bot must compute all of them; this
// program checks that it agrees with eval.c when it does, and measures what it costs.
//
// It also counts the least work any exact bot can do, by the model alone. Write P for
// the interior and D for one displacement step. V on P needs round R on P, round R - 1 on
// D(P), round R - 2 on D(D(P)), and so on, so a bot that evaluates each (round, pixel)
// node it needs exactly once evaluates sum_r |D^r(P)| nodes. The browser evaluates
// R * |P|: the chain runs on the interior as a torus. D is a bijection of the torus
// (puzzle.js, candidateSpec), so |D^r(P)| = |P| and the bound is the browser's own work.
// Before the torus, offsets drifted right and down and random rects collided, so
// sum_r |D^r(P)| was about 43% of the browser's R * S^2 even with the digest.
//
// A bot can also deduplicate: V_k(q) is a function of the source values along q's path,
// so it computes each distinct sequence once (dedupNodes). With stripes in the source,
// almost every sequence is distinct; on a source of flat rectangles about a quarter were.
//
// Input: the native evaluator's (eval.c); run with
//   node experiments/bot-input.mjs 60 | ./bot-path
#define main eval_main
#include "../src/raster/eval.c"
#undef main
#include <time.h>

// Per candidate: the source value of every torus pixel (the first stripe pattern minus
// the others) and the pixel it reads, D(q). Cheap, and any bot would compute them first.
static uint32_t *SRCV; static int32_t *NEXT;
static void setupPaths(const Pat *fp, int ns, const Pat *sp) {
  int I = S - F;
  static uint8_t ft[64 * 64 * 3], st[MAXSTRIPES][64 * 64 * 3];
  tile(fp, ft); for (int k = 0; k < ns; k++) tile(&sp[k], st[k]);
  for (int y = 0; y < I; y++) for (int x = 0; x < I; x++) {
    const uint8_t *f = at(fp, ft, x, y), *g = at(&sp[0], st[0], x, y); int v[3] = { g[0], g[1], g[2] };
    for (int k = 1; k < ns; k++) { const uint8_t *q = at(&sp[k], st[k], x, y); for (int c = 0; c < 3; c++) v[c] -= q[c]; }
    SRCV[y * I + x] = (uint32_t)v[0] | (uint32_t)v[1] << 8 | (uint32_t)v[2] << 16;
    NEXT[y * I + x] = (y + 2 * f[1] - 255) % I * I + (x + 2 * f[0] - 255) % I;
  }
}
// V at (x, y) from its own path on the torus of side I: q_0 = (x, y), q_k = D(q_{k-1}).
// V_0 = source, and round r gives V_r(q) = fold(M_r |V_{r-1}(D q) - src(q)|).
static uint32_t pathValue(int x, int y) {
  int I = S - F, q = y * I + x; uint32_t sv[65];
  for (int n = 0; n <= R; n++) { sv[n] = SRCV[q]; q = NEXT[q]; }
  uint32_t v = sv[R];
  for (int i = R - 1; i >= 0; i--) {
    const int *e = E[R - 1 - i], *b = B[R - 1 - i]; uint32_t s = sv[i];
    int d0 = abs((int)(v & 255) - (int)(s & 255)), d1 = abs((int)(v >> 8 & 255) - (int)(s >> 8 & 255)), d2 = abs((int)(v >> 16 & 255) - (int)(s >> 16 & 255));
    v = (uint32_t)VAL[e[0] * d0 + e[1] * d1 + e[2] * d2 + b[0] + LUT_OFF] | (uint32_t)VAL[e[3] * d0 + e[4] * d1 + e[5] * d2 + b[1] + LUT_OFF] << 8 | (uint32_t)VAL[e[6] * d0 + e[7] * d1 + e[8] * d2 + b[2] + LUT_OFF] << 16;
  }
  return v;
}

static uint32_t *IMG, *TMP;
// The bot: V on the whole interior by paths, the digest by the fold levels, then the
// selection only where the readout looks, scanning visited rows from the right.
static void pathHeights(int *out, long *selEvaluated) {
  int I = S - F;
  for (int y = 0; y < I; y++) for (int x = 0; x < I; x++) IMG[y * S + x] = pathValue(x, y);
  for (int l = 0; l < NL; l++) {
    memcpy(TMP, IMG, (size_t)S * S * 4);
    const int *q = LREG[l];
    for (int y = q[1]; y < q[1] + q[3]; y++) for (int x = q[0]; x < q[0] + q[2]; x++) {
      uint32_t o = 0;
      for (int c = 0; c < 24; c += 8) { int acc = -1; for (int k = 0; k < LN[l]; k++) { int v = IMG[(y - LSH[l][k][1]) * S + x - LSH[l][k][0]] >> c & 255; acc = acc < 0 ? v : abs(acc - v); } o |= (uint32_t)fold(acc) << c; }
      TMP[y * S + x] = o;
    }
    uint32_t *t = IMG; IMG = TMP; TMP = t;
  }
  uint32_t G = IMG[S * S - 1];
  const int *e = E[R], *b = B[R];
  int maxx[4096]; for (int y = 0; y < S; y++) maxx[y] = -2;
  int y = 1;
  for (int j = 0; j < J; j++) {
    int y0 = y;
    for (int qq = 0; qq < LINES; qq++) {
      int L = WS[j][qq % NW[j]];
      while (y < S) {
        if (maxx[y] == -2) {
          maxx[y] = -1;
          if (y < I) for (int x = I - 1; x >= 0; x--) {
            uint32_t v = IMG[y * S + x]; (*selEvaluated)++;
            int d0 = abs((int)(v & 255) - (int)(G & 255)), d1 = abs((int)(v >> 8 & 255) - (int)(G >> 8 & 255)), d2 = abs((int)(v >> 16 & 255) - (int)(G >> 16 & 255));
            if (SELR[e[0] * d0 + e[1] * d1 + e[2] * d2 + b[0] + LUT_OFF] & SELG[e[3] * d0 + e[4] * d1 + e[5] * d2 + b[1] + LUT_OFF]) { maxx[y] = x; break; }
          }
        }
        if (W - (maxx[y] >= 0 ? maxx[y] + 1 : 0) >= L) break;
        y++;
      }
      y++;
    }
    out[j] = y - y0;
  }
}
static void fullHeights(const Pat *fp, int ns, const Pat *sp, uint8_t *alpha, int *out) {
  chain(S, fp, ns, sp, alpha);
  int maxx[4096];
  for (int y = 0; y < S; y++) { maxx[y] = -1; if (y == 0 || y >= S - F) continue; for (int x = 0; x < S - F; x++) if (alpha[(long)y * S + x]) maxx[y] = x; }
  int y = 1;
  for (int j = 0; j < J; j++) { int y0 = y; for (int q = 0; q < LINES; q++) { int L = WS[j][q % NW[j]]; while (y < S) { int fw = W - (maxx[y] >= 0 ? maxx[y] + 1 : 0); if (fw >= L) break; y++; } y++; } out[j] = y - y0; }
}
// sum over rounds of |D^r(P)|: the nodes a memoizing bot must evaluate.
static long coneNodes(void) {
  static uint8_t cur[4096 * 4096], nxt[4096 * 4096];
  int I = S - F; long total = 0;
  memset(cur, 1, (size_t)I * I);
  for (int r = R; r >= 1; r--) {
    memset(nxt, 0, (size_t)I * I);
    for (int y = 0; y < I; y++) for (int x = 0; x < I; x++) if (cur[y * I + x]) {
      total++;
      nxt[NEXT[y * I + x]] = 1;
    }
    memcpy(cur, nxt, (size_t)I * I);
  }
  return total;
}
// Nodes a deduplicating bot must evaluate: V_k(q) is a function of the source values
// along q's path of length k + 1, so equal sequences give equal nodes. id_k(q) numbers
// the distinct pairs (src(q), id_{k-1}(D q)); their count per round is the work left.
static long dedupNodes(void) {
  int I = S - F; long n = (long)I * I, total = 0, cap = 1; while (cap < 4 * n) cap <<= 1;
  static int32_t *id, *nid; static uint64_t *keys; static int32_t *vals;
  if (!id) { id = malloc(n * 4); nid = malloc(n * 4); keys = malloc(cap * 8); vals = malloc(cap * 4); }
  for (long q = 0; q < n; q++) id[q] = (int32_t)SRCV[q];  // round 0: the source value itself
  for (int r = 1; r <= R; r++) {
    memset(vals, 0xff, cap * 4); int32_t count = 0;
    for (long q = 0; q < n; q++) {
      uint64_t k = (uint64_t)SRCV[q] << 32 | (uint32_t)id[NEXT[q]], h = (k * 0x9E3779B97F4A7C15ull) >> 20;
      long j = h & (cap - 1); while (vals[j] >= 0 && keys[j] != k) j = (j + 1) & (cap - 1);
      if (vals[j] < 0) { keys[j] = k; vals[j] = count++; }
      nid[q] = vals[j];
    }
    total += count; int32_t *t = id; id = nid; nid = t;
  }
  return total;
}
static double now(void) { struct timespec t; clock_gettime(CLOCK_MONOTONIC, &t); return t.tv_sec * 1e3 + t.tv_nsec / 1e6; }
int main(void) {
  int ok = 1;
  S = rd(&ok); F = rd(&ok); R = rd(&ok); W = rd(&ok); LINES = rd(&ok); J = rd(&ok);
  for (int j = 0; j < J; j++) { NW[j] = rd(&ok); for (int k = 0; k < NW[j]; k++) WS[j][k] = rd(&ok); }
  for (int r = 0; r <= R; r++) { for (int k = 0; k < 9; k++) E[r][k] = rd(&ok); for (int k = 0; k < 3; k++) B[r][k] = 2 * rd(&ok); }
  for (int c = 0; c < 2; c++) { int n = rd(&ok); for (int k = 0; k < n; k++) { int v = rd(&ok); (c ? ING : INR)[v] = 1; } }
  NL = rd(&ok); for (int l = 0; l < NL; l++) { for (int k = 0; k < 4; k++) LREG[l][k] = rd(&ok); LN[l] = rd(&ok); for (int k = 0; k < LN[l]; k++) { LSH[l][k][0] = rd(&ok); LSH[l][k][1] = rd(&ok); } }
  if (!ok) return 2;
  buildVal();
  uint8_t *alpha = malloc((long)S * S); IMG = calloc((size_t)S * S, 4); TMP = calloc((size_t)S * S, 4);
  long I = S - F;
  SRCV = malloc(I * I * 4); NEXT = malloc(I * I * 4);
  static Pat fp, sp[MAXSTRIPES]; int jobs = 0, same = 0; double tFull = 0, tPath = 0; long sel = 0, nodes = 0, dedup = 0;
  for (;;) {
    if (!readPat(&fp, 1, &ok)) break;
    int ns = rd(&ok); for (int k = 0; k < ns; k++) readPat(&sp[k], 0, &ok);
    int a[16], b[16];
    double t0 = now(); fullHeights(&fp, ns, sp, alpha, a); double t1 = now();
    setupPaths(&fp, ns, sp); pathHeights(b, &sel); double t2 = now();
    nodes += coneNodes(); dedup += dedupNodes();
    tFull += t1 - t0; tPath += t2 - t1; jobs++;
    same += memcmp(a, b, J * sizeof(int)) == 0;
  }
  printf("%d candidates, path bot agrees on %d\n", jobs, same);
  printf("whole torus (eval.c):        %.2f ms per candidate, %ld nodes, as the browser\n", tFull / jobs, R * I * I);
  printf("one path per interior pixel: %.2f ms per candidate, %ld nodes\n", tPath / jobs, R * I * I);
  printf("least work, each node once:  %.0f nodes (%.1f%% of the browser's)\n", (double)nodes / jobs, 100.0 * nodes / jobs / ((double)R * I * I));
  printf("least work, equal paths once: %.0f nodes (%.1f%% of the browser's)\n", (double)dedup / jobs, 100.0 * dedup / jobs / ((double)R * I * I));
  printf("selection evaluated where the readout looks: %.0f pixels (%.0f%% of the interior)\n", (double)sel / jobs, 100.0 * sel / jobs / (I * (I - 1)));
  return 0;
}
