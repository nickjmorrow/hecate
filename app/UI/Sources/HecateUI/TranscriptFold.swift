import Foundation

/// Which of a project's older messages (from before it had its own orchestrator) show open and which stay behind
/// "Show earlier". A project with work but no newer turns must not open looking empty.
enum TranscriptFold {
    /// Older items shown open when newer turns follow them.
    static let openWithTurns = 3
    /// Older items shown open when nothing newer exists (all of them when there are few).
    static let openAlone = 5

    /// How many of the newest `count` older items are open.
    static func openCount(items count: Int, hasTurns: Bool) -> Int {
        min(count, hasTurns ? openWithTurns : openAlone)
    }

    /// Splits `items` (oldest first) into the folded earlier ones and the open latest ones.
    static func split<T>(_ items: [T], hasTurns: Bool) -> (earlier: [T], open: [T]) {
        let open = openCount(items: items.count, hasTurns: hasTurns)
        return (Array(items.dropLast(open)), Array(items.suffix(open)))
    }

    /// The label of the control above the folded items.
    static func label(earlier count: Int, expanded: Bool) -> String {
        expanded ? "Hide earlier (\(count))" : "Show earlier (\(count))"
    }
}

/// When an approval shows its exact command in a code box: only when it says something the title doesn't.
enum ApprovalCommandText {
    static func shown(command: String?, title: String) -> String? {
        guard let command, !command.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
        let squash = { (s: String) in s.split(whereSeparator: \.isWhitespace).joined(separator: " ") }
        return squash(command) == squash(title) ? nil : command
    }
}
