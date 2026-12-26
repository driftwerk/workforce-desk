import CoreGraphics
import Foundation
import ImageIO
import UIKit
import UniformTypeIdentifiers

/// Why something can't be sent.
enum Unfit: String, Encodable, Error { case tooBig, empty, unreadable, tooManyPixels, tooMany }

/// A picture as it is to be sent: drawn anew, upright and of a sensible size,
/// so that its file tells nothing but the picture.
struct Picture {
  private static let longest = 2048
  private static let small = 480
  /// The most a picture that needn't lose anything may be.
  private static let mostWhole = 3 * 1024 * 1024

  /// The most pixels one may have: iOS ends an app that takes the memory to
  /// draw more.
  private static let mostPixels = 100_000_000

  let type: UTType
  let bytes: Data
  /// A small one, as a page shows it.
  let preview: String

  static func isOne(_ type: UTType) -> Bool { type.conforms(to: .image) && !type.conforms(to: .svg) }

  /// The picture in `file`, if it is one, whatever it is called.
  static func source(at file: URL) -> CGImageSource? {
    CGImageSourceCreateWithURL(file as CFURL, nil).flatMap { source in
      type(of: source).map(isOne) == true ? source : nil
    }
  }

  private static func type(of source: CGImageSource) -> UTType? {
    CGImageSourceGetType(source).flatMap { UTType($0 as String) }
  }

  init(_ source: CGImageSource) throws {
    try self.init(Self.drawn(source), wasPNG: Self.type(of: source) == .png)
  }

  /// One just taken.
  init(_ shot: UIImage) throws {
    let scale = min(1, CGFloat(Self.longest) / max(shot.size.width, shot.size.height))
    let size = CGSize(width: shot.size.width * scale, height: shot.size.height * scale)
    let how = UIGraphicsImageRendererFormat()
    how.scale = 1
    how.opaque = true
    let drawn = UIGraphicsImageRenderer(size: size, format: how).image { _ in
      shot.draw(in: CGRect(origin: .zero, size: size))
    }
    guard let whole = drawn.cgImage else { throw Unfit.unreadable }
    try self.init(whole, wasPNG: false)
  }

  private init(_ whole: CGImage, wasPNG: Bool) throws {
    let kept = wasPNG ? try Self.encoded(whole, as: .png) : nil
    if let kept, kept.count <= Self.mostWhole {
      (type, bytes) = (.png, kept)
    } else {
      (type, bytes) = (.jpeg, try Self.encoded(Self.onWhite(whole), as: .jpeg, quality: 0.85))
    }
    let little = try Self.onWhite(whole, longest: Self.small)
    let shown = try Self.encoded(little, as: .jpeg, quality: 0.6)
    preview = "data:image/jpeg;base64,\(shown.base64EncodedString())"
  }

  private static func drawn(_ source: CGImageSource) throws -> CGImage {
    let how: [CFString: Any] = [
      kCGImageSourceCreateThumbnailFromImageAlways: true,
      kCGImageSourceCreateThumbnailWithTransform: true,
      kCGImageSourceThumbnailMaxPixelSize: longest,
    ]
    let first = CGImageSourceGetPrimaryImageIndex(source)
    let about = CGImageSourceCopyPropertiesAtIndex(source, first, nil) as? [CFString: Any]
    guard let width = about?[kCGImagePropertyPixelWidth] as? Int,
      let height = about?[kCGImagePropertyPixelHeight] as? Int
    else { throw Unfit.unreadable }
    guard width <= mostPixels / max(height, 1) else { throw Unfit.tooManyPixels }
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

  /// `image`, no longer than `longest`, on white where it is see-through, which
  /// a JPEG would show as black.
  private static func onWhite(_ image: CGImage, longest: Int = Picture.longest) throws -> CGImage {
    let most = max(image.width, image.height)
    let isOpaque = [.none, .noneSkipFirst, .noneSkipLast].contains(image.alphaInfo)
    if isOpaque && most <= longest { return image }
    let scale = min(1, Double(longest) / Double(most))
    let width = max(1, Int(Double(image.width) * scale))
    let height = max(1, Int(Double(image.height) * scale))
    let whole = CGRect(x: 0, y: 0, width: width, height: height)
    guard
      let space = CGColorSpace(name: CGColorSpace.sRGB),
      let page = CGContext(
        data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
        space: space, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)
    else { throw Unfit.unreadable }
    page.setFillColor(red: 1, green: 1, blue: 1, alpha: 1)
    page.fill(whole)
    page.interpolationQuality = .high
    page.draw(image, in: whole)
    guard let flat = page.makeImage() else { throw Unfit.unreadable }
    return flat
  }
}
