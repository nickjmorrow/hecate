import Foundation

/// A word-level diff, so a reworded rule shows only the words that moved.
public enum WordDiff {
    public enum Kind: Sendable { case same, added, removed }

    public struct Segment: Hashable, Sendable {
        public let text: String
        public let kind: Kind
    }

    public static func segments(from old: String, to new: String) -> [Segment] {
        let a = tokens(old)
        let b = tokens(new)
        // Longest-common-subsequence table, filled from the end.
        var lcs = Array(repeating: Array(repeating: 0, count: b.count + 1), count: a.count + 1)
        for i in stride(from: a.count - 1, through: 0, by: -1) {
            for j in stride(from: b.count - 1, through: 0, by: -1) {
                lcs[i][j] = a[i] == b[j] ? lcs[i + 1][j + 1] + 1 : max(lcs[i + 1][j], lcs[i][j + 1])
            }
        }
        var result: [Segment] = []
        func append(_ text: String, _ kind: Kind) {
            if let last = result.last, last.kind == kind {
                result[result.count - 1] = Segment(text: last.text + text, kind: kind)
            } else {
                result.append(Segment(text: text, kind: kind))
            }
        }
        var i = 0, j = 0
        while i < a.count, j < b.count {
            if a[i] == b[j] {
                append(a[i], .same); i += 1; j += 1
            } else if lcs[i + 1][j] >= lcs[i][j + 1] {
                append(a[i], .removed); i += 1
            } else {
                append(b[j], .added); j += 1
            }
        }
        while i < a.count { append(a[i], .removed); i += 1 }
        while j < b.count { append(b[j], .added); j += 1 }
        return coalesced(result)
    }

    /// Joins a run of removed and added words, broken only by shared spaces or tiny shared words,
    /// into one removed phrase then one added phrase, so a rewrite reads as two phrases, not confetti.
    static func coalesced(_ segments: [Segment]) -> [Segment] {
        var out: [Segment] = []
        var removed = "", added = ""
        var pendingSame: [Segment] = []

        func flushChange() {
            if !removed.isEmpty { out.append(Segment(text: removed, kind: .removed)) }
            if !added.isEmpty { out.append(Segment(text: added, kind: .added)) }
            removed = ""; added = ""
        }

        for segment in segments {
            switch segment.kind {
            case .removed, .added:
                // A short shared bit between changes belongs to both sides of the rewrite.
                for same in pendingSame { removed += same.text; added += same.text }
                pendingSame = []
                if segment.kind == .removed { removed += segment.text } else { added += segment.text }
            case .same:
                let inChange = !removed.isEmpty || !added.isEmpty
                if inChange && isBridge(segment.text) {
                    pendingSame.append(segment)
                } else {
                    flushChange()
                    out.append(contentsOf: pendingSame)
                    pendingSame = []
                    out.append(segment)
                }
            }
        }
        flushChange()
        out.append(contentsOf: pendingSame)
        return merged(out)
    }

    private static let maxBridgeWords = 2

    private static func isBridge(_ text: String) -> Bool {
        text.split(whereSeparator: \.isWhitespace).count <= maxBridgeWords
    }

    private static func merged(_ segments: [Segment]) -> [Segment] {
        segments.reduce(into: []) { acc, segment in
            if let last = acc.last, last.kind == segment.kind {
                acc[acc.count - 1] = Segment(text: last.text + segment.text, kind: segment.kind)
            } else {
                acc.append(segment)
            }
        }
    }

    /// Words and the whitespace between them, as separate tokens, so joining them gives the text back.
    static func tokens(_ text: String) -> [String] {
        var out: [String] = []
        var current = ""
        var currentIsSpace = false
        for ch in text {
            let isSpace = ch.isWhitespace
            if !current.isEmpty, isSpace != currentIsSpace {
                out.append(current)
                current = ""
            }
            current.append(ch)
            currentIsSpace = isSpace
        }
        if !current.isEmpty { out.append(current) }
        return out
    }
}
