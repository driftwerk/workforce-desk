import AVFoundation
import Network
import Tauri
import UIKit
import WebKit

private struct Follow: Decodable { let events: Channel }
private struct Awake: Decodable { let on: Bool }
private struct Style: Decodable { let style: String }
private struct Path: Decodable { let path: String }
private struct Address: Decodable { let url: String }
private struct Room: Encodable { let bytes: Int64? }

class DevicePlugin: Plugin {
  private weak var webview: WKWebView?
  private weak var lastWindow: UIWindow?
  /// The page's window. The page itself is out of it while the viewer, or
  /// another that fills the screen, is over it.
  private var window: UIWindow? {
    lastWindow = webview?.window ?? lastWindow
    return lastWindow
  }
  private let cover = UIView()
  private let network = NWPathMonitor()
  private var active: Channel?
  private var front: Channel?
  private var heat: Channel?
  private var asked: Invoke?
  private var scanner: Scanner?
  private var picker: Picker?
  private var viewer: Viewer?

  override func load(webview: WKWebView) {
    self.webview = webview
    // The page keeps clear of the notch and the home bar itself. iOS doing it
    // too would end the page short of the bottom.
    webview.scrollView.contentInsetAdjustmentBehavior = .never
    cover.backgroundColor = .systemBackground
    cover.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    let center = NotificationCenter.default
    center.addObserver(
      self, selector: #selector(hide), name: UIApplication.didEnterBackgroundNotification,
      object: nil)
    center.addObserver(
      self, selector: #selector(unhide), name: UIApplication.willEnterForegroundNotification,
      object: nil)
    center.addObserver(
      self, selector: #selector(activated), name: UIApplication.didBecomeActiveNotification,
      object: nil)
    center.addObserver(
      self, selector: #selector(heated), name: ProcessInfo.thermalStateDidChangeNotification,
      object: nil)
    DispatchQueue.global().async(execute: checkPicturesIfAsked)
    checkShownIfAsked(isCovered: { self.window?.subviews.last === self.cover }) {
      self.inFront($0)
    }
  }

  /// iOS keeps a picture of the app as it leaves, for the app switcher.
  @objc private func hide() {
    tellFront(false)
    guard let window else { return }
    cover.frame = window.bounds
    window.addSubview(cover)
  }

  @objc private func unhide() {
    cover.removeFromSuperview()
    tellFront(true)
  }

  private func tellFront(_ isInFront: Bool) {
    let now: JsonObject = ["front": isInFront]
    front?.send(now)
  }

  @objc func followFront(_ invoke: Invoke) throws {
    let events = try invoke.parseArgs(Follow.self).events
    DispatchQueue.main.async {
      self.front = events
      self.tellFront(UIApplication.shared.applicationState != .background)
    }
    invoke.resolve()
  }

  @objc private func activated() {
    let nothing: JsonObject = [:]
    active?.send(nothing)
  }

  @objc func followActive(_ invoke: Invoke) throws {
    let events = try invoke.parseArgs(Follow.self).events
    DispatchQueue.main.async { self.active = events }
    invoke.resolve()
  }

  /// iOS tells of it on a thread of its own.
  @objc private func heated() { DispatchQueue.main.async { self.tellHeat() } }

  private func tellHeat() {
    let states: [ProcessInfo.ThermalState: String] = [.serious: "serious", .critical: "critical"]
    let now: JsonObject = ["heat": states[ProcessInfo.processInfo.thermalState] ?? "fine"]
    heat?.send(now)
  }

  @objc func followHeat(_ invoke: Invoke) throws {
    let events = try invoke.parseArgs(Follow.self).events
    DispatchQueue.main.async {
      self.heat = events
      self.tellHeat()
    }
    invoke.resolve()
  }

  @objc func scan(_ invoke: Invoke) {
    DispatchQueue.main.async {
      self.end(["type": "cancelled"])
      self.asked = invoke
      AVCaptureDevice.requestAccess(for: .video) { allowed in
        DispatchQueue.main.async { self.look(for: invoke, allowed: allowed) }
      }
    }
  }

  private func look(for invoke: Invoke, allowed: Bool) {
    guard asked === invoke else { return }
    if allowed, let webview {
      scanner = Scanner(behind: webview) { [weak self] text in
        self?.end(["type": "seen", "text": text])
      }
    }
    if scanner == nil { end(["type": "noCamera"]) }
  }

  @objc func stopScan(_ invoke: Invoke) {
    DispatchQueue.main.async { self.end(["type": "cancelled"]) }
    invoke.resolve()
  }

  private func end(_ outcome: JsonObject) {
    scanner?.stop()
    scanner = nil
    asked?.resolve(outcome)
    asked = nil
  }

  /// Gives what is in front, for something of iOS's to go over, once nothing
  /// comes or goes there: iOS refuses that until then. None after a while.
  private func inFront(tries: Int = 60, _ give: @escaping (UIViewController?) -> Void) {
    var top = window?.rootViewController
    while let over = top?.presentedViewController { top = over }
    if let top, !top.isBeingDismissed, !top.isBeingPresented { return give(top) }
    guard tries > 0 else { return give(nil) }
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.05) {
      self.inFront(tries: tries - 1, give)
    }
  }

  @objc func pick(_ invoke: Invoke) throws {
    let pick = try invoke.parseArgs(Pick.self)
    DispatchQueue.main.async {
      guard self.picker == nil else { return invoke.reject("Something else is being chosen.") }
      let picker = Picker(pick) { picked in
        self.picker = nil
        guard let picked else { return invoke.reject("The iPhone couldn't show that.") }
        invoke.resolve(picked)
      }
      self.picker = picker
      picker.begin { self.inFront($0) }
    }
  }

  @objc func canPaste(_ invoke: Invoke) {
    DispatchQueue.main.async { invoke.resolve(["is": Picker.canPaste]) }
  }

  @objc func show(_ invoke: Invoke) throws {
    let file = URL(fileURLWithPath: try invoke.parseArgs(Path.self).path)
    DispatchQueue.main.async {
      guard self.viewer == nil else { return invoke.reject("Something else is being shown.") }
      let viewer = Viewer(file) { shown in
        self.viewer = nil
        shown ? invoke.resolve() : invoke.reject("The iPhone couldn't show that.")
      }
      self.viewer = viewer
      self.inFront { viewer.begin(over: $0) }
    }
  }

  @objc func followNetwork(_ invoke: Invoke) throws {
    let events = try invoke.parseArgs(Follow.self).events
    let kinds: [(NWInterface.InterfaceType, String)] = [
      (.wifi, "wifi"), (.cellular, "cellular"), (.wiredEthernet, "wired"),
    ]
    network.pathUpdateHandler = { path in
      let over = kinds.first { path.usesInterfaceType($0.0) }?.1 ?? "other"
      let costly = path.isExpensive || path.isConstrained
      let now: JsonObject = path.status == .satisfied ? ["over": over, "costly": costly] : [:]
      events.send(now)
    }
    network.start(queue: DispatchQueue(label: "desk.network"))
    invoke.resolve()
  }

  @objc func keepAwake(_ invoke: Invoke) throws {
    let on = try invoke.parseArgs(Awake.self).on
    DispatchQueue.main.async { UIApplication.shared.isIdleTimerDisabled = on }
    invoke.resolve()
  }

  /// The status bar, the keyboard and the page's own idea of light and dark.
  @objc func setStyle(_ invoke: Invoke) throws {
    let styles: [String: UIUserInterfaceStyle] = ["light": .light, "dark": .dark]
    let style = styles[try invoke.parseArgs(Style.self).style] ?? .unspecified
    DispatchQueue.main.async {
      self.window?.overrideUserInterfaceStyle = style
      invoke.resolve()
    }
  }

  @objc func open(_ invoke: Invoke) throws {
    guard let url = URL(string: try invoke.parseArgs(Address.self).url) else {
      return invoke.reject("That isn't an address.")
    }
    go(to: url, invoke)
  }

  @objc func openSettings(_ invoke: Invoke) {
    guard let url = URL(string: UIApplication.openSettingsURLString) else {
      return invoke.reject("The iPhone's Settings have no address.")
    }
    go(to: url, invoke)
  }

  private func go(to url: URL, _ invoke: Invoke) {
    DispatchQueue.main.async {
      UIApplication.shared.open(url) { opened in
        opened ? invoke.resolve() : invoke.reject("The iPhone couldn't open that.")
      }
    }
  }

  @objc func keepOutOfBackups(_ invoke: Invoke) throws {
    var folder = URL(fileURLWithPath: try invoke.parseArgs(Path.self).path, isDirectory: true)
    var values = URLResourceValues()
    values.isExcludedFromBackup = true
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    try folder.setResourceValues(values)
    invoke.resolve()
  }

  /// The free space where a folder is, with what iOS would clear for something
  /// the person asked for.
  @objc func room(_ invoke: Invoke) throws {
    let folder = URL(fileURLWithPath: try invoke.parseArgs(Path.self).path, isDirectory: true)
    let values = try folder.resourceValues(forKeys: [
      .volumeAvailableCapacityForImportantUsageKey, .volumeAvailableCapacityKey,
    ])
    let known = [
      values.volumeAvailableCapacityForImportantUsage, values.volumeAvailableCapacity.map(Int64.init),
    ]
    invoke.resolve(Room(bytes: known.compactMap { $0 }.max()))
  }

  @objc func model(_ invoke: Invoke) {
    var system = utsname()
    uname(&system)
    let machine = withUnsafeBytes(of: &system.machine) {
      String(decoding: $0.prefix { $0 != 0 }, as: UTF8.self)
    }
    let simulated = ProcessInfo.processInfo.environment["SIMULATOR_MODEL_IDENTIFIER"]
    invoke.resolve(["model": simulated ?? machine])
  }
}

@_cdecl("init_plugin_desk_device")
func initPlugin() -> Plugin { DevicePlugin() }
