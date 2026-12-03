import Foundation
import UIKit
import WebKit
import Capacitor

/// Native helpers for the phone build (JS name "YomiNative").
///
/// Error codes passed to call.reject:
///   "invalid"     bad or missing arguments
///   "load"        readPage could not load the page
///   "timeout"     readPage page never produced any content in time
///   "network"     savePicture download failed
///   "http"        savePicture got a non-2xx status
///   "notPicture"  savePicture bytes are not a known picture
///   "full"        the device is out of space
///   "io"          any other file error
@objc(YomiNativePlugin)
public class YomiNativePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "YomiNativePlugin"
    public let jsName = "YomiNative"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "readPage", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "savePicture", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "writeText", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "readText", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "remove", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "list", returnType: CAPPluginReturnPromise)
    ]

    private lazy var reader: YomiPageReader = {
        let reader = YomiPageReader()
        reader.windowProvider = { [weak self] in
            self?.webView?.window
        }
        return reader
    }()

    // MARK: - readPage

    @objc func readPage(_ call: CAPPluginCall) {
        guard let url = YomiShared.webURL(call.getString("url")) else {
            call.reject("readPage needs an http(s) url", "invalid")
            return
        }
        var timeoutMs = 20000.0
        if let given = call.getDouble("timeoutMs"), given.isFinite, given > 0 {
            timeoutMs = min(given, 45000.0)
        }
        timeoutMs = max(timeoutMs, 1000.0)
        let scroll = call.getBool("scroll") ?? false
        let rawScript = call.getString("script")
        let script: String? = (rawScript?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == false) ? rawScript : nil
        let timeout = timeoutMs / 1000.0
        DispatchQueue.main.async { [weak self] in
            guard let self = self else {
                call.reject("plugin is gone", "load")
                return
            }
            let job = YomiPageJob(call: call, url: url, timeout: timeout, scroll: scroll, script: script)
            self.reader.enqueue(job)
        }
    }

    // MARK: - savePicture

    @objc func savePicture(_ call: CAPPluginCall) {
        guard let url = YomiShared.webURL(call.getString("url")) else {
            call.reject("savePicture needs an http(s) url", "invalid")
            return
        }
        guard let path = call.getString("path"), let fileURL = YomiShared.savedURL(path) else {
            call.reject("savePicture needs a valid relative path", "invalid")
            return
        }
        let referer = call.getString("referer")
        let request = YomiShared.pictureRequest(url, referer: referer, cachePolicy: .reloadIgnoringLocalCacheData)
        let task = YomiShared.saveSession.dataTask(with: request) { data, response, error in
            if let error = error {
                call.reject("download failed: \(error.localizedDescription)", "network", error)
                return
            }
            guard let http = response as? HTTPURLResponse else {
                call.reject("download failed: no response", "network")
                return
            }
            guard (200..<300).contains(http.statusCode) else {
                call.reject("download failed: HTTP \(http.statusCode)", "http")
                return
            }
            guard let data = data, YomiShared.pictureMime(data) != nil else {
                call.reject("not a picture", "notPicture")
                return
            }
            YomiShared.io.async {
                do {
                    try FileManager.default.createDirectory(at: fileURL.deletingLastPathComponent(),
                                                            withIntermediateDirectories: true, attributes: nil)
                    try data.write(to: fileURL, options: .atomic)
                    call.resolve(["size": data.count])
                } catch {
                    YomiNativePlugin.rejectFileError(call, error)
                }
            }
        }
        task.resume()
    }

    // MARK: - Text and folders

    @objc func writeText(_ call: CAPPluginCall) {
        guard let path = call.getString("path"), let fileURL = YomiShared.savedURL(path) else {
            call.reject("writeText needs a valid relative path", "invalid")
            return
        }
        guard let text = call.getString("text") else {
            call.reject("writeText needs text", "invalid")
            return
        }
        YomiShared.io.async {
            do {
                try FileManager.default.createDirectory(at: fileURL.deletingLastPathComponent(),
                                                        withIntermediateDirectories: true, attributes: nil)
                try Data(text.utf8).write(to: fileURL, options: .atomic)
                call.resolve()
            } catch {
                YomiNativePlugin.rejectFileError(call, error)
            }
        }
    }

    @objc func readText(_ call: CAPPluginCall) {
        guard let path = call.getString("path"), let fileURL = YomiShared.savedURL(path) else {
            call.reject("readText needs a valid relative path", "invalid")
            return
        }
        YomiShared.io.async {
            var isDir: ObjCBool = false
            guard FileManager.default.fileExists(atPath: fileURL.path, isDirectory: &isDir), !isDir.boolValue else {
                call.resolve(["text": NSNull()])
                return
            }
            do {
                let data = try Data(contentsOf: fileURL)
                let text = String(decoding: data, as: UTF8.self)
                call.resolve(["text": text])
            } catch {
                YomiNativePlugin.rejectFileError(call, error)
            }
        }
    }

    @objc func remove(_ call: CAPPluginCall) {
        guard let path = call.getString("path"), let fileURL = YomiShared.savedURL(path) else {
            call.reject("remove needs a valid relative path", "invalid")
            return
        }
        YomiShared.io.async {
            let fm = FileManager.default
            guard fm.fileExists(atPath: fileURL.path) else {
                call.resolve()
                return
            }
            do {
                try fm.removeItem(at: fileURL)
                call.resolve()
            } catch {
                if !fm.fileExists(atPath: fileURL.path) {
                    call.resolve()
                } else {
                    YomiNativePlugin.rejectFileError(call, error)
                }
            }
        }
    }

    @objc func list(_ call: CAPPluginCall) {
        let path = call.getString("path") ?? ""
        guard let dirURL = YomiShared.savedURL(path, allowRoot: true) else {
            call.reject("list needs a valid relative path", "invalid")
            return
        }
        YomiShared.io.async {
            let names = (try? FileManager.default.contentsOfDirectory(atPath: dirURL.path)) ?? []
            call.resolve(["names": names.filter { $0 != ".DS_Store" }.sorted()])
        }
    }

    private static func rejectFileError(_ call: CAPPluginCall, _ error: Error) {
        if YomiShared.isOutOfSpace(error) {
            call.reject("the device is full", "full", error)
        } else {
            call.reject("file error: \(error.localizedDescription)", "io", error)
        }
    }
}

// MARK: - Hidden page reader

/// Keeps up to two hidden web views and runs page reads one at a time on each.
/// Everything here runs on the main thread.
final class YomiPageReader: NSObject {
    static let maxViews = 2

    var windowProvider: (() -> UIWindow?)?
    private var idle: [WKWebView] = []
    private var viewCount = 0
    private var queue: [YomiPageJob] = []

    func enqueue(_ job: YomiPageJob) {
        queue.append(job)
        pump()
    }

    private func pump() {
        while !queue.isEmpty {
            let view: WKWebView
            if let reused = idle.popLast() {
                view = reused
            } else if viewCount < YomiPageReader.maxViews {
                view = makeView()
                viewCount += 1
            } else {
                return
            }
            let job = queue.removeFirst()
            attach(view)
            job.start(on: view) { [weak self] usedView, reusable in
                self?.release(usedView, reusable: reusable)
            }
        }
    }

    private func release(_ view: WKWebView, reusable: Bool) {
        view.navigationDelegate = nil
        if reusable {
            view.stopLoading()
            if let blank = URL(string: "about:blank") {
                _ = view.load(URLRequest(url: blank))
            }
            idle.append(view)
        } else {
            view.stopLoading()
            view.removeFromSuperview()
            viewCount = max(0, viewCount - 1)
        }
        pump()
    }

    private func makeView() -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = WKWebsiteDataStore.default()
        config.defaultWebpagePreferences.preferredContentMode = .desktop
        config.mediaTypesRequiringUserActionForPlayback = .all
        config.allowsInlineMediaPlayback = false
        config.preferences.javaScriptCanOpenWindowsAutomatically = false
        let view = WKWebView(frame: CGRect(x: 0, y: 0, width: 1280, height: 900), configuration: config)
        view.customUserAgent = YomiShared.userAgent
        view.alpha = 0.01
        view.isUserInteractionEnabled = false
        view.accessibilityElementsHidden = true
        view.isAccessibilityElement = false
        return view
    }

    /// WebKit only runs page timers reliably for views that are in a window,
    /// so the view sits behind everything at almost zero opacity.
    private func attach(_ view: WKWebView) {
        guard view.superview == nil else { return }
        if let window = windowProvider?() ?? YomiPageReader.fallbackWindow() {
            window.insertSubview(view, at: 0)
        }
    }

    private static func fallbackWindow() -> UIWindow? {
        for scene in UIApplication.shared.connectedScenes {
            if let windowScene = scene as? UIWindowScene {
                if let key = windowScene.windows.first(where: { $0.isKeyWindow }) {
                    return key
                }
                if let first = windowScene.windows.first {
                    return first
                }
            }
        }
        return nil
    }
}

/// One readPage call. It is the navigation delegate of its web view while it runs,
/// and it is retained by the closures it schedules until it finishes.
final class YomiPageJob: NSObject, WKNavigationDelegate {
    private let call: CAPPluginCall
    private let url: URL
    private let timeout: TimeInterval
    private let scroll: Bool
    private let script: String?

    private var webView: WKWebView?
    private var onDone: ((WKWebView, Bool) -> Void)?
    private var deadline = Date()
    private var settling = false
    private var finished = false
    private var navError: Error?
    private var crashed = false
    /// True once this job's own navigation committed, so the previous page is never returned.
    private var committed = false

    init(call: CAPPluginCall, url: URL, timeout: TimeInterval, scroll: Bool, script: String?) {
        self.call = call
        self.url = url
        self.timeout = timeout
        self.scroll = scroll
        self.script = script
        super.init()
    }

    func start(on view: WKWebView, onDone: @escaping (WKWebView, Bool) -> Void) {
        self.webView = view
        self.onDone = onDone
        deadline = Date().addingTimeInterval(timeout)
        view.navigationDelegate = self
        view.stopLoading()
        _ = view.load(URLRequest(url: url, cachePolicy: .useProtocolCachePolicy, timeoutInterval: timeout))

        // Overall timeout: read whatever is there.
        DispatchQueue.main.asyncAfter(deadline: .now() + timeout) { [self] in
            if !self.finished && !self.settling {
                self.beginSettle()
            }
        }
        // Watchdog in case the page's JS never answers.
        DispatchQueue.main.asyncAfter(deadline: .now() + timeout + 8) { [self] in
            if !self.finished {
                // (its script may be stuck: this view is not used again)
                self.crashed = true
                self.fail("page did not answer in time", "timeout")
            }
        }
    }

    private var pastDeadline: Bool {
        return Date() >= deadline
    }

    // MARK: WKNavigationDelegate

    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
        guard webView === self.webView, !finished else { return }
        if webView.url?.absoluteString == "about:blank" { return }
        committed = true
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard webView === self.webView, !finished else { return }
        if webView.url?.absoluteString == "about:blank" { return }
        if !settling {
            beginSettle()
        }
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        handleNavigationError(webView, error)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        handleNavigationError(webView, error)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        guard webView === self.webView, !finished else { return }
        crashed = true
        fail("the page crashed while loading", "load")
    }

    private func handleNavigationError(_ webView: WKWebView, _ error: Error) {
        guard webView === self.webView, !finished else { return }
        let nsError = error as NSError
        // Cancelled navigations happen on redirects and when a page replaces itself.
        if nsError.domain == NSURLErrorDomain && nsError.code == NSURLErrorCancelled { return }
        navError = error
        if !settling {
            beginSettle()
        }
    }

    // MARK: Settling

    private func beginSettle() {
        guard !finished, !settling else { return }
        settling = true
        poll(lastLength: -1, stableCount: 0, started: Date())
    }

    private func poll(lastLength: Int, stableCount: Int, started: Date) {
        guard !finished, let view = webView else { return }
        let js = "document.documentElement ? document.documentElement.outerHTML.length : 0"
        view.evaluateJavaScript(js) { [self] result, _ in
            guard !self.finished else { return }
            let length = (result as? NSNumber)?.intValue ?? 0
            let stable = (length > 0 && length == lastLength) ? stableCount + 1 : 0
            let waited = Date().timeIntervalSince(started)
            if self.pastDeadline || (stable >= 2 && waited >= 0.8) {
                self.afterSettle()
            } else {
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { [self] in
                    self.poll(lastLength: length, stableCount: stable, started: started)
                }
            }
        }
    }

    private func afterSettle() {
        if scroll && !pastDeadline {
            scrollStep(0)
        } else {
            runScript()
        }
    }

    private func scrollStep(_ step: Int) {
        guard !finished, let view = webView else { return }
        let js = """
        (function () {
          window.scrollBy(0, window.innerHeight);
          var el = document.scrollingElement || document.documentElement;
          var height = el ? el.scrollHeight : 0;
          return (window.innerHeight + window.scrollY) >= (height - 2);
        })()
        """
        view.evaluateJavaScript(js) { [self] result, _ in
            guard !self.finished else { return }
            let atBottom = (result as? NSNumber)?.boolValue ?? true
            if atBottom || step + 1 >= 40 || self.pastDeadline {
                let pause = self.pastDeadline ? 0.0 : 0.5
                DispatchQueue.main.asyncAfter(deadline: .now() + pause) { [self] in
                    self.runScript()
                }
            } else {
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) { [self] in
                    self.scrollStep(step + 1)
                }
            }
        }
    }

    private func runScript() {
        guard !finished, let view = webView else { return }
        guard let script = script else {
            collect(result: nil, scriptError: nil)
            return
        }
        view.evaluateJavaScript(script) { [self] value, error in
            guard !self.finished else { return }
            if let error = error {
                self.collect(result: nil, scriptError: error.localizedDescription)
                return
            }
            self.collect(result: YomiPageJob.stringify(value), scriptError: nil)
        }
    }

    private static func stringify(_ value: Any?) -> String? {
        guard let value = value, !(value is NSNull) else { return nil }
        if let text = value as? String { return text }
        if JSONSerialization.isValidJSONObject(value),
           let data = try? JSONSerialization.data(withJSONObject: value, options: []) {
            return String(data: data, encoding: .utf8)
        }
        if let number = value as? NSNumber { return number.stringValue }
        return nil
    }

    private func collect(result: String?, scriptError: String?) {
        guard !finished, let view = webView else { return }
        let js = """
        JSON.stringify([
          document.documentElement ? document.documentElement.outerHTML : '',
          String(location.href || ''),
          String(document.title || '')
        ])
        """
        view.evaluateJavaScript(js) { [self] value, error in
            guard !self.finished else { return }
            var parts: [String] = []
            if let text = value as? String, let data = text.data(using: .utf8),
               let array = try? JSONSerialization.jsonObject(with: data, options: []) as? [Any] {
                parts = array.map { ($0 as? String) ?? "" }
            }
            let html = parts.count > 0 ? parts[0] : ""
            let finalUrl = parts.count > 1 ? parts[1] : ""
            let title = parts.count > 2 ? parts[2] : ""
            if !self.committed || html.isEmpty || finalUrl.isEmpty || finalUrl == "about:blank" {
                if let navError = self.navError {
                    self.fail("could not load the page: \(navError.localizedDescription)", "load")
                } else if let error = error {
                    self.fail("could not read the page: \(error.localizedDescription)", "load")
                } else {
                    self.fail("the page did not load in time", "timeout")
                }
                return
            }
            var data: PluginCallResultData = ["html": html, "finalUrl": finalUrl, "title": title]
            if let result = result {
                data["result"] = result
            }
            if let scriptError = scriptError {
                data["scriptError"] = scriptError
            }
            self.finish()
            self.call.resolve(data)
        }
    }

    private func fail(_ message: String, _ code: String) {
        guard !finished else { return }
        finish()
        call.reject(message, code)
    }

    private func finish() {
        guard !finished else { return }
        finished = true
        let done = onDone
        onDone = nil
        if let view = webView {
            if view.navigationDelegate === self {
                view.navigationDelegate = nil
            }
            done?(view, !crashed)
        }
        webView = nil
    }
}
