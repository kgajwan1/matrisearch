// 2026-12-24: on-device text recognition for saved profile screenshots.
// Replaces Gemma transcription, which invented a different person's profile on
// tall full-page captures. Vision only returns text that is in the pixels.
// usage: matchmaker-ocr <png>   -> JSON {width,height,lines:[{x,y,text}]}
// x,y are the top-left of each line in image pixels (y grows downward).
// 2026-12-27: matchmaker-ocr --faces <image>  -> JSON [{x,y,width,height}]
// normalised 0..1 from the top-left, used to crop photos for the rating model.
import Foundation
import Vision
import AppKit

struct Line: Encodable { let x: Int; let y: Int; let text: String; let tile: Int }
struct Output: Encodable { let width: Int; let height: Int; let lines: [Line] }

let wantsFaces = CommandLine.arguments.count > 2 && CommandLine.arguments[1] == "--faces"

guard CommandLine.arguments.count > 1,
      let img = NSImage(contentsOfFile: CommandLine.arguments[wantsFaces ? 2 : 1]),
      let cg = img.cgImage(forProposedRect: nil, context: nil, hints: nil) else {
  FileHandle.standardError.write("cannot load image\n".data(using: .utf8)!)
  exit(1)
}

if wantsFaces {
  struct Face: Encodable { let x: Double; let y: Double; let width: Double; let height: Double }
  let request = VNDetectFaceRectanglesRequest()
  do { try VNImageRequestHandler(cgImage: cg).perform([request]) } catch {
    FileHandle.standardError.write("face detection failed: \(error)\n".data(using: .utf8)!)
    exit(2)
  }
  let faces = (request.results ?? []).map { observation -> Face in
    let box = observation.boundingBox // origin bottom-left
    return Face(x: box.minX, y: 1 - box.maxY, width: box.width, height: box.height)
  }
  FileHandle.standardOutput.write(try JSONEncoder().encode(faces))
  exit(0)
}

let width = cg.width, height = cg.height
// Tile tall pages so Vision never downsamples text; overlap avoids cutting lines.
let tileHeight = 3000, overlap = 150
var found: [Line] = []
var top = 0
var tileIndex = 0
while top < height {
  let h = min(tileHeight, height - top)
  guard let tile = cg.cropping(to: CGRect(x: 0, y: top, width: width, height: h)) else { break }
  let request = VNRecognizeTextRequest()
  request.recognitionLevel = .accurate
  request.usesLanguageCorrection = true
  do { try VNImageRequestHandler(cgImage: tile).perform([request]) } catch {
    FileHandle.standardError.write("recognition failed: \(error)\n".data(using: .utf8)!)
    exit(2)
  }
  for observation in request.results ?? [] {
    guard let candidate = observation.topCandidates(1).first else { continue }
    let box = observation.boundingBox // normalised, origin bottom-left
    found.append(Line(x: Int(box.minX * Double(width)), y: top + Int((1 - box.maxY) * Double(h)), text: candidate.string, tile: tileIndex))
  }
  if top + h >= height { break }
  top += tileHeight - overlap
  tileIndex += 1
}

// Drop the duplicate a line gets when it falls inside two overlapping tiles.
var seen = Set<String>()
let unique = found.sorted { $0.y == $1.y ? $0.x < $1.x : $0.y < $1.y }.filter { line in
  seen.insert("\(line.y / 25)|\(line.x / 25)|\(line.text)").inserted
}
let data = try JSONEncoder().encode(Output(width: width, height: height, lines: unique))
FileHandle.standardOutput.write(data)
