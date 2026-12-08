import Foundation

/// Relative times as Juice writes them (design/juice/status.html, updates.html): "Just now", "12 min ago",
/// "3 hours ago", "Yesterday", "41 days ago". One place, so every screen in look A words them alike.
enum AgoA {
    /// The phone header's short form: "13h ago".
    static func short(_ date: Date, now: Date = .now) -> String {
        let s = max(0, now.timeIntervalSince(date))
        switch s {
        case ..<60: return "Just now"
        case ..<3600: return "\(Int(s / 60))m ago"
        case ..<86400: return "\(Int(s / 3600))h ago"
        case ..<172_800: return "Yesterday"
        default: return "\(Int(s / 86400))d ago"
        }
    }

    static func text(_ date: Date, now: Date = .now) -> String {
        let s = max(0, now.timeIntervalSince(date))
        switch s {
        case ..<60: return "Just now"
        case ..<3600: return "\(Int(s / 60)) min ago"
        case ..<86400:
            let h = Int(s / 3600)
            return h == 1 ? "1 hour ago" : "\(h) hours ago"
        case ..<172_800: return "Yesterday"
        default: return "\(Int(s / 86400)) days ago"
        }
    }
}
