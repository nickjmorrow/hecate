import SharedUI
import SwiftUI

// The chosen Juice design, in one place: design/b.html ("B Plain iOS"), the owner's pick on 6 Dec 2026, built on
// SharedUI's tokens and the .hecate system theme. Swapping to another direction means changing this file and the
// screens' bodies; the models, store and hub client stay as they are.
//
// What B asks for, and how it is met here:
// - dark system screen, rounded cards with a hairline edge       -> preferredColorScheme(.dark), cardSurface (.hecate outlines cards)
// - the system face throughout; monospace only for a command     -> SharedUI text roles
// - a state as a coloured dot beside the name and a coloured word -> StateDot and State word, colour from ProjectState.tint
// - small sentence-case labels over groups                       -> SectionLabel
// - a goal's ring; spend as thin bars on Costs                    -> ProgressRing, ProgressLine
// Deliberate differences: B's blue selection and bars are the .hecate violet accent (shared design package); the
// tab bar is the system one.

enum Look {
    static let cardGap = Space.s + Space.xxs
    static let sectionGap = Space.l
    /// B's state dot.
    static let dot = Space.s
}

extension View {
    /// Monospaced text at a SharedUI role's size (a command), so it still follows Dynamic Type.
    func mono(_ role: TextRole, weight: Font.Weight? = nil) -> some View {
        font(.system(role.style, design: .monospaced, weight: weight ?? role.weight))
    }

    /// A screen of design B: a scrolling column of cards on the system background.
    func lookScreen() -> some View {
        frame(maxWidth: 640)
            .frame(maxWidth: .infinity)
            .padding(.horizontal, Space.l)
            .padding(.vertical, Space.s)
    }
}

extension ProjectState {
    /// B's state colours: green done, amber checking, red failed, orange stuck; working and waiting stay grey, so
    /// colour is kept for what needs a look.
    var tint: ThemeColor {
        switch self {
        case .done: ThemeColor.done
        case .checking, .stuck: ThemeColor.warning
        case .failed: ThemeColor.danger
        case .working, .waiting, .paused: ThemeColor.dim
        case .idle, .queued: ThemeColor.faint
        }
    }
}

/// B's state dot, always beside a word that says the state.
struct StateDot: View {
    let state: ProjectState
    var body: some View {
        Circle().fill(state.tint).frame(width: Look.dot, height: Look.dot).accessibilityHidden(true)
    }
}

/// B's "Live" pill: a green dot and a word while the hub's stream is open.
struct LivePill: View {
    let live: Bool
    var body: some View {
        HStack(spacing: Space.xs + Space.xxs) {
            Circle().fill(live ? ThemeColor.done : ThemeColor.warning).frame(width: Space.xs + Space.xxs, height: Space.xs + Space.xxs)
            Text(live ? "Live" : "Reconnecting").textRole(.fine, weight: .medium).foregroundStyle(ThemeColor.text)
        }
        .padding(.horizontal, Space.s + Space.xxs)
        .padding(.vertical, Space.xs)
        .background(ThemeColor.field, in: Capsule())
        .overlay(Capsule().strokeBorder(ThemeColor.line))
        .accessibilityElement(children: .combine)
    }
}
