import AVFoundation
import UIKit
import WebKit

private final class Viewfinder: UIView {
  override class var layerClass: AnyClass { AVCaptureVideoPreviewLayer.self }

  func show(_ session: AVCaptureSession) {
    guard let preview = layer as? AVCaptureVideoPreviewLayer else { return }
    preview.videoGravity = .resizeAspectFill
    preview.session = session
  }
}

/// Shows the camera behind the page, which is see-through meanwhile, until a
/// QR code is seen. On the main thread only.
final class Scanner: NSObject, AVCaptureMetadataOutputObjectsDelegate {
  private let session: AVCaptureSession
  private let camera = DispatchQueue(label: "desk.camera")
  private let view = Viewfinder()
  private let webview: WKWebView
  private let background: UIColor?
  private let seen: (String) -> Void

  /// None without a camera that can be used.
  init?(behind webview: WKWebView, seen: @escaping (String) -> Void) {
    let session = AVCaptureSession()
    let codes = AVCaptureMetadataOutput()
    guard let page = webview.superview,
      let back = AVCaptureDevice.default(for: .video),
      let input = try? AVCaptureDeviceInput(device: back),
      session.canAddInput(input), session.canAddOutput(codes)
    else { return nil }
    self.session = session
    self.webview = webview
    self.background = webview.backgroundColor
    self.seen = seen
    super.init()
    session.addInput(input)
    session.addOutput(codes)
    codes.setMetadataObjectsDelegate(self, queue: .main)
    codes.metadataObjectTypes = [.qr]
    view.show(session)
    view.frame = webview.frame
    view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    page.insertSubview(view, belowSubview: webview)
    see(through: true)
    camera.async { session.startRunning() }
  }

  func stop() {
    camera.async { [session] in session.stopRunning() }
    view.removeFromSuperview()
    see(through: false)
  }

  private func see(through: Bool) {
    webview.isOpaque = !through
    webview.backgroundColor = through ? .clear : background
    webview.scrollView.backgroundColor = through ? .clear : background
  }

  func metadataOutput(
    _ output: AVCaptureMetadataOutput, didOutput found: [AVMetadataObject],
    from connection: AVCaptureConnection
  ) {
    let codes = found.lazy.compactMap { ($0 as? AVMetadataMachineReadableCodeObject)?.stringValue }
    if let text = codes.first { seen(text) }
  }
}
