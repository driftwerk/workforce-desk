import AVFoundation
import PhotosUI
import UIKit
import UniformTypeIdentifiers

enum Source: String, Decodable {
  case photos, camera, files, paste

  /// How long after its screen is gone a choice may still come. Desk closes the
  /// others once they answered, but iOS closes the files itself, and may copy
  /// what was chosen first.
  var answersWithin: TimeInterval { self == .files ? 10 : 1 }
}

struct Pick: Decodable {
  let from: Source
  let most: Int
  let bytes: Int
  let folder: String
}

struct Chosen: Encodable {
  let path: String
  let name: String
  let type: String
  let preview: String?
}

struct Refused: Encodable {
  let name: String
  let why: Unfit
}

struct Picked: Encodable {
  let type: String
  var files: [Chosen] = []
  var refused: [Refused] = []

  static let noCamera = Picked(type: "noCamera")
}

/// Has the person choose what to attach, and writes it where it is asked for.
/// Told of on the main thread only.
final class Picker: NSObject {
  private let pick: Pick
  private let work = DispatchQueue(label: "desk.files", qos: .userInitiated)
  /// Told nothing when iOS wouldn't show what to choose from.
  private var done: ((Picked?) -> Void)?
  /// Whether the person chose or cancelled: what they chose may take a while to
  /// come, with nothing shown.
  private var hasAnswered = false

  init(_ pick: Pick, done: @escaping (Picked?) -> Void) {
    self.pick = pick
    self.done = done
  }

  static var canPaste: Bool {
    let copied = UIPasteboard.general
    return copied.hasImages || copied.itemProviders.contains { type(of: $0) != nil }
  }

  /// What gives what is in front, once something can go over it.
  typealias InFront = (@escaping (UIViewController?) -> Void) -> Void

  func begin(over front: @escaping InFront) {
    switch pick.from {
    case .photos:
      var how = PHPickerConfiguration()
      how.filter = .images
      how.selectionLimit = pick.most
      how.preferredAssetRepresentationMode = .current
      let photos = PHPickerViewController(configuration: how)
      photos.delegate = self
      show(photos, over: front)
    case .files:
      let files = UIDocumentPickerViewController(forOpeningContentTypes: [.data], asCopy: true)
      files.allowsMultipleSelection = pick.most > 1
      files.delegate = self
      show(files, over: front)
    case .camera:
      AVCaptureDevice.requestAccess(for: .video) { allowed in
        DispatchQueue.main.async { self.openCamera(over: front, allowed: allowed) }
      }
    case .paste:
      takes(UIPasteboard.general.itemProviders.filter { Self.type(of: $0) != nil })
    }
  }

  private func openCamera(over front: InFront, allowed: Bool) {
    guard allowed, UIImagePickerController.isSourceTypeAvailable(.camera) else {
      return end(.noCamera)
    }
    let camera = UIImagePickerController()
    camera.sourceType = .camera
    camera.delegate = self
    camera.modalPresentationStyle = .fullScreen
    show(camera, over: front)
  }

  private func show(_ picker: UIViewController, over front: InFront) {
    front { screen in
      let gone = {
        DispatchQueue.main.asyncAfter(deadline: .now() + self.pick.from.answersWithin) {
          if !self.hasAnswered { self.end(with: []) }
        }
      }
      picker.show(over: screen, gone: gone) { isShown in
        guard isShown else { return self.end(nil) }
        // Closed while it still came up, it may have stayed.
        if self.hasAnswered { picker.dismiss(animated: true) }
      }
    }
  }

  private func end(_ picked: Picked?) {
    done?(picked)
    done = nil
  }

  /// What a thing copied or chosen is given as; none for words and addresses.
  private static func type(of given: NSItemProvider) -> UTType? {
    let types = given.registeredTypeIdentifiers.compactMap { UTType($0) }
    if let picture = types.first(where: Picture.isOne) { return picture }
    if types.contains(where: { $0.conforms(to: .text) || $0.conforms(to: .url) }),
      given.suggestedName == nil
    {
      return nil
    }
    return types.first { $0.conforms(to: .data) && !$0.conforms(to: .url) }
  }

  private typealias Taken = Result<Chosen, Failure>

  private struct Failure: Error {
    let refused: Refused
  }

  private func takes(_ given: [NSItemProvider]) {
    let all = DispatchGroup()
    var taken = [Taken?](repeating: nil, count: given.count)
    for (at, one) in given.enumerated() {
      let name = one.suggestedName ?? "File"
      guard at < pick.most, let type = Self.type(of: one) else {
        let why: Unfit = at < pick.most ? .unreadable : .tooMany
        work.sync { taken[at] = Self.refused(name, why) }
        continue
      }
      all.enter()
      one.loadFileRepresentation(forTypeIdentifier: type.identifier) { file, _ in
        // The file is gone as soon as this returns.
        self.work.sync {
          taken[at] =
            autoreleasepool { file.map { self.take($0, type) } } ?? Self.refused(name, .unreadable)
        }
        all.leave()
      }
    }
    all.notify(queue: .main) { self.end(with: taken.compactMap { $0 }) }
  }

  private func end(with taken: [Taken]) {
    var picked = Picked(type: "picked")
    for one in taken {
      switch one {
      case .success(let chosen): picked.files.append(chosen)
      case .failure(let failure): picked.refused.append(failure.refused)
      }
    }
    end(picked)
  }

  private static func refused(_ name: String, _ why: Unfit) -> Taken {
    .failure(Failure(refused: Refused(name: name, why: why)))
  }

  private func take(_ file: URL, _ type: UTType) -> Taken {
    let name = file.lastPathComponent
    return Result {
      if let source = Picture.source(at: file) { return try write(Picture(source), name) }
      guard !Picture.isOne(type) else { throw Unfit.unreadable }
      let about = try file.resourceValues(forKeys: [.fileSizeKey, .isDirectoryKey])
      guard about.isDirectory != true, let size = about.fileSize else { throw Unfit.unreadable }
      guard size > 0 else { throw Unfit.empty }
      guard size <= pick.bytes else { throw Unfit.tooBig }
      let to = try place(name)
      try FileManager.default.copyItem(at: file, to: to)
      let kind = type.preferredMIMEType ?? "application/octet-stream"
      return Chosen(path: to.path, name: name, type: kind, preview: nil)
    }.mapError { Failure(refused: Refused(name: name, why: $0 as? Unfit ?? .unreadable)) }
  }

  private func write(_ picture: Picture, _ name: String) throws -> Chosen {
    guard picture.bytes.count <= pick.bytes else { throw Unfit.tooBig }
    let plain = (name as NSString).deletingPathExtension
    let ending = picture.type.preferredFilenameExtension ?? "jpeg"
    let to = try place("\(plain).\(ending)")
    try picture.bytes.write(to: to)
    return Chosen(
      path: to.path, name: to.lastPathComponent, type: picture.type.preferredMIMEType ?? "image/jpeg",
      preview: picture.preview)
  }

  /// Where to write what is called `name`: two may be called the same.
  private func place(_ name: String) throws -> URL {
    let folder = URL(fileURLWithPath: pick.folder, isDirectory: true)
      .appendingPathComponent(UUID().uuidString, isDirectory: true)
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    return folder.appendingPathComponent(name)
  }
}

extension Picker: PHPickerViewControllerDelegate {
  func picker(_ photos: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
    hasAnswered = true
    photos.dismiss(animated: true)
    takes(results.map(\.itemProvider))
  }
}

extension Picker: UIDocumentPickerDelegate {
  func documentPickerWasCancelled(_: UIDocumentPickerViewController) {
    hasAnswered = true
    end(with: [])
  }

  func documentPicker(_: UIDocumentPickerViewController, didPickDocumentsAt files: [URL]) {
    hasAnswered = true
    work.async {
      let taken = files.enumerated().map { at, file in
        defer { try? FileManager.default.removeItem(at: file) }
        guard at < self.pick.most else { return Self.refused(file.lastPathComponent, .tooMany) }
        let type = UTType(filenameExtension: file.pathExtension) ?? .data
        return autoreleasepool { self.take(file, type) }
      }
      DispatchQueue.main.async { self.end(with: taken) }
    }
  }
}

extension Picker: UIImagePickerControllerDelegate, UINavigationControllerDelegate {
  func imagePickerControllerDidCancel(_ camera: UIImagePickerController) {
    hasAnswered = true
    camera.dismiss(animated: true)
    end(with: [])
  }

  func imagePickerController(
    _ camera: UIImagePickerController,
    didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]
  ) {
    hasAnswered = true
    camera.dismiss(animated: true)
    let shot = info[.originalImage] as? UIImage
    work.async {
      let name = "Photo"
      let taken: Taken = Result {
        guard let shot else { throw Unfit.unreadable }
        return try self.write(Picture(shot), name)
      }.mapError { Failure(refused: Refused(name: name, why: $0 as? Unfit ?? .unreadable)) }
      DispatchQueue.main.async { self.end(with: [taken]) }
    }
  }
}
