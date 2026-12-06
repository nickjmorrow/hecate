import SharedUI
import SwiftUI

// The chosen Juice design, in one place: design/juice/b1.html, the round on B ("Plain iOS", the owner's pick on
// 6 Dec 2026) briefed with his words: polished, Apple-looking, minimal, with tasteful colour. Built on SharedUI's
// tokens and the .hecate system theme. Swapping to another direction means changing this file and the screens'
// bodies; the models, store and hub client stay as they are.
//
// What B1 asks for, and how it is met here:
// - dark system screen, rounded cards with a hairline edge        -> preferredColorScheme(.dark), cardSurface (.hecate outlines cards)
// - the system face; monospace only for a command                 -> SharedUI text roles
// - state as a tinted pill, and a dot of the same colour          -> Chip(tone:) and StateDot, from ProjectState.tone
// - small capitals over groups                                    -> SectionLabel
// - a goal's ring; spend as thin coloured bars on Costs            -> ProgressRing, ProgressLine
// - the check as a tinted green note; activity as a dotted list   -> Notice(tone: .done), TimelineRow
// Deliberate differences: B1's blue selection is the .hecate violet accent (shared design package); the tab bar is
// the system one.
//
// On the Mac (design/juice/b1-mac.html, the owner's pick for the Mac): a sidebar (Board, Inbox with its count, Costs;
// "Hub" and the Live pill at the foot) in place of tabs; Board as two panes, the list beside the picked project's
// page; Inbox and Costs as a centred column. See MacShell.swift. Juice drew no Mac Costs: it is the iPhone B1 Costs
// in the same shell. The primary button is SharedUI's (the violet accent), not B1's white one.

enum Look {
    static let cardGap = Space.s + Space.xxs
    static let sectionGap = Space.l
    /// B1's state dot.
    static let dot = Space.s
    /// B1 Mac: the sidebar, the board's list pane, a pane's toolbar, and the inbox column.
    static let sidebarWidth: CGFloat = 224
    static let listWidth: CGFloat = 388
    static let toolbarHeight: CGFloat = 54
    static let columnWidth: CGFloat = 680
    /// The traffic lights' room above the sidebar's rows.
    static let titleBarRoom: CGFloat = 52
    /// A tinted note's fill over its tone.
    static let tintFill = 0.1
    static let pressedOpacity = 0.8
    static let disabledOpacity = 0.5
}

extension View {
    /// Monospaced text at a SharedUI role's size (a command), so it still follows Dynamic Type.
    func mono(_ role: TextRole, weight: Font.Weight? = nil) -> some View {
        font(.system(role.style, design: .monospaced, weight: weight ?? role.weight))
    }

    /// A screen of design B: a scrolling column of cards on the system background.
    func lookScreen(maxWidth: CGFloat = 640) -> some View {
        frame(maxWidth: maxWidth)
            .frame(maxWidth: .infinity)
            .padding(.horizontal, Space.l)
            .padding(.vertical, Space.s)
    }
}

extension Chip.Tone {
    /// The role a tone draws in, for a dot or a bar beside a chip of that tone.
    var color: ThemeColor {
        switch self {
        case .neutral: ThemeColor.dim
        case .accent: ThemeColor.accent
        case .done: ThemeColor.done
        case .danger: ThemeColor.danger
        case .warning: ThemeColor.warning
        case .info: ThemeColor.info
        case .record: ThemeColor.record
        }
    }
}

extension ProjectState {
    var tint: ThemeColor { tone.color }
}

/// B1's state dot, always beside a word that says the state.
struct StateDot: View {
    let state: ProjectState
    var body: some View {
        Circle().fill(state.tint).frame(width: Look.dot, height: Look.dot).accessibilityHidden(true)
    }
}

/// B1's "Live" pill: a green dot and a word while the hub's stream is open.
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

/// One line of a project's activity in B1: a dot in the event's colour, what happened and its detail, and the time.
struct TimelineRow: View {
    let title: String
    let detail: String?
    let time: String
    let tone: Chip.Tone

    var body: some View {
        HStack(alignment: .top, spacing: Space.m) {
            Circle().fill(tone.color).frame(width: Space.xs + Space.xxs, height: Space.xs + Space.xxs)
                .padding(.top, Space.xs + Space.xxs)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: Space.xxs) {
                Text(title).textRole(.callout, weight: .medium).foregroundStyle(ThemeColor.text)
                if let detail, !detail.isEmpty { Text(detail).textRole(.fine).foregroundStyle(ThemeColor.dim).lineLimit(4) }
            }
            Spacer(minLength: Space.s)
            Text(time).textRole(.fine).monospacedDigit().foregroundStyle(ThemeColor.dim)
        }
        .padding(.horizontal, Space.l)
        .padding(.vertical, Space.s + Space.xxs)
        .accessibilityElement(children: .combine)
    }
}

/// B1 Mac's independent check: a tinted card with the verdict and its time on one line and the verifier's words below.
struct CheckNote: View {
    let verdict: Verdict

    var body: some View {
        let tint = verdict.passed ? ThemeColor.done : ThemeColor.danger
        let shape = RoundedRectangle(cornerRadius: Radius.card, style: .continuous)
        VStack(alignment: .leading, spacing: Space.xs + Space.xxs) {
            HStack(spacing: Space.s) {
                Label(verdict.passed ? "Check passed" : "Check failed", systemImage: verdict.passed ? "checkmark.circle" : "xmark.circle")
                    .textRole(.callout, weight: .semibold).foregroundStyle(tint)
                Spacer(minLength: Space.s)
                Text(DisplayFormat.ago(verdict.at)).textRole(.fine).monospacedDigit().foregroundStyle(ThemeColor.dim)
            }
            Text("\u{201C}\(verdict.text)\u{201D}").textRole(.callout).foregroundStyle(ThemeColor.text)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(Space.l)
        .background(tint.opacity(Look.tintFill), in: shape)
        .overlay(shape.strokeBorder(tint.opacity(Notice.outlineOpacity)))
        .accessibilityElement(children: .combine)
    }
}

/// B1 Mac's inbox buttons: compact (about 32 pt) with a flat fill and the control radius. The primary is filled in
/// the accent, the secondary is an outline. SharedUI's buttons are 44 pt with a gradient, which Juice did not draw here.
struct CompactButtonStyle: ButtonStyle {
    var primary: Bool
    /// The header's size in B1 Mac talk (Stop, Retry): caption text, tighter padding.
    var small = false
    @Environment(\.isEnabled) private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        let shape = RoundedRectangle(cornerRadius: small ? Space.s : Radius.control, style: .continuous)
        configuration.label
            .textRole(small ? .caption : .callout, weight: primary ? .semibold : .medium)
            .foregroundStyle(primary ? ThemeColor.onAccent : ThemeColor.text)
            .padding(.horizontal, small ? Space.m - Space.xxs / 2 : Space.l)
            .padding(.vertical, small ? Space.xs + Space.xxs / 2 : Space.s)
            .background(primary ? AnyShapeStyle(ThemeColor.accent) : AnyShapeStyle(configuration.isPressed ? ThemeColor.raised : ThemeColor.card), in: shape)
            .overlay { if !primary { shape.strokeBorder(ThemeColor.line) } }
            .opacity(isEnabled ? (configuration.isPressed && primary ? Look.pressedOpacity : 1) : Look.disabledOpacity)
            .contentShape(shape)
    }
}
