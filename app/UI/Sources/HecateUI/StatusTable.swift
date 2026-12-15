import SharedUI
import SwiftUI

/// One status as it reads everywhere (sidebar, Board cards, iPhone rows, chat header, Costs): a word, a colour and an
/// SF Symbol. Status is never colour alone: a screen shows the symbol, the word, or both.
struct StatusMark: Equatable {
    let word: String
    let symbol: String
    /// Which of the table's colours the mark draws in; `color` is that colour.
    let tone: StatusTable.Tone

    var color: AnyShapeStyle { tone.color }
}

/// The one table behind every status mark. Working is look A's blue; waiting on him is yellow with a raised hand;
/// stuck is orange with an exclamation mark, and a task that hit a limit is the same orange with a gauge; failed is red; idle, done, queued, paused and stopped are neutral grey.
/// Each is a theme role or extra (the .hecate theme in SharedUI).
enum StatusTable {
    /// The table's five colours.
    enum Tone: Equatable {
        case working, waiting, stuck, failed
        /// The quiet grey of a status that needs nothing: a mark beside its word or symbol, never text alone.
        case neutral

        var color: AnyShapeStyle {
            switch self {
            case .working: AnyShapeStyle(ThemeExtra.working)
            case .waiting: AnyShapeStyle(ThemeExtra.waiting)
            case .stuck: AnyShapeStyle(ThemeColor.warning)
            case .failed: AnyShapeStyle(ThemeColor.danger)
            case .neutral: AnyShapeStyle(ThemeColor.faint)
            }
        }

        /// The colour in a theme, for text runs that need a `Color`.
        func resolve(in environment: EnvironmentValues) -> Color {
            switch self {
            case .working: ThemeExtra.working.resolve(in: environment)
            case .waiting: ThemeExtra.waiting.resolve(in: environment)
            case .stuck: ThemeColor.warning.resolve(in: environment)
            case .failed: ThemeColor.danger.resolve(in: environment)
            case .neutral: ThemeColor.faint.resolve(in: environment)
            }
        }
    }

    static let working = Tone.working
    static let waiting = Tone.waiting
    static let stuck = Tone.stuck
    static let failed = Tone.failed
    static let neutral = Tone.neutral

    /// A project's task state.
    static func mark(_ state: ProjectState) -> StatusMark {
        switch state {
        case .working: StatusMark(word: "Working", symbol: "hammer", tone: working)
        case .checking: StatusMark(word: "Checking", symbol: "checklist", tone: working)
        case .waiting: StatusMark(word: "Waiting on you", symbol: "hand.raised", tone: waiting)
        // Orange, stuck's family: it stopped by itself and wants a look, not an answer (the owner's call, 15 Dec 2026).
        case .capped: StatusMark(word: "Hit a limit", symbol: "gauge.with.needle", tone: stuck)
        case .stuck: StatusMark(word: "Stuck", symbol: "exclamationmark", tone: stuck)
        case .failed: StatusMark(word: "Failed", symbol: "xmark.octagon", tone: failed)
        case .queued: StatusMark(word: "Queued", symbol: "clock", tone: neutral)
        case .paused: StatusMark(word: "Paused", symbol: "pause.circle", tone: neutral)
        case .stopped: StatusMark(word: "Stopped", symbol: "stop.circle", tone: neutral)
        case .done: StatusMark(word: "Done", symbol: "checkmark.circle", tone: neutral)
        case .idle: StatusMark(word: "Idle", symbol: "moon.zzz", tone: neutral)
        }
    }

    /// A worker chat's mark: working blue, waiting (held, or on him) yellow with the raised hand, done neutral grey.
    static func mark(_ state: AgentState) -> StatusMark {
        switch state {
        case .working: mark(ProjectState.working)
        case .waiting: mark(ProjectState.waiting)
        case .done: mark(ProjectState.done)
        }
    }

    static func mark(_ agent: ChatAgent) -> StatusMark {
        agent.workerState == .waiting ? mark(ProjectState.waiting) : mark(agent.state)
    }

    /// The status he (or a rule) set on a project.
    static func mark(_ status: ProjectStatus) -> StatusMark {
        switch status {
        case .working: StatusMark(word: status.label, symbol: "hammer", tone: working)
        case .checking: StatusMark(word: status.label, symbol: "checklist", tone: working)
        case .waiting: StatusMark(word: status.label, symbol: "hand.raised", tone: waiting)
        case .done: StatusMark(word: status.label, symbol: "checkmark.circle", tone: neutral)
        case .paused: StatusMark(word: status.label, symbol: "pause.circle", tone: neutral)
        case .inactive: StatusMark(word: status.label, symbol: "moon.zzz", tone: neutral)
        case .archived: StatusMark(word: status.label, symbol: "archivebox", tone: neutral)
        }
    }
}

/// A status's symbol in its colour, pulsing while it is live. Spoken as the word.
struct StatusGlyphA: View {
    let mark: StatusMark
    var live = false
    var size: CGFloat = 11
    @State private var dim = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        Image(systemName: mark.symbol).font(LookA.icon(size, .bold)).foregroundStyle(mark.color)
            .frame(width: size + 4, height: size + 4)
            .opacity(live && dim ? 0.45 : 1)
            .onAppear {
                guard live, !reduceMotion else { return }
                withAnimation(.easeInOut(duration: 1.1).repeatForever(autoreverses: true)) { dim = true }
            }
            .accessibilityLabel(mark.word)
    }
}
