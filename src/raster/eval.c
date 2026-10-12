// Native evaluator for the raster puzzle: the same integer model as model.js.
// Reads one job from stdin as whitespace separated integers:
//   size frame rounds
//   for each round: 9 entries times 2 (row-major 3x3), then 3 biases (integer part n of
//   the bias n + 1/4 in 255ths, signed)
//   color pattern: w h dx dy bgB nrects, then nrects x (x y w h B)
//   field pattern: w h dx dy bgR bgG nrects, then nrects x (x y w h R G)
//   mode: 0 = calibrate (then: tailMass_ppm), 1 = heights (then: threshold W lines J, then J x (k, k widths))
// Prints the threshold (mode 0) or the J heights (mode 1).
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <stdint.h>
typedef struct { int x, y, w, h, c[3]; } Rect;
typedef struct { int w, h, dx, dy, bg[3], n; Rect r[64]; } Pat;
static int rd(void) { int v; if (scanf("%d", &v) != 1) exit(2); return v; }
static int mod(int a, int m) { return ((a % m) + m) % m; }
static void paint(const Pat *p, uint8_t *img, int S, int ch0, int nch) {
  for (int y = 0; y < S; y++) for (int x = 0; x < S; x++) {
    int px = mod(x - p->dx, p->w), py = mod(y - p->dy, p->h); const int *col = p->bg;
    for (int k = 0; k < p->n; k++) { const Rect *q = &p->r[k]; if (px >= q->x && px < q->x + q->w && py >= q->y && py < q->y + q->h) col = q->c; }
    for (int c = 0; c < nch; c++) img[(y * S + x) * 4 + ch0 + c] = (uint8_t)col[c];
  }
}
int main(void) {
  int S = rd(), F = rd(), R = rd();
  int e[64][9], b[64][3];
  for (int r = 0; r < R; r++) { for (int k = 0; k < 9; k++) e[r][k] = rd(); for (int k = 0; k < 3; k++) b[r][k] = 2 * rd(); }
  Pat cp, fp;
  cp.w = rd(); cp.h = rd(); cp.dx = rd(); cp.dy = rd(); cp.bg[0] = rd(); cp.n = rd(); for (int k = 0; k < cp.n; k++) { Rect *q = &cp.r[k]; q->x = rd(); q->y = rd(); q->w = rd(); q->h = rd(); q->c[0] = rd(); }
  fp.w = rd(); fp.h = rd(); fp.dx = rd(); fp.dy = rd(); fp.bg[0] = rd(); fp.bg[1] = rd(); fp.n = rd(); for (int k = 0; k < fp.n; k++) { Rect *q = &fp.r[k]; q->x = rd(); q->y = rd(); q->w = rd(); q->h = rd(); q->c[0] = rd(); q->c[1] = rd(); }
  int mode = rd();
  long N = (long)S * S;
  uint8_t *src = calloc(N * 4, 1), *a = calloc(N * 4, 1), *o = calloc(N * 4, 1);
  paint(&fp, src, S, 0, 2); paint(&cp, src, S, 2, 1);
  for (int y = 0; y < S; y++) for (int x = 0; x < S; x++) { long i = ((long)y * S + x) * 4; if (x >= S - F || y >= S - F) { src[i] = 128; src[i + 1] = 128; } src[i + 3] = 255; }
  memcpy(a, src, N * 4);
  for (int r = 0; r < R; r++) {
    int last = r == R - 1;
    for (int y = 0; y < S; y++) for (int x = 0; x < S; x++) {
      long i = ((long)y * S + x) * 4; int sx = x + 2 * src[i] - 255, sy = y + 2 * src[i + 1] - 255;
      int mv[3] = {0, 0, 0};
      if (sx >= 0 && sx < S && sy >= 0 && sy < S) { long j = ((long)sy * S + sx) * 4; mv[0] = a[j]; mv[1] = a[j + 1]; mv[2] = a[j + 2]; }
      int d0 = abs(mv[0] - src[i]), d1 = abs(mv[1] - src[i + 1]), d2 = abs(mv[2] - src[i + 2]);
      // T = 2 * (sum of entry * value) + 2 * n; the value is round-half-up(T / 2 + 1/4).
      for (int c = 0; c < 3; c++) { int T = e[r][c * 3] * d0 + e[r][c * 3 + 1] * d1 + e[r][c * 3 + 2] * d2 + b[r][c]; int w = T < 0 ? 0 : T >= 510 ? 255 : (2 * T + 3) / 4; o[i + c] = (uint8_t)(w < 128 ? 255 - w : w); }
      o[i + 3] = last ? (uint8_t)((2 * (d0 + d1) + 3) / 4) : 255;
    }
    uint8_t *t = a; a = o; o = t;
  }
  if (mode == 0) {
    int ppm = rd(); long hist[256] = {0}, total = 0;
    for (int y = 0; y < S - F; y++) for (int x = 0; x < S - F; x++) { hist[a[((long)y * S + x) * 4 + 3]]++; total++; }
    int t = 255; double mass = 0; while (t > 0 && (mass + hist[t]) * 1000000.0 <= (double)ppm * total) { mass += hist[t]; t--; }
    printf("%d\n", t); return 0;
  }
  int th = rd(), W = rd(), lines = rd(), J = rd();
  int *maxx = malloc(S * sizeof(int));
  // Only the interior is in the shape: the SVG clips row 0 (the probe line's row) and the
  // right and bottom frame.
  for (int y = 0; y < S; y++) { maxx[y] = -1; if (y == 0 || y >= S - F) continue; for (int x = 0; x < S - F; x++) if (a[((long)y * S + x) * 4 + 3] > th) maxx[y] = x; }
  int y = 1;
  for (int j = 0; j < J; j++) {
    int k = rd(), ws[16]; for (int q = 0; q < k; q++) ws[q] = rd();
    int y0 = y;
    for (int q = 0; q < lines; q++) { int L = ws[q % k]; while (y < S) { int fw = W - (maxx[y] >= 0 ? maxx[y] + 1 : 0); if (fw >= L) break; y++; } y++; }
    printf("%d%s", y - y0, j + 1 < J ? " " : "\n");
  }
  return 0;
}
