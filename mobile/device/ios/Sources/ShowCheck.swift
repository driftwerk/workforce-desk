import PhotosUI
import QuickLook
import UIKit

/// Opens what the person chooses from, and the viewer, on a simulator that is
/// asked to (mobile-ios.yml), and closes each as they would: something must
/// still be listening then. What came of it goes to the app's own folder for
/// passing files.
func checkShownIfAsked(over front: @escaping Picker.InFront) {
  guard ProcessInfo.processInfo.environment["DESK_SHOW_CHECK"] != nil else { return }
  let folder = FileManager.default.temporaryDirectory
  DispatchQueue.main.asyncAfter(deadline: .now() + 5) {
    checkTwice(.photos, folder, front) { photos in
      checkTwice(.files, folder, front) { files in
        checkViewer(folder, front) { viewer in
          let wrong = [photos, files, viewer].compactMap { $0 }
          let said = wrong.isEmpty ? "passed" : "FAILED: \(wrong.joined(separator: "; "))"
          let kept = folder.appendingPathComponent("show-check.txt")
          try? said.write(to: kept, atomically: true, encoding: .utf8)
        }
      }
    }
  }
}

private typealias Told = (String?) -> Void

private func after(_ seconds: TimeInterval, _ does: @escaping () -> Void) {
  DispatchQueue.main.asyncAfter(deadline: .now() + seconds, execute: does)
}

/// The first time on a new simulator can take longer than the person is made to
/// wait, so what goes wrong once is tried again.
private func checkTwice(
  _ from: Source, _ folder: URL, _ front: @escaping Picker.InFront, _ told: @escaping Told
) {
  check(from, folder, front) { wrong in
    wrong == nil ? told(nil) : check(from, folder, front, told)
  }
}

private func check(
  _ from: Source, _ folder: URL, _ front: @escaping Picker.InFront, _ told: @escaping Told
) {
  var came: [Picked?] = []
  var picker: Picker?
  picker = Picker(Pick(from: from, most: 2, bytes: 1000, folder: folder.path)) {
    came.append($0)
    picker = nil
  }
  picker?.begin(over: front)
  // Longer than it is given to come up.
  after(15) {
    guard came.isEmpty else { return told("\(from) wasn't up in time, or was given up on") }
    front { top in
      guard top?.presentationController?.delegate != nil else {
        return told("nothing hears \(from) swiped away")
      }
      switch top {
      case let photos as PHPickerViewController:
        guard let listens = photos.delegate else { return told("nothing listens to the photos") }
        listens.picker(photos, didFinishPicking: [])
      case let files as UIDocumentPickerViewController:
        guard let listens = files.delegate else { return told("nothing listens to the files") }
        listens.documentPickerWasCancelled?(files)
        files.dismiss(animated: true)
      default:
        return told("\(from) isn't shown, but \(String(describing: top))")
      }
      after(2) {
        guard came.count == 1, let picked = came[0], picked.files.isEmpty, picked.refused.isEmpty
        else { return told("\(from), closed, came to \(came)") }
        front { told($0 is PHPickerViewController ? "the photos stay" : nil) }
      }
    }
  }
}

private func checkViewer(
  _ folder: URL, _ front: @escaping Picker.InFront, _ told: @escaping Told
) {
  let file = folder.appendingPathComponent("show-check-words.txt")
  try? Data("words".utf8).write(to: file)
  var closed: [Bool] = []
  var viewer: Viewer?
  viewer = Viewer(file) {
    closed.append($0)
    viewer = nil
  }
  front { viewer?.begin(over: $0) }
  after(15) {
    guard closed.isEmpty else { return told("the viewer was given up on") }
    front { top in
      guard let shown = top as? QLPreviewController, let gives = shown.dataSource else {
        return told("the viewer isn't shown, or has nothing to show")
      }
      guard gives.numberOfPreviewItems(in: shown) == 1 else { return told("the viewer is empty") }
      shown.dismiss(animated: true) {
        after(1) { told(closed == [true] ? nil : "the viewer, closed, came to \(closed)") }
      }
    }
  }
}
