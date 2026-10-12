// Native evaluator for the raster puzzle: the same integer model as model.js, for a
// whole batch of candidates per process.
//
// Input, whitespace separated integers. A header shared by every job:
//   size frame rounds W lines J, then J x (k, k widths)
//   for each round, then for the mix matrix: 9 entries times 2 (row-major 3x3), then 3
//   biases (integer part n of the bias n + 1/4 in 255ths, signed)
//   the selection: nr, nr red values, ng, ng green values (folded values, 128..255)
//   the digest's fold levels (model.js, reductionLevels): L, then per level
//   x y w h n, then n x (dx dy)
// then one job per candidate until end of input:
//   color pattern: w h dx dy bgB nrects, then nrects x (x y w h B)
//   field pattern: w h dx dy bgR bgG nrects, then nrects x (x y w h R G)
// Output, one line per job: the J paragraph heights.
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <stdint.h>
typedef struct { int x, y, w, h, c[2]; } Rect;
typedef struct { int w, h, dx, dy, bg[2], n; Rect r[64]; } Pat;

static int rd(int *ok) { int v; if (scanf("%d", &v) != 1) { *ok = 0; return 0; } return v; }
static int mod(int a, int m) { return ((a % m) + m) % m; }

static int S, F, R, W, LINES, J, NW[16], WS[16][16];
static int E[65][9], B[65][3];  // R round matrices, then the mix matrix at index R
#define MAXLEVELS 32
#define MAXSHIFTS 64
static int NL, LREG[MAXLEVELS][4], LN[MAXLEVELS], LSH[MAXLEVELS][MAXSHIFTS][2];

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

static int fold(int w) { return w < 128 ? 255 - w : w; }

// Runs the chain at size s on the interior torus (side s - F), then the digest's fold
// levels and the mix, and writes the final alpha (1 when the pixel is in the selection,
// before the SVG's clip) into alpha[s * s]. Every round reads the previous result at
// (p + o) mod (s - F) and folds; its result V holds 128..255 on the interior. Frame
// pixels stay 0 until the levels write them.
static void chain(int s, const Pat *cp, const Pat *fp, uint8_t *alpha) {
  long n = (long)s * s;
  int I = s - F;
  uint8_t ct[64 * 64 * 2], ft[64 * 64 * 2];
  tile(cp, ct); tile(fp, ft);
  uint32_t *src = calloc(n, 4), *cur = calloc(n, 4), *nxt = calloc(n, 4);
  int32_t *idx = calloc(n, 4);
  for (int y = 0; y < I; y++) {
    int cy = mod(y - cp->dy, cp->h), fy = mod(y - fp->dy, fp->h);
    int cx = mod(-cp->dx, cp->w), fx = mod(-fp->dx, fp->w);
    for (int x = 0; x < I; x++) {
      int r = ft[(fy * fp->w + fx) * 2], g = ft[(fy * fp->w + fx) * 2 + 1], b = ct[(cy * cp->w + cx) * 2];
      long i = (long)y * s + x;
      src[i] = (uint32_t)r | (uint32_t)g << 8 | (uint32_t)b << 16;
      idx[i] = (y + 2 * g - 255) % I * s + (x + 2 * r - 255) % I;  // offsets 1..63, wrapped
      if (++cx == cp->w) cx = 0;
      if (++fx == fp->w) fx = 0;
    }
  }
  memcpy(cur, src, n * 4);
  for (int r = 0; r < R; r++) {
    const int *e = E[r], *b = B[r];
    for (int y = 0; y < I; y++) for (long i = (long)y * s; i < (long)y * s + I; i++) {
      uint32_t m = cur[idx[i]], sv = src[i];
      int d0 = abs((int)(m & 255) - (int)(sv & 255)), d1 = abs((int)(m >> 8 & 255) - (int)(sv >> 8 & 255)), d2 = abs((int)(m >> 16 & 255) - (int)(sv >> 16 & 255));
      nxt[i] = (uint32_t)VAL[e[0] * d0 + e[1] * d1 + e[2] * d2 + b[0] + LUT_OFF]
             | (uint32_t)VAL[e[3] * d0 + e[4] * d1 + e[5] * d2 + b[1] + LUT_OFF] << 8
             | (uint32_t)VAL[e[6] * d0 + e[7] * d1 + e[8] * d2 + b[2] + LUT_OFF] << 16;
    }
    uint32_t *t = cur; cur = nxt; nxt = t;
  }
  // The digest: each level folds shifted copies of its input into its region with
  // |a - b| per channel, then folds the result into 128..255; nxt is the level's output.
  for (int l = 0; l < NL; l++) {
    memcpy(nxt, cur, n * 4);
    const int *q = LREG[l];
    for (int y = q[1]; y < q[1] + q[3]; y++) for (int x = q[0]; x < q[0] + q[2]; x++) {
      uint32_t out = 0;
      for (int c = 0; c < 24; c += 8) {
        int acc = -1;
        for (int k = 0; k < LN[l]; k++) { int v = cur[(long)(y - LSH[l][k][1]) * s + x - LSH[l][k][0]] >> c & 255; acc = acc < 0 ? v : abs(acc - v); }
        out |= (uint32_t)fold(acc) << c;
      }
      nxt[(long)y * s + x] = out;
    }
    uint32_t *t = cur; cur = nxt; nxt = t;
  }
  // The mix: the shape is the selection of the mix matrix applied to |V - G|. The levels
  // write only frame pixels, so cur still holds V in the interior.
  uint32_t G = cur[n - 1];
  const int *e = E[R], *b = B[R];
  for (long i = 0; i < n; i++) {
    uint32_t v = cur[i];
    int d0 = abs((int)(v & 255) - (int)(G & 255)), d1 = abs((int)(v >> 8 & 255) - (int)(G >> 8 & 255)), d2 = abs((int)(v >> 16 & 255) - (int)(G >> 16 & 255));
    alpha[i] = SELR[e[0] * d0 + e[1] * d1 + e[2] * d2 + b[0] + LUT_OFF] & SELG[e[3] * d0 + e[4] * d1 + e[5] * d2 + b[1] + LUT_OFF];
  }
  free(src); free(cur); free(nxt); free(idx);
}

static int readPat(Pat *p, int field, int *ok) {
  p->w = rd(ok); p->h = rd(ok); p->dx = rd(ok); p->dy = rd(ok);
  p->bg[0] = rd(ok); p->bg[1] = field ? rd(ok) : 0; p->n = rd(ok);
  if (!*ok || p->n > 64 || p->w < 1 || p->h < 1 || p->w > 64 || p->h > 64) return 0;
  for (int k = 0; k < p->n; k++) { Rect *q = &p->r[k]; q->x = rd(ok); q->y = rd(ok); q->w = rd(ok); q->h = rd(ok); q->c[0] = rd(ok); q->c[1] = field ? rd(ok) : 0; }
  // Field values give the offsets 2v - 255, which must be 1..63.
  if (field) { if (p->bg[0] < 128 || p->bg[0] > 159 || p->bg[1] < 128 || p->bg[1] > 159) { *ok = 0; return 0; } for (int k = 0; k < p->n; k++) if (p->r[k].c[0] < 128 || p->r[k].c[0] > 159 || p->r[k].c[1] < 128 || p->r[k].c[1] > 159) { *ok = 0; return 0; } }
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

int main(void) {
  int ok = 1;
  S = rd(&ok); F = rd(&ok); R = rd(&ok); W = rd(&ok); LINES = rd(&ok); J = rd(&ok);
  if (!ok || S > 4096 || F < 1 || F >= S || R > 64 || J > 16) return 2;
  for (int j = 0; j < J; j++) { NW[j] = rd(&ok); if (NW[j] > 16) return 2; for (int k = 0; k < NW[j]; k++) WS[j][k] = rd(&ok); }
  for (int r = 0; r <= R; r++) { for (int k = 0; k < 9; k++) { E[r][k] = rd(&ok); if (E[r][k] < -2 || E[r][k] > 2) return 2; } for (int k = 0; k < 3; k++) { B[r][k] = 2 * rd(&ok); if (B[r][k] < -2048 || B[r][k] > 2048) return 2; } }
  for (int c = 0; c < 2; c++) { int n = rd(&ok); for (int k = 0; k < n; k++) { int v = rd(&ok); if (v < 0 || v > 255) return 2; (c ? ING : INR)[v] = 1; } }
  NL = rd(&ok); if (!ok || NL < 1 || NL > MAXLEVELS) return 2;
  for (int l = 0; l < NL; l++) {
    int *q = LREG[l];
    for (int k = 0; k < 4; k++) q[k] = rd(&ok);
    LN[l] = rd(&ok); if (!ok || LN[l] < 1 || LN[l] > MAXSHIFTS) return 2;
    for (int k = 0; k < LN[l]; k++) { LSH[l][k][0] = rd(&ok); LSH[l][k][1] = rd(&ok); }
    // Every read must stay inside the image.
    if (q[0] < 0 || q[1] < 0 || q[2] < 1 || q[3] < 1 || q[0] + q[2] > S || q[1] + q[3] > S) return 2;
    for (int k = 0; k < LN[l]; k++) if (q[0] - LSH[l][k][0] < 0 || q[1] - LSH[l][k][1] < 0 || q[0] + q[2] - LSH[l][k][0] > S || q[1] + q[3] - LSH[l][k][1] > S) return 2;
  }
  if (!ok) return 2;
  buildVal();
  uint8_t *alpha = malloc((long)S * S);
  Pat cp, fp;
  for (;;) {
    if (!readPat(&cp, 0, &ok)) { if (!ok) break; return 2; }
    if (!readPat(&fp, 1, &ok)) return 2;
    heights(&cp, &fp, alpha);
    printf("\n");
  }
  return 0;
}
