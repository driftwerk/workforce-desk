import QuickLook

/// Shows the person a file in the iPhone's own viewer, until they close it. On
/// the main thread only.
final class Viewer: NSObject, QLPreviewControllerDataSource, QLPreviewControllerDelegate {
  private let file: URL
  /// Told whether it was shown at all.
  private let closed: (Bool) -> Void

  init(_ file: URL, closed: @escaping (Bool) -> Void) {
    self.file = file
    self.closed = closed
  }

  func begin(over screen: UIViewController?) {
    let viewer = QLPreviewController()
    viewer.dataSource = self
    viewer.delegate = self
    screen?.present(viewer, animated: true)
    if viewer.presentingViewController == nil { closed(false) }
  }

  func numberOfPreviewItems(in _: QLPreviewController) -> Int { 1 }

  func previewController(_: QLPreviewController, previewItemAt _: Int) -> QLPreviewItem {
    file as NSURL
  }

  func previewControllerDidDismiss(_: QLPreviewController) { closed(true) }
}
