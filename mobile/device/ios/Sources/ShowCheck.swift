import PhotosUI
import QuickLook
import UIKit

/// Opens what the person chooses from, and the viewer, on a simulator that is
/// asked to (mobile-ios.yml), and closes each as they would. What came of it
/// goes to the app's own folder for passing files. `isCovered` tells whether
/// what is shown is hidden from the app switcher.
func checkShownIfAsked(
  isCovered: @escaping () -> Bool, over front: @escaping Picker.InFront
) {
  guard ProcessInfo.processInfo.environment["DESK_SHOW_CHECK"] != nil else { return }
  after(5) {
    ShowCheck(isCovered: isCovered, front: front).run()
  }
}

private func after(_ seconds: TimeInterval, _ does: @escaping () -> Void) {
  DispatchQueue.main.asyncAfter(deadline: .now() + seconds, execute: does)
}

/// How a picker goes away.
private enum Close: CaseIterable {
  /// iOS tells of it.
  case cancelled
  /// iOS tells no one, as it may when it is swiped away.
  case untold
}

private struct ShowCheck {
  typealias Told = (String?) -> Void

  let isCovered: () -> Bool
  let front: Picker.InFront
  let folder = FileManager.default.temporaryDirectory

  func run() {
    let pickers = [Source.photos, .files].flatMap { from in
      Close.allCases.map { how in twice("\(from)-\(how)") { self.pick(from, how, $0) } }
    }
    each(pickers + [twice("viewer", view)]) { wrong in
      let said = wrong.isEmpty ? "passed" : "FAILED: \(wrong.joined(separator: "; "))"
      self.write(said, to: "show-check.txt")
    }
  }

  private func write(_ words: String, to name: String) {
    let file = folder.appendingPathComponent(name)
    try? words.write(to: file, atomically: true, encoding: .utf8)
  }

  private func each(
    _ checks: [(@escaping Told) -> Void], _ wrong: [String] = [],
    _ told: @escaping ([String]) -> Void
  ) {
    guard let first = checks.first else { return told(wrong) }
    first { each(Array(checks.dropFirst()), wrong + [$0].compactMap { $0 }, told) }
  }

  /// The first time on a new simulator can take longer than the person is made
  /// to wait, so what goes wrong once is tried again, and told of.
  private func twice(
    _ name: String, _ check: @escaping (@escaping Told) -> Void
  ) -> (@escaping Told) -> Void {
    { told in
      check { wrong in
        guard let wrong else { return told(nil) }
        self.write("tried again: \(wrong)", to: "show-check-again-\(name).txt")
        check(told)
      }
    }
  }

  private func pick(_ from: Source, _ how: Close, _ told: @escaping Told) {
    var came: [Picked?] = []
    var picker: Picker?
    picker = Picker(Pick(from: from, most: 2, bytes: 1000, folder: folder.path)) {
      came.append($0)
      picker = nil
    }
    picker?.begin(over: front)
    // The first time, longer than it is given to come up.
    after(how == .cancelled ? 12 : 8) {
      guard came.isEmpty else { return told("\(from) wasn't up in time, or was given up on") }
      front { top in
        switch top {
        case let photos as PHPickerViewController:
          guard let listens = photos.delegate else { return told("nothing listens to the photos") }
          if how == .cancelled { listens.picker(photos, didFinishPicking: []) }
        case let files as UIDocumentPickerViewController:
          guard let listens = files.delegate else { return told("nothing listens to the files") }
          if how == .cancelled { listens.documentPickerWasCancelled?(files) }
        default:
          return told("\(from) isn't shown, but \(String(describing: top))")
        }
        if how == .untold || from == .files { top?.dismiss(animated: true) }
        after(how == .untold ? from.answersWithin + 3 : 3) {
          guard came.count == 1, let picked = came[0], picked.files.isEmpty, picked.refused.isEmpty
          else { return told("\(from), \(how), came to \(came)") }
          front { left in
            let stays = left is PHPickerViewController || left is UIDocumentPickerViewController
            told(stays ? "\(from), \(how), stays" : nil)
          }
        }
      }
    }
  }

  /// Whether mobile-ios.yml says that it saw the picture, waited for a while
  /// longer: a busy Mac can take many seconds over each look at the screen.
  private func seen(tries: Int = 30, _ told: @escaping (Bool) -> Void) {
    let said = folder.appendingPathComponent("show-check-seen.txt")
    if FileManager.default.fileExists(atPath: said.path) { return told(true) }
    guard tries > 0 else { return told(false) }
    after(1) { seen(tries: tries - 1, told) }
  }

  /// Shows a red picture, which mobile-ios.yml looks for on the screen.
  private func view(_ told: @escaping Told) {
    let size = CGSize(width: 600, height: 600)
    let red = UIGraphicsImageRenderer(size: size).jpegData(withCompressionQuality: 1) {
      UIColor.red.setFill()
      $0.fill(CGRect(origin: .zero, size: size))
    }
    let file = folder.appendingPathComponent("show-check.jpeg")
    try? red.write(to: file)
    var closed: [Bool] = []
    var viewer: Viewer?
    viewer = Viewer(file) {
      closed.append($0)
      viewer = nil
    }
    write("now", to: "show-check-viewing.txt")
    front { viewer?.begin(over: $0) }
    after(12) {
      guard closed.isEmpty else { return told("the viewer was given up on") }
      seen { wasSeen in
        guard wasSeen else {
          front { $0?.dismiss(animated: true) }
          return after(3) { told("the picture wasn't seen on the screen") }
        }
        let center = NotificationCenter.default
        center.post(name: UIApplication.didEnterBackgroundNotification, object: nil)
        let wasCovered = isCovered()
        center.post(name: UIApplication.willEnterForegroundNotification, object: nil)
        guard wasCovered, !isCovered() else {
          return told("what is viewed isn't covered in the app switcher, or stays so")
        }
        front { top in
          guard let shown = top as? QLPreviewController
          else { return told("the viewer isn't shown") }
          // Nor is it told of closing: Desk is to see that for itself.
          shown.delegate = nil
          shown.dismiss(animated: true)
          after(3) { told(closed == [true] ? nil : "the viewer, closed, came to \(closed)") }
        }
      }
    }
  }
}
