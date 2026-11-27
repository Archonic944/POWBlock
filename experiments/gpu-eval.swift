// GPU bot: evaluates candidates with Metal compute shaders, to measure how fast an
// attacker with a GPU solves the puzzle. Same input and --colors output as
// src/pow/eval.c, so experiments/gpu-bot.mjs can check it against the native model.
//
// Unlike eval.c it never builds a full image. Each output pixel of a stage reads 16
// displaced inputs, and at the first stage an input is (H[x] + V[y]) per channel: the
// stripes vary along one axis each (see finalColors in model.js). One thread per output
// pixel, every candidate in the same dispatch, one dispatch per stage.
//
// Build: swiftc -O -o /tmp/gpu-eval experiments/gpu-eval.swift -framework Metal
// Usage: gpu-eval [--bench N] < input     (N timed repetitions of the whole batch)
import Foundation
import Metal

let source = """
#include <metal_stdlib>
using namespace metal;
struct Params { int I, O, last, stage, stages, I0; int e[9]; int b[3]; int order[64]; };

inline uint value(int T) {
  int w = T < 0 ? 0 : T >= 510 ? 255 : (2 * T + 3) / 4;
  return uint(w < 128 ? 255 - w : w);
}
inline uint combine(uint a, uint c, constant Params &p) {
  int d0 = abs(int(a & 255) - int(c & 255)), d1 = abs(int(a >> 8 & 255) - int(c >> 8 & 255)), d2 = abs(int(a >> 16 & 255) - int(c >> 16 & 255));
  return value(p.e[0] * d0 + p.e[1] * d1 + p.e[2] * d2 + p.b[0])
       | value(p.e[3] * d0 + p.e[4] * d1 + p.e[5] * d2 + p.b[1]) << 8
       | value(p.e[6] * d0 + p.e[7] * d1 + p.e[8] * d2 + p.b[2]) << 16;
}
kernel void stage(device const uint *src [[buffer(0)]], device uint *dst [[buffer(1)]],
                  device const uint *H [[buffer(2)]], device const uint *V [[buffer(3)]],
                  device const uint *tiles [[buffer(4)]], device const int4 *meta [[buffer(5)]],
                  constant Params &p [[buffer(6)]], uint3 g [[thread_position_in_grid]]) {
  int x = g.x, y = g.y, O = p.O, I = p.I;
  if (x >= O || y >= O) return;
  int cand = p.last ? g.z / 4 : g.z, j = p.last ? g.z % 4 : 0;
  int4 m = meta[cand * p.stages + p.stage]; // tile w, h, dx, dy
  device const uint *tile = tiles + (cand * p.stages + p.stage) * 4096;
  device const uint *h = H + cand * p.I0, *v = V + cand * p.I0, *in = src + cand * I * I;
  uint acc = 0;
  for (int k = 0; k < 16; k++) {
    int q = p.order[j * 16 + k], sx = x + (q & 3) * O, sy = y + (q >> 2) * O;
    // Every side is a power of two here, so masks replace the modulos.
    int fx = (sx - m.z) & (m.x - 1), fy = (sy - m.w) & (m.y - 1);
    uint f = tile[fy * m.x + fx];
    int tx = (sx + 2 * int(f & 255) - 255) & (I - 1), ty = (sy + 2 * int(f >> 8 & 255) - 255) & (I - 1);
    uint c;
    if (p.stage == 0) {
      uint a = h[tx], b = v[ty];
      c = ((a + b) & 255) | (((a >> 8) + (b >> 8)) & 255) << 8 | (((a >> 16) + (b >> 16)) & 255) << 16;
    } else c = in[ty * I + tx];
    acc = k ? combine(acc, c, p) : c;
  }
  dst[p.last ? cand * 4 + j : cand * O * O + y * O + x] = acc;
}
"""

// Input: whitespace-separated integers.
let input = FileHandle.standardInput.readDataToEndOfFile()
var ints: [Int] = []
input.withUnsafeBytes { (raw: UnsafeRawBufferPointer) in
  var v = 0, neg = false, inNum = false
  for byte in raw {
    if byte == 45 { neg = true } else if byte >= 48 && byte <= 57 { v = v * 10 + Int(byte - 48); inNum = true }
    else { if inNum { ints.append(neg ? -v : v) }; v = 0; neg = false; inNum = false }
  }
  if inNum { ints.append(neg ? -v : v) }
}
var at = 0
func next() -> Int { at += 1; return ints[at - 1] }

struct Pattern { var w = 0, h = 0, dx = 0, dy = 0; var texels: [UInt32] = [] }
func readPattern() -> Pattern {
  var p = Pattern(); p.w = next(); p.h = next(); p.dx = next(); p.dy = next()
  let bg = (next(), next(), next()), n = next()
  var rects: [(Int, Int, Int, Int, UInt32)] = []
  for _ in 0..<n { let r = (next(), next(), next(), next()); rects.append((r.0, r.1, r.2, r.3, UInt32(next()) | UInt32(next()) << 8 | UInt32(next()) << 16)) }
  p.texels = Array(repeating: UInt32(bg.0) | UInt32(bg.1) << 8 | UInt32(bg.2) << 16, count: p.w * p.h)
  // Later rectangles win, as in tileRGB.
  for (x0, y0, w, h, c) in rects { for y in y0..<min(y0 + h, p.h) { for x in x0..<min(x0 + w, p.w) { p.texels[y * p.w + x] = c } } }
  return p
}
func mod(_ a: Int, _ m: Int) -> Int { ((a % m) + m) % m }

let S = next(), F = next(); _ = next() // period
var e = (0..<9).map { _ in Int32(next()) }, b = (0..<3).map { _ in Int32(2 * next()) }
precondition(next() == 4, "four output orders expected")
let orders = (0..<64).map { _ in Int32(next()) }
let I0 = S - F
var sizes: [Int] = []; var side = I0; while side >= 4 { sizes.append(side); side /= 4 }
let stages = sizes.count

var H: [UInt32] = [], V: [UInt32] = [], tiles: [UInt32] = [], meta: [Int32] = []
var candidates = 0
while at < ints.count {
  precondition(next() == stages, "stage count")
  for _ in 0..<stages {
    let f = readPattern(); precondition(f.w <= 64 && f.h <= 64 && f.w & (f.w - 1) == 0 && f.h & (f.h - 1) == 0, "tiles must be powers of two")
    var slot = Array(repeating: UInt32(0), count: 4096); for i in 0..<f.texels.count { slot[i] = f.texels[i] }
    tiles += slot; meta += [Int32(f.w), Int32(f.h), Int32(f.dx), Int32(f.dy)]
  }
  let ns = next()
  var h = Array(repeating: (0, 0, 0), count: I0), v = h
  for k in 0..<ns {
    let s = readPattern(), sign = k == 0 ? 1 : -1, column = s.h == 1
    for i in 0..<I0 {
      let t = s.texels[column ? mod(i - s.dx, s.w) : mod(i - s.dy, s.h) * s.w]
      let add = (sign * Int(t & 255), sign * Int(t >> 8 & 255), sign * Int(t >> 16 & 255))
      if column { h[i].0 += add.0; h[i].1 += add.1; h[i].2 += add.2 } else { v[i].0 += add.0; v[i].1 += add.1; v[i].2 += add.2 }
    }
  }
  let pack = { (c: (Int, Int, Int)) -> UInt32 in UInt32(mod(c.0, 256)) | UInt32(mod(c.1, 256)) << 8 | UInt32(mod(c.2, 256)) << 16 }
  H += h.map(pack); V += v.map(pack)
  candidates += 1
}

guard let device = MTLCreateSystemDefaultDevice() else { fatalError("no Metal device") }
let library = try device.makeLibrary(source: source, options: nil)
let pipeline = try device.makeComputePipelineState(function: library.makeFunction(name: "stage")!)
let queue = device.makeCommandQueue()!
func buffer<T>(_ a: [T]) -> MTLBuffer { a.withUnsafeBytes { device.makeBuffer(bytes: $0.baseAddress!, length: max($0.count, 4), options: .storageModeShared)! } }
let hBuf = buffer(H), vBuf = buffer(V), tileBuf = buffer(tiles), metaBuf = buffer(meta)
let first = sizes[0] / 4
let ping = device.makeBuffer(length: candidates * first * first * 4, options: .storageModePrivate)!
let pong = device.makeBuffer(length: candidates * first * first * 4, options: .storageModePrivate)!
let result = device.makeBuffer(length: candidates * 16, options: .storageModeShared)!

func run() -> Double {
  let cmd = queue.makeCommandBuffer()!, enc = cmd.makeComputeCommandEncoder()!
  enc.setComputePipelineState(pipeline)
  for (s, I) in sizes.enumerated() {
    let O = I / 4, last = I == 4
    var raw: [Int32] = [Int32(I), Int32(O), last ? 1 : 0, Int32(s), Int32(stages), Int32(I0)] + e + b + orders
    enc.setBuffer(s % 2 == 0 ? pong : ping, offset: 0, index: 0)
    enc.setBuffer(last ? result : (s % 2 == 0 ? ping : pong), offset: 0, index: 1)
    enc.setBuffer(hBuf, offset: 0, index: 2); enc.setBuffer(vBuf, offset: 0, index: 3)
    enc.setBuffer(tileBuf, offset: 0, index: 4); enc.setBuffer(metaBuf, offset: 0, index: 5)
    enc.setBytes(&raw, length: raw.count * 4, index: 6)
    let grid = MTLSize(width: O, height: O, depth: candidates * (last ? 4 : 1))
    let tg = MTLSize(width: min(O, 16), height: min(O, 16), depth: 1)
    enc.dispatchThreads(grid, threadsPerThreadgroup: tg)
  }
  enc.endEncoding(); cmd.commit(); cmd.waitUntilCompleted()
  return (cmd.gpuEndTime - cmd.gpuStartTime) * 1000
}

let args = CommandLine.arguments
if let i = args.firstIndex(of: "--bench"), i + 1 < args.count, let n = Int(args[i + 1]) {
  _ = run() // warm up
  var gpu = 0.0
  let t0 = Date()
  for _ in 0..<n { gpu += run() }
  let wall = Date().timeIntervalSince(t0) * 1000
  FileHandle.standardError.write("\(device.name): \(candidates) candidates per batch, \(n) batches: GPU \(String(format: "%.3f", gpu / Double(n))) ms per batch, wall \(String(format: "%.3f", wall / Double(n))) ms per batch, \(String(format: "%.1f", wall / Double(n * candidates) * 1000)) us per candidate\n".data(using: .utf8)!)
} else { _ = run() }
let out = result.contents().bindMemory(to: UInt32.self, capacity: candidates * 4)
var lines = ""
for c in 0..<candidates {
  lines += (0..<4).map { j in let v = out[c * 4 + j]; return "\(v & 255) \(v >> 8 & 255) \(v >> 16 & 255)" }.joined(separator: " ") + "\n"
}
FileHandle.standardOutput.write(lines.data(using: .utf8)!)
