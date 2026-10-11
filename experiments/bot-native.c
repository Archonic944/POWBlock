// Native sequential simulator for a 4-state, 3-neighbor rule with alternating
// directions: the fastest plain implementation a bot would write before SIMD tricks.
#include <stdio.h>
#include <stdint.h>
#include <time.h>
#define G 2000
#define L 64
int main(void) {
  static uint8_t fwd[64], rev[64], row[G];
  for (int i = 0; i < 64; i++) { fwd[i] = (i * 37 + 11) & 3; rev[i] = (i * 53 + 7) & 3; }
  for (int i = 0; i < G; i++) row[i] = (i * 7919) & 3;
  int reps = 200;
  struct timespec t0, t1; clock_gettime(CLOCK_MONOTONIC, &t0);
  for (int r = 0; r < reps; r++) {
    for (int p = 0; p < L; p++) {
      if (p & 1) { for (int i = G - 2; i > 0; i--) row[i] = rev[(row[i - 1] << 4) | (row[i] << 2) | row[i + 1]]; }
      else       { for (int i = 1; i < G - 1; i++) row[i] = fwd[(row[i - 1] << 4) | (row[i] << 2) | row[i + 1]]; }
    }
  }
  clock_gettime(CLOCK_MONOTONIC, &t1);
  double ns = ((t1.tv_sec - t0.tv_sec) * 1e9 + (t1.tv_nsec - t0.tv_nsec)) / ((double)reps * L * G);
  printf("native sequential 4-state alternating: %.2f ns per cell-pass (checksum %d)\n", ns, row[5] + row[1000]);
  return 0;
}
