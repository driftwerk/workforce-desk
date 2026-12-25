import AVFoundation
import CallKit
import Tauri
import UIKit

typealias Heard = @convention(c) (Double, Double, UnsafePointer<Float>, Int) -> Void

private enum Trouble: LocalizedError {
  case noMicrophone

  var errorDescription: String? { "the phone gives no microphone" }
}

/// The only thing in the app that touches the voice's sound: one session, and
/// one engine that goes on from `open` to `close`. The session's mode never
/// changes, and a headset's own microphone is never asked for: either could
/// put a car or a headset in phone-call mode.
final class Sound {
  static let shared = Sound()

  /// All of it happens here, and nothing here waits: iOS stops an engine just
  /// after its echo cancelling starts, and it can't go again while this is held.
  private let queue = DispatchQueue(label: "desk.sound")
  private let session = AVAudioSession.sharedInstance()
  private var engine: AVAudioEngine?
  private var player = AVAudioPlayerNode()
  private var voice = AVAudioFormat(standardFormatWithSampleRate: 24_000, channels: 1)!
  private var cancelsEcho = false
  private var heard: Heard?
  private var tell: ((JsonObject) -> Void)?
  /// Why it last couldn't start, said once however often it is tried again.
  private var failure: String?
  private var failures = 0
  private var retrying = false
  private let calls = CXCallObserver()
  /// When the microphone last gave a piece, by the phone's uptime.
  private var heardAt = -TimeInterval.infinity

  private init() {
    on(AVAudioSession.interruptionNotification, interrupted)
    on(AVAudioSession.routeChangeNotification, rerouted)
    on(AVAudioSession.mediaServicesWereResetNotification) { _ in
      self.startAfresh("after iOS reset its sound")
    }
    on(.AVAudioEngineConfigurationChange) { change in
      guard let engine = self.engine, change.object as? AVAudioEngine === engine else { return }
      self.goOn("after iOS changed the sound")
    }
    on(UIApplication.didBecomeActiveNotification) { _ in
      self.tell?(["kind": "phone", "now": "has Desk in front"])
      self.goOn("with Desk in front")
    }
    on(UIApplication.didEnterBackgroundNotification) { _ in
      self.tell?(["kind": "phone", "now": "has Desk behind"])
    }
    on(UIApplication.protectedDataWillBecomeUnavailableNotification) { _ in
      self.tell?(["kind": "phone", "now": "is locked"])
    }
    on(UIApplication.protectedDataDidBecomeAvailableNotification) { _ in
      self.tell?(["kind": "phone", "now": "is unlocked"])
    }
    on(ProcessInfo.thermalStateDidChangeNotification) { _ in
      self.tell?(["kind": "heat", "now": heat()])
    }
  }

  private func on(_ name: Notification.Name, _ act: @escaping (Notification) -> Void) {
    NotificationCenter.default.addObserver(forName: name, object: nil, queue: nil) { said in
      self.queue.async { act(said) }
    }
  }

  func hears(_ heard: @escaping Heard) {
    queue.async { self.heard = heard }
  }

  func open(telling tell: @escaping (JsonObject) -> Void, then: @escaping (Error?) -> Void) {
    queue.async {
      self.tell = tell
      do {
        try self.build()
        self.started("at first")
        then(nil)
      } catch {
        self.end()
        then(error)
      }
    }
  }

  func close(then: @escaping () -> Void) {
    queue.async {
      self.end()
      then()
    }
  }

  /// Plays to the end, or says at once that the sound isn't going.
  func play(
    _ samples: UnsafePointer<Float>, _ count: Int, at rate: Double,
    then: @escaping (_ begun: Bool) -> Void
  ) {
    guard count > 0, let format = AVAudioFormat(standardFormatWithSampleRate: rate, channels: 1),
      let speech = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(count))
    else { return then(false) }
    speech.floatChannelData![0].update(from: samples, count: count)
    speech.frameLength = AVAudioFrameCount(count)
    queue.async {
      guard let engine = self.engine, engine.isRunning else { return then(false) }
      if format != self.voice {
        self.player.stop()
        engine.connect(self.player, to: engine.mainMixerNode, format: format)
        self.voice = format
      }
      self.player.scheduleBuffer(speech, completionCallbackType: .dataPlayedBack) { _ in then(true) }
      self.player.play()
    }
  }

  /// The kinds of what sound comes in and goes out by, never their names,
  /// which people give after themselves.
  private var route: String {
    let kinds = { (ports: [AVAudioSessionPortDescription]) in
      ports.isEmpty ? "nothing" : ports.map(\.portType.rawValue).joined(separator: " and ")
    }
    return "in \(kinds(session.currentRoute.inputs)), out \(kinds(session.currentRoute.outputs))"
  }

  /// Only the phone's own speaker is near enough its microphone to be heard.
  private var speaksAloud: Bool {
    session.currentRoute.outputs.contains {
      $0.portType == .builtInSpeaker || $0.portType == .builtInReceiver
    }
  }

  private func build() throws {
    try session.setCategory(
      .playAndRecord, mode: .default,
      options: [.defaultToSpeaker, .allowBluetoothA2DP, .mixWithOthers])
    try session.setPreferredIOBufferDuration(0.02)
    try session.setActive(true)
    letGo()
    let engine = AVAudioEngine()
    player = AVAudioPlayerNode()
    cancelsEcho = speaksAloud
    try engine.inputNode.setVoiceProcessingEnabled(cancelsEcho)
    // Echo cancelling lowers other apps' music unless it is told how little.
    if #available(iOS 17, *), cancelsEcho {
      engine.inputNode.voiceProcessingOtherAudioDuckingConfiguration =
        AVAudioVoiceProcessingOtherAudioDuckingConfiguration(
          enableAdvancedDucking: false, duckingLevel: .min)
    }
    engine.attach(player)
    engine.connect(player, to: engine.mainMixerNode, format: voice)
    self.engine = engine
    try listen(engine)
  }

  private func listen(_ engine: AVAudioEngine) throws {
    heardAt = -.infinity
    let input = engine.inputNode
    input.removeTap(onBus: 0)
    guard input.inputFormat(forBus: 0).sampleRate > 0, input.outputFormat(forBus: 0).channelCount > 0
    else { throw Trouble.noMicrophone }
    let pieces = AVAudioFrameCount(session.sampleRate / 50)
    // Without a format of ours: one a change of route has made wrong ends the app.
    input.installTap(onBus: 0, bufferSize: pieces, format: nil) { [heard] sound, when in
      guard let heard, let samples = sound.floatChannelData?[0] else { return }
      let rate = sound.format.sampleRate
      let ago =
        when.isHostTimeValid
        ? AVAudioTime.seconds(forHostTime: mach_absolute_time())
          - AVAudioTime.seconds(forHostTime: when.hostTime)
        : Double(sound.frameLength) / rate
      heard(Date().timeIntervalSince1970 - ago, rate, samples, Int(sound.frameLength))
      self.queue.async { self.heardAt = ProcessInfo.processInfo.systemUptime }
    }
    engine.prepare()
    try engine.start()
  }

  private func letGo() {
    guard let engine else { return }
    player.stop()
    engine.inputNode.removeTap(onBus: 0)
    engine.stop()
    self.engine = nil
  }

  private func end() {
    letGo()
    tell = nil
    failure = nil
    failures = 0
    try? session.setActive(false, options: .notifyOthersOnDeactivation)
  }

  private var onACall: Bool { calls.calls.contains { !$0.hasEnded } }

  /// Starts the engine again if it has stopped, or another if the last couldn't
  /// be made, won't start, or runs and gives nothing.
  private func goOn(_ why: String) {
    let running = engine?.isRunning == true
    if running, hearing {
      failures = 0
      return
    }
    if onACall || (running && failures < 3) { return tryAgain() }
    guard let engine, failures < 3 else { return startAfresh(why) }
    attempt(why) {
      try session.setActive(true)
      try listen(engine)
    }
  }

  private func startAfresh(_ why: String) {
    guard tell != nil else { return }
    guard !onACall else {
      letGo()
      return tryAgain()
    }
    attempt(why, build)
  }

  private func attempt(_ why: String, _ start: () throws -> Void) {
    do {
      try start()
      failure = nil
      failures = 0
      started(why)
      tryAgain()
    } catch {
      failures += 1
      let reason = said(error)
      if failure != reason {
        failure = reason
        tell?(["kind": "failed", "what": "to start \(why)", "why": reason])
      }
      tryAgain()
    }
  }

  private var hearing: Bool { ProcessInfo.processInfo.systemUptime - heardAt < 2 }

  /// iOS says nothing more once a start has failed, and doesn't always say that
  /// an interruption is over, so it is looked at again until the microphone
  /// gives sound or is closed. A call is left alone until it has ended.
  private func tryAgain() {
    guard !retrying, tell != nil else { return }
    retrying = true
    queue.asyncAfter(deadline: .now() + 5) {
      self.retrying = false
      if self.engine?.isRunning == true, !self.hearing, !self.onACall { self.failures += 1 }
      self.goOn("on trying again")
    }
  }

  private func started(_ why: String) {
    tell?(["kind": "started", "why": why, "route": route, "cancelsEcho": cancelsEcho])
  }

  private func interrupted(_ said: Notification) {
    let info = said.userInfo
    let type = (info?[AVAudioSessionInterruptionTypeKey] as? UInt)
      .flatMap(AVAudioSession.InterruptionType.init)
    guard type == .ended else {
      tell?(["kind": "interrupted"])
      return tryAgain()
    }
    let options = AVAudioSession.InterruptionOptions(
      rawValue: info?[AVAudioSessionInterruptionOptionKey] as? UInt ?? 0)
    tell?(["kind": "interruptionOver", "mayResume": options.contains(.shouldResume)])
    goOn("after the interruption")
  }

  private func rerouted(_ said: Notification) {
    guard tell != nil else { return }
    let reason = (said.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt)
      .flatMap(AVAudioSession.RouteChangeReason.init)
    tell?(["kind": "route", "why": words(reason), "route": route])
    if speaksAloud == cancelsEcho {
      goOn("on the new route")
    } else {
      startAfresh("to change echo cancelling")
    }
  }

  private func words(_ reason: AVAudioSession.RouteChangeReason?) -> String {
    switch reason {
    case .newDeviceAvailable: return "something was connected"
    case .oldDeviceUnavailable: return "something went away"
    case .categoryChange: return "an app changed what it asks for"
    case .override: return "another way out was chosen"
    case .wakeFromSleep: return "the phone woke"
    case .noSuitableRouteForCategory: return "nothing suits"
    case .routeConfigurationChange: return "what is connected changed"
    default: return "iOS doesn't say why"
    }
  }
}

func said(_ error: Error) -> String {
  "\(error.localizedDescription) (\((error as NSError).code))"
}

func heat() -> String {
  switch ProcessInfo.processInfo.thermalState {
  case .nominal: return "nominal"
  case .fair: return "fair"
  case .serious: return "serious"
  default: return "critical"
  }
}
