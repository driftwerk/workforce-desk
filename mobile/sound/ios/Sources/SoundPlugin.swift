import AVFoundation
import Network
import Tauri
import UIKit
import WebKit

private struct Open: Decodable { let events: Channel }

class SoundPlugin: Plugin {
  private let network = NWPathMonitor()

  override func load(webview: WKWebView) {
    UIDevice.current.isBatteryMonitoringEnabled = true
    network.start(queue: DispatchQueue(label: "desk.sound.network"))
  }

  @objc func open(_ invoke: Invoke) throws {
    let events = try invoke.parseArgs(Open.self).events
    let answered: (Bool) -> Void = { allowed in
      guard allowed else {
        return invoke.reject(
          "Desk isn't allowed to use the microphone. Allow it in the iPhone's Settings, under Desk.")
      }
      Sound.shared.open(telling: { events.send($0) }) { error in
        if let error { invoke.reject(said(error)) } else { invoke.resolve() }
      }
    }
    if #available(iOS 17, *) {
      AVAudioApplication.requestRecordPermission(completionHandler: answered)
    } else {
      AVAudioSession.sharedInstance().requestRecordPermission(answered)
    }
  }

  @objc func close(_ invoke: Invoke) {
    Sound.shared.close { invoke.resolve() }
  }

  @objc func about(_ invoke: Invoke) {
    let info = Bundle.main.infoDictionary
    let version = info?["CFBundleShortVersionString"] as? String ?? "?"
    let build = info?["CFBundleVersion"] as? String ?? "?"
    let now = DateFormatter.localizedString(from: Date(), dateStyle: .medium, timeStyle: .short)
    DispatchQueue.main.async {
      let system = UIDevice.current.systemVersion
      invoke.resolve(["about": "iOS \(system), Desk \(version) (\(build)), \(now)"])
    }
  }

  @objc func condition(_ invoke: Invoke) {
    let memory = memory()
    DispatchQueue.main.async {
      let app = UIApplication.shared
      let device = UIDevice.current
      var now: JsonObject = [
        "memory": memory.now,
        "mostMemory": memory.most,
        "cpuMillis": worked(),
        "heat": heat(),
        "lowPower": ProcessInfo.processInfo.isLowPowerModeEnabled,
        "otherSound": AVAudioSession.sharedInstance().isOtherAudioPlaying,
        "locked": !app.isProtectedDataAvailable,
        "inFront": app.applicationState != .background,
        "charging": device.batteryState == .charging || device.batteryState == .full,
        "mobileData": self.network.currentPath.isExpensive,
      ]
      if device.batteryLevel >= 0 {
        now["battery"] = Int((device.batteryLevel * 100).rounded())
      }
      invoke.resolve(now)
    }
  }

  /// What iOS holds against the app's limit.
  private func memory() -> (now: UInt64, most: UInt64) {
    var info = task_vm_info_data_t()
    let words = MemoryLayout<task_vm_info_data_t>.size / MemoryLayout<integer_t>.size
    var count = mach_msg_type_number_t(words)
    let read = withUnsafeMutablePointer(to: &info) {
      $0.withMemoryRebound(to: integer_t.self, capacity: words) {
        task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), $0, &count)
      }
    }
    guard read == KERN_SUCCESS else { return (0, 0) }
    return (info.phys_footprint, UInt64(max(0, info.ledger_phys_footprint_peak)))
  }
}

/// How long the app's threads have worked in all, in milliseconds.
private func worked() -> Int {
  var used = rusage()
  guard getrusage(RUSAGE_SELF, &used) == 0 else { return 0 }
  return [used.ru_utime, used.ru_stime].reduce(0) { $0 + $1.tv_sec * 1000 + Int($1.tv_usec) / 1000 }
}

@_cdecl("init_plugin_desk_sound")
func initPlugin() -> Plugin { SoundPlugin() }

@_cdecl("desk_sound_hears")
func soundHears(_ heard: @escaping @convention(c) (Double, Double, UnsafePointer<Float>, Int) -> Void) {
  Sound.shared.hears(heard)
}

@_cdecl("desk_sound_play")
func soundPlay(
  _ rate: Double, _ samples: UnsafePointer<Float>, _ count: Int, _ id: UInt64,
  _ played: @escaping @convention(c) (UInt64, Bool) -> Void
) {
  Sound.shared.play(samples, count, at: rate) { played(id, $0) }
}
