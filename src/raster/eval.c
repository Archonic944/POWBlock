// Native evaluator for the raster puzzle: the same integer model as model.js, for a
// whole batch of candidates per process.
//
// Input, whitespace separated integers. A header shared by every job:
//   size frame rounds calibrationSize tailMass_ppm W lines J, then J x (k, k widths)
//   for each round: 9 entries times 2 (row-major 3x3), then 3 biases (integer part n of
//   the bias n + 1/4 in 255ths, signed)
// then jobs until end of input, each:
//   mode: 0 = calibrate, 1 = calibrate and evaluate, 2 = evaluate (then: threshold)
//   color pattern: w h dx dy bgB nrects, then nrects x (x y w h B)
//   field pattern: w h dx dy bgR bgG nrects, then nrects x (x y w h R G)
// Output, one line per job: the threshold (modes 0 and 1) and the J paragraph heights
// (modes 1 and 2).
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <stdint.h>
typedef struct { int x, y, w, h, c[2]; } Rect;
typedef struct { int w, h, dx, dy, bg[2], n; Rect r[64]; } Pat;

static int rd(int *ok) { int v; if (scanf("%d", &v) != 1) { *ok = 0; return 0; } return v; }
static int mod(int a, int m) { return ((a % m) + m) % m; }

static int S, F, R, CAL, PPM, W, LINES, J, NW[16], WS[16][16];
static int E[64][9], B[64][3];

// T = 2 * (sum of entry * value) + 2 * n, for entries in halves (|2e| <= 2) and values
// 0..255; the matrix output is round-half-up(T / 2 + 1/4) clamped to 0..255, then
// folded to 128..255. VAL[T + LUT_OFF] is that byte.
#define LUT_OFF 4096
static uint8_t VAL[2 * LUT_OFF];
static void buildVal(void) {
  for (int k = 0; k < 2 * LUT_OFF; k++) {
    int T = k - LUT_OFF, w = T < 0 ? 0 : T >= 510 ? 255 : (2 * T + 3) / 4;
    VAL[k] = (uint8_t)(w < 128 ? 255 - w : w);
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

// Runs the chain at size s and writes the final alpha (the shape's alpha before the
// SVG's clip) into alpha[s * s].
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
      if (last) { alpha[i] = (uint8_t)((2 * (d0 + d1) + 3) >> 2); continue; }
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

static int calibrate(const Pat *cp, const Pat *fp, uint8_t *alpha) {
  chain(CAL, cp, fp, alpha);
  long hist[256] = {0}, total = 0;
  for (int y = 0; y < CAL - F; y++) for (int x = 0; x < CAL - F; x++) { hist[alpha[(long)y * CAL + x]]++; total++; }
  int t = 255; double mass = 0;
  while (t > 0 && (mass + hist[t]) * 1000000.0 <= (double)PPM * total) { mass += hist[t]; t--; }
  return t;  // included when alpha > t
}

static void heights(const Pat *cp, const Pat *fp, int th, uint8_t *alpha) {
  chain(S, cp, fp, alpha);
  int maxx[4096];
  // Only the interior is in the shape: the SVG clips row 0 (the probe line's row) and the
  // right and bottom frame.
  for (int y = 0; y < S; y++) { maxx[y] = -1; if (y == 0 || y >= S - F) continue; for (int x = 0; x < S - F; x++) if (alpha[(long)y * S + x] > th) maxx[y] = x; }
  int y = 1;
  for (int j = 0; j < J; j++) {
    int y0 = y;
    for (int q = 0; q < LINES; q++) { int L = WS[j][q % NW[j]]; while (y < S) { int fw = W - (maxx[y] >= 0 ? maxx[y] + 1 : 0); if (fw >= L) break; y++; } y++; }
    printf(" %d", y - y0);
  }
}

int main(void) {
  int ok = 1;
  S = rd(&ok); F = rd(&ok); R = rd(&ok); CAL = rd(&ok); PPM = rd(&ok); W = rd(&ok); LINES = rd(&ok); J = rd(&ok);
  if (!ok || S > 4096 || CAL > 4096 || R > 64 || J > 16) return 2;
  for (int j = 0; j < J; j++) { NW[j] = rd(&ok); if (NW[j] > 16) return 2; for (int k = 0; k < NW[j]; k++) WS[j][k] = rd(&ok); }
  for (int r = 0; r < R; r++) { for (int k = 0; k < 9; k++) { E[r][k] = rd(&ok); if (E[r][k] < -2 || E[r][k] > 2) return 2; } for (int k = 0; k < 3; k++) { B[r][k] = 2 * rd(&ok); if (B[r][k] < -2048 || B[r][k] > 2048) return 2; } }
  if (!ok) return 2;
  buildVal();
  uint8_t *alpha = malloc((long)(S > CAL ? S : CAL) * (S > CAL ? S : CAL));
  Pat cp, fp;
  for (;;) {
    int mode = rd(&ok);
    if (!ok) break;
    if (!readPat(&cp, 0, &ok) || !readPat(&fp, 1, &ok)) return 2;
    if (mode == 2) { int th = rd(&ok); if (!ok) return 2; printf("%d", th); heights(&cp, &fp, th, alpha); }
    else { int th = calibrate(&cp, &fp, alpha); printf("%d", th); if (mode == 1) heights(&cp, &fp, th, alpha); }
    printf("\n");
  }
  return 0;
}
