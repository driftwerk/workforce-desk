import UIKit

/// How long iOS has to show something it was asked to: it never says that it
/// won't.
private let patience: TimeInterval = 10

extension UIViewController {
  /// Shows this over `over`, and tells once whether iOS did. It shows some of
  /// its own, such as the photos and files to choose from, only a while after it
  /// is asked: right then they seem refused.
  ///
  /// Once it was shown, `gone` is told when it isn't any more, however it went:
  /// iOS doesn't promise to tell of each way.
  func show(
    over: UIViewController?, gone: @escaping () -> Void, _ told: @escaping (Bool) -> Void
  ) {
    guard let over else { return told(false) }
    var isSettled = false
    over.present(self, animated: true) {
      // Told already that it wasn't shown: nothing listens to it any more.
      if isSettled { return self.dismiss(animated: true) }
      isSettled = true
      told(true)
      self.waitUntilGone(gone)
    }
    DispatchQueue.main.asyncAfter(deadline: .now() + patience) {
      guard !isSettled else { return }
      isSettled = true
      told(false)
      // On its way still, it would stay with nothing listening to it.
      if self.presentingViewController != nil { self.dismiss(animated: false) }
    }
  }

  private func waitUntilGone(_ gone: @escaping () -> Void) {
    if presentingViewController == nil { return gone() }
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { self.waitUntilGone(gone) }
  }
}
