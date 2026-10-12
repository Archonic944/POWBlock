// Native evaluator for the raster puzzle: the same integer model as model.js, for a
// whole batch of candidates per process.
//
// Input, whitespace separated integers. A header shared by every job:
//   size frame rounds W lines J, then J x (k, k widths)
//   for each round: 9 entries times 2 (row-major 3x3), then 3 biases (integer part n of
//   the bias n + 1/4 in 255ths, signed)
//   the selection: nr, nr red values, ng, ng green values (folded values, 128..255)
// then one job per candidate until end of input:
//   color pattern: w h dx dy bgB nrects, then nrects x (x y w h B)
//   field pattern: w h dx dy bgR bgG nrects, then nrects x (x y w h R G)
// Output, one line per job: the J paragraph heights.
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <stdint.h>
#include <time.h>
typedef struct { int x, y, w, h, c[2]; } Rect;
typedef struct { int w, h, dx, dy, bg[2], n; Rect r[64]; } Pat;

static int rd(int *ok) { int v; if (scanf("%d", &v) != 1) { *ok = 0; return 0; } return v; }
static int mod(int a, int m) { return ((a % m) + m) % m; }

static int S, F, R, W, LINES, J, NW[16], WS[16][16];
static int E[64][9], B[64][3];

// T = 2 * (sum of entry * value) + 2 * n, for entries in halves (|2e| <= 2) and values
// 0..255; the matrix output is round-half-up(T / 2 + 1/4) clamped to 0..255, then
// folded to 128..255. VAL[T + LUT_OFF] is that byte.
// SELR/SELG[T + LUT_OFF] are 1 when that byte is in the red/green selection.
#define LUT_OFF 4096
static uint8_t VAL[2 * LUT_OFF], SELR[2 * LUT_OFF], SELG[2 * LUT_OFF], INR[256], ING[256];
static void buildVal(void) {
  for (int k = 0; k < 2 * LUT_OFF; k++) {
    int T = k - LUT_OFF, w = T < 0 ? 0 : T >= 510 ? 255 : (2 * T + 3) / 4;
    VAL[k] = (uint8_t)(w < 128 ? 255 - w : w);
    SELR[k] = INR[VAL[k]]; SELG[k] = ING[VAL[k]];
  }
}

// The pattern's colors for one tile, w x h, as (c0, c1) per cell.
static void tile(const Pat *p, uint8_t *t) {
  for (int y = 0; y < p->h; y++) for (int x = 0; x < p->w; x++) {
    const int *col = p->bg;
    for (int k = 0; k < p->n; k++) { const Rect *q = &p->r[k]; if (x >= q->x && x < q->x + q->w && y >= q->y && y < q->y + q->h) col = q->c; }
    t[(y * p->w + x) * 2] = (uint8_t)col[0]; t[(y * p->w + x) * 2 + 1] = (uint8_t)col[1];
  }
}

// Runs the chain at size s and writes the final alpha (1 when the pixel is in the
// selection, before the SVG's clip) into alpha[s * s].
static void chain(int s, const Pat *cp, const Pat *fp, uint8_t *alpha) {
  long n = (long)s * s;
  uint8_t ct[64 * 64 * 2], ft[64 * 64 * 2];
  tile(cp, ct); tile(fp, ft);
  uint32_t *src = malloc(n * 4), *cur = malloc(n * 4), *nxt = malloc(n * 4);
  int32_t *idx = malloc(n * 4);
  for (int y = 0; y < s; y++) {
    int cy = mod(y - cp->dy, cp->h), fy = mod(y - fp->dy, fp->h);
    int cx = mod(-cp->dx, cp->w), fx = mod(-fp->dx, fp->w);
    for (int x = 0; x < s; x++) {
      int r = ft[(fy * fp->w + fx) * 2], g = ft[(fy * fp->w + fx) * 2 + 1], b = ct[(cy * cp->w + cx) * 2];
      if (x >= s - F || y >= s - F) r = g = 128;
      long i = (long)y * s + x;
      src[i] = (uint32_t)r | (uint32_t)g << 8 | (uint32_t)b << 16;
      int sx = x + 2 * r - 255, sy = y + 2 * g - 255;  // offsets 1..63: only right and down
      idx[i] = sx >= 0 && sx < s && sy >= 0 && sy < s ? sy * s + sx : -1;
      if (++cx == cp->w) cx = 0;
      if (++fx == fp->w) fx = 0;
    }
  }
  memcpy(cur, src, n * 4);
  for (int r = 0; r < R; r++) {
    const int *e = E[r], *b = B[r];
    int last = r == R - 1;
    for (long i = 0; i < n; i++) {
      int32_t g = idx[i];
      uint32_t m = g < 0 ? 0 : cur[g], sv = src[i];
      int d0 = abs((int)(m & 255) - (int)(sv & 255)), d1 = abs((int)(m >> 8 & 255) - (int)(sv >> 8 & 255)), d2 = abs((int)(m >> 16 & 255) - (int)(sv >> 16 & 255));
      if (last) { alpha[i] = SELR[e[0] * d0 + e[1] * d1 + e[2] * d2 + b[0] + LUT_OFF] & SELG[e[3] * d0 + e[4] * d1 + e[5] * d2 + b[1] + LUT_OFF]; continue; }
      nxt[i] = (uint32_t)VAL[e[0] * d0 + e[1] * d1 + e[2] * d2 + b[0] + LUT_OFF]
             | (uint32_t)VAL[e[3] * d0 + e[4] * d1 + e[5] * d2 + b[1] + LUT_OFF] << 8
             | (uint32_t)VAL[e[6] * d0 + e[7] * d1 + e[8] * d2 + b[2] + LUT_OFF] << 16;
    }
    uint32_t *t = cur; cur = nxt; nxt = t;
  }
  free(src); free(cur); free(nxt); free(idx);
}

static int readPat(Pat *p, int field, int *ok) {
  p->w = rd(ok); p->h = rd(ok); p->dx = rd(ok); p->dy = rd(ok);
  p->bg[0] = rd(ok); p->bg[1] = field ? rd(ok) : 0; p->n = rd(ok);
  if (!*ok || p->n > 64 || p->w > 64 || p->h > 64) return 0;
  for (int k = 0; k < p->n; k++) { Rect *q = &p->r[k]; q->x = rd(ok); q->y = rd(ok); q->w = rd(ok); q->h = rd(ok); q->c[0] = rd(ok); q->c[1] = field ? rd(ok) : 0; }
  return *ok;
}

static void heights(const Pat *cp, const Pat *fp, uint8_t *alpha) {
  chain(S, cp, fp, alpha);
  int maxx[4096];
  // Only the interior is in the shape: the SVG clips row 0 (the probe line's row) and the
  // right and bottom frame.
  for (int y = 0; y < S; y++) { maxx[y] = -1; if (y == 0 || y >= S - F) continue; for (int x = 0; x < S - F; x++) if (alpha[(long)y * S + x]) maxx[y] = x; }
  int y = 1;
  for (int j = 0; j < J; j++) {
    int y0 = y;
    for (int q = 0; q < LINES; q++) { int L = WS[j][q % NW[j]]; while (y < S) { int fw = W - (maxx[y] >= 0 ? maxx[y] + 1 : 0); if (fw >= L) break; y++; } y++; }
    printf("%s%d", j ? " " : "", y - y0);
  }
}


// Path-following bot: one final pixel from its own displacement path, reading the source
// from the two pattern tiles (a few KB) instead of keeping 512 x 512 intermediate images.
static uint8_t CT[64 * 64 * 2], FT[64 * 64 * 2];
static int CXI[4096], CYI[4096], FXI[4096], FYI[4096], CW, FW;
static void setupPaths(const Pat *cp, const Pat *fp) {
  tile(cp, CT); tile(fp, FT); CW = cp->w; FW = fp->w;
  for (int i = 0; i < S; i++) { CXI[i] = mod(i - cp->dx, cp->w); CYI[i] = mod(i - cp->dy, cp->h); FXI[i] = mod(i - fp->dx, fp->w); FYI[i] = mod(i - fp->dy, fp->h); }
}
static inline uint32_t srcAt(int x, int y) {
  int b = CT[(CYI[y] * CW + CXI[x]) * 2], r = 128, g = 128;
  if (x < S - F && y < S - F) { const uint8_t *f = &FT[(FYI[y] * FW + FXI[x]) * 2]; r = f[0]; g = f[1]; }
  return (uint32_t)r | (uint32_t)g << 8 | (uint32_t)b << 16;
}
static int pixelSelected(int x, int y) {
  uint32_t sv[9]; int n = 0;
  for (;;) {
    sv[n] = srcAt(x, y);
    if (n == R) break;
    x += 2 * (int)(sv[n] & 255) - 255; y += 2 * (int)(sv[n] >> 8 & 255) - 255; n++;
    if (x >= S || y >= S) break;           // offsets are positive: only right and down
  }
  // sv[0..n]: sv[n] is the deepest in-bounds source; if the path left the image after
  // n steps, s_{R-n+1}(q_{n-1}) reads 0.
  int inb = (n == R);
  uint32_t v = inb ? sv[R] : 0;
  int start = inb ? R - 1 : n - 1;
  for (int i = start; i >= 0; i--) {
    const int *e = E[R - 1 - i], *b = B[R - 1 - i]; uint32_t s = sv[i];
    int d0 = abs((int)(v & 255) - (int)(s & 255)), d1 = abs((int)(v >> 8 & 255) - (int)(s >> 8 & 255)), d2 = abs((int)(v >> 16 & 255) - (int)(s >> 16 & 255));
    if (i == 0) return SELR[e[0] * d0 + e[1] * d1 + e[2] * d2 + b[0] + LUT_OFF] & SELG[e[3] * d0 + e[4] * d1 + e[5] * d2 + b[1] + LUT_OFF];
    v = (uint32_t)VAL[e[0] * d0 + e[1] * d1 + e[2] * d2 + b[0] + LUT_OFF] | (uint32_t)VAL[e[3] * d0 + e[4] * d1 + e[5] * d2 + b[1] + LUT_OFF] << 8 | (uint32_t)VAL[e[6] * d0 + e[7] * d1 + e[8] * d2 + b[2] + LUT_OFF] << 16;
  }
  return 0;
}
static long evaluated;
static int rowMax(int y) {  // rightmost selected interior pixel of row y, scanning from the right
  if (y == 0 || y >= S - F) return -1;
  for (int x = S - F - 1; x >= 0; x--) { evaluated++; if (pixelSelected(x, y)) return x; }
  return -1;
}
static void pathHeights(int *out) {
  int maxx[4096]; for (int y = 0; y < S; y++) maxx[y] = -2;
  int y = 1;
  for (int j = 0; j < J; j++) {
    int y0 = y;
    for (int q = 0; q < LINES; q++) { int L = WS[j][q % NW[j]]; while (y < S) { if (maxx[y] == -2) maxx[y] = rowMax(y); int fw = W - (maxx[y] >= 0 ? maxx[y] + 1 : 0); if (fw >= L) break; y++; } y++; }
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
static double now(void) { struct timespec t; clock_gettime(CLOCK_MONOTONIC, &t); return t.tv_sec * 1e3 + t.tv_nsec / 1e6; }
int main(void) {
  int ok = 1;
  S = rd(&ok); F = rd(&ok); R = rd(&ok); W = rd(&ok); LINES = rd(&ok); J = rd(&ok);
  for (int j = 0; j < J; j++) { NW[j] = rd(&ok); for (int k = 0; k < NW[j]; k++) WS[j][k] = rd(&ok); }
  for (int r = 0; r < R; r++) { for (int k = 0; k < 9; k++) E[r][k] = rd(&ok); for (int k = 0; k < 3; k++) B[r][k] = 2 * rd(&ok); }
  for (int c = 0; c < 2; c++) { int n = rd(&ok); for (int k = 0; k < n; k++) { int v = rd(&ok); (c ? ING : INR)[v] = 1; } }
  buildVal();
  uint8_t *alpha = malloc((long)S * S);
  Pat cp, fp; int jobs = 0, same = 0; double tFull = 0, tPath = 0; long evalTotal = 0;
  for (;;) {
    if (!readPat(&cp, 0, &ok)) break;
    readPat(&fp, 1, &ok);
    int a[16], b[16];
    double t0 = now(); fullHeights(&cp, &fp, alpha, a); double t1 = now();
    evaluated = 0; setupPaths(&cp, &fp); pathHeights(b); double t2 = now();
    tFull += t1 - t0; tPath += t2 - t1; evalTotal += evaluated; jobs++;
    same += memcmp(a, b, J * sizeof(int)) == 0;
  }
  printf("%d candidates, path bot agrees on %d\n", jobs, same);
  printf("full image chain (eval.c): %.2f ms per candidate\n", tFull / jobs);
  printf("path-following bot:        %.2f ms per candidate, %.0f pixels evaluated (%.0f%% of the interior)\n", tPath / jobs, (double)evalTotal / jobs, 100.0 * evalTotal / jobs / ((S - F) * (S - F - 1)));
  return 0;
}
