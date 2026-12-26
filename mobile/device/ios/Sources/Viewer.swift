import QuickLook

/// Shows the person a file in the iPhone's own viewer, until they close it. On
/// the main thread only.
final class Viewer: NSObject, QLPreviewControllerDataSource, QLPreviewControllerDelegate {
  private let file: URL
  private let closed: () -> Void

  init(_ file: URL, over screen: UIViewController, closed: @escaping () -> Void) {
    self.file = file
    self.closed = closed
    super.init()
    let viewer = QLPreviewController()
    viewer.dataSource = self
    viewer.delegate = self
    screen.present(viewer, animated: true)
  }

  func numberOfPreviewItems(in _: QLPreviewController) -> Int { 1 }

  func previewController(_: QLPreviewController, previewItemAt _: Int) -> QLPreviewItem {
    file as NSURL
  }

  func previewControllerDidDismiss(_: QLPreviewController) { closed() }
}
