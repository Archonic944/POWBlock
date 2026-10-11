// Native bot for the displacement + integer color matrix chain, one matrix per round.
// Two gather strategies: direct random gather, and a reordered pass that reads the
// previous round sequentially and scatters writes (the permutation is fixed per
// candidate because the field is the source image, so a bot can precompute it).
#include <stdio.h>
#include <stdlib.h>
#include <stdint.h>
#include <string.h>
#include <time.h>
static inline uint8_t clamp8(int v) { return v < 0 ? 0 : v > 255 ? 255 : (uint8_t)v; }
static double now(void) { struct timespec t; clock_gettime(CLOCK_MONOTONIC, &t); return t.tv_sec * 1e9 + t.tv_nsec; }
int main(int argc, char **argv) {
  int S = atoi(argv[1]), rounds = 8, reps = S >= 2048 ? 2 : 5;
  long N = (long)S * S;
  uint8_t *src = malloc(N * 4), *a = malloc(N * 4), *b = malloc(N * 4);
  int32_t *gather = malloc(N * 4), *order = malloc(N * 4);
  int16_t mat[64][12];
  uint32_t x = 12345;
  for (long i = 0; i < N * 4; i++) { x = x * 1664525u + 1013904223u; src[i] = (i & 3) == 3 ? 255 : x >> 24; }
  for (long p = 0; p < N; p++) { int px = p % S, py = p / S, sx = px + 2 * src[p * 4] - 255, sy = py + 2 * src[p * 4 + 1] - 255; gather[p] = (sx >= 0 && sx < S && sy >= 0 && sy < S) ? sy * S + sx : -1; }
  for (int m = 0; m < 64; m++) for (int j = 0; j < 12; j++) { x = x * 1664525u + 1013904223u; mat[m][j] = (j % 4 == 3) ? (int)(x >> 24) - 128 : (int)(x % 7) - 3; }
  // Reordered strategy: output pixels sorted by their source index (counting sort by row of the source index).
  { long *cnt = calloc(S + 1, sizeof(long)); for (long p = 0; p < N; p++) cnt[gather[p] < 0 ? S : gather[p] / S]++;
    long *pos = calloc(S + 2, sizeof(long)); for (int r = 0; r <= S; r++) pos[r + 1] = pos[r] + cnt[r];
    for (long p = 0; p < N; p++) { int r = gather[p] < 0 ? S : gather[p] / S; order[pos[r]++] = p; } free(cnt); free(pos); }
  for (int strategy = 0; strategy < 2; strategy++) {
    double t0 = now();
    for (int rep = 0; rep < reps; rep++) {
      memcpy(a, src, N * 4);
      for (int r = 0; r < rounds; r++) {
        if (strategy == 0) { for (long p = 0; p < N; p++) { int g = gather[p]; ((uint32_t *)b)[p] = g < 0 ? 0 : ((uint32_t *)a)[g]; } }
        else { for (long k = 0; k < N; k++) { long p = order[k]; int g = gather[p]; ((uint32_t *)b)[p] = g < 0 ? 0 : ((uint32_t *)a)[g]; } }
        const int16_t *m = mat[r];
        for (long p = 0; p < N; p++) { uint8_t *q = b + p * 4; if (q[3] == 0) continue; int r0 = q[0], g0 = q[1], b0 = q[2];
          q[0] = clamp8(m[0] * r0 + m[1] * g0 + m[2] * b0 + m[3]); q[1] = clamp8(m[4] * r0 + m[5] * g0 + m[6] * b0 + m[7]); q[2] = clamp8(m[8] * r0 + m[9] * g0 + m[10] * b0 + m[11]); }
        uint8_t *t = a; a = b; b = t;
      }
    }
    double ns = (now() - t0) / ((double)reps * rounds * N);
    long sum = 0; for (long i = 0; i < N * 4; i += 4) sum += a[i];
    printf("S=%d %s gather: %.2f ns per pixel per round (checksum %ld)\n", S, strategy ? "reordered" : "direct   ", ns, sum);
  }
  return 0;
}
