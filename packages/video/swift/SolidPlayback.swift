import AVFoundation
import AVKit
import UIKit

/// AVFoundation owns decode, composition and timing. JavaScript receives state transitions
/// and observes progress at half-second intervals. All bridge calls originate on the main thread.
@objc(SolidPlayback)
public final class SolidPlayback: UIView {
    public override class var layerClass: AnyClass { AVPlayerLayer.self }
    private let engine = AVPlayer()
    private var itemObserver: NSKeyValueObservation?
    private var stateObserver: NSKeyValueObservation?
    private var periodic: Any?
    private var ended: NSObjectProtocol?
    private var progress: ((String, Double, Double) -> Void)?
    private var prepared: ((String?) -> Void)?
    private var surface: AVPlayerLayer { layer as! AVPlayerLayer }
    private var fairPlay: FairPlayLoader?
    #if os(iOS)
    private var pictureInPicture: AVPictureInPictureController?
    private var pictureInPictureObserver: ((Bool) -> Void)?
    private var pictureInPictureStarted: ((String?) -> Void)?
    private var autoPictureInPicture = false
    private var backgroundAudio = false
    #endif

    @objc public static func make() -> SolidPlayback {
        let view = SolidPlayback(frame: .zero)
        view.surface.player = view.engine
        view.isUserInteractionEnabled = false
        #if os(iOS)
        view.engine.audiovisualBackgroundPlaybackPolicy = .pauses
        if supportsPictureInPicture() {
            view.pictureInPicture = AVPictureInPictureController(playerLayer: view.surface)
            view.pictureInPicture?.delegate = view
        }
        #endif
        return view
    }

    @objc public func observe(_ handler: @escaping (String, Double, Double) -> Void) {
        progress = handler
        stateObserver = engine.observe(\.timeControlStatus, options: [.new]) { [weak self] _, _ in
            DispatchQueue.main.async { self?.report() }
        }
        periodic = engine.addPeriodicTimeObserver(forInterval: CMTime(value: 1, timescale: 2), queue: .main) { [weak self] _ in self?.report() }
    }

    private func report() {
        guard let item = engine.currentItem, item.status == .readyToPlay else { return }
        let position = engine.currentTime().seconds, duration = item.duration.seconds
        let state = engine.timeControlStatus == .playing ? "playing" :
            (engine.timeControlStatus == .waitingToPlayAtSpecifiedRate ? "buffering" : "paused")
        #if os(iOS)
        updateAutoPictureInPicture()
        #endif
        progress?(state, position.isFinite ? position : 0, duration.isFinite ? duration : -1)
    }

    @objc(prepareURL:completion:)
    public func prepare(url value: String, completion: @escaping (String?) -> Void) {
        guard let url = URL(string: value), ["file","https","http"].contains(url.scheme?.lowercased() ?? "") else {
            completion("Unsupported media URL"); return
        }
        prepare(item: AVPlayerItem(url: url), completion: completion)
    }

    @objc public static func supportsFairPlay() -> Bool {
        #if targetEnvironment(simulator)
        return false
        #else
        return true
        #endif
    }

    @objc(prepareFairPlayURL:certificateURL:licenseURL:headersJSON:completion:)
    public func prepareFairPlay(
        url value: String,
        certificateURL: String,
        licenseURL: String,
        headersJSON: String,
        completion: @escaping (String?) -> Void
    ) {
        guard Self.supportsFairPlay(),
              let url = URL(string: value), url.scheme?.lowercased() == "https",
              let certificate = URL(string: certificateURL), certificate.scheme?.lowercased() == "https",
              let license = URL(string: licenseURL), license.scheme?.lowercased() == "https",
              let headers = try? JSONDecoder().decode([String: String].self, from: Data(headersJSON.utf8)) else {
            completion("FairPlay requires HTTPS media, certificate and license URLs"); return
        }
        let asset = AVURLAsset(url: url)
        let loader = FairPlayLoader(certificate: certificate, license: license, headers: headers)
        fairPlay = loader
        asset.resourceLoader.setDelegate(loader, queue: .main)
        prepare(item: AVPlayerItem(asset: asset), completion: completion)
    }

    private func prepare(item: AVPlayerItem, completion: @escaping (String?) -> Void) {
        prepared = completion
        itemObserver = item.observe(\.status, options: [.initial,.new]) { [weak self] item, _ in
            DispatchQueue.main.async {
                guard let self = self, self.engine.currentItem === item else { return }
                switch item.status {
                case .readyToPlay:
                    let callback = self.prepared; self.prepared = nil
                    self.report(); callback?(nil)
                case .failed:
                    let callback = self.prepared; self.prepared = nil
                    self.progress?("error", 0, -1); callback?("AVPlayer item failed")
                default: break
                }
            }
        }
        ended = NotificationCenter.default.addObserver(forName: .AVPlayerItemDidPlayToEndTime, object: item, queue: .main) { [weak self] _ in
            let end = item.duration.seconds
            self?.progress?("ended", end.isFinite ? end : 0, end.isFinite ? end : -1)
        }
        engine.replaceCurrentItem(with: item)
    }

    @objc public func play() -> String? {
        #if os(iOS)
        if pictureInPicture != nil || backgroundAudio, let error = activateAudioSession() {
            return error
        }
        #endif
        engine.play()
        return nil
    }
    @objc public func pause() { engine.pause() }
    @objc(seekSeconds:completion:)
    public func seek(seconds: Double, completion: @escaping (Bool) -> Void) {
        engine.seek(to: CMTime(seconds: seconds, preferredTimescale: 600), toleranceBefore: .zero, toleranceAfter: .zero, completionHandler: completion)
    }
    @objc public func volume(_ level: Double) { engine.volume = Float(level) }
    @objc public func mute(_ enabled: Bool) { engine.isMuted = enabled }
    @objc public func fill(_ enabled: Bool) { surface.videoGravity = enabled ? .resizeAspectFill : .resizeAspect }

    #if os(iOS)
    private static func backgroundModeAllowsAudio() -> Bool {
        (Bundle.main.object(forInfoDictionaryKey: "UIBackgroundModes") as? [String])?.contains("audio") == true
    }

    @objc public static func supportsBackgroundAudio() -> Bool {
        backgroundModeAllowsAudio() &&
            Bundle.main.object(forInfoDictionaryKey: "SolidVideoBackgroundPlayback") as? Bool == true
    }

    @objc public static func supportsPictureInPicture() -> Bool {
        backgroundModeAllowsAudio() &&
            Bundle.main.object(forInfoDictionaryKey: "SolidVideoPictureInPicture") as? Bool == true &&
            AVPictureInPictureController.isPictureInPictureSupported()
    }

    private func activateAudioSession() -> String? {
        do {
            let session = AVAudioSession.sharedInstance()
            try session.setCategory(.playback, mode: .moviePlayback)
            try session.setActive(true)
            return nil
        } catch {
            return error.localizedDescription
        }
    }

    @objc public func setBackgroundAudio(_ enabled: Bool) -> String? {
        if enabled, engine.timeControlStatus != .paused, let error = activateAudioSession() {
            return error
        }
        backgroundAudio = enabled
        engine.audiovisualBackgroundPlaybackPolicy =
            enabled || pictureInPicture?.isPictureInPictureActive == true ? .continuesIfPossible : .pauses
        return nil
    }

    @objc public func observePictureInPicture(_ handler: @escaping (Bool) -> Void) {
        pictureInPictureObserver = handler
    }

    @objc public func setAutoPictureInPicture(_ enabled: Bool) {
        autoPictureInPicture = enabled
        updateAutoPictureInPicture()
    }

    private func updateAutoPictureInPicture() {
        guard let controller = pictureInPicture else { return }
        let automatic = autoPictureInPicture && engine.timeControlStatus == .playing
        if controller.canStartPictureInPictureAutomaticallyFromInline != automatic {
            controller.canStartPictureInPictureAutomaticallyFromInline = automatic
        }
    }

    @objc public func enterPictureInPicture(_ completion: @escaping (String?) -> Void) {
        guard let controller = pictureInPicture else {
            completion("Picture in picture is unavailable"); return
        }
        if controller.isPictureInPictureActive {
            completion(nil); return
        }
        guard controller.isPictureInPicturePossible, pictureInPictureStarted == nil else {
            completion("Picture in picture cannot start now"); return
        }
        pictureInPictureStarted = completion
        controller.startPictureInPicture()
    }

    @objc public func exitPictureInPicture() {
        pictureInPicture?.stopPictureInPicture()
    }
    #endif

    @objc public func tracksJSON() -> String {
        guard let item = engine.currentItem else { return "{}" }
        var output: [String:Any] = ["audio":[],"text":[],"selectedAudioId":NSNull(),"selectedTextId":NSNull()]
        for (kind, characteristic) in [("audio", AVMediaCharacteristic.audible), ("text", .legible)] {
            guard let group = item.asset.mediaSelectionGroup(forMediaCharacteristic: characteristic) else { continue }
            let selected = item.currentMediaSelection.selectedMediaOption(in: group)
            output[kind] = group.options.enumerated().map { index, option -> [String:Any] in
                let id = "\(kind):\(index)"
                if option == selected { output[kind == "audio" ? "selectedAudioId" : "selectedTextId"] = id }
                return ["id":id,"label":option.displayName,"language":option.extendedLanguageTag ?? "und","available":option.isPlayable]
            }
        }
        guard let data = try? JSONSerialization.data(withJSONObject: output) else { return "{}" }
        return String(decoding: data, as: UTF8.self)
    }
    @objc(selectKind:identifier:)
    public func select(kind: String, id: String?) -> Bool {
        guard let item = engine.currentItem,
              let group = item.asset.mediaSelectionGroup(forMediaCharacteristic: kind == "audio" ? .audible : .legible) else { return false }
        if id == nil && group.allowsEmptySelection { item.select(nil, in: group); return true }
        guard let value = id, let index = group.options.indices.first(where: { "\(kind):\($0)" == value }),
              group.options[index].isPlayable else { return false }
        item.select(group.options[index], in: group); return true
    }
    @objc public func close() {
        progress = nil; prepared = nil
        fairPlay?.cancel()
        fairPlay = nil
        #if os(iOS)
        pictureInPicture?.delegate = nil
        pictureInPicture?.stopPictureInPicture()
        pictureInPicture = nil
        pictureInPictureObserver = nil
        pictureInPictureStarted?("Playback stopped")
        pictureInPictureStarted = nil
        #endif
        itemObserver?.invalidate(); stateObserver?.invalidate()
        if let token = periodic { engine.removeTimeObserver(token); periodic = nil }
        if let token = ended { NotificationCenter.default.removeObserver(token); ended = nil }
        engine.pause(); engine.replaceCurrentItem(with: nil); surface.player = nil
    }
}

#if os(iOS)
extension SolidPlayback: AVPictureInPictureControllerDelegate {
    public func pictureInPictureControllerWillStartPictureInPicture(_ controller: AVPictureInPictureController) {
        engine.audiovisualBackgroundPlaybackPolicy = .continuesIfPossible
    }

    public func pictureInPictureControllerDidStartPictureInPicture(_ controller: AVPictureInPictureController) {
        pictureInPictureObserver?(true)
        let completion = pictureInPictureStarted
        pictureInPictureStarted = nil
        completion?(nil)
    }

    public func pictureInPictureController(
        _ controller: AVPictureInPictureController,
        failedToStartPictureInPictureWithError error: Error
    ) {
        engine.audiovisualBackgroundPlaybackPolicy = backgroundAudio ? .continuesIfPossible : .pauses
        let completion = pictureInPictureStarted
        pictureInPictureStarted = nil
        completion?(error.localizedDescription)
    }

    public func pictureInPictureControllerDidStopPictureInPicture(_ controller: AVPictureInPictureController) {
        engine.audiovisualBackgroundPlaybackPolicy = backgroundAudio ? .continuesIfPossible : .pauses
        pictureInPictureObserver?(false)
    }
}
#endif

/// Exchanges a streaming content key request with the app's FairPlay license server.
private final class FairPlayLoader: NSObject, AVAssetResourceLoaderDelegate {
    private enum Failure: LocalizedError {
        case invalidResponse
        case missingKeyDestination

        var errorDescription: String? {
            switch self {
            case .invalidResponse: return "The FairPlay server returned an invalid response"
            case .missingKeyDestination: return "AVPlayer did not provide a key response destination"
            }
        }
    }

    private let certificate: URL
    private let license: URL
    private let headers: [String: String]
    private var certificateTask: Task<Data, Error>?
    private var pending: [ObjectIdentifier: Task<Void, Never>] = [:]

    init(certificate: URL, license: URL, headers: [String: String]) {
        self.certificate = certificate
        self.license = license
        self.headers = headers
        super.init()
    }

    private static func bytes(_ request: URLRequest) async throws -> Data {
        let (data, response) = try await URLSession.shared.data(for: request)
        guard let http = response as? HTTPURLResponse,
              (200 ..< 300).contains(http.statusCode), !data.isEmpty else {
            throw Failure.invalidResponse
        }
        return data
    }

    private func applicationCertificate() async throws -> Data {
        if let task = certificateTask { return try await task.value }
        let request = URLRequest(url: certificate)
        let task = Task { try await Self.bytes(request) }
        certificateTask = task
        return try await task.value
    }

    func resourceLoader(
        _ resourceLoader: AVAssetResourceLoader,
        shouldWaitForLoadingOfRequestedResource loadingRequest: AVAssetResourceLoadingRequest
    ) -> Bool {
        guard let url = loadingRequest.request.url,
              url.scheme?.lowercased() == "skd" else { return false }
        let id = ObjectIdentifier(loadingRequest)
        pending[id] = Task { @MainActor [weak self] in
            guard let self else { return }
            defer { self.pending.removeValue(forKey: id) }
            do {
                let certificate = try await self.applicationCertificate()
                try Task.checkCancellation()
                let content = Data(url.absoluteString.dropFirst("skd://".count).utf8)
                let spc = try loadingRequest.streamingContentKeyRequestData(
                    forApp: certificate, contentIdentifier: content, options: nil
                )
                var request = URLRequest(url: self.license)
                request.httpMethod = "POST"
                request.httpBody = spc
                request.setValue("application/octet-stream", forHTTPHeaderField: "Content-Type")
                for (name, value) in self.headers { request.setValue(value, forHTTPHeaderField: name) }
                let key = try await Self.bytes(request)
                try Task.checkCancellation()
                guard let destination = loadingRequest.dataRequest else { throw Failure.missingKeyDestination }
                destination.respond(with: key)
                loadingRequest.finishLoading()
            } catch {
                if !Task.isCancelled { loadingRequest.finishLoading(with: error) }
            }
        }
        return true
    }

    func resourceLoader(
        _ resourceLoader: AVAssetResourceLoader,
        didCancel loadingRequest: AVAssetResourceLoadingRequest
    ) {
        pending.removeValue(forKey: ObjectIdentifier(loadingRequest))?.cancel()
    }

    func cancel() {
        certificateTask?.cancel()
        for task in pending.values { task.cancel() }
        pending.removeAll()
    }
}
