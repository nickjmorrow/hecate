import SharedUI
import SwiftUI

// Look A's pages for Work, Board, Costs and How it works, from design/juice/work-board-costs.html (01-04 on the Mac,
// 07-10 on iPhone), and what is left of B1 that a project's page on iPhone still draws (design/juice/b1.html).
//
// The page parts at the end (PageHeaderA, SectionHeadA, PillA, SmallButtonA, WeightedRow, the card and edge modifiers)
// are the drawing's CSS copied 1:1 and compile on both platforms; the Mac draws the fixed sizes and the iPhone maps
// them to Dynamic Type (LookAType.swift). Deliberate differences, each also listed where it is drawn:
// - iPhone keeps the system navigation bar (a pushed page needs its back button): the title is inline, the drawing's
//   right-hand fact (13h ago, 5 projects, All time) is a toolbar item.
// - Text is the system font (SF Pro) instead of the drawing's Inter; JetBrains Mono ships with the app for code, paths
//   and hashes, with SF Mono as the fallback if it fails to register (LookAFonts.swift).

enum Look {
    static let cardGap = Space.s + Space.xxs
    static let sectionGap = Space.l
    /// B1's state dot.
    static let dot = Space.s
    /// The Mac's centred column (Work, Inbox, Costs, How it works).
    static let columnWidth: CGFloat = 680
}

extension View {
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
                if let detail, !detail.isEmpty { Text(detail).textRole(.secondary).foregroundStyle(ThemeColor.dim).lineLimit(4).help(detail) }
            }
            Spacer(minLength: Space.s)
            Text(time).textRole(.figureSecondary).foregroundStyle(ThemeColor.dim)
        }
        .padding(.horizontal, Space.l)
        .padding(.vertical, Space.s + Space.xxs)
        .accessibilityElement(children: .combine)
    }
}

// MARK: - Look A page parts (design/juice/work-board-costs.html)

/// The drawing's parts that look A's names don't cover (the CSS's header fill, row rule and so on), each on the
/// .hecate theme's role or extra nearest the drawing's value.
enum PageA {
    static let headFill = ThemeColor.card
    static let footFill = ThemeColor.background
    static let rowRule = ThemeExtra.rule
    static let track = ThemeColor.field
    static let stepFill = ThemeExtra.well
    static let stepPassedFill = ThemeExtra.well
    static let arrow = ThemeExtra.lineStrong
    static let buttonFill = ThemeColor.field
    static let buttonBorder = ThemeExtra.lineStrong
    static let pillFill = ThemeExtra.well
    static let metaSep = ThemeColor.faint
    static let workingText = ThemeExtra.working
    static let doneText = ThemeColor.done
    static let failedText = ThemeColor.danger
    static let noteFill = ThemeColor.card
    /// 7 pt: the drawing's field radius, between A's 6 and 8.
    static let r7: CGFloat = 7
    static let edge: CGFloat = 2
}

/// A pill's colours (the CSS `.pill`, `.pill-working` and the rest): text, fill and edge.
enum PageTone {
    case neutral, working, done, waiting, stuck, failed

    var text: AnyShapeStyle {
        switch self {
        case .neutral: AnyShapeStyle(LookA.row)
        case .working: AnyShapeStyle(PageA.workingText)
        case .done: AnyShapeStyle(PageA.doneText)
        case .waiting: AnyShapeStyle(LookA.waiting)
        case .stuck: AnyShapeStyle(LookA.stuck)
        case .failed: AnyShapeStyle(PageA.failedText)
        }
    }

    /// The tone's colour at a soft strength: the pill's fill (`.callout`) or its edge (`.edge`).
    private func tint(_ strength: SoftTint) -> AnyShapeStyle? {
        switch self {
        case .neutral: nil
        case .working: AnyShapeStyle(LookA.working.soft(strength))
        case .done: AnyShapeStyle(LookA.done.soft(strength))
        case .waiting: AnyShapeStyle(LookA.waiting.soft(strength))
        case .stuck: AnyShapeStyle(LookA.stuck.soft(strength))
        case .failed: AnyShapeStyle(LookA.failed.soft(strength))
        }
    }

    var fill: AnyShapeStyle { tint(.callout) ?? AnyShapeStyle(PageA.pillFill) }
    var border: AnyShapeStyle { tint(.edge) ?? AnyShapeStyle(LookA.inputBorder) }

    /// The 2 pt edge of a card in this tone: none for neutral and working.
    var edge: AnyShapeStyle? {
        switch self {
        case .failed: AnyShapeStyle(LookA.failed)
        case .stuck: AnyShapeStyle(LookA.stuck)
        case .done: AnyShapeStyle(LookA.done)
        case .waiting: AnyShapeStyle(LookA.waiting)
        case .neutral, .working: nil
        }
    }

    /// A project's state as a pill, by the one status table: done and idle are the neutral grey, not green.
    static func of(_ state: ProjectState) -> PageTone {
        switch state {
        case .working, .checking: .working
        case .waiting, .capped: .waiting
        case .stuck: .stuck
        case .failed: .failed
        case .done, .idle, .queued, .paused, .stopped: .neutral
        }
    }
}

/// A small rounded pill: 11 pt medium, 1 by 8 padding.
struct PillA: View {
    let text: String
    var tone: PageTone = .neutral
    /// The grey "Guidance" pill reads in the secondary grey.
    var quiet = false

    var body: some View {
        Text(text).textRole(.caption, weight: .medium).lineLimit(1).fixedSize()
            .foregroundStyle(quiet ? AnyShapeStyle(LookA.secondary) : tone.text)
            .padding(.horizontal, 8).padding(.vertical, 1)
            .background(tone.fill, in: Capsule(style: .circular))
            .overlay(Capsule(style: .circular).strokeBorder(tone.border))
    }
}

/// The drawing's small button (`.btn .btn-sm`): 12 pt, 5 by 10, radius 6. Primary is the light fill (Ship), secondary
/// the dark one (Result, Retry, Change the plan).
struct SmallButtonA: ButtonStyle {
    enum Kind { case primary, secondary }
    var kind: Kind
    var wide = false
    @Environment(\.isEnabled) private var isEnabled
    @Environment(\.tapTargetForwardedPress) private var forwardedPress

    func makeBody(configuration: Configuration) -> some View {
        let pressed = configuration.isPressed || forwardedPress
        let shape = RoundedRectangle(cornerRadius: LookA.smallRadius, style: .continuous)
        let fill = switch kind {
        case .primary: AnyShapeStyle(pressed ? ThemeColor.accentBright : ThemeColor.accent)
        case .secondary: AnyShapeStyle(PageA.buttonFill)
        }
        let line = switch kind {
        case .primary: LookA.none
        case .secondary: AnyShapeStyle(PageA.buttonBorder)
        }
        let text = switch kind {
        case .primary: AnyShapeStyle(ThemeColor.onAccent)
        case .secondary: AnyShapeStyle(LookA.ink)
        }
        configuration.label
            .textRole(.callout, weight: kind == .primary ? .semibold : .medium).lineLimit(1)
            .foregroundStyle(text)
            .padding(.horizontal, 10).padding(.vertical, 5)
            .frame(maxWidth: wide ? .infinity : nil)
            .background(fill, in: shape)
            .overlay(shape.strokeBorder(line))
            .opacity(isEnabled ? (pressed && kind != .primary ? 0.75 : 1) : 0.4)
            .contentShape(shape)
            .pressScaleA(pressed)
    }
}

/// The press feel every button of look A shares with SharedUI's styles: scale to `Motion.pressScale`, none under Reduce Motion.
private struct PressScaleA: ViewModifier {
    var pressed: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func body(content: Content) -> some View {
        content
            .scaleEffect(pressed && !reduceMotion ? Motion.pressScale : 1)
            .animation(Motion.press, value: pressed)
    }
}

extension View {
    /// Shrinks to SharedUI's press scale while `pressed`: the last step of a hand-made button style.
    func pressScaleA(_ pressed: Bool) -> some View { modifier(PressScaleA(pressed: pressed)) }

    /// A drawing card: dark fill, a hairline edge, radius 10.
    func pageCard(fill: some ShapeStyle = LookA.card, border: some ShapeStyle = LookA.inputBorder, radius: CGFloat = LookA.inputRadius) -> some View {
        let shape = RoundedRectangle(cornerRadius: radius, style: .continuous)
        return background(fill, in: shape).clipShape(shape).overlay(shape.strokeBorder(border))
    }

    /// The 2 pt coloured left edge of a card that waits on him (amber) or failed (red).
    func pageEdge(_ color: AnyShapeStyle?, radius: CGFloat = LookA.inputRadius) -> some View {
        overlay(alignment: .leading) {
            if let color {
                UnevenRoundedRectangle(topLeadingRadius: radius, bottomLeadingRadius: radius).fill(color).frame(width: PageA.edge)
            }
        }
    }
}

/// A's page header on the Mac: the title (16 semibold) over a grey line, and a fact on the right, on a rule.
struct PageHeaderA<Trailing: View>: View {
    let title: String
    let subtitle: String
    @ViewBuilder var trailing: Trailing

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 16) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(title).textRole(.titleSmall).foregroundStyle(LookA.ink).accessibilityAddTraits(.isHeader)
                    Text(subtitle).textRole(.callout).foregroundStyle(LookA.header)
                }
                Spacer(minLength: 16)
                trailing.textRole(.figureCallout).foregroundStyle(LookA.muted)
            }
            .padding(.horizontal, 28).padding(.vertical, 16)
            Rectangle().fill(LookA.headerRule).frame(height: 1)
        }
    }
}

/// A section's head: a 12-pt title in the label grey and a quiet line on the right.
struct SectionHeadA: View {
    let title: String
    var sub: String?

    var body: some View {
        HStack(spacing: 12) {
            Text(title).textRole(.callout, weight: .medium).foregroundStyle(LookA.label).accessibilityAddTraits(.isHeader)
            Spacer(minLength: 0)
            if let sub { Text(sub).textRole(.figureCallout).foregroundStyle(LookA.muted) }
        }
    }
}

/// What a screen shows when it has nothing yet (SharedUI's EmptyState, in look A's type): a picture, a title and a
/// sentence saying what is missing, centred, with the action under them.
struct EmptyStateA<Actions: View>: View {
    let title: String
    let systemImage: String
    var message: String?
    @ViewBuilder var actions: Actions

    init(_ title: String, systemImage: String, message: String? = nil, @ViewBuilder actions: () -> Actions) {
        self.title = title
        self.systemImage = systemImage
        self.message = message
        self.actions = actions()
    }

    var body: some View {
        VStack(spacing: 6) {
            Image(systemName: systemImage).font(LookA.glyph(30)).foregroundStyle(LookA.muted).padding(.bottom, 6).accessibilityHidden(true)
            Text(title).textRole(.titleSmall).foregroundStyle(LookA.ink)
            if let message {
                Text(message).textRole(.body).foregroundStyle(LookA.secondary).multilineTextAlignment(.center)
            }
            actions.padding(.top, 8)
        }
        .padding(24)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .accessibilityElement(children: .contain)
    }
}

/// A note in a card with a coloured edge: the runner is off, the monthly cap is near.
struct NoteA: View {
    let title: String
    let message: String
    var tone: PageTone = .waiting

    var body: some View {
        let edge = tone.edge ?? AnyShapeStyle(LookA.waiting)
        VStack(alignment: .leading, spacing: 2) {
            Text(title).textRole(.body, weight: .medium).foregroundStyle(LookA.ink)
            Text(message).textRole(.callout).foregroundStyle(LookA.secondary).fixedSize(horizontal: false, vertical: true)
        }
        .padding(.horizontal, 16).padding(.vertical, 12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .pageCard(border: LookA.cardBorder)
        .pageEdge(edge)
        .accessibilityElement(children: .combine)
    }
}

/// A row of columns sized by weights (the CSS grid's `fr`), all as tall as the tallest when `stretch`. A short last
/// row leaves its columns empty, as a grid does.
struct WeightedRow: Layout {
    var weights: [CGFloat]
    var spacing: CGFloat
    var stretch = true

    private func widths(_ total: CGFloat) -> [CGFloat] {
        let room = max(total - spacing * CGFloat(weights.count - 1), 0)
        let sum = weights.reduce(0, +)
        return weights.map { room * $0 / sum }
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache _: inout ()) -> CGSize {
        let total = proposal.width ?? 600
        let w = widths(total)
        var height: CGFloat = 0
        for (i, s) in subviews.enumerated() where i < w.count {
            height = max(height, s.sizeThatFits(ProposedViewSize(width: w[i], height: nil)).height)
        }
        return CGSize(width: total, height: height)
    }

    func placeSubviews(in bounds: CGRect, proposal _: ProposedViewSize, subviews: Subviews, cache _: inout ()) {
        let w = widths(bounds.width)
        var x = bounds.minX
        for (i, s) in subviews.enumerated() where i < w.count {
            s.place(at: CGPoint(x: x, y: bounds.minY), anchor: .topLeading,
                    proposal: ProposedViewSize(width: w[i], height: stretch ? bounds.height : nil))
            x += w[i] + spacing
        }
    }
}

/// The page body: the Mac's 24 / 28 / 32 padding with 24 between sections; the phone's 14 and 12.
struct PageBodyA<Content: View>: View {
    var compact = false
    @ViewBuilder var content: Content

    var body: some View {
        VStack(alignment: .leading, spacing: compact ? 12 : 24) { content }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, compact ? 14 : 28)
            .padding(.top, compact ? 14 : 24)
            .padding(.bottom, compact ? 20 : 32)
    }
}

extension View {
    /// An iPhone page in look A: the A ground, an inline title and the drawing's right-hand fact in the bar. On the Mac
    /// the shell draws the header, so this does nothing there.
    func pageChromeA(title: String, fact: String?) -> some View {
        #if os(macOS)
            self
        #else
            // The drawing's header, in the page and not in the system's bar (the bar gave the fact a glass button that
            // recoloured it and drew the title centred): the title at the left, the fact at the right, a rule under.
            // The bar stays for its back button only.
            background(LookA.window, ignoresSafeAreaEdges: .all)
                .navigationTitle(title)
                .navigationBarTitleDisplayMode(.inline)
                .toolbarBackground(.hidden, for: .navigationBar)
                .toolbar(removing: .title)
                .safeAreaInset(edge: .top, spacing: 0) {
                    VStack(spacing: 0) {
                        HStack(spacing: 10) {
                            Text(title).textRole(.titleSmall).foregroundStyle(LookA.ink).accessibilityAddTraits(.isHeader)
                            Spacer(minLength: 0)
                            if let fact { Text(fact).textRole(.callout).foregroundStyle(LookA.header) }
                        }
                        .padding(.horizontal, 16).padding(.top, 8).padding(.bottom, 12)
                        Rectangle().fill(LookA.headerRule).frame(height: 1)
                    }
                    .background(LookA.window)
                }
        #endif
    }

    /// A Mac page's header, in the window's toolbar (design/juice/window-b.html): the title over its subtitle, and the
    /// page's actions on the right. On iPhone, and where `on` is false (a phone layout drawn on the Mac), nothing.
    @ViewBuilder func pageToolbar(_ title: String, subtitle: String? = nil, on: Bool = true,
                                  @ToolbarContentBuilder actions: () -> some ToolbarContent) -> some View {
        #if os(macOS)
            if on {
                navigationTitle(title).navigationSubtitle(subtitle ?? "").toolbar(content: actions)
            } else {
                self
            }
        #else
            self
        #endif
    }

    /// A Mac page's header with no actions: the title and its subtitle in the window's toolbar.
    @ViewBuilder func pageToolbar(_ title: String, subtitle: String? = nil, on: Bool = true) -> some View {
        #if os(macOS)
            if on { navigationTitle(title).navigationSubtitle(subtitle ?? "") } else { self }
        #else
            self
        #endif
    }
}

/// Whether to draw the phone's layout by default: on iPhone, not on the Mac.
enum PagePlatform {
    #if os(macOS)
        static let compact = false
    #else
        static let compact = true
    #endif
}
