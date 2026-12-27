import UIKit

/// How long iOS has to show something it was asked to.
private let patience: TimeInterval = 10

extension UIViewController {
  /// Shows `given` over this, and tells once whether iOS did. It shows some of
  /// its own, such as the photos and files to choose from, only a while after it
  /// is asked: right then they seem refused.
  func show(over: UIViewController?, _ told: @escaping (Bool) -> Void) {
    guard let over else { return told(false) }
    var isSettled = false
    over.present(self, animated: true) {
      // Told already that it wasn't shown: nothing listens to it any more.
      if isSettled { return self.dismiss(animated: true) }
      isSettled = true
      told(true)
    }
    DispatchQueue.main.asyncAfter(deadline: .now() + patience) {
      guard !isSettled else { return }
      isSettled = true
      // On its way still, it would stay with nothing listening to it.
      if self.presentingViewController != nil { self.dismiss(animated: false) }
      told(false)
    }
  }
}
