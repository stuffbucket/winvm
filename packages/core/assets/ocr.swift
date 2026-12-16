// winvm-ocr: recognise text in an image with macOS Vision.
// Prints one JSON object per line: {"text", "confidence", "box": [x, y, w, h]}
// in image pixels, origin top left — and, with --find, "match": the box of just
// the matched part of that line (Vision boxes substrings, so "Quit" inside
// "Quit Maximal" gets its own box). Lines without the text are left out.
//
// Vision scales each image down to a fixed working size before it looks for
// text, so on a 1920x1080 or larger screen ordinary 12px UI text shrinks past
// what it can read. The image is read in overlapping tiles no larger than TILE
// pixels; lines seen by more than one tile are reported once.
//
// usage: winvm-ocr <image> [--find TEXT] [--fast]
// Built by ocr.ts on first use (swiftc -O) and cached by source hash.
import Foundation
import ImageIO
import Vision

let TILE = 800
let OVERLAP = 240

let args = CommandLine.arguments
func fail(_ s: String) -> Never {
  FileHandle.standardError.write("winvm-ocr: \(s)\n".data(using: .utf8)!)
  exit(2)
}
guard args.count >= 2 else { fail("usage: winvm-ocr <image> [--find TEXT] [--fast]") }
let fast = args.contains("--fast")
var needle: String? = nil
if let i = args.firstIndex(of: "--find"), i + 1 < args.count { needle = args[i + 1] }

guard let src = CGImageSourceCreateWithURL(URL(fileURLWithPath: args[1]) as CFURL, nil),
  let img = CGImageSourceCreateImageAtIndex(src, 0, nil)
else { fail("cannot read \(args[1])") }

func origins(_ n: Int) -> [Int] {
  if n <= TILE { return [0] }
  let k = Int((Double(n - OVERLAP) / Double(TILE - OVERLAP)).rounded(.up))
  return (0..<k).map { Int((Double($0 * (n - TILE)) / Double(k - 1)).rounded()) }
}
let tiles = origins(img.height).flatMap { y in
  origins(img.width).map { x in
    CGRect(x: x, y: y, width: min(TILE, img.width - x), height: min(TILE, img.height - y))
  }
}

struct Line {
  let text: String
  let confidence: Float
  let box: CGRect
  let match: CGRect?
  let hit: Bool
}

func pixels(_ b: CGRect, in t: CGRect) -> CGRect {
  CGRect(
    x: t.minX + b.minX * t.width, y: t.minY + (1 - b.maxY) * t.height,
    width: b.width * t.width, height: b.height * t.height)
}

let lock = NSLock()
var found: [Line] = []
var failure: Error? = nil
DispatchQueue.concurrentPerform(iterations: tiles.count) { i in
  let t = tiles[i]
  guard let part = img.cropping(to: t) else { return }
  let req = VNRecognizeTextRequest()
  req.recognitionLevel = fast ? .fast : .accurate
  req.usesLanguageCorrection = !fast
  do {
    try VNImageRequestHandler(cgImage: part, options: [:]).perform([req])
  } catch {
    lock.lock()
    failure = error
    lock.unlock()
    return
  }
  let lines: [Line] = (req.results ?? []).compactMap { o in
    guard let c = o.topCandidates(1).first else { return nil }
    let r = needle.flatMap { c.string.range(of: $0, options: [.caseInsensitive, .diacriticInsensitive]) }
    let m = r.flatMap { try? c.boundingBox(for: $0) }.map { pixels($0.boundingBox, in: t) }
    return Line(
      text: c.string, confidence: c.confidence, box: pixels(o.boundingBox, in: t), match: m,
      hit: r != nil)
  }
  lock.lock()
  found += lines
  lock.unlock()
}
if let e = failure { fail("recognition failed: \(e)") }

func area(_ r: CGRect) -> Double { r.isNull ? 0 : Double(r.width * r.height) }
var kept: [Line] = []
for l in found.sorted(by: { area($0.box) > area($1.box) }) {
  let inside = kept.contains { area($0.box.intersection(l.box)) >= 0.6 * area(l.box) }
  if !inside { kept.append(l) }
}
kept.sort { ($0.box.minY, $0.box.minX) < ($1.box.minY, $1.box.minX) }

func ints(_ r: CGRect) -> [Int] {
  [Int(r.minX.rounded()), Int(r.minY.rounded()), Int(r.width.rounded()), Int(r.height.rounded())]
}
for l in kept where needle == nil || l.hit {
  var row: [String: Any] = ["text": l.text, "confidence": Double(l.confidence), "box": ints(l.box)]
  if let m = l.match { row["match"] = ints(m) }
  let data = try! JSONSerialization.data(withJSONObject: row, options: [.sortedKeys])
  print(String(data: data, encoding: .utf8)!)
}
