import Foundation
import WebKit

/// Things shared by the image handler and the native plugin.
enum YomiShared {
    /// Desktop Safari, so sites serve the same desktop markup the app's parsers expect.
    static let userAgent =
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15"

    /// Session for pictures shown in the app: cached so covers are not downloaded twice.
    static let imageSession: URLSession = {
        let config = URLSessionConfiguration.default
        let cacheDir = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first?
            .appendingPathComponent("yomi-images", isDirectory: true)
        config.urlCache = URLCache(memoryCapacity: 20 * 1024 * 1024,
                                   diskCapacity: 200 * 1024 * 1024,
                                   directory: cacheDir)
        config.requestCachePolicy = .returnCacheDataElseLoad
        config.timeoutIntervalForRequest = 30
        config.timeoutIntervalForResource = 90
        config.httpMaximumConnectionsPerHost = 6
        return URLSession(configuration: config)
    }()

    /// Session for saving pictures: never served from or written to the cache.
    static let saveSession: URLSession = {
        let config = URLSessionConfiguration.default
        config.urlCache = nil
        config.requestCachePolicy = .reloadIgnoringLocalCacheData
        config.timeoutIntervalForRequest = 30
        config.timeoutIntervalForResource = 120
        config.httpMaximumConnectionsPerHost = 6
        return URLSession(configuration: config)
    }()

    /// Serial queue for all disk work under the saved folder.
    static let io = DispatchQueue(label: "app.yomi.reader.files", qos: .userInitiated)

    private static var madeRoot: URL?

    /// `<Application Support>/saved`, created on first use and kept out of iCloud backup (tried again next time if it
    /// couldn't be made, for example while the phone was full).
    static var savedRoot: URL? {
        if let made = madeRoot { return made }
        let fm = FileManager.default
        guard let support = try? fm.url(for: .applicationSupportDirectory, in: .userDomainMask,
                                        appropriateFor: nil, create: true) else { return nil }
        var root = support.appendingPathComponent("saved", isDirectory: true)
        do {
            try fm.createDirectory(at: root, withIntermediateDirectories: true, attributes: nil)
        } catch {
            return nil
        }
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try? root.setResourceValues(values)
        madeRoot = root.standardizedFileURL
        return madeRoot
    }

    /// Maps a relative path from JS to a file URL inside the saved folder.
    /// Rejects empty paths (unless `allowRoot`), absolute paths, `..`, backslashes and NULs.
    static func savedURL(_ relative: String, allowRoot: Bool = false) -> URL? {
        guard let root = savedRoot else { return nil }
        if relative.isEmpty {
            return allowRoot ? root : nil
        }
        if relative.hasPrefix("/") || relative.contains("..") || relative.contains("\\") || relative.contains("\u{0}") {
            return nil
        }
        let parts = relative.split(separator: "/", omittingEmptySubsequences: true)
        if parts.isEmpty {
            return allowRoot ? root : nil
        }
        var url = root
        for part in parts {
            if part == "." { return nil }
            url.appendPathComponent(String(part))
        }
        url = url.standardizedFileURL
        let rootPath = root.path.hasSuffix("/") ? root.path : root.path + "/"
        guard url.path.hasPrefix(rootPath) else { return nil }
        return url
    }

    /// Accepts only absolute http(s) URLs with a host.
    static func webURL(_ text: String?) -> URL? {
        guard let text = text, !text.isEmpty, let url = URL(string: text),
              let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "https",
              let host = url.host, !host.isEmpty else { return nil }
        return url
    }

    static func pictureRequest(_ url: URL, referer: String?, cachePolicy: URLRequest.CachePolicy) -> URLRequest {
        var request = URLRequest(url: url, cachePolicy: cachePolicy, timeoutInterval: 30)
        request.httpMethod = "GET"
        request.setValue(userAgent, forHTTPHeaderField: "User-Agent")
        request.setValue("image/*,*/*", forHTTPHeaderField: "Accept")
        if let ref = webURL(referer) {
            request.setValue(ref.absoluteString, forHTTPHeaderField: "Referer")
        }
        return request
    }

    private static func matches(_ bytes: [UInt8], at offset: Int, _ expected: [UInt8]) -> Bool {
        guard offset >= 0, bytes.count >= offset + expected.count else { return false }
        for index in 0..<expected.count where bytes[offset + index] != expected[index] {
            return false
        }
        return true
    }

    /// Picture type from the first bytes, or nil if the data is not a known picture.
    static func pictureMime(_ data: Data) -> String? {
        let bytes = [UInt8](data.prefix(32))
        if matches(bytes, at: 0, [0xFF, 0xD8, 0xFF]) { return "image/jpeg" }
        if matches(bytes, at: 0, [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]) { return "image/png" }
        if matches(bytes, at: 0, [0x47, 0x49, 0x46, 0x38]) { return "image/gif" }
        if matches(bytes, at: 0, [0x52, 0x49, 0x46, 0x46]) && matches(bytes, at: 8, [0x57, 0x45, 0x42, 0x50]) {
            return "image/webp"
        }
        if matches(bytes, at: 4, [0x66, 0x74, 0x79, 0x70]), bytes.count >= 12 { // "ftyp"
            let brand = String(bytes: bytes[8..<12], encoding: .ascii) ?? ""
            if brand == "avif" || brand == "avis" { return "image/avif" }
            if ["heic", "heix", "heim", "heis", "hevc", "hevx", "mif1", "msf1"].contains(brand) { return "image/heic" }
        }
        if matches(bytes, at: 0, [0x42, 0x4D]) && bytes.count >= 14 { return "image/bmp" }
        return nil
    }

    static func isOutOfSpace(_ error: Error) -> Bool {
        let nsError = error as NSError
        if nsError.domain == NSCocoaErrorDomain && nsError.code == CocoaError.fileWriteOutOfSpace.rawValue {
            return true
        }
        if nsError.domain == NSPOSIXErrorDomain && nsError.code == Int(ENOSPC) {
            return true
        }
        if let underlying = nsError.userInfo[NSUnderlyingErrorKey] as? NSError {
            return isOutOfSpace(underlying)
        }
        return false
    }
}

/// Serves pictures to the main web view:
///   yomi-img://remote/?u=<url>&r=<referer>  fetched natively with the referer the site wants
///   yomi-img://saved/<relative path>         read from <Application Support>/saved
/// WebKit calls start/stop on the main thread; all state here is touched only on main.
final class YomiImageHandler: NSObject, WKURLSchemeHandler {
    private var active = Set<ObjectIdentifier>()
    private var stopped = Set<ObjectIdentifier>()
    private var running: [ObjectIdentifier: URLSessionDataTask] = [:]

    func webView(_ webView: WKWebView, start urlSchemeTask: WKURLSchemeTask) {
        let key = ObjectIdentifier(urlSchemeTask as AnyObject)
        guard let url = urlSchemeTask.request.url else {
            urlSchemeTask.didFailWithError(URLError(.badURL))
            return
        }
        let host = (url.host ?? "").lowercased()
        if host == "remote" {
            startRemote(urlSchemeTask, key: key, url: url)
        } else if host == "saved" {
            startSaved(urlSchemeTask, key: key, url: url)
        } else {
            urlSchemeTask.didFailWithError(URLError(.unsupportedURL))
        }
    }

    func webView(_ webView: WKWebView, stop urlSchemeTask: WKURLSchemeTask) {
        let key = ObjectIdentifier(urlSchemeTask as AnyObject)
        guard active.contains(key) else { return }
        stopped.insert(key)
        if let task = running.removeValue(forKey: key) {
            task.cancel()
        }
    }

    // MARK: - Remote

    private func startRemote(_ schemeTask: WKURLSchemeTask, key: ObjectIdentifier, url: URL) {
        let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
        let target = items.first(where: { $0.name == "u" })?.value
        let referer = items.first(where: { $0.name == "r" })?.value
        guard let remote = YomiShared.webURL(target) else {
            schemeTask.didFailWithError(URLError(.unsupportedURL))
            return
        }
        let request = YomiShared.pictureRequest(remote, referer: referer, cachePolicy: .returnCacheDataElseLoad)
        active.insert(key)
        let task = YomiShared.imageSession.dataTask(with: request) { [weak self] data, response, error in
            DispatchQueue.main.async {
                guard let self = self else { return }
                if let error = error {
                    self.fail(schemeTask, key: key, error: error)
                    return
                }
                guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode),
                      let data = data, !data.isEmpty else {
                    self.fail(schemeTask, key: key, error: URLError(.badServerResponse))
                    return
                }
                var mime = "application/octet-stream"
                if let given = http.mimeType?.lowercased(), given.hasPrefix("image/") {
                    mime = given
                } else if let sniffed = YomiShared.pictureMime(data) {
                    mime = sniffed
                } else if let given = http.mimeType, !given.isEmpty {
                    mime = given
                }
                self.succeed(schemeTask, key: key, data: data, mime: mime)
            }
        }
        running[key] = task
        task.resume()
    }

    // MARK: - Saved

    private func startSaved(_ schemeTask: WKURLSchemeTask, key: ObjectIdentifier, url: URL) {
        var relative = url.path
        if relative.hasPrefix("/") {
            relative.removeFirst()
        }
        guard let fileURL = YomiShared.savedURL(relative) else {
            schemeTask.didFailWithError(URLError(.fileDoesNotExist))
            return
        }
        active.insert(key)
        YomiShared.io.async { [weak self] in
            let data = try? Data(contentsOf: fileURL, options: .mappedIfSafe)
            DispatchQueue.main.async {
                guard let self = self else { return }
                guard let data = data, !data.isEmpty else {
                    self.fail(schemeTask, key: key, error: URLError(.fileDoesNotExist))
                    return
                }
                let mime = YomiShared.pictureMime(data) ?? "application/octet-stream"
                self.succeed(schemeTask, key: key, data: data, mime: mime)
            }
        }
    }

    // MARK: - Finishing (main thread only)

    /// Returns true if the task may still be answered, and forgets it either way.
    private func take(_ key: ObjectIdentifier) -> Bool {
        running.removeValue(forKey: key)
        guard active.remove(key) != nil else { return false }
        if stopped.remove(key) != nil { return false }
        return true
    }

    private func fail(_ schemeTask: WKURLSchemeTask, key: ObjectIdentifier, error: Error) {
        guard take(key) else { return }
        schemeTask.didFailWithError(error)
    }

    private func succeed(_ schemeTask: WKURLSchemeTask, key: ObjectIdentifier, data: Data, mime: String) {
        guard take(key) else { return }
        guard let url = schemeTask.request.url else {
            schemeTask.didFailWithError(URLError(.badURL))
            return
        }
        let headers = [
            "Content-Type": mime,
            "Content-Length": String(data.count),
            "Access-Control-Allow-Origin": "*",
            "Cache-Control": "max-age=31536000"
        ]
        guard let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: headers) else {
            schemeTask.didFailWithError(URLError(.badServerResponse))
            return
        }
        schemeTask.didReceive(response)
        schemeTask.didReceive(data)
        schemeTask.didFinish()
    }
}
