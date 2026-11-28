// Read the words in pictures with Apple's Vision framework (on this Mac, no network).
// Built on first use by server/qc/ocr.js into local/bin/ocr:   swiftc -O tools/ocr.swift -o local/bin/ocr
//
//   ocr <image> [<image> ...]
//
// Prints one JSON line per image:
//   {"file": "...", "w": 1080, "h": 1920, "text": [{"t": "@someone", "c": 0.98, "box": [x, y, w, h]}]}
// Boxes are fractions of the picture (0 to 1) with the origin at the top left.
// A picture that cannot be read gives {"file": "...", "error": "..."}.
import Foundation
import ImageIO
import Vision

func emit(_ object: [String: Any]) {
  if let data = try? JSONSerialization.data(withJSONObject: object, options: []), let line = String(data: data, encoding: .utf8) {
    print(line)
    fflush(stdout)
  }
}

let files = Array(CommandLine.arguments.dropFirst())
if files.isEmpty {
  FileHandle.standardError.write("usage: ocr <image> [<image> ...]\n".data(using: .utf8)!)
  exit(2)
}

for file in files {
  let url = URL(fileURLWithPath: file)
  guard let source = CGImageSourceCreateWithURL(url as CFURL, nil), let image = CGImageSourceCreateImageAtIndex(source, 0, nil) else {
    emit(["file": file, "error": "could not open the picture"])
    continue
  }
  let request = VNRecognizeTextRequest()
  request.recognitionLevel = .accurate
  request.usesLanguageCorrection = false // handles and brand names are not dictionary words
  if #available(macOS 13.0, *) {
    request.automaticallyDetectsLanguage = true
  }
  request.minimumTextHeight = 0.008 // small marks at the edge of the frame still count
  let handler = VNImageRequestHandler(cgImage: image, options: [:])
  do {
    try handler.perform([request])
  } catch {
    emit(["file": file, "error": "\(error)"])
    continue
  }
  var found: [[String: Any]] = []
  for observation in request.results ?? [] {
    guard let best = observation.topCandidates(1).first else { continue }
    let b = observation.boundingBox // origin at the bottom left in Vision
    let box = [b.origin.x, 1 - b.origin.y - b.size.height, b.size.width, b.size.height].map { (Double($0) * 10000).rounded() / 10000 }
    found.append(["t": best.string, "c": (Double(best.confidence) * 1000).rounded() / 1000, "box": box])
  }
  emit(["file": file, "w": image.width, "h": image.height, "text": found])
}
