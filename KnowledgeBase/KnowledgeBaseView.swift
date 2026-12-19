import AppKit
import ScreenSaver
import WebKit
import os

/// Diagnostics: `log show --predicate 'subsystem == "com.timekast.knowledge-base"' --last 10m`
let protectorLog = Logger(subsystem: "com.timekast.knowledge-base", category: "saver")

/// Scene catalogue — port of web/src/protector/scenes.ts (`sceneForScreen`), plus the user's layout choice.
enum ProtectorScenes {
    static let all = ["ciudad", "mapa", "tunel"]
    static let titles = ["ciudad": "Ciudad", "mapa": "Mapa", "tunel": "Túnel"]
    static let defaultScene = "mapa"
    /// Monitors that can be assigned one by one in the custom layout; extra monitors cycle through them.
    static let customSlots = 3

    static func sceneForScreen(index: Int, count: Int) -> String {
        if count <= 1 { return defaultScene }
        if count == 2 { return index == 0 ? "mapa" : "tunel" }
        let n = all.count
        return all[((index % n) + n) % n]
    }

    /// `index` counts monitors left to right; the preview thumbnail asks for index 0 of 1.
    static func scene(index: Int, count: Int, settings: ProtectorSettings) -> String {
        switch settings.layout {
        case .same: return settings.sameScene
        case .custom: return settings.customScenes[((index % customSlots) + customSlots) % customSlots]
        case .auto: return sceneForScreen(index: index, count: count)
        }
    }
}

enum ProtectorLayout: String, CaseIterable {
    case auto, same, custom
}

/// Persisted in the screensaver's own defaults domain, readable both by the Options sheet and the saver.
struct ProtectorSettings {
    var layout: ProtectorLayout
    var sameScene: String
    var customScenes: [String]

    private static var defaults: ScreenSaverDefaults? { ScreenSaverDefaults(forModuleWithName: ProtectorConfig.suiteName) }
    private static func valid(_ scene: String?, _ fallback: String) -> String {
        guard let scene, ProtectorScenes.all.contains(scene) else { return fallback }
        return scene
    }

    static func load() -> ProtectorSettings {
        let d = defaults
        let layout = ProtectorLayout(rawValue: d?.string(forKey: "layout") ?? "") ?? .auto
        let fallback = ["mapa", "ciudad", "tunel"]
        return ProtectorSettings(
            layout: layout,
            sameScene: valid(d?.string(forKey: "sameScene"), ProtectorScenes.defaultScene),
            customScenes: (0..<ProtectorScenes.customSlots).map { valid(d?.string(forKey: "scene\($0 + 1)"), fallback[$0]) })
    }

    func save() {
        guard let d = Self.defaults else { return }
        d.set(layout.rawValue, forKey: "layout")
        d.set(sameScene, forKey: "sameScene")
        for (i, scene) in customScenes.enumerated() { d.set(scene, forKey: "scene\(i + 1)") }
        d.synchronize()
    }
}

enum ProtectorConfig {
    /// `console` = retired local console build (agents, events); `folder` = the user's own notes folder.
    /// Fixed at build time in Info.plist (`build.sh --source`).
    static var usesNotesFolder: Bool {
        (Bundle(for: ProtectorView.self).object(forInfoDictionaryKey: "KBSource") as? String) == "folder"
    }
    /// How often the notes folder is rescanned while the screensaver runs (s).
    static let notesRefreshInterval: TimeInterval = 30 * 60
    static let defaultBaseURL = "http://127.0.0.1:18473"
    static let suiteName = "com.timekast.knowledge-base"
    static let retryInterval: TimeInterval = 60

    /// Overridable for testing: `defaults write com.timekast.knowledge-base baseURL http://127.0.0.1:18480`
    static var baseURL: String {
        if let v = UserDefaults(suiteName: suiteName)?.string(forKey: "baseURL"), !v.isEmpty { return v }
        if let v = ProcessInfo.processInfo.environment["KNOWLEDGE_BASE_SAVER_URL"], !v.isEmpty { return v }
        return defaultBaseURL
    }
}

/// Non-interactive web view: the screensaver dismisses on input, never forward events.
final class PassiveWebView: WKWebView {
    override func hitTest(_ point: NSPoint) -> NSView? { nil }
    override var acceptsFirstResponder: Bool { false }
}

@objc(ProtectorView)
final class ProtectorView: ScreenSaverView, WKNavigationDelegate {
    private var webView: PassiveWebView?
    private var retryTimer: Timer?
    private var notesTimer: Timer?
    private var showingOffline = false
    private var observing = false
    private var stopped = true

    override init?(frame: NSRect, isPreview: Bool) {
        super.init(frame: frame, isPreview: isPreview)
        commonInit()
    }

    required init?(coder: NSCoder) {
        super.init(coder: coder)
        commonInit()
    }

    private func commonInit() {
        animationTimeInterval = 1.0
        wantsLayer = true
        layer?.backgroundColor = NSColor.black.cgColor
        let dnc = DistributedNotificationCenter.default()
        dnc.addObserver(self, selector: #selector(willStop(_:)),
                        name: Notification.Name("com.apple.screensaver.willstop"), object: nil)
        observing = true
    }

    deinit {
        if observing { DistributedNotificationCenter.default().removeObserver(self) }
    }

    private lazy var optionsSheet = OptionsSheet()
    override var hasConfigureSheet: Bool { true }
    override var configureSheet: NSWindow? { optionsSheet.prepared() }
    override func animateOneFrame() {}

    // MARK: Lifecycle

    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        // Screen is resolvable now; startAnimation will load.
        if window != nil, !stopped, webView == nil { load() }
    }

    override func startAnimation() {
        super.startAnimation()
        protectorLog.notice("startAnimation preview=\(self.isPreview, privacy: .public) frame=\(NSStringFromRect(self.frame), privacy: .public) window=\(self.window != nil, privacy: .public)")
        stopped = false
        if webView == nil { load() }
    }

    override func stopAnimation() {
        super.stopAnimation()
        stopped = true
        teardown()
    }

    @objc private func willStop(_ note: Notification) {
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            self.stopped = true
            self.teardown()
            // macOS Sonoma+ keeps legacyScreenSaver alive after dismissal and it keeps burning GPU.
            if !self.isPreview {
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { exit(0) }
            }
        }
    }

    private func teardown() {
        retryTimer?.invalidate()
        retryTimer = nil
        notesTimer?.invalidate()
        notesTimer = nil
        if let wv = webView {
            wv.navigationDelegate = nil
            wv.stopLoading()
            wv.load(URLRequest(url: URL(string: "about:blank")!))
            wv.removeFromSuperview()
        }
        webView = nil
        showingOffline = false
    }

    // MARK: Scene / URL

    private func resolveScreen() -> NSScreen? {
        if let s = window?.screen { return s }
        let origin: NSPoint
        if let w = window { origin = NSPoint(x: w.frame.midX, y: w.frame.midY) }
        else { origin = NSPoint(x: frame.midX, y: frame.midY) }
        return NSScreen.screens.first { $0.frame.contains(origin) }
            ?? NSScreen.screens.first { $0.frame.origin == frame.origin }
    }

    private func currentScene() -> String {
        let settings = ProtectorSettings.load()
        if isPreview { return ProtectorScenes.scene(index: 0, count: 1, settings: settings) }
        let screens = NSScreen.screens.sorted { $0.frame.minX < $1.frame.minX }
        guard let me = resolveScreen(),
              let idx = screens.firstIndex(where: { $0.frame == me.frame }) else {
            return ProtectorScenes.scene(index: 0, count: 1, settings: settings)
        }
        return ProtectorScenes.scene(index: idx, count: screens.count, settings: settings)
    }

    private func targetURL() -> URL? {
        let base = ProtectorConfig.baseURL
        let q = isPreview ? "preview=1&escena=\(currentScene())" : "escena=\(currentScene())"
        return URL(string: "\(base)/protector?\(q)")
    }

    // MARK: Web view

    private func makeWebView() -> PassiveWebView {
        let cfg = WKWebViewConfiguration()
        cfg.websiteDataStore = .nonPersistent()
        cfg.mediaTypesRequiringUserActionForPlayback = []
        // legacyScreenSaver hosts the view in a remote window that WebKit treats as inactive/occluded:
        // timers and requestAnimationFrame get suspended and the page renders black. Opt out.
        cfg.preferences.inactiveSchedulingPolicy = .none
        Self.setPrivateBool(cfg.preferences, "_setHiddenPageDOMTimerThrottlingEnabled:", false)
        Self.setPrivateBool(cfg.preferences, "_setPageVisibilityBasedProcessSuppressionEnabled:", false)
        let wv = PassiveWebView(frame: bounds, configuration: cfg)
        wv.autoresizingMask = [.width, .height]
        wv.navigationDelegate = self
        wv.setValue(false, forKey: "drawsBackground")
        wv.underPageBackgroundColor = .black
        Self.setPrivateBool(wv, "_setWindowOcclusionDetectionEnabled:", false)
        return wv
    }

    /// Calls a private `-(void)set…:(BOOL)` WebKit setter if it exists (a future WebKit without it just
    /// skips). `perform(_:with:)` can't be used: it passes an object, which a BOOL parameter reads as YES.
    private static func setPrivateBool(_ target: NSObject, _ selectorName: String, _ value: Bool) {
        let selector = NSSelectorFromString(selectorName)
        guard target.responds(to: selector) else {
            protectorLog.notice("SPI unavailable: \(selectorName, privacy: .public)")
            return
        }
        typealias Setter = @convention(c) (AnyObject, Selector, Bool) -> Void
        unsafeBitCast(target.method(for: selector), to: Setter.self)(target, selector, value)
        protectorLog.notice("SPI \(selectorName, privacy: .public) = \(value, privacy: .public)")
    }

    private func load() {
        if webView == nil {
            let wv = makeWebView()
            addSubview(wv)
            webView = wv
        }
        if ProtectorConfig.usesNotesFolder { loadNotesScene(); return }
        guard let url = targetURL() else { showOffline(); return }
        protectorLog.notice("load \(url.absoluteString, privacy: .public)")
        webView?.load(URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 10))
    }

    // MARK: Folder mode

    private func loadNotesScene() {
        guard let page = Bundle(for: ProtectorView.self).url(forResource: "index", withExtension: "html", subdirectory: "web"),
              var parts = URLComponents(url: page, resolvingAgainstBaseURL: false) else {
            diagnostic("web bundle missing")
            return
        }
        parts.queryItems = [URLQueryItem(name: "escena", value: currentScene())] + (isPreview ? [URLQueryItem(name: "preview", value: "1")] : [])
        guard let url = parts.url else { return }
        webView?.loadFileURL(url, allowingReadAccessTo: page.deletingLastPathComponent())
    }

    /// Scans off the main thread, then hands the notes to the page. Repeats while the saver runs.
    private func sendNotes() {
        DispatchQueue.global(qos: .utility).async { [weak self] in
            // One scan per process, shared by every monitor and the preview (NotesScanner caches it).
            let notes = NotesScanner.shared(preview: self?.isPreview ?? false)
            let payload = notes.flatMap { try? JSONEncoder().encode($0) }.flatMap { String(data: $0, encoding: .utf8) }
            let activity = payload == nil ? nil : ActivitySource.fetch()
            DispatchQueue.main.async {
                guard let self, !self.stopped, let wv = self.webView else { return }
                if let payload {
                    diagnostic("notes sent: \(notes?.count ?? 0), activity: \(activity == nil ? "none" : "yes")")
                    wv.callAsyncJavaScript("await window.kbSetNotes(JSON.parse(payload), activity ? JSON.parse(activity) : null)",
                                           arguments: ["payload": payload, "activity": activity ?? ""], in: nil, in: .page) { result in
                        if case .failure(let error) = result { diagnostic("kbSetNotes failed: \(describe(error))") }
                    }
                } else {
                    let kind = NotesFolder.displayPath == nil ? "no-folder" : "no-access"
                    wv.callAsyncJavaScript("window.kbShowMessage(kind)", arguments: ["kind": kind], in: nil, in: .page, completionHandler: nil)
                }
                self.notesTimer?.invalidate()
                self.notesTimer = Timer.scheduledTimer(withTimeInterval: ProtectorConfig.notesRefreshInterval, repeats: false) { [weak self] _ in
                    self?.sendNotes()
                }
            }
        }
    }

    private func showOffline() {
        guard let wv = webView, !showingOffline else { scheduleRetry(); return }
        showingOffline = true
        var html = Self.fallbackHTML
        if let url = Bundle(for: ProtectorView.self).url(forResource: "offline", withExtension: "html"),
           let s = try? String(contentsOf: url, encoding: .utf8) { html = s }
        wv.loadHTMLString(html, baseURL: nil)
        scheduleRetry()
    }

    private func scheduleRetry() {
        guard !stopped, retryTimer == nil else { return }
        retryTimer = Timer.scheduledTimer(withTimeInterval: ProtectorConfig.retryInterval, repeats: false) { [weak self] _ in
            guard let self else { return }
            self.retryTimer = nil
            guard !self.stopped, let url = self.targetURL() else { return }
            self.webView?.load(URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 10))
            // If this attempt fails, the offline page stays up and showOffline() reschedules.
        }
    }

    private static let fallbackHTML = """
    <!doctype html><meta charset="utf-8"><body style="margin:0;background:#0b0b16;overflow:hidden">
    <div style="position:fixed;inset:0;display:flex;align-items:center;justify-content:center;color:#ffffff22;font:14px -apple-system">Knowledge Base</div>
    """

    // MARK: WKNavigationDelegate

    func webView(_ webView: WKWebView, decidePolicyFor navigationResponse: WKNavigationResponse,
                 decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        if let http = navigationResponse.response as? HTTPURLResponse {
            protectorLog.notice("response \(http.statusCode, privacy: .public) \(http.url?.absoluteString ?? "-", privacy: .public)")
        }
        if let http = navigationResponse.response as? HTTPURLResponse, http.statusCode >= 400,
           navigationResponse.isForMainFrame {
            decisionHandler(.cancel)
            showOffline()
            return
        }
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        protectorLog.notice("didFinish \(webView.url?.absoluteString ?? "-", privacy: .public)")
        if ProtectorConfig.usesNotesFolder, webView.url?.isFileURL == true { sendNotes() }
        for delay in [5.0, 15.0] {
            DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak webView] in
                let probe = """
                return await new Promise((resolve) => {
                  let frames = 0; const t0 = performance.now();
                  const tick = () => { frames++; if (performance.now() - t0 < 1000) requestAnimationFrame(tick); };
                  requestAnimationFrame(tick);
                  setTimeout(() => resolve(JSON.stringify({ state: document.documentElement.dataset.protectorState || "none", visibility: document.visibilityState, rafPerSecond: frames })), 1200);
                });
                """
                webView?.callAsyncJavaScript(probe, arguments: [:], in: nil, in: .page) { result in
                    protectorLog.notice("page probe after \(delay, privacy: .public)s: \(String(describing: result), privacy: .public)")
                }
            }
        }
    }

    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
        if let u = webView.url?.absoluteString, u.hasPrefix("http") { showingOffline = false }
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        handleFailure(error)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        handleFailure(error)
    }

    private func handleFailure(_ error: Error) {
        protectorLog.error("navigation failed: \(describe(error), privacy: .public)")
        if (error as NSError).code == NSURLErrorCancelled { return }
        if stopped { return }
        showOffline()
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        protectorLog.error("web content process terminated")
        if !stopped { load() }
    }
}
