// Native bot, one matrix and fold per round, gather and matrix timed separately, branch-free.
#include <stdio.h>
#include <stdlib.h>
#include <stdint.h>
#include <string.h>
#include <time.h>
static double now(void) { struct timespec t; clock_gettime(CLOCK_MONOTONIC, &t); return t.tv_sec * 1e9 + t.tv_nsec; }
int main(int argc, char **argv) {
  int S = atoi(argv[1]), rounds = 8, reps = S >= 2048 ? 2 : 5; long N = (long)S * S;
  uint8_t *src = malloc(N * 4), *a = malloc(N * 4), *b = malloc(N * 4); int32_t *gather = malloc(N * 4);
  int16_t mat[64][12]; uint32_t x = 12345;
  for (long i = 0; i < N * 4; i++) { x = x * 1664525u + 1013904223u; src[i] = (i & 3) == 3 ? 255 : x >> 24; }
  for (long p = 0; p < N; p++) { int px = p % S, py = p / S, sx = px + 2 * src[p * 4] - 255, sy = py + 2 * src[p * 4 + 1] - 255; gather[p] = (sx >= 0 && sx < S && sy >= 0 && sy < S) ? sy * S + sx : -1; }
  for (int m = 0; m < 64; m++) for (int j = 0; j < 12; j++) { x = x * 1664525u + 1013904223u; mat[m][j] = (j % 4 == 3) ? (int)(x >> 24) - 128 : (int)(x % 7) - 3; }
  double tg = 0, tm = 0;
  for (int rep = 0; rep < reps; rep++) {
    memcpy(a, src, N * 4);
    for (int r = 0; r < rounds; r++) {
      double t0 = now();
      const uint32_t *A = (const uint32_t *)a; uint32_t *B = (uint32_t *)b;
      for (long p = 0; p < N; p++) { int g = gather[p]; B[p] = g < 0 ? 0u : A[g]; }
      double t1 = now();
      for (long p = 0; p < N; p++) { uint8_t *q = b + p * 4; const uint8_t *s0 = src + p * 4; int d0 = q[0] - s0[0], d1 = q[1] - s0[1], d2 = q[2] - s0[2]; q[0] = d0 < 0 ? -d0 : d0; q[1] = d1 < 0 ? -d1 : d1; q[2] = d2 < 0 ? -d2 : d2; q[3] = 255; }
      const int16_t *m = mat[r];
      for (long p = 0; p < N; p++) {
        uint8_t *q = b + p * 4; int alive = q[3] != 0;
        int r0 = q[0], g0 = q[1], b0 = q[2];
        int v0 = m[0] * r0 + m[1] * g0 + m[2] * b0 + m[3], v1 = m[4] * r0 + m[5] * g0 + m[6] * b0 + m[7], v2 = m[8] * r0 + m[9] * g0 + m[10] * b0 + m[11];
        v0 = v0 < 0 ? 0 : v0 > 255 ? 255 : v0; v1 = v1 < 0 ? 0 : v1 > 255 ? 255 : v1; v2 = v2 < 0 ? 0 : v2 > 255 ? 255 : v2;
        v0 = v0 < 128 ? 255 - v0 : v0; v1 = v1 < 128 ? 255 - v1 : v1; v2 = v2 < 128 ? 255 - v2 : v2;  // fold
        q[0] = (uint8_t)(v0 * alive); q[1] = (uint8_t)(v1 * alive); q[2] = (uint8_t)(v2 * alive);
      }
      tm += now() - t1; tg += t1 - t0;
      uint8_t *t = a; a = b; b = t;
    }
  }
  double d = (double)reps * rounds * N; long sum = 0; for (long i = 0; i < N * 4; i += 4) sum += a[i];
  printf("S=%d gather %.2f ns/px, blend+matrix %.2f ns/px, total %.2f ns per pixel per round (checksum %ld)\n", S, tg / d, tm / d, (tg + tm) / d, sum);
  return 0;
}
