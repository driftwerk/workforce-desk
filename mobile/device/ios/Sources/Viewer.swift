import QuickLook

/// Shows the person a file in the iPhone's own viewer, until they close it. On
/// the main thread only.
final class Viewer: NSObject, QLPreviewControllerDataSource, QLPreviewControllerDelegate {
  private let file: URL
  /// Told once, whether it was shown at all.
  private var closed: ((Bool) -> Void)?

  init(_ file: URL, closed: @escaping (Bool) -> Void) {
    self.file = file
    self.closed = closed
  }

  func begin(over screen: UIViewController?) {
    let viewer = QLPreviewController()
    viewer.dataSource = self
    viewer.delegate = self
    viewer.show(over: screen, quiet: 0.5, gone: { self.end(true) }) { isShown in
      if !isShown { self.end(false) }
    }
  }

  func numberOfPreviewItems(in _: QLPreviewController) -> Int { 1 }

  func previewController(_: QLPreviewController, previewItemAt _: Int) -> QLPreviewItem {
    file as NSURL
  }

  func previewControllerDidDismiss(_: QLPreviewController) { end(true) }

  private func end(_ wasShown: Bool) {
    closed?(wasShown)
    closed = nil
  }
}
