import SharedUI
import SwiftUI

/// One status as it reads everywhere (sidebar, Board cards, iPhone rows, chat header, Costs): a word, a colour and an
/// SF Symbol. Status is never colour alone: a screen shows the symbol, the word, or both.
struct StatusMark: Equatable {
    let word: String
    let symbol: String
    let color: Color
}

/// The one table behind every status mark. Working is look A's blue; waiting on him is yellow with a raised hand;
/// stuck is orange with an exclamation mark; failed is red; idle, done, queued, paused and stopped are neutral grey.
enum StatusTable {
    static let working = LookA.Fixed.working
    static let waiting = LookA.Fixed.waiting
    static let stuck = LookA.Fixed.stuck
    static let failed = LookA.Fixed.failed
    static let neutral = LookA.Fixed.muted

    /// A project's task state.
    static func mark(_ state: ProjectState) -> StatusMark {
        switch state {
        case .working: StatusMark(word: "Working", symbol: "hammer", color: working)
        case .checking: StatusMark(word: "Checking", symbol: "checklist", color: working)
        case .waiting: StatusMark(word: "Waiting on you", symbol: "hand.raised", color: waiting)
        case .capped: StatusMark(word: "Hit a limit", symbol: "gauge.with.needle", color: waiting)
        case .stuck: StatusMark(word: "Stuck", symbol: "exclamationmark", color: stuck)
        case .failed: StatusMark(word: "Failed", symbol: "xmark.octagon", color: failed)
        case .queued: StatusMark(word: "Queued", symbol: "clock", color: neutral)
        case .paused: StatusMark(word: "Paused", symbol: "pause.circle", color: neutral)
        case .stopped: StatusMark(word: "Stopped", symbol: "stop.circle", color: neutral)
        case .done: StatusMark(word: "Done", symbol: "checkmark.circle", color: neutral)
        case .idle: StatusMark(word: "Idle", symbol: "moon.zzz", color: neutral)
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
        case .working: StatusMark(word: status.label, symbol: "hammer", color: working)
        case .checking: StatusMark(word: status.label, symbol: "checklist", color: working)
        case .waiting: StatusMark(word: status.label, symbol: "hand.raised", color: waiting)
        case .done: StatusMark(word: status.label, symbol: "checkmark.circle", color: neutral)
        case .paused: StatusMark(word: status.label, symbol: "pause.circle", color: neutral)
        case .inactive: StatusMark(word: status.label, symbol: "moon.zzz", color: RGB(0x525453).color)
        case .archived: StatusMark(word: status.label, symbol: "archivebox", color: RGB(0x404241).color)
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
