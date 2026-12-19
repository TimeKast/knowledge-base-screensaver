import AppKit
import ScreenSaver

/// Appends a line to Caches/KnowledgeBase/diagnostics.log inside the sandbox container, readable from
/// outside at ~/Library/Containers/com.apple.ScreenSaver.Engine.legacyScreenSaver/Data/Library/Caches/.
/// Only counts and states are written, never note names or contents.
func diagnostic(_ line: String) {
    protectorLog.notice("\(line, privacy: .public)")
    guard let caches = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first else { return }
    let dir = caches.appendingPathComponent("KnowledgeBase", isDirectory: true)
    try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    let file = dir.appendingPathComponent("diagnostics.log")
    let entry = "\(ISO8601DateFormatter().string(from: Date())) \(line)\n"
    if let handle = try? FileHandle(forWritingTo: file) {
        handle.seekToEndOfFile(); handle.write(Data(entry.utf8)); try? handle.close()
    } else {
        try? Data(entry.utf8).write(to: file)
    }
}

/// Cocoa error descriptions embed file names; diagnostics keep only the domain and code.
func describe(_ error: Error) -> String {
    let ns = error as NSError
    return "\(ns.domain)#\(ns.code)"
}

/// The user's notes folder. legacyScreenSaver is sandboxed: it may only read a folder the user picked
/// in an open panel, remembered as a security-scoped bookmark in the module's defaults.
enum NotesFolder {
    private static let bookmarkKey = "notesFolderBookmark"
    private static let pathKey = "notesFolderPath"
    private static var defaults: ScreenSaverDefaults? { ScreenSaverDefaults(forModuleWithName: ProtectorConfig.suiteName) }

    /// Path shown in the Options sheet; nil when no folder was chosen yet.
    static var displayPath: String? { defaults?.string(forKey: pathKey) }

    static func save(_ url: URL) throws {
        let data = try url.bookmarkData(options: [.withSecurityScope, .securityScopeAllowOnlyReadAccess],
                                        includingResourceValuesForKeys: nil, relativeTo: nil)
        guard let d = defaults else { return }
        d.set(data, forKey: bookmarkKey)
        d.set((url.path as NSString).abbreviatingWithTildeInPath, forKey: pathKey)
        d.synchronize()
        NotesScanner.invalidate()
        diagnostic("notes folder saved (\(data.count) bytes)")
    }

    /// Runs `body` with read access to the folder; returns nil when there is no usable bookmark.
    static func withAccess<T>(_ body: (URL) throws -> T) -> T? {
        guard let data = defaults?.data(forKey: bookmarkKey) else { diagnostic("notes folder: none chosen"); return nil }
        var stale = false
        do {
            let url = try URL(resolvingBookmarkData: data, options: [.withSecurityScope], relativeTo: nil, bookmarkDataIsStale: &stale)
            guard url.startAccessingSecurityScopedResource() else {
                diagnostic("notes folder: startAccessingSecurityScopedResource failed")
                return nil
            }
            defer { url.stopAccessingSecurityScopedResource() }
            if stale { try? save(url) }
            return try body(url)
        } catch {
            diagnostic("notes folder unavailable: \(describe(error))")
            return nil
        }
    }

    /// Asks for a folder. Returns true when one was chosen and saved.
    static func choose(attachedTo window: NSWindow?, completion: @escaping (Bool) -> Void) {
        let panel = NSOpenPanel()
        panel.canChooseDirectories = true
        panel.canChooseFiles = false
        panel.allowsMultipleSelection = false
        panel.prompt = "Usar esta carpeta"
        panel.message = "Elige la carpeta con tus notas en Markdown (por ejemplo, tu bóveda de Obsidian)."
        let finish: (NSApplication.ModalResponse) -> Void = { response in
            guard response == .OK, let url = panel.url else { completion(false); return }
            do { try save(url); completion(true) } catch {
                diagnostic("notes folder bookmark failed: \(describe(error))")
                completion(false)
            }
        }
        if let window { panel.beginSheetModal(for: window, completionHandler: finish) } else { finish(panel.runModal()) }
    }
}

/// Optional activity feed (agent health + events) served by Bob or any compatible source; see
/// web/src/notas/activity.ts. The token is read-only and scoped to this feed.
enum ActivitySource {
    private static var defaults: ScreenSaverDefaults? { ScreenSaverDefaults(forModuleWithName: ProtectorConfig.suiteName) }
    static let maxBytes = 2_000_000
    static let timeout: TimeInterval = 15

    static var url: String { defaults?.string(forKey: "activityURL") ?? "" }
    static var token: String { defaults?.string(forKey: "activityToken") ?? "" }

    static func save(url: String, token: String) {
        guard let d = defaults else { return }
        d.set(url.trimmingCharacters(in: .whitespacesAndNewlines), forKey: "activityURL")
        d.set(token.trimmingCharacters(in: .whitespacesAndNewlines), forKey: "activityToken")
        d.synchronize()
    }

    /// HTTPS only (plain HTTP just for loopback testing), so the token never travels in clear text.
    static func endpoint() -> URL? {
        guard let parsed = URL(string: url), let scheme = parsed.scheme?.lowercased(), let host = parsed.host else { return nil }
        if scheme == "https" { return parsed }
        return scheme == "http" && (host == "127.0.0.1" || host == "localhost") ? parsed : nil
    }

    /// Blocking fetch for the scanner's background queue; nil when unset, unreachable or invalid.
    static func fetch() -> String? {
        guard let endpoint = endpoint() else { return nil }
        var request = URLRequest(url: endpoint, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: timeout)
        if !token.isEmpty { request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
        let done = DispatchSemaphore(value: 0)
        var body: String?
        URLSession.shared.dataTask(with: request) { data, response, error in
            defer { done.signal() }
            let status = (response as? HTTPURLResponse)?.statusCode ?? 0
            if let error { diagnostic("activity feed failed: \(describe(error))"); return }
            guard status == 200, let data, data.count <= maxBytes else { diagnostic("activity feed status \(status)"); return }
            body = String(data: data, encoding: .utf8)
        }.resume()
        _ = done.wait(timeout: .now() + timeout + 2)
        return body
    }
}
