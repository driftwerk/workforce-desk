import AVFoundation
import CallKit
import Catching
import UIKit
import os

/// What is said to Rust, which reads these by their order (`Event::read`).
private enum Event: UInt32 {
  case allowed, refused, started, failed, interrupted, interruptionOver, rerouted, changed,
    servicesLost, servicesReset, cameForward, carryOn, speaks, look, close, released, notReleased
}

/// In the order of Rust's own (`Route::read`).
private enum Route: UInt32 {
  case nowhere, phone, wired, bluetooth, car, other, handsFree, plugged
}

/// In the order of Rust's own (`Mode::read`).
private enum Mode: UInt32 {
  case without, standard, wideSpectrum, voiceIsolation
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

/// What AVFAudio threw.
private struct Thrown: Error {
  let what: String

  init(_ thrown: NSException) { what = "\(thrown.name.rawValue): \(thrown.reason ?? "")" }
}

/// The only thing in the app that touches the sound of a conversation: one
/// session, and one engine that goes on from its start to its end. A headset's
/// own microphone is never asked for, since that puts a car or a headset in
/// phone-call mode. Echo cancelling, though, has iOS put the session in its
/// `voiceChat` mode, which lets such a headset in unasked: one that then comes
/// is `Route.handsFree`, and all is made anew without.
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
  /// How many engines there have been: what one before says is ignored.
  private var made = 0
  private var player = AVAudioPlayerNode()
  private var sink: AVAudioSinkNode?
  private var looks: DispatchSourceTimer?
  private var cancelsEcho = false
  private var lowersMusic = false
  private var musicStaysLow = false
  private var behind = false
  private var was = Route.nowhere

  private init() {
    on(AVAudioSession.interruptionNotification, Self.interruption) { self.say($0.0, $0.1) }
    on(AVAudioSession.routeChangeNotification, Self.unplugs) { self.rerouted($0) }
    on(AVAudioSession.mediaServicesWereLostNotification) {
      self.forget()
      self.say(.servicesLost)
    }
    on(AVAudioSession.mediaServicesWereResetNotification) {
      self.forget()
      self.say(.servicesReset)
    }
    let which = { (said: Notification) in
      (said.object as? AVAudioEngine).map { ObjectIdentifier($0) }
    }
    on(.AVAudioEngineConfigurationChange, which) { changed in
      guard let engine = self.engine, changed == ObjectIdentifier(engine) else { return }
      self.say(.changed)
    }
    on(UIApplication.didEnterBackgroundNotification) { self.behind = true }
    on(UIApplication.willEnterForegroundNotification) { self.behind = false }
    on(UIApplication.didBecomeActiveNotification) { self.say(.cameForward) }
  }

  /// Has `act` done with what `read` takes from what iOS says. The rest is let
  /// go of where it was said: with an engine in it, it mustn't be the last to
  /// have it (`forget`).
  private func on<Read>(
    _ name: Notification.Name, _ read: @escaping (Notification) -> Read,
    _ act: @escaping (Read) -> Void
  ) {
    NotificationCenter.default.addObserver(forName: name, object: nil, queue: nil) { said in
      let what = read(said)
      self.queue.async { act(what) }
    }
  }

  private func on(_ name: Notification.Name, _ act: @escaping () -> Void) {
    on(name, { _ in }) { _ in act() }
  }

  private static func interruption(_ said: Notification) -> (Event, Bool) {
    let value = { (key: String) in said.userInfo?[key] as? UInt }
    let type = value(AVAudioSessionInterruptionTypeKey)
      .flatMap(AVAudioSession.InterruptionType.init)
    if type == .ended {
      let options = AVAudioSession.InterruptionOptions(
        rawValue: value(AVAudioSessionInterruptionOptionKey) ?? 0)
      return (.interruptionOver, options.contains(.shouldResume))
    }
    if #available(iOS 17, *) {
      let reason = value(AVAudioSessionInterruptionReasonKey)
      return (
        .interrupted, reason == AVAudioSession.InterruptionReason.routeDisconnected.rawValue
      )
    }
    return (.interrupted, false)
  }

  /// Whether something only the person could hear went away.
  private static func unplugs(_ said: Notification) -> Bool {
    let reason = said.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt
    let before =
      said.userInfo?[AVAudioSessionRouteChangePreviousRouteKey] as? AVAudioSessionRouteDescription
    guard reason == AVAudioSession.RouteChangeReason.oldDeviceUnavailable.rawValue, let before
    else { return false }
    return ![.nowhere, .phone, .other].contains(route(before.outputs.map(\.portType)))
  }

  private func rerouted(_ unplugged: Bool) {
    let now = route
    if now != was {
      let by = session.currentRoute.outputs.map(\.portType.rawValue).joined(separator: ", ")
      log.notice("the sound goes out by \(by, privacy: .public)")
    }
    if now == .handsFree, was != now {
      log.error("a headset or a car is in phone-call mode; mode \(self.session.mode.rawValue)")
    }
    was = now
    say(.rerouted, unplugged && now == .phone)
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

  func hush() { queue.async { self.silence() } }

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
    // It is held by the engine, and let go of on iOS's own thread: were it to
    // hold the engine, that could end there, which can stop for good.
    let by = made
    player.scheduleBuffer(piece, completionCallbackType: .dataPlayedBack) { _ in
      self.queue.async {
        // An engine iOS has stopped says this of what it never played.
        if by == self.made, self.engine?.isRunning == true { Self.rust.played(id) }
      }
    }
    if !player.isPlaying, let thrown = DeskPlay(player) {
      // iOS has just stopped the engine, and is about to say so.
      log.error("couldn't play: \(Thrown(thrown).what, privacy: .public)")
    }
  }

  /// Tells Rust what happened, and does what it says.
  private func say(_ event: Event, _ detail: Bool = false) {
    let facts: [(Bool, UInt32)] = [
      (engine?.isRunning == true, 1), (calls.calls.contains { !$0.hasEnded }, 2), (behind, 4),
      (musicStaysLow, 8), (cancelsEcho, 16),
    ]
    let flags = facts.reduce(0) { $1.0 ? $0 | $1.1 : $0 }
    let modes = mode.rawValue << 5
    let latency = session.inputLatency + session.ioBufferDuration
    let answer = Self.rust.said(event.rawValue, detail, flags | modes, route.rawValue, latency)
    look(answer & 16 != 0)
    switch answer & 7 {
    case 1: attempt(build)
    case 2: attempt(startAgain)
    case 3: halt()
    case 4: release()
    default: lowerMusic(answer & 8 != 0)
    }
  }

  private func attempt(_ start: () throws -> Void) {
    do {
      try start()
      let (mode, options) = (session.mode.rawValue, session.categoryOptions.rawValue)
      log.notice(
        """
        started, cancelling echo: \(self.cancelsEcho), \(self.session.ioBufferDuration) s at \
        once, \(mode, privacy: .public) \(options)
        """)
      say(.started)
    } catch {
      let why = (error as? Thrown)?.what ?? "\(error as NSError)"
      log.error("couldn't start: \(why, privacy: .public)")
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
    #if targetEnvironment(simulator)
      if let pretended { return Self.route([pretended]) }
    #endif
    guard !session.currentRoute.inputs.isEmpty else { return .nowhere }
    return Self.route(session.currentRoute.outputs.map(\.portType))
  }

  /// iOS has microphone modes only for what cancels echo.
  private var mode: Mode {
    guard cancelsEcho, engine?.isRunning == true else { return .without }
    switch AVCaptureDevice.activeMicrophoneMode {
    case .voiceIsolation: return .voiceIsolation
    case .wideSpectrum: return .wideSpectrum
    default: return .standard
    }
  }

  fileprivate static func route(_ out: [AVAudioSession.Port]) -> Route {
    guard let first = out.first else { return .nowhere }
    if out.contains(.builtInSpeaker) || out.contains(.builtInReceiver) { return .phone }
    if out.contains(.bluetoothHFP) { return .handsFree }
    switch first {
    case .headphones, .headsetMic: return .wired
    case .usbAudio, .lineOut: return .plugged
    case .bluetoothA2DP, .bluetoothLE: return .bluetooth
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
    // iOS then stops the sound itself as headphones go, sooner than it can be
    // asked to. It isn't so unless it is asked for.
    if #available(iOS 17, *) { try? session.setPrefersInterruptionOnRouteDisconnect(true) }
    try session.setActive(true)
    let engine = AVAudioEngine()
    self.engine = engine
    made += 1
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
    if let thrown = DeskConnect(engine, player, engine.mainMixerNode, speech) {
      throw Thrown(thrown)
    }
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
    self.sink = sink
    if let thrown = DeskConnect(engine, input, sink, format) { throw Thrown(thrown) }
    var error: NSError?
    if let thrown = DeskStart(engine, &error) { throw Thrown(thrown) }
    if let error { throw error }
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

  /// Stops the sound, to be started again.
  private func halt() {
    silence()
    engine?.stop()
    lowerMusic(false)
  }

  private func letGo() {
    guard let engine else { return }
    silence()
    engine.stop()
    if cancelsEcho { try? engine.inputNode.setVoiceProcessingEnabled(false) }
    forget()
  }

  /// What iOS's sound service took with it can't even be stopped. An engine
  /// must end neither while iOS says something of it nor on iOS's own threads,
  /// which can stop for good (AVAudioEngineConfigurationChange): it ends here,
  /// a while after all has been said.
  private func forget() {
    if let engine {
      queue.asyncAfter(deadline: .now() + 1) { withExtendedLifetime(engine) {} }
    }
    made += 1
    engine = nil
    sink = nil
    player = AVAudioPlayerNode()
    if cancelsEcho { lowersMusic = false }
  }

  private func release() {
    letGo()
    do {
      if lowersMusic, !cancelsEcho { try category() }
    } catch {
      log.error("couldn't let other apps' music be: \(error as NSError, privacy: .public)")
    }
    do {
      try session.setActive(false, options: .notifyOthersOnDeactivation)
      lowersMusic = false
      say(.released)
    } catch {
      log.error("couldn't be released: \(error as NSError, privacy: .public)")
      say(.notReleased)
    }
  }

  #if targetEnvironment(simulator)
    private var pretended: AVAudioSession.Port?

    /// Says what iOS would, for the sound check: a simulator has no calls and
    /// no headsets.
    fileprivate func pretend(_ what: Pretence, _ port: AVAudioSession.Port?) {
      queue.async {
        let post = { (name: Notification.Name, info: [AnyHashable: Any]) in
          NotificationCenter.default.post(name: name, object: nil, userInfo: info)
        }
        switch what {
        case .interrupted, .over:
          let type: AVAudioSession.InterruptionType = what == .over ? .ended : .began
          let resumes = AVAudioSession.InterruptionOptions.shouldResume
          post(
            AVAudioSession.interruptionNotification,
            [
              AVAudioSessionInterruptionTypeKey: type.rawValue,
              AVAudioSessionInterruptionOptionKey: resumes.rawValue,
            ])
        case .reset:
          // iOS's sound service takes the engine with it, and this one goes on.
          self.engine?.stop()
          post(AVAudioSession.mediaServicesWereLostNotification, [:])
          post(AVAudioSession.mediaServicesWereResetNotification, [:])
        case .routed:
          self.pretended = port
          let reason = AVAudioSession.RouteChangeReason.newDeviceAvailable
          post(
            AVAudioSession.routeChangeNotification,
            [AVAudioSessionRouteChangeReasonKey: reason.rawValue])
        }
      }
    }

    /// How the session is, for the sound check to go by.
    fileprivate var described: String {
      queue.sync {
        var facts = [
          "mode=\(session.mode.rawValue)", "options=\(session.categoryOptions.rawValue)",
          "cancels=\(engine?.inputNode.isVoiceProcessingEnabled == true)",
          "engines=\(made)", "running=\(engine?.isRunning == true)",
        ]
        if #available(iOS 17, *) {
          facts.append("disconnects=\(session.prefersInterruptionOnRouteDisconnect)")
        }
        return facts.joined(separator: " ")
      }
    }
  #endif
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

/// Has iOS show its microphone modes, for the person to choose one.
@_cdecl("desk_audio_modes")
func modes() {
  DispatchQueue.main.async { AVCaptureDevice.showSystemUserInterface(.microphoneModes) }
}

#if targetEnvironment(simulator)
  /// In the order of the sound check's own (`check.rs`).
  private enum Pretence: UInt32 {
    case interrupted, over, reset, routed
  }

  @_cdecl("desk_audio_pretend")
  func pretend(_ what: UInt32, _ port: UnsafePointer<CChar>?) {
    guard let what = Pretence(rawValue: what) else { return }
    let port = port.map { AVAudioSession.Port(rawValue: String(cString: $0)) }
    Microphone.shared.pretend(what, port)
  }

  @_cdecl("desk_audio_route")
  func route(_ port: UnsafePointer<CChar>) -> UInt32 {
    Microphone.route([AVAudioSession.Port(rawValue: String(cString: port))]).rawValue
  }

  /// Whether what AVFAudio throws is caught: it does at a player in no engine.
  @_cdecl("desk_audio_catches")
  func catches() -> Bool { DeskPlay(AVAudioPlayerNode()) != nil }

  /// Gives how the session is to `told`, before it returns.
  @_cdecl("desk_audio_describe")
  func describe(_ told: @convention(c) (UnsafePointer<CChar>) -> Void) {
    Microphone.shared.described.withCString(told)
  }
#endif
