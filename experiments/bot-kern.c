// Bot for the kerning font: alternate lookup, class lookups, matrix lookup per glyph.
// Reads the tables the Python script wrote; the JSON is tiny enough to parse by hand.
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <stdint.h>
#include <time.h>
static char *buf; static long pos;
static long num(void) { while (buf[pos] && (buf[pos] < '0' || buf[pos] > '9') && buf[pos] != '-') pos++; return strtol(buf + pos, (char **)0, 10) + 0 * (pos = pos + strcspn(buf + pos, ",]} \n")); }
static void seek(const char *key) { char *p = strstr(buf, key); pos = p - buf + strlen(key); }
int main(int argc, char **argv) {
  FILE *f = fopen(argv[1], "rb"); fseek(f, 0, SEEK_END); long n = ftell(f); fseek(f, 0, SEEK_SET);
  buf = malloc(n + 1); fread(buf, 1, n, f); buf[n] = 0; fclose(f);
  enum { G = 10000, NI = 64, NA = 64, NV = 1089, NC = 256 };
  static uint16_t seq[G], alt[NI][NA]; static uint8_t cls[NV]; static int8_t kern[NC][NC]; int v[8], featOf[NI];
  seek("\"seq\""); for (int i = 0; i < G; i++) seq[i] = num();
  seek("\"alt\""); for (int i = 0; i < NI; i++) for (int j = 0; j < NA; j++) alt[i][j] = num();
  seek("\"cls\""); for (int i = 0; i < NV; i++) cls[i] = num();
  seek("\"kern\""); for (int a = 0; a < NC; a++) for (int b = 0; b < NC; b++) kern[a][b] = num();
  seek("\"v\""); for (int i = 0; i < 8; i++) v[i] = num();
  seek("\"featOf\""); for (int i = 0; i < NI; i++) featOf[i] = num();
  seek("\"expected\""); long expected = num();
  int reps = 2000; long width = 0;
  struct timespec t0, t1; clock_gettime(CLOCK_MONOTONIC, &t0);
  for (int r = 0; r < reps; r++) {
    long w = 16 * G; int prev = cls[alt[seq[0]][v[featOf[seq[0]]] - 1]];
    for (int i = 1; i < G; i++) { int c = cls[alt[seq[i]][v[featOf[seq[i]]] - 1]]; w += kern[prev][c]; prev = c; }
    width = w;
  }
  clock_gettime(CLOCK_MONOTONIC, &t1);
  double ns = ((t1.tv_sec - t0.tv_sec) * 1e9 + (t1.tv_nsec - t0.tv_nsec)) / ((double)reps * G);
  printf("native bot: %.2f ns per glyph, width %ld, matches HarfBuzz: %s\n", ns, width, width == expected ? "yes" : "no");
  return 0;
}
