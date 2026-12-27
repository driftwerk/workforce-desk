import UIKit

/// How long iOS has to show something it was asked to: it never says that it
/// won't.
private let patience: TimeInterval = 10

extension UIViewController {
  /// Shows this over `over`, and tells once whether iOS did. It shows some of
  /// its own, such as the photos and files to choose from, only a while after it
  /// is asked: right then they seem refused.
  ///
  /// Once it was shown, `gone` is told when it hasn't been for `quiet` seconds,
  /// however it went: iOS doesn't promise to tell of each way.
  func show(
    over: UIViewController?, quiet: TimeInterval, gone: @escaping () -> Void,
    _ told: @escaping (Bool) -> Void
  ) {
    guard let over else { return told(false) }
    var isSettled = false
    over.present(self, animated: true) {
      // Told already that it wasn't shown: nothing listens to it any more.
      if isSettled { return self.dismiss(animated: true) }
      isSettled = true
      told(true)
      self.waitUntilGone(quiet, gone)
    }
    DispatchQueue.main.asyncAfter(deadline: .now() + patience) {
      guard !isSettled else { return }
      isSettled = true
      told(false)
      // On its way still, it would stay with nothing listening to it.
      if self.presentingViewController != nil { self.dismiss(animated: false) }
    }
  }

  private func waitUntilGone(_ quiet: TimeInterval, _ gone: @escaping () -> Void) {
    let wasGone = presentingViewController == nil
    DispatchQueue.main.asyncAfter(deadline: .now() + (wasGone ? quiet : 0.5)) {
      if wasGone, self.presentingViewController == nil { return gone() }
      self.waitUntilGone(quiet, gone)
    }
  }
}
