import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers

/// Why something can't be sent.
enum Unfit: String, Encodable, Error { case tooBig, empty, unreadable, tooMany }

/// A picture as it is to be sent: drawn anew, upright and of a sensible size,
/// so that its file tells nothing but the picture.
struct Picture {
  private static let longest = 2048
  private static let small = 480
  /// The most a picture that needn't lose anything may be.
  private static let mostWhole = 3 * 1024 * 1024

  let type: UTType
  let bytes: Data
  /// A small one, as a page shows it.
  let preview: String

  static func isOne(_ type: UTType) -> Bool { type.conforms(to: .image) && !type.conforms(to: .svg) }

  init(_ source: CGImageSource) throws {
    let whole = try Self.drawn(source, longest: Self.longest)
    let wasPNG = CGImageSourceGetType(source).map { UTType($0 as String) } == .png
    let kept = wasPNG ? try Self.encoded(whole, as: .png) : nil
    if let kept, kept.count <= Self.mostWhole {
      (type, bytes) = (.png, kept)
    } else {
      (type, bytes) = (.jpeg, try Self.encoded(Self.opaque(whole), as: .jpeg, quality: 0.85))
    }
    let little = try Self.opaque(Self.drawn(source, longest: Self.small))
    let shown = try Self.encoded(little, as: .jpeg, quality: 0.6)
    preview = "data:image/jpeg;base64,\(shown.base64EncodedString())"
  }

  private static func drawn(_ source: CGImageSource, longest: Int) throws -> CGImage {
    let how: [CFString: Any] = [
      kCGImageSourceCreateThumbnailFromImageAlways: true,
      kCGImageSourceCreateThumbnailWithTransform: true,
      kCGImageSourceThumbnailMaxPixelSize: longest,
    ]
    let first = CGImageSourceGetPrimaryImageIndex(source)
    guard let image = CGImageSourceCreateThumbnailAtIndex(source, first, how as CFDictionary) else {
      throw Unfit.unreadable
    }
    return image
  }

  private static func encoded(_ image: CGImage, as type: UTType, quality: Double = 1) throws -> Data
  {
    let bytes = NSMutableData()
    guard
      let file = CGImageDestinationCreateWithData(bytes, type.identifier as CFString, 1, nil)
    else { throw Unfit.unreadable }
    let how = [kCGImageDestinationLossyCompressionQuality: quality] as CFDictionary
    CGImageDestinationAddImage(file, image, how)
    guard CGImageDestinationFinalize(file) else { throw Unfit.unreadable }
    return bytes as Data
  }

  /// `image` on white where it is see-through, which a JPEG would show as black.
  private static func opaque(_ image: CGImage) throws -> CGImage {
    if [.none, .noneSkipFirst, .noneSkipLast].contains(image.alphaInfo) { return image }
    let whole = CGRect(x: 0, y: 0, width: image.width, height: image.height)
    guard
      let space = CGColorSpace(name: CGColorSpace.sRGB),
      let page = CGContext(
        data: nil, width: image.width, height: image.height, bitsPerComponent: 8, bytesPerRow: 0,
        space: space, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)
    else { throw Unfit.unreadable }
    page.setFillColor(red: 1, green: 1, blue: 1, alpha: 1)
    page.fill(whole)
    page.draw(image, in: whole)
    guard let flat = page.makeImage() else { throw Unfit.unreadable }
    return flat
  }
}
