import Foundation

/// Mirrors `RawNote` in web/src/notas/markdown-graph.ts. Only metadata and link targets cross into the
/// web view; note bodies are read to find links and then dropped.
struct RawNote: Encodable {
    struct Frontmatter: Encodable {
        var type: String?
        var created: String?
        var tags: [String]?
        var aliases: [String]?
    }
    let path: String
    let title: String
    let frontmatter: Frontmatter
    let links: [String]
    let fileCreatedAt: String?
    let fileUpdatedAt: String?
}

enum NotesScanner {
    static let maxNotes = 20_000
    /// The thumbnail in System Settings only needs a taste of the graph.
    static let previewMaxNotes = 1_500
    /// Bounds the walk when someone picks a huge folder (e.g. their whole home): files of any kind, and time.
    static let maxVisited = 200_000
    static let maxSeconds: TimeInterval = 20
    /// Several monitors start at once; they share one scan per process until it is this old.
    static let cacheSeconds: TimeInterval = 25 * 60

    /// Recursive: a stale bookmark is re-saved (which invalidates the cache) from inside a scan.
    private static let lock = NSRecursiveLock()
    private static var cached: (date: Date, preview: Bool, notes: [RawNote]?)?

    /// Scans the chosen folder, reusing a recent result; concurrent callers wait for the same scan.
    static func shared(preview: Bool) -> [RawNote]? {
        lock.lock(); defer { lock.unlock() }
        if let c = cached, Date().timeIntervalSince(c.date) < cacheSeconds, c.preview == preview || !c.preview {
            return c.notes
        }
        let notes = NotesFolder.withAccess { scan($0, limit: preview ? previewMaxNotes : maxNotes) }
        // Failures are not cached: a folder chosen a moment later must show up right away.
        cached = notes == nil ? nil : (Date(), preview, notes)
        return notes
    }

    /// Called when the user picks another folder.
    static func invalidate() {
        lock.lock(); cached = nil; lock.unlock()
    }
    /// Larger files are almost never notes (exports, logs); skip them instead of stalling the scan.
    static let maxBytes = 2_000_000
    static let skippedFolders: Set<String> = [".obsidian", ".git", ".trash", "node_modules", ".github"]

    private static let wikilink = try! NSRegularExpression(pattern: #"\[\[([^\]\n]+)\]\]"#)
    private static let mdlink = try! NSRegularExpression(pattern: #"\]\(([^)\s]+)\)"#)
    private static let iso = ISO8601DateFormatter()

    static func scan(_ root: URL, limit: Int = maxNotes) -> [RawNote] {
        let keys: [URLResourceKey] = [.isDirectoryKey, .isRegularFileKey, .isSymbolicLinkKey, .creationDateKey, .contentModificationDateKey, .fileSizeKey]
        let started = Date()
        var visited = 0
        guard let walker = FileManager.default.enumerator(at: root, includingPropertiesForKeys: keys, options: [.skipsPackageDescendants]) else { return [] }
        let base = root.standardizedFileURL.path
        var notes: [RawNote] = []
        while let url = walker.nextObject() as? URL, notes.count < limit {
            visited += 1
            if visited > maxVisited || Date().timeIntervalSince(started) > maxSeconds {
                diagnostic("notes scan stopped early after \(visited) entries")
                break
            }
            let values = try? url.resourceValues(forKeys: Set(keys))
            if values?.isDirectory == true {
                if skippedFolders.contains(url.lastPathComponent) { walker.skipDescendants() }
                continue
            }
            // Symlinks report their own size, not the target's: only read regular files.
            guard values?.isSymbolicLink != true, values?.isRegularFile == true,
                  url.pathExtension.lowercased() == "md", (values?.fileSize ?? 0) <= maxBytes,
                  let text = try? String(contentsOf: url, encoding: .utf8) else { continue }
            var relative = String(url.standardizedFileURL.path.dropFirst(base.count))
            if relative.hasPrefix("/") { relative.removeFirst() }
            relative = String(relative.dropLast(3)) // ".md"
            notes.append(parse(text, path: relative, created: values?.creationDate, updated: values?.contentModificationDate))
        }
        return notes
    }

    static func parse(_ text: String, path: String, created: Date?, updated: Date?) -> RawNote {
        let (fields, body) = frontmatter(text)
        let ns = body as NSString
        let range = NSRange(location: 0, length: ns.length)
        var links = wikilink.matches(in: body, range: range).map { ns.substring(with: $0.range(at: 1)) }
        links += mdlink.matches(in: body, range: range).map { ns.substring(with: $0.range(at: 1)) }
        let heading = body.split(separator: "\n", omittingEmptySubsequences: true)
            .first { $0.hasPrefix("# ") }.map { String($0.dropFirst(2)).trimmingCharacters(in: .whitespaces) }
        let name = (path as NSString).lastPathComponent
        return RawNote(
            path: path,
            title: fields.scalar("title") ?? heading ?? name,
            frontmatter: .init(type: fields.scalar("type"), created: fields.scalar("created") ?? fields.scalar("date"),
                               tags: fields.list("tags"), aliases: fields.list("aliases")),
            links: links,
            fileCreatedAt: created.map(iso.string(from:)),
            fileUpdatedAt: updated.map(iso.string(from:)))
    }

    /// Minimal YAML subset: `key: value`, `key: [a, b]` and block lists (`- a`). Enough for notes.
    struct Fields {
        var values: [String: [String]] = [:]
        func scalar(_ key: String) -> String? { values[key]?.first.flatMap { $0.isEmpty ? nil : $0 } }
        func list(_ key: String) -> [String]? { values[key].flatMap { $0.isEmpty ? nil : $0 } }
    }

    static func frontmatter(_ text: String) -> (Fields, String) {
        var lines = text.components(separatedBy: "\n")
        guard lines.first?.trimmingCharacters(in: .whitespacesAndNewlines) == "---",
              let end = lines.dropFirst().firstIndex(where: { $0.trimmingCharacters(in: .whitespacesAndNewlines) == "---" }) else {
            return (Fields(), text)
        }
        var fields = Fields()
        var current: String?
        for raw in lines[1..<end] {
            let line = raw.trimmingCharacters(in: .whitespaces)
            if line.hasPrefix("- "), let key = current {
                fields.values[key, default: []].append(clean(String(line.dropFirst(2))))
                continue
            }
            guard let colon = line.firstIndex(of: ":") else { continue }
            let key = line[..<colon].trimmingCharacters(in: .whitespaces).lowercased()
            let value = line[line.index(after: colon)...].trimmingCharacters(in: .whitespaces)
            current = key
            if value.hasPrefix("["), value.hasSuffix("]") {
                fields.values[key] = value.dropFirst().dropLast().split(separator: ",").map { clean(String($0)) }.filter { !$0.isEmpty }
            } else {
                fields.values[key] = value.isEmpty ? [] : [clean(value)]
            }
        }
        lines.removeSubrange(0...end)
        return (fields, lines.joined(separator: "\n"))
    }

    private static func clean(_ value: String) -> String {
        value.trimmingCharacters(in: CharacterSet(charactersIn: " \"'#"))
    }
}
