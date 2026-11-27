// Native integer model of the shrinking SVG computation (model.js).
// Input: size frame period, matrix (9 coefficients times two, 3 integer biases),
// four output orders; then jobs until EOF: field count and patterns, stripe count
// and patterns. A pattern is w h dx dy bgR bgG bgB nrects, then x y w h R G B.
// Output: four measured heights per candidate, or twelve RGB bytes with --colors.
#include <stdio.h>
#include <stdlib.h>
#include <stdint.h>
#include <string.h>
#define PARTS 4
#define MAXSTAGES 8
#define MAXSTRIPES 8
#define MAXRECTS 256
#define MAXSIDE 4096
#define LUT_OFF 4096

typedef struct { int x, y, w, h, c[3]; } Rect;
typedef struct { int w, h, dx, dy, bg[3], n; Rect r[MAXRECTS]; } Pat;
static int S, F, PERIOD, NS, E[9], B[3], ORDER[PARTS][16];
static int COLORS;
static uint8_t VAL[2 * LUT_OFF];
static int rd(int *ok) { int v; if (scanf("%d", &v) != 1) { *ok = 0; return 0; } return v; }
static int mod(int a, int m) { return ((a % m) + m) % m; }

static void buildVal(void) {
  for (int k = 0; k < 2 * LUT_OFF; k++) {
    int T = k - LUT_OFF, w = T < 0 ? 0 : T >= 510 ? 255 : (2 * T + 3) / 4;
    VAL[k] = (uint8_t)(w < 128 ? 255 - w : w);
  }
}

static void tile(const Pat *p, uint8_t *t) {
  for (int y = 0; y < p->h; y++) for (int x = 0; x < p->w; x++) {
    const int *col = p->bg;
    for (int k = 0; k < p->n; k++) { const Rect *q = &p->r[k]; if (x >= q->x && x < q->x + q->w && y >= q->y && y < q->y + q->h) col = q->c; }
    for (int c = 0; c < 3; c++) t[(y * p->w + x) * 3 + c] = (uint8_t)col[c];
  }
}

static inline uint32_t combine(uint32_t a, uint32_t b) {
  int d0 = abs((int)(a & 255) - (int)(b & 255));
  int d1 = abs((int)(a >> 8 & 255) - (int)(b >> 8 & 255));
  int d2 = abs((int)(a >> 16 & 255) - (int)(b >> 16 & 255));
  return (uint32_t)VAL[E[0] * d0 + E[1] * d1 + E[2] * d2 + B[0] + LUT_OFF]
       | (uint32_t)VAL[E[3] * d0 + E[4] * d1 + E[5] * d2 + B[1] + LUT_OFF] << 8
       | (uint32_t)VAL[E[6] * d0 + E[7] * d1 + E[8] * d2 + B[2] + LUT_OFF] << 16;
}

static void compute(const Pat *fields, int ns, const Pat *stripes) {
  int I = S - F;
  uint32_t *state = calloc((long)I * I, sizeof(uint32_t)), *moved = calloc((long)I * I, sizeof(uint32_t));
  static uint8_t st[MAXSTRIPES][64 * 64 * 3], ft[64 * 64 * 3];
  static int xi[MAXSTRIPES][MAXSIDE], yi[MAXSTRIPES][MAXSIDE];
  for (int k = 0; k < ns; k++) {
    tile(&stripes[k], st[k]);
    for (int i = 0; i < I; i++) { xi[k][i] = mod(i - stripes[k].dx, stripes[k].w) * 3; yi[k][i] = mod(i - stripes[k].dy, stripes[k].h) * stripes[k].w * 3; }
  }
  for (int y = 0; y < I; y++) for (int x = 0; x < I; x++) {
    const uint8_t *first = &st[0][yi[0][y] + xi[0][x]];
    int r = first[0], g = first[1], b = first[2];
    for (int k = 1; k < ns; k++) { const uint8_t *v = &st[k][yi[k][y] + xi[k][x]]; r -= v[0]; g -= v[1]; b -= v[2]; }
    state[(long)y * I + x] = (uint32_t)r | (uint32_t)g << 8 | (uint32_t)b << 16;
  }
  for (int stage = 0; stage < NS; stage++) {
    const Pat *p = &fields[stage];
    tile(p, ft);
    for (int y = 0; y < I; y++) for (int x = 0; x < I; x++) {
      const uint8_t *f = &ft[(mod(y - p->dy, p->h) * p->w + mod(x - p->dx, p->w)) * 3];
      int tx = (x + 2 * f[0] - 255) % I, ty = (y + 2 * f[1] - 255) % I;
      moved[(long)y * I + x] = state[(long)ty * I + tx];
    }
    int O = I / 4, last = I == 4;
    for (int j = 0; j < (last ? PARTS : 1); j++) {
      const int *order = ORDER[j];
      for (int y = 0; y < O; y++) for (int x = 0; x < O; x++) {
        uint32_t acc = 0;
        for (int k = 0; k < 16; k++) {
          int q = order[k];
          uint32_t v = moved[(long)(y + (q / 4) * O) * I + x + (q % 4) * O];
          acc = k ? combine(acc, v) : v;
        }
        state[last ? j : (long)y * O + x] = acc;
      }
    }
    I = O;
  }
  for (int j = 0; j < PARTS; j++) {
    uint32_t v = state[j];
    if (COLORS) printf("%s%u %u %u", j ? " " : "", v & 255, v >> 8 & 255, v >> 16 & 255);
    else printf("%s%d", j ? " " : "", (int)(((v & 255) + (v >> 8 & 255) + (v >> 16 & 255)) % PERIOD) + 1);
  }
  printf("\n");
  free(state); free(moved);
}

static int readPat(Pat *p, int field, int *ok) {
  p->w = rd(ok); p->h = rd(ok); p->dx = rd(ok); p->dy = rd(ok);
  for (int c = 0; c < 3; c++) p->bg[c] = rd(ok);
  p->n = rd(ok);
  if (!*ok || p->n < 0 || p->n > MAXRECTS || p->w < 1 || p->h < 1 || p->w > 64 || p->h > 64) return 0;
  for (int k = 0; k < p->n; k++) { Rect *q = &p->r[k]; q->x = rd(ok); q->y = rd(ok); q->w = rd(ok); q->h = rd(ok); for (int c = 0; c < 3; c++) q->c[c] = rd(ok); }
  for (int k = -1; k < p->n; k++) for (int c = 0; c < 3; c++) { int v = k < 0 ? p->bg[c] : p->r[k].c[c]; if (v < 0 || v > 255 || (field && c < 2 && (v < 128 || v > 159))) return 0; }
  return *ok;
}
static int patMin(const Pat *p, int c) { int v = p->bg[c]; for (int k = 0; k < p->n; k++) if (p->r[k].c[c] < v) v = p->r[k].c[c]; return v; }
static int patMax(const Pat *p, int c) { int v = p->bg[c]; for (int k = 0; k < p->n; k++) if (p->r[k].c[c] > v) v = p->r[k].c[c]; return v; }

int main(int argc, char **argv) {
  COLORS = argc == 2 && strcmp(argv[1], "--colors") == 0;
  int ok = 1;
  S = rd(&ok); F = rd(&ok); PERIOD = rd(&ok);
  if (!ok || S < 1 || F < 1 || F >= S || S - F > MAXSIDE || PERIOD < 2 || PERIOD > 86) return 2;
  int side = S - F;
  for (; side >= 4 && side % 4 == 0; side /= 4) NS++;
  if (side != 1 || NS < 1 || NS > MAXSTAGES) return 2;
  for (int k = 0; k < 9; k++) { E[k] = rd(&ok); if (E[k] < -2 || E[k] > 2) return 2; }
  for (int k = 0; k < 3; k++) { B[k] = 2 * rd(&ok); if (B[k] < -2048 || B[k] > 2048) return 2; }
  if (!ok || rd(&ok) != PARTS) return 2;
  for (int j = 0; j < PARTS; j++) { unsigned seen = 0; for (int k = 0; k < 16; k++) { int v = rd(&ok); if (!ok || v < 0 || v >= 16 || (seen & (1u << v))) return 2; ORDER[j][k] = v; seen |= 1u << v; } }
  buildVal();
  static Pat fields[MAXSTAGES], stripes[MAXSTRIPES];
  for (;;) {
    int nf = rd(&ok); if (!ok) break;
    if (nf != NS) return 2;
    for (int k = 0; k < nf; k++) if (!readPat(&fields[k], 1, &ok)) return 2;
    int ns = rd(&ok); if (!ok || ns < 1 || ns > MAXSTRIPES) return 2;
    for (int k = 0; k < ns; k++) if (!readPat(&stripes[k], 0, &ok)) return 2;
    for (int c = 0; c < 3; c++) { int v = patMin(&stripes[0], c); for (int k = 1; k < ns; k++) v -= patMax(&stripes[k], c); if (v < 128) return 2; }
    compute(fields, ns, stripes);
  }
  return 0;
}
