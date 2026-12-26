import AVFoundation
import CallKit
import UIKit
import os

/// What is said to Rust, which reads these by their order (`Event::read`).
private enum Event: UInt32 {
  case allowed, refused, started, failed, interrupted, interruptionOver, rerouted, changed,
    servicesLost, servicesReset, cameForward, carryOn, speaks, look, close, released, notReleased
}

/// In the order of Rust's own (`Route::read`).
private enum Route: UInt32 {
  case nowhere, phone, wired, bluetooth, car, other
}

typealias Heard = @convention(c) (UInt32, UnsafePointer<Float>, Int) -> Void
typealias Said = @convention(c) (UInt32, Bool, UInt32, UInt32, Double) -> UInt32
typealias Wants = @convention(c) (UInt64) -> Bool
typealias Played = @convention(c) (UInt64) -> Void

/// Rust's side, which decides all there is to decide.
struct Rust {
  let heard: Heard
  let said: Said
  let wants: Wants
  let played: Played
}

private struct NoMicrophone: Error {}

/// The only thing in the app that touches the sound of a conversation: one
/// session, and one engine that goes on from its start to its end. A headset's
/// own microphone is never asked for, and the session's mode never changes:
/// either could put a car or a headset in phone-call mode.
final class Microphone {
  static var rust: Rust!
  static let shared = Microphone()

  /// All of it happens here, and nothing here waits for iOS's own queues: iOS
  /// stops an engine just after its echo cancelling starts, and it can't go
  /// again while this is held.
  private let queue = DispatchQueue(label: "desk.audio")
  private let log = Logger(subsystem: "xyz.driftwerk.desk.mobile", category: "audio")
  private let session = AVAudioSession.sharedInstance()
  private let calls = CXCallObserver()
  private let speech = AVAudioFormat(standardFormatWithSampleRate: 48_000, channels: 1)!
  private var engine: AVAudioEngine?
  private var player = AVAudioPlayerNode()
  private var sink: AVAudioSinkNode?
  private var looks: DispatchSourceTimer?
  private var cancelsEcho = false
  private var lowersMusic = false
  private var musicStaysLow = false
  private var behind = false

  private init() {
    on(AVAudioSession.interruptionNotification, interrupted)
    on(AVAudioSession.routeChangeNotification) { _ in self.say(.rerouted) }
    on(AVAudioSession.mediaServicesWereLostNotification) { _ in
      self.forget()
      self.say(.servicesLost)
    }
    on(AVAudioSession.mediaServicesWereResetNotification) { _ in
      self.forget()
      self.say(.servicesReset)
    }
    on(.AVAudioEngineConfigurationChange) { change in
      guard let engine = self.engine, change.object as? AVAudioEngine === engine else { return }
      self.say(.changed)
    }
    on(UIApplication.didEnterBackgroundNotification) { _ in self.behind = true }
    on(UIApplication.willEnterForegroundNotification) { _ in self.behind = false }
    on(UIApplication.didBecomeActiveNotification) { _ in self.say(.cameForward) }
  }

  private func on(_ name: Notification.Name, _ act: @escaping (Notification) -> Void) {
    NotificationCenter.default.addObserver(forName: name, object: nil, queue: nil) { said in
      self.queue.async { act(said) }
    }
  }

  func ask() {
    let answered = { (allowed: Bool) in
      self.queue.async { self.say(allowed ? .allowed : .refused) }
    }
    queue.async {
      if #available(iOS 17, *) {
        AVAudioApplication.requestRecordPermission(completionHandler: answered)
      } else {
        self.session.requestRecordPermission(answered)
      }
    }
  }

  func carryOn() { queue.async { self.say(.carryOn) } }

  func close() { queue.async { self.say(.close) } }

  func hush() { queue.async(execute: silence) }

  /// A copy of `samples`, before this returns.
  func play(_ samples: UnsafePointer<Float>, _ count: Int, _ id: UInt64) {
    let frames = AVAudioFrameCount(count)
    guard let piece = AVAudioPCMBuffer(pcmFormat: speech, frameCapacity: frames) else {
      return queue.async { Self.rust.played(id) }
    }
    piece.floatChannelData![0].update(from: samples, count: count)
    piece.frameLength = frames
    queue.async { self.play(piece, id) }
  }

  /// If the engine isn't running, Rust gives this again once it is.
  private func play(_ piece: AVAudioPCMBuffer, _ id: UInt64) {
    guard Self.rust.wants(id) else { return }
    say(.speaks)
    guard let engine, engine.isRunning, Self.rust.wants(id) else { return }
    player.scheduleBuffer(piece, completionCallbackType: .dataPlayedBack) { _ in
      self.queue.async {
        // An engine iOS has stopped says this of what it never played.
        if engine.isRunning { Self.rust.played(id) }
      }
    }
    if !player.isPlaying { player.play() }
  }

  /// Tells Rust what happened, and does what it says.
  private func say(_ event: Event, _ detail: Bool = false) {
    let facts: [(Bool, UInt32)] = [
      (engine?.isRunning == true, 1), (calls.calls.contains { !$0.hasEnded }, 2), (behind, 4),
      (musicStaysLow, 8), (cancelsEcho, 16),
    ]
    let flags = facts.reduce(0) { $1.0 ? $0 | $1.1 : $0 }
    let latency = session.inputLatency + session.ioBufferDuration
    let answer = Self.rust.said(event.rawValue, detail, flags, route.rawValue, latency)
    look(answer & 8 != 0)
    switch answer & 3 {
    case 1: attempt(build)
    case 2: attempt(startAgain)
    case 3: release()
    default: lowerMusic(answer & 4 != 0)
    }
  }

  private func attempt(_ start: () throws -> Void) {
    do {
      try start()
      log.notice(
        "started, cancelling echo: \(self.cancelsEcho), \(self.session.ioBufferDuration) s at once")
      say(.started)
    } catch {
      log.error("couldn't start: \(error as NSError, privacy: .public)")
      let forbidden: [AVAudioSession.ErrorCode] = [
        .cannotStartRecording, .cannotInterruptOthers, .insufficientPriority,
      ]
      say(.failed, forbidden.contains { $0.rawValue == (error as NSError).code })
    }
  }

  private func look(_ looking: Bool) {
    guard looking != (looks != nil) else { return }
    looks?.cancel()
    looks = nil
    guard looking else { return }
    let timer = DispatchSource.makeTimerSource(queue: queue)
    timer.schedule(deadline: .now() + 1, repeating: 1, leeway: .milliseconds(100))
    timer.setEventHandler { [weak self] in self?.say(.look) }
    timer.resume()
    looks = timer
  }

  private var route: Route {
    let out = session.currentRoute.outputs.map(\.portType)
    guard let first = out.first, !session.currentRoute.inputs.isEmpty else { return .nowhere }
    if out.contains(.builtInSpeaker) || out.contains(.builtInReceiver) { return .phone }
    switch first {
    case .headphones, .headsetMic, .usbAudio, .lineOut: return .wired
    case .bluetoothA2DP, .bluetoothLE, .bluetoothHFP: return .bluetooth
    case .carAudio: return .car
    default: return .other
    }
  }

  private func category(_ more: AVAudioSession.CategoryOptions = []) throws {
    let always: AVAudioSession.CategoryOptions = [
      .defaultToSpeaker, .allowBluetoothA2DP, .mixWithOthers,
    ]
    try session.setCategory(.playAndRecord, mode: .default, options: always.union(more))
  }

  private func build() throws {
    letGo()
    try category()
    try session.setPreferredIOBufferDuration(0.02)
    if #available(iOS 17, *) { try? session.setPrefersInterruptionOnRouteDisconnect(false) }
    try session.setActive(true)
    let engine = AVAudioEngine()
    self.engine = engine
    player = AVAudioPlayerNode()
    cancelsEcho = route == .phone
    if cancelsEcho { try engine.inputNode.setVoiceProcessingEnabled(true) }
    lowersMusic = false
    musicStaysLow = cancelsEcho
    if #available(iOS 17, *) {
      duck(.min)
      musicStaysLow = false
    }
    engine.attach(player)
    engine.connect(player, to: engine.mainMixerNode, format: speech)
    try listen(engine)
  }

  private func startAgain() throws {
    guard let engine else { throw NoMicrophone() }
    silence()
    engine.stop()
    try session.setActive(true)
    try listen(engine)
  }

  private func listen(_ engine: AVAudioEngine) throws {
    if let sink { engine.detach(sink) }
    sink = nil
    let input = engine.inputNode
    let (gives, format) = (input.inputFormat(forBus: 0), input.outputFormat(forBus: 0))
    // iOS ends the app over a rate the microphone no longer has.
    guard format.sampleRate > 0, format.channelCount > 0, gives.sampleRate > 0,
      cancelsEcho || gives.sampleRate == format.sampleRate
    else { throw NoMicrophone() }
    let (heard, rate) = (Self.rust.heard, UInt32(format.sampleRate))
    // Runs on iOS's own sound thread, where nothing may wait.
    let sink = AVAudioSinkNode { _, frames, sound in
      if let samples = sound.pointee.mBuffers.mData {
        heard(rate, samples.assumingMemoryBound(to: Float.self), Int(frames))
      }
      return noErr
    }
    engine.attach(sink)
    engine.connect(input, to: sink, format: format)
    self.sink = sink
    engine.prepare()
    try engine.start()
  }

  /// Other apps' music goes low while Desk speaks and comes back after. With
  /// echo cancelling, iOS lowers it itself, by as much as it is told to.
  private func lowerMusic(_ lower: Bool) {
    guard lower != lowersMusic else { return }
    if cancelsEcho {
      lowersMusic = lower
      if #available(iOS 17, *) { duck(lower ? .mid : .min) }
      return
    }
    do {
      try category(lower ? .duckOthers : [])
      lowersMusic = lower
      musicStaysLow = false
    } catch {
      log.error("couldn't change other apps' music: \(error as NSError, privacy: .public)")
      musicStaysLow = !lower
    }
  }

  @available(iOS 17, *)
  private func duck(_ level: AVAudioVoiceProcessingOtherAudioDuckingConfiguration.Level) {
    guard cancelsEcho, let engine else { return }
    engine.inputNode.voiceProcessingOtherAudioDuckingConfiguration =
      AVAudioVoiceProcessingOtherAudioDuckingConfiguration(
        enableAdvancedDucking: false, duckingLevel: level)
  }

  /// Stops the player, which can't be told to outside an engine.
  private func silence() {
    if player.engine != nil { player.stop() }
  }

  private func letGo() {
    guard let engine else { return }
    silence()
    engine.stop()
    if cancelsEcho { try? engine.inputNode.setVoiceProcessingEnabled(false) }
    forget()
  }

  /// What iOS's sound service took with it can't even be stopped.
  private func forget() {
    engine = nil
    sink = nil
    player = AVAudioPlayerNode()
    if cancelsEcho { lowersMusic = false }
  }

  private func release() {
    letGo()
    do {
      if lowersMusic, !cancelsEcho { try category() }
      try session.setActive(false, options: .notifyOthersOnDeactivation)
      lowersMusic = false
      say(.released)
    } catch {
      log.error("couldn't be released: \(error as NSError, privacy: .public)")
      say(.notReleased)
    }
  }

  private func interrupted(_ said: Notification) {
    let value = { (key: String) in said.userInfo?[key] as? UInt }
    let type = value(AVAudioSessionInterruptionTypeKey)
      .flatMap(AVAudioSession.InterruptionType.init)
    if type == .ended {
      let options = AVAudioSession.InterruptionOptions(
        rawValue: value(AVAudioSessionInterruptionOptionKey) ?? 0)
      return say(.interruptionOver, options.contains(.shouldResume))
    }
    var unplugged = false
    if #available(iOS 17, *) {
      let reason = value(AVAudioSessionInterruptionReasonKey)
      unplugged = reason == AVAudioSession.InterruptionReason.routeDisconnected.rawValue
    }
    say(.interrupted, unplugged)
  }
}

@_cdecl("desk_audio_begin")
func begin(
  _ heard: @escaping Heard, _ said: @escaping Said, _ wants: @escaping Wants,
  _ played: @escaping Played
) {
  Microphone.rust = Rust(heard: heard, said: said, wants: wants, played: played)
}

@_cdecl("desk_audio_ask")
func ask() { Microphone.shared.ask() }

@_cdecl("desk_audio_carry_on")
func carryOn() { Microphone.shared.carryOn() }

@_cdecl("desk_audio_close")
func close() { Microphone.shared.close() }

@_cdecl("desk_audio_play")
func play(_ id: UInt64, _ samples: UnsafePointer<Float>, _ count: Int) {
  Microphone.shared.play(samples, count, id)
}

@_cdecl("desk_audio_hush")
func hush() { Microphone.shared.hush() }

#if targetEnvironment(simulator)
  /// Says what iOS would, for the sound check: a simulator has no calls.
  @_cdecl("desk_audio_pretend")
  func pretend(_ what: UInt32) {
    let interruption = { (type: AVAudioSession.InterruptionType) -> [AnyHashable: Any] in
      [
        AVAudioSessionInterruptionTypeKey: type.rawValue,
        AVAudioSessionInterruptionOptionKey: AVAudioSession.InterruptionOptions.shouldResume
          .rawValue,
      ]
    }
    let center = NotificationCenter.default
    switch what {
    case 0:
      center.post(
        name: AVAudioSession.interruptionNotification, object: nil, userInfo: interruption(.began))
    case 1:
      center.post(
        name: AVAudioSession.interruptionNotification, object: nil, userInfo: interruption(.ended))
    default:
      center.post(name: AVAudioSession.mediaServicesWereLostNotification, object: nil)
      center.post(name: AVAudioSession.mediaServicesWereResetNotification, object: nil)
    }
  }
#endif
