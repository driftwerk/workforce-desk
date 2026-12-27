import Foundation
import ImageIO
import UIKit
import UniformTypeIdentifiers

/// Writes a picture as a camera does, turned and with where it was taken, and
/// has it made ready to send, on a simulator that is asked to (mobile-ios.yml):
/// nothing else runs this Swift. What came of it goes to the app's own folder
/// for passing files.
func checkPicturesIfAsked() {
  guard ProcessInfo.processInfo.environment["DESK_PICTURE_CHECK"] != nil else { return }
  let said: String
  do { said = "passed: \(try checkPictures())" } catch { said = "FAILED: \(error)" }
  let kept = FileManager.default.temporaryDirectory.appendingPathComponent("picture-check.txt")
  try? said.write(to: kept, atomically: true, encoding: .utf8)
}

private struct Wrong: Error, CustomStringConvertible {
  let description: String
}

private func checkPictures() throws -> String {
  let wide = try photo(width: 3000, height: 1000, turned: true, as: .heic)
  guard let taken = CGImageSourceCreateWithData(wide as CFData, nil),
    about(taken)[kCGImagePropertyGPSDictionary] != nil
  else { throw Wrong(description: "the picture to begin with says nothing of where it was taken") }
  let ready = try Picture(taken)
  guard ready.type == .jpeg, ready.preview.hasPrefix("data:image/jpeg;base64,"),
    let sent = CGImageSourceCreateWithData(ready.bytes as CFData, nil)
  else { throw Wrong(description: "it came to \(ready.type)") }
  let left = about(sent)
  let size = [kCGImagePropertyPixelWidth, kCGImagePropertyPixelHeight].map { left[$0] as? Int }
  guard size == [683, 2048] || size == [682, 2048] else {
    throw Wrong(description: "it isn't upright or of its size: \(size)")
  }
  guard left[kCGImagePropertyGPSDictionary] == nil,
    (left[kCGImagePropertyOrientation] as? Int ?? 1) == 1
  else { throw Wrong(description: "it says more than the picture: \(left)") }

  let small = try photo(width: 30, height: 20, turned: false, as: .png)
  guard let little = CGImageSourceCreateWithData(small as CFData, nil) else {
    throw Wrong(description: "a PNG can't be read")
  }
  let kept = try Picture(little)
  guard kept.type == .png, let back = CGImageSourceCreateWithData(kept.bytes as CFData, nil),
    about(back)[kCGImagePropertyPixelWidth] as? Int == 30
  else { throw Wrong(description: "a small PNG came to \(kept.type)") }
  let unnamed = FileManager.default.temporaryDirectory.appendingPathComponent("a picture")
  defer { try? FileManager.default.removeItem(at: unnamed) }
  try wide.write(to: unnamed)
  guard Picture.source(at: unnamed) != nil else {
    throw Wrong(description: "a picture without an ending isn't seen to be one")
  }
  try Data("words".utf8).write(to: unnamed)
  guard Picture.source(at: unnamed) == nil else {
    throw Wrong(description: "words are taken for a picture")
  }

  guard let turned = UIImage(data: wide) else {
    throw Wrong(description: "the picture to begin with can't be shown")
  }
  let shot = try Picture(turned)
  guard let upright = CGImageSourceCreateWithData(shot.bytes as CFData, nil),
    about(upright)[kCGImagePropertyPixelHeight] as? Int == 2048,
    about(upright)[kCGImagePropertyGPSDictionary] == nil
  else { throw Wrong(description: "one just taken isn't upright, or of its size") }

  let vast = try photo(width: 10_100, height: 10_000, turned: false, as: .jpeg)
  guard let source = CGImageSourceCreateWithData(vast as CFData, nil) else {
    throw Wrong(description: "a vast picture can't be read")
  }
  do {
    _ = try Picture(source)
    throw Wrong(description: "a vast picture was drawn")
  } catch Unfit.tooManyPixels {}
  return "\(size), \(ready.bytes.count) bytes of \(wide.count)"
}

private func about(_ source: CGImageSource) -> [CFString: Any] {
  CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any] ?? [:]
}

private func photo(width: Int, height: Int, turned: Bool, as type: UTType) throws -> Data {
  let bytes = NSMutableData()
  guard let space = CGColorSpace(name: CGColorSpace.displayP3),
    let page = CGContext(
      data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0, space: space,
      bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue),
    let file = CGImageDestinationCreateWithData(bytes, type.identifier as CFString, 1, nil)
  else { throw Wrong(description: "no \(type) can be written here") }
  page.setFillColor(red: 0.8, green: 0.3, blue: 0.1, alpha: 1)
  page.fill(CGRect(x: 0, y: 0, width: width / 2, height: height))
  guard let image = page.makeImage() else { throw Wrong(description: "nothing was drawn") }
  let place = [kCGImagePropertyGPSLatitude: 51.5, kCGImagePropertyGPSLatitudeRef: "N"] as [CFString: Any]
  let about: [CFString: Any] = [
    kCGImagePropertyOrientation: turned ? 6 : 1, kCGImagePropertyGPSDictionary: place,
  ]
  CGImageDestinationAddImage(file, image, about as CFDictionary)
  guard CGImageDestinationFinalize(file) else {
    throw Wrong(description: "a \(type) couldn't be written")
  }
  return bytes as Data
}
