import Foundation
import SharedUI

/// Words, symbols and tones for what the hub reports. Color never carries meaning alone: every chip has a word and a symbol.
public extension ProjectState {
    var label: String {
        switch self {
        case .idle: "Idle"
        case .queued: "Queued"
        case .working: "Working"
        case .waiting: "Waiting on you"
        case .checking: "Checking"
        case .done: "Done"
        case .failed: "Failed"
        case .paused: "Paused"
        case .stuck: "Stuck"
        case .stopped: "Stopped"
        case .capped: "Hit a limit"
        }
    }

    var symbol: String {
        switch self {
        case .idle: "moon.zzz"
        case .queued: "clock"
        case .working: "hammer"
        case .waiting: "exclamationmark.bubble"
        case .checking: "checklist"
        case .done: "checkmark.circle"
        case .failed: "xmark.octagon"
        case .paused: "pause.circle"
        case .stuck: "exclamationmark.triangle"
        case .stopped: "stop.circle"
        case .capped: "gauge.with.needle"
        }
    }

    var tone: Chip.Tone {
        switch self {
        case .idle, .queued, .paused, .stopped: .neutral
        case .working: .info
        case .checking: .accent
        case .waiting, .stuck, .capped: .warning
        case .done: .done
        case .failed: .danger
        }
    }

    /// Whether a session is running for it right now.
    var isLive: Bool { self == .working || self == .waiting || self == .checking }

    /// Whether its last task ended without finishing, so it can be run again.
    var canRetry: Bool { self == .failed || self == .stopped || self == .paused || self == .capped }
}

/// The Mac footer's usage lines. Runs on his Claude subscription, so the plan's own windows come first; with none known,
/// what Hecate measured this month; a dollar figure only for API-key spend, labelled as that.
public enum UsageFooter {
    /// "Plan · 5h 23% · week 41%", or nil when neither window is known.
    public static func plan(_ p: Board.PlanUse?) -> String? {
        guard let p else { return nil }
        var parts = ["Plan"]
        if let v = p.fiveHourPct { parts.append("5h \(Int(v.rounded()))%") }
        if let v = p.sevenDayPct { parts.append("week \(Int(v.rounded()))%") }
        return parts.count > 1 ? parts.joined(separator: " · ") : nil
    }

    /// "This month: 1.2M tokens · 34 sessions (subscription)", or nil when nothing was measured.
    public static func measured(_ m: Board.PlanMonth?) -> String? {
        guard let m, m.tokens > 0 || m.sessions > 0 else { return nil }
        return "This month: \(tokens(m)) tokens · \(m.sessions) \(m.sessions == 1 ? "session" : "sessions") (subscription)"
    }

    /// "1.2M", "34k" or "900": the month's measured tokens.
    private static func tokens(_ m: Board.PlanMonth) -> String {
        m.tokens >= 1_000_000 ? String(format: "%.1fM", Double(m.tokens) / 1_000_000)
            : m.tokens >= 1000 ? String(format: "%.0fk", Double(m.tokens) / 1000) : "\(m.tokens)"
    }

    /// "API key $1.20 / $25.00", only when API-key spend this month is above zero.
    public static func api(_ s: Board.Spend) -> String? {
        s.monthUsd > 0 ? "API key \(Money.usd(s.monthUsd)) / \(Money.usd(s.monthCapUsd))" : nil
    }

    /// The footer's lines, top to bottom: the plan's windows, else what was measured; then the API key's, if it paid.
    public static func lines(_ s: Board.Spend) -> [String] {
        [plan(s.plan) ?? measured(s.planMonth), api(s)].compactMap { $0 }
    }

    /// The same lines on one line, for the iPhone's headers; nil when there is nothing to say.
    public static func headline(_ s: Board.Spend) -> String? {
        let all = lines(s)
        return all.isEmpty ? nil : all.joined(separator: " · ")
    }

    /// The Board's word on spend, short enough for its toolbar subtitle and labelled as Costs labels its bar: "API key
    /// $4.12 this month" while the API key has paid, else the plan's windows, else the month's measured use ("Plan 1.2M
    /// tokens this month"); nil only when nothing was measured. The hub sends no day's total (its recent list holds only
    /// the latest sessions), so the month's figure stands in for the design's "today".
    public static func short(_ s: Board.Spend) -> String? {
        if s.monthUsd > 0 { return "API key \(Money.usd(s.monthUsd)) this month" }
        if let p = plan(s.plan) { return p }
        guard let m = s.planMonth, m.tokens > 0 || m.sessions > 0 else { return nil }
        return "Plan \(tokens(m)) tokens this month"
    }

    /// The gauge's figure, as short as Claude Code's own: "$1.20 of $25" while the API key has paid, else the plan's
    /// 5-hour window ("5h 23%"), else the month's measured tokens ("1.2M tokens"); nil when nothing is known.
    public static func compact(_ s: Board.Spend) -> String? {
        if s.monthUsd > 0 { return "\(Money.usd(s.monthUsd)) of \(Money.usd(s.monthCapUsd))" }
        if let v = s.plan?.fiveHourPct { return "5h \(Int(v.rounded()))%" }
        if let v = s.plan?.sevenDayPct { return "week \(Int(v.rounded()))%" }
        guard let m = s.planMonth, m.tokens > 0 else { return nil }
        return "\(tokens(m)) tokens"
    }

    /// The gauge's figure, never empty: `compact`, or "Usage unknown" with no board yet or nothing measured.
    public static let unknown = "Usage unknown"
    public static func figure(_ s: Board.Spend?) -> String { s.flatMap(compact) ?? unknown }

    /// How full the usage bar is: the API key's cap while it has paid, else the plan's 5-hour window; nil when neither is known.
    public static func fill(_ s: Board.Spend) -> Double? {
        let f = s.monthUsd > 0 ? (s.monthCapUsd > 0 ? s.monthUsd / s.monthCapUsd : 0) : s.plan?.fiveHourPct.map { $0 / 100 }
        return f.map { min(1, max(0, $0)) }
    }
}

/// The Board's toolbar subtitle (window-b.html): "4 open questions · 2 working · API key $4.12 this month".
public enum BoardSubtitle {
    public static func text(_ board: Board) -> String {
        let questions = board.questions?.count ?? 0
        let working = board.projects.filter { $0.state == .working || $0.state == .checking }.count
        let parts: [String?] = [
            questions > 0 ? (questions == 1 ? "1 open question" : "\(questions) open questions") : nil,
            working > 0 ? "\(working) working" : nil,
            UsageFooter.short(board.spend),
        ]
        let shown = parts.compactMap { $0 }
        return shown.isEmpty ? "Nothing open" : shown.joined(separator: " · ")
    }
}

/// The SF Symbols that stand for Hecate's places and actions, one meaning each, on the Mac and the iPhone alike (polish
/// batch D, finding 27). The iPhone's shell (batch E) takes its tab bar, More rows and toolbar symbols from here too.
public enum AppSymbol {
    /// The orchestrator: points joined into one plan. Only the orchestrator uses it.
    public static let orchestrator = "point.3.connected.trianglepath.dotted"
    public static let board = "square.grid.2x2"
    public static let inbox = "tray"
    public static let ideas = "lightbulb"
    public static let schedules = "calendar"
    public static let work = "checkmark.square"
    public static let costs = "dollarsign.circle"
    public static let how = "questionmark.circle"
    /// A chat of his own, not tied to a project.
    public static let chat = "bubble.left"
    /// Every conversation: the iPhone's Chats tab (the orchestrator, the projects and their workers).
    public static let chats = "bubble.left.and.bubble.right"
    /// More places or actions than fit: the iPhone's More tab and a screen's ⋯ menu. Not the bare "ellipsis", which
    /// the conversation's "Thinking…" line uses.
    public static let more = "ellipsis.circle"
    /// A note that explains something.
    public static let info = "info.circle"
    /// A project, named beside it (a notice's source line).
    public static let project = "folder"
    /// Starts something new (a chat, a schedule).
    public static let new = "plus"
    public static let filter = "line.3.horizontal.decrease"
    /// Back to the orchestrator from a project's chat.
    public static let back = "chevron.backward"
}

public enum Money {
    /// "$0.42", "$12.00"; anything above zero but under half a cent reads "<$0.01" so it never looks free.
    public static func usd(_ value: Double) -> String {
        if value > 0, value < 0.005 { return "<$0.01" }
        return String(format: "$%.2f", value)
    }

    /// "$0.42 of $25.00".
    public static func of(_ spent: Double, cap: Double?) -> String {
        guard let cap else { return usd(spent) }
        return "\(usd(spent)) of \(usd(cap))"
    }
}

/// One line for an event in a project's activity list.
public enum EventText {
    /// The dot's colour in B1's activity list: what needs you in amber, your answers and the agent's work in blue,
    /// passes and finishes in green, failures in red.
    public static func tone(_ e: HubEvent) -> Chip.Tone {
        switch e.kind {
        case "inbox_opened", "task_sent_back", "budget_blocked", "plan_limited", "task_capped", "agent_problem": .warning
        case "inbox_answered", "tool_use", "assistant_text", "session_started": .info
        case "verdict": e.data["result"]?.string == "pass" ? .done : .danger
        case "task_done", "ship_done", "landed": .done
        case "task_failed", "tool_denied", "ship_failed", "ship_refused": .danger
        case "ship_started": .accent
        case "user_message": .info
        case "verify_started": .accent
        default: .neutral
        }
    }

    /// A session's start (the model, why, and which credential pays) and the plan's limit.
    static func sessionLine(_ e: HubEvent) -> (title: String, detail: String?)? {
        let d = e.data
        switch e.kind {
        case "session_started":
            // The model it ran on, and for Automatic why and what decided it: "Haiku 5.5 · Haiku: a small edit (rules)".
            let why = d["why"]?.string.map { w in d["engine"]?.string.map { "\(w) (\($0))" } ?? w }
            let model = [d["model"]?.string.map { ModelName.display($0) }, why, PaidBy.words(d["paidBy"]?.string)].compactMap { $0 }.joined(separator: " · ")
            return ((d["resumed"] == .bool(true)) ? "Session resumed" : "Session started", model.isEmpty ? nil : model)
        case "plan_limited":
            return ("Your Claude plan reached its limit", (d["fallback"] == .bool(true)) ? "Carrying on with the API key, under your caps" : "There is no API key to carry on with")
        default:
            return nil
        }
    }

    /// A ship's start and end, in plain words.
    static func shipLine(_ e: HubEvent) -> (title: String, detail: String?)? {
        let d = e.data
        switch e.kind {
        case "ship_started": return ((d["trigger"]?.string == "auto") ? "Shipping on its own" : "Shipping", d["note"]?.string)
        case "ship_done": return ("Shipped", d["note"]?.string ?? d["summary"]?.string)
        case "ship_failed": return ("Ship failed", d["note"]?.string ?? d["reason"]?.string)
        case "ship_refused": return ("Ship refused", d["note"]?.string ?? d["reason"]?.string)
        default: return nil
        }
    }

    public static func line(_ e: HubEvent) -> (title: String, detail: String?) {
        let d = e.data
        let role = d["role"]?.string == "verifier" ? "Verifier" : "Agent"
        if let line = sessionLine(e) ?? shipLine(e) { return line }
        switch e.kind {
        case "task_queued": return ("Task queued", d["brief"]?.string)
        case "task_claimed": return ("Task started", nil)
        case "assistant_text": return ("\(role) said", d["text"]?.string)
        case "tool_use": return ("\(role) used \(d["name"]?.string ?? "a tool")", d["summary"]?.string)
        case "inbox_opened": return (d["kind"]?.string == "approval" ? "Asked for approval" : "Asked you", d["title"]?.string)
        case "inbox_answered":
            // Nobody answered before the orchestrator's time: Hecate went ahead with the suggestion, which is not his answer.
            if d["wentAhead"] == .bool(true) { return ("Went ahead with the suggestion (no answer in time)", d["answer"]?.string) }
            return ((d["usedDefault"] == .bool(true)) ? "Answered with the suggestion" : "You answered", d["answer"]?.string)
        case "tool_denied": return ("Refused \(d["name"]?.string ?? "a tool")", nil)
        case "session_result":
            // What it cost and who paid: on the plan the figure is the same use valued at API prices, not money spent.
            let cost = d["costUsd"]?.number.map { usd in
                switch d["paidBy"]?.string {
                case "api": "\(Money.usd(usd)) on the API key"
                case "plan": "\(Money.usd(usd)) at API prices, on your plan"
                case "local": "$0 on your local model"
                default: Money.usd(usd)
                }
            }
            let cut = (d["planLimited"] == .bool(true)) ? "stopped at your plan's limit" : nil
            return ("\(role) session ended", [d["subtype"]?.string, cost, cut].compactMap { $0 }.joined(separator: " · "))
        case "verify_started": return ("Independent check started", nil)
        case "verdict": return (d["result"]?.string == "pass" ? "Check passed" : "Check failed", d["text"]?.string)
        case "task_sent_back": return ("Sent back", d["reason"]?.string)
        // A task on Hecate's own code also says where its work went (merged, or waiting on a branch).
        case "task_done":
            let said = [d["summary"]?.string, d["landNote"]?.string].compactMap(\.self)
            return ("Done", said.isEmpty ? nil : said.joined(separator: "\n"))
        // A chat's work came into his folder. Files that landed on his setting, not his OK, are named in the note.
        case "landed": return ("Landed", d["note"]?.string)
        case "task_failed": return ("Failed", d["reason"]?.string)
        case "budget_blocked": return ("Stopped by the spend cap", d["reason"]?.string)
        case "user_message": return ("You said", d["text"]?.string)
        case "tool_result": return ((d["isError"] == .bool(true)) ? "Tool failed" : "Tool result", d["text"]?.string)
        case "task_stopped": return ("Stopped", d["reason"]?.string)
        case "task_result": return (d["status"]?.string == "passed" ? "Result: passed" : "Result: failed", d["summary"]?.string)
        case "check_files_changed": return ("Changed the check's own files", d["text"]?.string)
        case "task_waiting": return ("Waiting for you", "The agent's run ended; your answer picks it up where it was.")
        case "task_interrupted": return ("Interrupted", "Hecate restarted mid-task; the agent picks it up where it was.")
        case "message_unsent": return ("Not sent", "The task stopped before the agent read this. It is back in the message box.")
        default: return limitLine(e) ?? (e.kind, nil)
        }
    }

    /// An agent's limits and what it reported: a stop at a limit, a warning near one, the task's record given back
    /// after its conversation was summarised, and a problem it reported (information, not a question).
    private static func limitLine(_ e: HubEvent) -> (title: String, detail: String?)? {
        let d = e.data
        switch e.kind {
        case "task_capped": return ("Hit a limit", d["reason"]?.string)
        case "agent_problem": return ("Reported a problem", [d["kind"]?.string, d["text"]?.string].compactMap(\.self).joined(separator: ": "))
        case "agent_nudged": return (d["record"] == .bool(true) ? "Given the record" : "Warned about a limit", d["text"]?.string)
        default: return nil
        }
    }
}

/// "claude-sonnet-5-5" -> "Sonnet 5.5", the way Claude Code names its models.
public enum ModelName {
    public static func display(_ id: String?) -> String {
        guard let id, !id.isEmpty else { return "Unknown model" }
        if id == "auto" { return "Automatic" }
        // A long-context variant, as Claude Code lists it: "opus[1m]" -> "Opus (1M context)".
        if let open = id.firstIndex(of: "["), id.hasSuffix("]") {
            let size = id[id.index(after: open)..<id.index(before: id.endIndex)].uppercased()
            return "\(display(String(id[..<open]))) (\(size) context)"
        }
        // An alias Claude Code resolves, as Automatic passes it: "sonnet" -> "Sonnet".
        if id.allSatisfy(\.isLetter) { return id.prefix(1).uppercased() + id.dropFirst() }
        let parts = id.split(separator: "-").map(String.init)
        guard parts.first == "claude", parts.count >= 2 else { return id }
        let family = parts[1].prefix(1).uppercased() + parts[1].dropFirst()
        let version = parts.dropFirst(2).filter { $0.allSatisfy(\.isNumber) && $0.count <= 2 }
        return version.isEmpty ? family : "\(family) \(version.joined(separator: "."))"
    }
}

/// Which credential paid, in words: "on your plan", "on the API key".
public enum PaidBy {
    public static func words(_ paidBy: String?) -> String? {
        switch paidBy {
        case "plan": "on your plan"
        case "api": "on the API key"
        case "local": "on your local model"
        default: nil
        }
    }

    /// What pays now, for Costs and the sidebar: a title and a line under it.
    public static func status(_ b: Board.Billing?, planMonthUsd: Double) -> (title: String, detail: String, limited: Bool) {
        switch b?.plan {
        case "ready":
            ("Your Claude plan pays first", "\(Money.usd(planMonthUsd)) of use on your plan this month, at API prices; it isn't counted against the cap. The API key takes over if the plan reaches its limit.", false)
        case "limited":
            ("Your Claude plan reached its limit", "The API key pays, under your caps, until \(b?.until.map { $0.formatted(date: .omitted, time: .shortened) } ?? "the plan resets"); then your plan again.", true)
        default:
            ("The API key pays", b?.problem.map { "Your plan token isn't used: \($0)." } ?? "No Claude plan token is saved, so every run is on the API key.", false)
        }
    }
}
