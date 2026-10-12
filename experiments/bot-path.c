// Path-following bot against the digest. Each pixel of V depends on one pixel per round,
// along its displacement path, so a bot can compute any pixel of V from the two pattern
// tiles (a few KB) without intermediate images. Before the digest, the readout depended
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
// Input: the native evaluator's (eval.c); run with
//   node experiments/bot-input.mjs 60 | ./bot-path
#define main eval_main
#include "../src/raster/eval.c"
#undef main
#include <time.h>

static uint8_t CT[64 * 64 * 2], FT[64 * 64 * 2];
static int CXI[4096], CYI[4096], FXI[4096], FYI[4096], CW, FW;
static void setupPaths(const Pat *cp, const Pat *fp) {
  tile(cp, CT); tile(fp, FT); CW = cp->w; FW = fp->w;
  for (int i = 0; i < S; i++) { CXI[i] = mod(i - cp->dx, cp->w); CYI[i] = mod(i - cp->dy, cp->h); FXI[i] = mod(i - fp->dx, fp->w); FYI[i] = mod(i - fp->dy, fp->h); }
}
static inline uint32_t srcAt(int x, int y) {
  const uint8_t *f = &FT[(FYI[y] * FW + FXI[x]) * 2];
  return (uint32_t)f[0] | (uint32_t)f[1] << 8 | (uint32_t)CT[(CYI[y] * CW + CXI[x]) * 2] << 16;
}
// V at (x, y) from its own path on the torus of side I: q_0 = (x, y), q_k = D(q_{k-1}).
// V_0 = source, and round r gives V_r(q) = fold(M_r |V_{r-1}(D q) - src(q)|).
static uint32_t pathValue(int x, int y) {
  int I = S - F; uint32_t sv[65];
  for (int n = 0; n <= R; n++) {
    sv[n] = srcAt(x, y);
    x = (x + 2 * (int)(sv[n] & 255) - 255) % I; y = (y + 2 * (int)(sv[n] >> 8 & 255) - 255) % I;
  }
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
static void fullHeights(const Pat *cp, const Pat *fp, uint8_t *alpha, int *out) {
  chain(S, cp, fp, alpha);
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
      uint32_t s = srcAt(x, y);
      nxt[(y + 2 * (int)(s >> 8 & 255) - 255) % I * I + (x + 2 * (int)(s & 255) - 255) % I] = 1;
    }
    memcpy(cur, nxt, (size_t)I * I);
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
  Pat cp, fp; int jobs = 0, same = 0; double tFull = 0, tPath = 0; long sel = 0, nodes = 0;
  for (;;) {
    if (!readPat(&cp, 0, &ok)) break;
    readPat(&fp, 1, &ok);
    int a[16], b[16];
    double t0 = now(); fullHeights(&cp, &fp, alpha, a); double t1 = now();
    setupPaths(&cp, &fp); pathHeights(b, &sel); double t2 = now();
    nodes += coneNodes();
    tFull += t1 - t0; tPath += t2 - t1; jobs++;
    same += memcmp(a, b, J * sizeof(int)) == 0;
  }
  long I = S - F;
  printf("%d candidates, path bot agrees on %d\n", jobs, same);
  printf("whole torus (eval.c):        %.2f ms per candidate, %ld nodes, as the browser\n", tFull / jobs, R * I * I);
  printf("one path per interior pixel: %.2f ms per candidate, %ld nodes\n", tPath / jobs, R * I * I);
  printf("least work, each node once:  %.0f nodes (%.1f%% of the browser's)\n", (double)nodes / jobs, 100.0 * nodes / jobs / ((double)R * I * I));
  printf("selection evaluated where the readout looks: %.0f pixels (%.0f%% of the interior)\n", (double)sel / jobs, 100.0 * sel / jobs / (I * (I - 1)));
  return 0;
}
