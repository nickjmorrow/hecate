import Foundation
import SharedUI
import SwiftUI

// MARK: Shared parts of the iPhone shell

// MARK: Tap targets

/// Tap targets of at least 44 x 44 pt for controls that are drawn smaller, without moving anything that is drawn.
/// A hit region that sticks out of its view's frame is not hit-tested, so a control that has room around it gets a
/// real 44 pt frame in the layout (its neighbours' padding or spacing shrunk by the same amount). A control that sits
/// in a list with no such room (a tool row, the composer's buttons) registers with `.tapTarget` and the screen's
/// `.tapTargets()` layer lays a clear 44 pt button over it, inside the screen's own frame.
enum TapTargets {
    /// Apple's minimum for a touch target, in points.
    static let minimum: CGFloat = 44

    /// How far a control's region may grow past what is drawn, per side: for a control beside things that take taps
    /// the layer does not know about (a text field, diff lines), so its region never runs over them.
    struct Growth {
        var top = CGFloat.infinity
        var leading = CGFloat.infinity
        var bottom = CGFloat.infinity
        var trailing = CGFloat.infinity

        static let free = Growth()
        /// No growth at all: the control keeps the region it is drawn in.
        static let none = Growth(top: 0, leading: 0, bottom: 0, trailing: 0)
        static func horizontal(leading: CGFloat = .infinity, trailing: CGFloat = .infinity) -> Growth { Growth(leading: leading, trailing: trailing) }
        static func vertical(top: CGFloat = .infinity, bottom: CGFloat = .infinity) -> Growth { Growth(top: top, bottom: bottom) }
    }

    struct Item {
        var rect: CGRect
        /// True where the gap to a neighbour may be shared whole (two rows of one list); false where the gap is split
        /// at its middle, so a tap in it lands on the nearer control.
        var shareGap = false
        var growth = Growth.free
    }

    /// Each drawn rectangle grown to `minimum` on each axis around its centre, never into another one's drawn
    /// rectangle, and never past its own `growth`. A side that cannot grow passes its share to the opposite side.
    static func resolve(_ items: [Item], minimum: CGFloat = TapTargets.minimum) -> [CGRect] {
        let wanted = items.map { $0.rect.insetBy(dx: -max(0, minimum - $0.rect.width) / 2, dy: -max(0, minimum - $0.rect.height) / 2) }
        return items.indices.map { i in
            let a = items[i].rect
            var (left, right, top, bottom) = (items[i].growth.leading, items[i].growth.trailing, items[i].growth.top, items[i].growth.bottom)
            for j in items.indices where j != i && wanted[i].intersects(wanted[j]) {
                let b = items[j].rect
                let share = items[i].shareGap && items[j].shareGap
                func room(_ gap: CGFloat) -> CGFloat { max(0, share ? gap : gap / 2) }
                if b.minX >= a.maxX { right = min(right, room(b.minX - a.maxX)) }
                else if b.maxX <= a.minX { left = min(left, room(a.minX - b.maxX)) }
                else if b.minY >= a.maxY { bottom = min(bottom, room(b.minY - a.maxY)) }
                else if b.maxY <= a.minY { top = min(top, room(a.minY - b.maxY)) }
            }
            let (x, w) = grow(a.minX, a.width, minimum, left, right)
            let (y, h) = grow(a.minY, a.height, minimum, top, bottom)
            return CGRect(x: x, y: y, width: w, height: h)
        }
    }

    private static func grow(_ origin: CGFloat, _ length: CGFloat, _ minimum: CGFloat,
                             _ beforeCap: CGFloat, _ afterCap: CGFloat) -> (CGFloat, CGFloat) {
        let half = max(0, minimum - length) / 2
        let before = min(half, beforeCap), after = min(half, afterCap)
        let moreBefore = min(beforeCap, before + (half - after)) // what the other side could not take
        let moreAfter = min(afterCap, after + (half - before))
        return (origin - moreBefore, length + moreBefore + moreAfter)
    }
}

struct TapTargetItem {
    let id: UUID
    let bounds: Anchor<CGRect>
    let shareGap: Bool
    let growth: TapTargets.Growth
    let enabled: Bool
    /// Wraps the clear region the layer lays over the control: a tap gesture for a button, a NavigationLink for a link.
    let wrap: (AnyView) -> AnyView
}

extension EnvironmentValues {
    /// The smallest tap target the registered controls get: 44 pt on iPhone, none on the Mac (a pointer needs no more,
    /// and the Mac keeps the sizes it has). Tests set it to 44 to try the layer on the Mac.
    @Entry var tapTargetMinimum: CGFloat = {
        #if os(macOS)
            0
        #else
            TapTargets.minimum
        #endif
    }()

    /// The registered controls whose clear region is being pressed (set by `.tapTargets()` for what is below it).
    @Entry var tapTargetPressed: Set<UUID> = []
    /// True while the layer's region over this control is pressed: the control's button style reads it, so the pressed
    /// look shows although the layer took the touch.
    @Entry var tapTargetForwardedPress = false
}

struct TapTargetsKey: PreferenceKey {
    static let defaultValue: [TapTargetItem] = []
    static func reduce(value: inout [TapTargetItem], nextValue: () -> [TapTargetItem]) { value += nextValue() }
}

private struct TapTargetLayer: View {
    let items: [TapTargetItem]
    @Binding var pressed: Set<UUID>
    @Environment(\.tapTargetMinimum) private var minimum

    var body: some View {
        if minimum > 0 {
            GeometryReader { proxy in
                let hit = TapTargets.resolve(items.map { TapTargets.Item(rect: proxy[$0.bounds], shareGap: $0.shareGap, growth: $0.growth) }, minimum: minimum)
                ForEach(items.indices, id: \.self) { i in
                    let id = items[i].id
                    // A real Button (or NavigationLink): it cancels its press when a scroll starts, so a drag from it scrolls.
                    items[i].wrap(AnyView(Color.clear.frame(width: hit[i].width, height: hit[i].height).contentShape(.rect)))
                        .buttonStyle(TapTargetPressStyle(id: id, pressed: $pressed))
                        .allowsHitTesting(items[i].enabled)
                        .position(x: hit[i].midX, y: hit[i].midY)
                        .accessibilityHidden(true)
                }
            }
        }
    }
}

/// Draws nothing of its own; reports whether the layer's button is pressed, so the control under it can light up.
private struct TapTargetPressStyle: ButtonStyle {
    let id: UUID
    @Binding var pressed: Set<UUID>

    func makeBody(configuration: Configuration) -> some View {
        configuration.label.onChange(of: configuration.isPressed) { _, now in
            if now { pressed.insert(id) } else { pressed.remove(id) }
        }
    }
}

private struct TapTargetHost: ViewModifier {
    @State private var pressed: Set<UUID> = []

    func body(content: Content) -> some View {
        content
            .environment(\.tapTargetPressed, pressed)
            .overlayPreferenceValue(TapTargetsKey.self) { TapTargetLayer(items: $0, pressed: $pressed) }
    }
}

private struct TapTargetRegistration: ViewModifier {
    let shareGap: Bool
    let growth: TapTargets.Growth
    let enabled: Bool
    let wrap: (AnyView) -> AnyView
    @State private var id = UUID()
    @Environment(\.isEnabled) private var ancestorEnabled
    @Environment(\.tapTargetPressed) private var pressed

    func body(content: Content) -> some View {
        content
            .environment(\.tapTargetForwardedPress, pressed.contains(id))
            .anchorPreference(key: TapTargetsKey.self, value: .bounds) {
                [TapTargetItem(id: id, bounds: $0, shareGap: shareGap, growth: growth, enabled: enabled && ancestorEnabled, wrap: wrap)]
            }
    }
}

extension View {
    /// Registers this control (a button's frame as drawn) for a 44 pt tap target in the enclosing `.tapTargets()`.
    /// The control stays as it is for VoiceOver; `action` is what a tap in the enlarged region does. `grow` limits how
    /// far the region may reach on each side (beside a text field or other taps the layer does not know of).
    func tapTarget(shareGap: Bool = false, grow: TapTargets.Growth = .free, enabled: Bool = true, action: @escaping () -> Void) -> some View {
        tapTarget(shareGap: shareGap, grow: grow, enabled: enabled) { region in AnyView(Button(action: action) { region }) }
    }

    /// The same for a control that is not a plain action (a NavigationLink): `wrap` makes the clear region do its job.
    func tapTarget(shareGap: Bool = false, grow: TapTargets.Growth = .free, enabled: Bool = true, wrap: @escaping (AnyView) -> AnyView) -> some View {
        modifier(TapTargetRegistration(shareGap: shareGap, growth: grow, enabled: enabled, wrap: wrap))
    }

    /// Lays the clear 44 pt buttons of the controls registered below over this view. Apply it outside the padding
    /// the controls need room in.
    func tapTargets() -> some View {
        modifier(TapTargetHost())
    }
}

/// The iPhone's tabs, as the drawing's tab bar: Orchestrator, Board, Chats, More (design/juice/work-board-costs.html, 05-06).
/// The orchestrator's chat is first and what a cold launch opens; Board is his open questions, then what is in progress
/// and done. More holds the screens the bar has no room for (Inbox, Schedules, Work, Board, Costs, How it works).
/// Plain, so the render test and the Mac's test host can draw them.
enum PhoneTab: String, Hashable, CaseIterable {
    case orchestrator, board, chats, more

    var title: String {
        switch self {
        case .orchestrator: "Orchestrator"
        case .board: "Board"
        case .chats: "Chats"
        case .more: "More"
        }
    }

    /// The drawing's line icon.
    var icon: FeatherIcon.Name {
        switch self {
        case .orchestrator: .orchestrator
        case .board: .board
        case .chats: .chat
        case .more: .more
        }
    }

    /// What VoiceOver says: the tab's name, and for Board how many questions wait ("Board, 3 waiting"); nothing extra at 0.
    func accessibilityName(waiting: Int) -> String {
        self == .board && waiting > 0 ? "\(title), \(waiting) waiting" : title
    }

    /// The tab a cold launch opens.
    static let coldLaunch = PhoneTab.orchestrator

    /// The tab to start on: the one kept for this scene (`rawValue` of a tab), else the cold-launch tab. A name that is
    /// not a tab (an older build's, or none) counts as nothing kept.
    static func start(restored: String?) -> PhoneTab {
        restored.flatMap(PhoneTab.init(rawValue:)) ?? coldLaunch
    }

    /// The tab a `hecate://open?tab=` link opens, and the screen inside More it pushes, if any. Inbox and Schedules now
    /// live in More.
    static func opening(_ tab: AppTab) -> (PhoneTab, AppTab?) {
        switch tab {
        case .orchestrator: (.orchestrator, nil)
        case .board: (.board, nil)
        case .inbox, .ideas, .schedules, .graph, .costs, .how: (.more, tab)
        }
    }
}

/// The drawing's tab bar: four equal tabs, icon over a 10.5 pt label, the picked one in the ink colour and the others
/// muted, an amber dot on Board while a question waits for him, a hairline above. SwiftUI has no tab-bar trait, so each
/// tab says "tab N of 4" as its value and the group is a container named "Tabs".
struct PhoneTabBarA: View {
    let selection: PhoneTab
    /// How many questions wait on the Board: the amber dot, and the count in the tab's spoken name.
    let boardCount: Int
    let select: (PhoneTab) -> Void

    var body: some View {
        HStack(spacing: 0) {
            ForEach(Array(PhoneTab.allCases.enumerated()), id: \.element) { index, tab in
                Button { select(tab) } label: {
                    VStack(spacing: 3) {
                        FeatherIcon(name: tab.icon, size: 17, stroke: 1.8)
                        Text(tab.title).lookAText(10.5, line: LookA.line(10.5))
                    }
                    .foregroundStyle(tab == selection ? LookA.ink : LookA.muted)
                    .overlay(alignment: .top) {
                        if tab == .board, boardCount > 0 {
                            Circle().fill(LookA.waiting).frame(width: 6, height: 6).offset(x: 18, y: -2).accessibilityHidden(true)
                        }
                    }
                    .frame(maxWidth: .infinity)
                    .padding(.top, 8).padding(.bottom, 6) // the bar's own padding, inside the item: 44 pt or more
                    .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .accessibilityLabel(tab.accessibilityName(waiting: boardCount))
                .accessibilityValue("tab \(index + 1) of \(PhoneTab.allCases.count)")
                .accessibilityAddTraits(tab == selection ? .isSelected : [])
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Tabs")
        .padding(.horizontal, 8)
        .background(LookA.window.opacity(0.96), ignoresSafeAreaEdges: .bottom)
        .overlay(alignment: .top) { Rectangle().fill(RGB(0x1B1D1C).color).frame(height: 1).allowsHitTesting(false) }
    }
}

/// The screens with the tab bar under them. The bar takes its own row (a stack, not an inset on the screens): an inset
/// on a container does not reach a NavigationStack's pushed pages, so their message boxes and action bars sat under
/// the bar. The bar's background runs on under the home indicator. While the keyboard is up the bar steps aside and the
/// screens take its room.
struct PhoneShellLayout<Content: View>: View {
    let selection: PhoneTab
    let boardCount: Int
    let barHidden: Bool
    let select: (PhoneTab) -> Void
    @ViewBuilder var content: Content

    var body: some View {
        VStack(spacing: 0) {
            content.frame(maxWidth: .infinity, maxHeight: .infinity)
            if !barHidden {
                PhoneTabBarA(selection: selection, boardCount: boardCount, select: select)
                    .transition(.move(edge: .bottom).combined(with: .opacity))
            }
        }
    }
}

/// The drawing's brand mark: a hand-drawn "h" (a stem and an arch), 14 x 16 pt, in A's grey.
struct BrandMarkA: View {
    var body: some View {
        BrandHA().stroke(style: StrokeStyle(lineWidth: 1.4, lineCap: .round, lineJoin: .round))
            .frame(width: 14, height: 16).foregroundStyle(LookA.secondary).accessibilityHidden(true)
    }
}

/// What the More list says beside its rows: "2 active", "5 projects", "$4.12", and the header's "$4.12 / $25".
struct PhoneMoreSummary: Equatable {
    var active: Int?
    var projects: Int?
    var monthUsd: Double?
    var capUsd: Double?
    /// The header's usage line (UsageFooter.headline: the plan's windows, else what was measured, then the API key's dollars if it paid).
    var usage: String?
    /// Items waiting in the Inbox (approvals and questions).
    var inbox: Int?

    init(active: Int?, projects: Int?, monthUsd: Double?, capUsd: Double?, usage: String? = nil, inbox: Int? = nil) {
        self.inbox = inbox
        self.active = active
        self.projects = projects
        self.monthUsd = monthUsd
        self.capUsd = capUsd
        self.usage = usage
    }

    @MainActor init(store: HubStore) {
        let all = (store.graph?.requests.flatMap(\.tasks) ?? []) + (store.graph?.unprompted ?? [])
        self.init(active: store.graph == nil ? nil : all.filter { !$0.ended }.count,
                  projects: store.board.map { BoardList.count($0.projects) },
                  monthUsd: store.board?.spend.monthUsd,
                  capUsd: store.board?.spend.monthCapUsd,
                  usage: store.board.flatMap { UsageFooter.headline($0.spend) },
                  inbox: store.board == nil ? nil : store.inbox.count)
    }

    /// "3 waiting"; nothing at 0.
    var inboxDetail: String? { inbox.flatMap { $0 > 0 ? "\($0) waiting" : nil } }
    var workDetail: String? { active.map { "\($0) active" } }
    var boardDetail: String? { projects.map { $0 == 1 ? "1 project" : "\($0) projects" } }
    /// Dollars only for API-key spend this month; on the subscription the row says nothing.
    var costsDetail: String? { monthUsd.flatMap { $0 > 0 ? Money.usd($0) : nil } }
    var header: String? { usage }
}

/// 06: the More tab: a header with the month's spend, a card of rows (Inbox, Schedules, Work, Board, Costs, How it works), and the
/// notifications switch. A row opens its screen through `NavigationLink(value: AppTab)`.
struct PhoneMoreScreen: View {
    let summary: PhoneMoreSummary
    @Binding var notifications: Bool
    /// Why notifications aren't working, in words, when they aren't: shown in place of the help line.
    var note: String?
    /// Whether agents load his rules and skills (Your rules and skills in the design), with the card's help line.
    /// Nil leaves the card out.
    var rules: Binding<Bool>?
    var rulesHelp = ""
    /// Whether files that run on their own land without his OK (the same setting as the Mac's Settings). Nil leaves the card out.
    var riskyAuto: Binding<Bool>?
    /// False until the hub has answered: the switch is then dimmed and does nothing, and the card says it is reading.
    var riskyLoaded = true
    /// What always waits whatever it says (the hub's list, as a sentence); empty until the hub has answered.
    var riskyWaits = ""
    /// False in the render test, whose image renderer can't draw a scroll view's content.
    var scrolls = true

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 10) {
                Text("More").lookAText(15, .semibold, line: LookA.line(15)).foregroundStyle(LookA.ink).accessibilityAddTraits(.isHeader)
                Spacer(minLength: 10)
                if let header = summary.header {
                    Text(header).lookAText(12, line: LookA.line(12)).monospacedDigit().foregroundStyle(LookA.header)
                }
            }
            .padding(.horizontal, 16).padding(.top, 8).padding(.bottom, 12)
            Rectangle().fill(LookA.headerRule).frame(height: 1)
            if scrolls { ScrollView { content } } else { content }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .background(LookA.window)
    }

    private var content: some View {
        VStack(spacing: 12) {
            VStack(spacing: 0) {
                        row(.inbox, "Inbox", .inbox, summary.inboxDetail)
                        divider
                        row(.ideas, "Ideas", .ideas, nil)
                        divider
                        row(.schedules, "Schedules", .clock, nil)
                        divider
                        row(.graph, "Work", .work, summary.workDetail)
                        divider
                        row(.costs, "Costs", .costs, summary.costsDetail, mono: true)
                        divider
                        row(.how, "How it works", .how, nil)
                    }
                    .padding(.top, 1).padding(.horizontal, 1) // the border is outside the rows, as in the CSS; the last row's point is under it
                    .background(LookA.card, in: .rect(cornerRadius: LookA.inputRadius, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: LookA.inputRadius, style: .continuous).strokeBorder(LookA.cardBorder).allowsHitTesting(false))
                    .clipShape(.rect(cornerRadius: LookA.inputRadius, style: .continuous))
            switchCard
            if let riskyAuto {
                HStack {
                    Text("Landing").lookAText(12, .medium, line: 16).foregroundStyle(LookA.label).accessibilityAddTraits(.isHeader)
                    Spacer(minLength: 8)
                }
                .padding(.horizontal, 2).padding(.top, 6)
                riskyCard(riskyAuto)
            }
            if let rules {
                HStack {
                    Text("Your rules and skills").lookAText(12, .medium, line: 16).foregroundStyle(LookA.label).accessibilityAddTraits(.isHeader)
                    Spacer(minLength: 8)
                    Text("~/.claude").lookAText(12, line: 16).foregroundStyle(LookA.muted)
                }
                .padding(.horizontal, 2).padding(.top, 6)
                rulesCard(rules)
                Text(OwnerSetupText.phoneWarning).lookAText(12, line: LookA.line(12)).foregroundStyle(LookA.waiting)
                    .frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 2)
            }
        }
        .padding(.horizontal, 14).padding(.top, 14).padding(.bottom, 20)
    }

    /// Drawn over the last point of the row above, so the rows can be 44 pt tall and the list the height it was.
    private var divider: some View { Rectangle().fill(RGB(0x191B1A).color).frame(height: 1).frame(height: 0, alignment: .bottom).allowsHitTesting(false) }

    private func row(_ tab: AppTab, _ title: String, _ icon: FeatherIcon.Name, _ detail: String?, mono: Bool = false) -> some View {
        NavigationLink(value: tab) {
            HStack(spacing: 12) {
                HStack(spacing: 10) {
                    FeatherIcon(name: icon, size: 15).foregroundStyle(LookA.secondary)
                    Text(title).lookAText(14, line: LookA.line(14)).foregroundStyle(LookA.ink)
                }
                Spacer(minLength: 12)
                HStack(spacing: 6) {
                    if let detail { Text(detail).font(mono ? LookA.mono(12) : LookA.text(12)).foregroundStyle(LookA.muted) }
                    FeatherIcon(name: .chevron, size: 14, stroke: 1.8).foregroundStyle(LookA.muted)
                }
            }
            .frame(minHeight: 17)
            .padding(.horizontal, 14).padding(.top, 13).padding(.bottom, 14) // 44 pt with the divider's point
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .combine)
    }

    private func riskyCard(_ on: Binding<Bool>) -> some View {
        HStack(alignment: .top, spacing: 8) {
            VStack(alignment: .leading, spacing: 2) {
                Text(RiskyLandingText.title).lookAText(14, .medium, line: LookA.line(14)).foregroundStyle(LookA.ink).padding(.vertical, 2.5)
                Text(!riskyLoaded ? RiskyLandingText.loading : on.wrappedValue ? RiskyLandingText.on : RiskyLandingText.off).lookAText(12, line: LookA.line(12)).foregroundStyle(LookA.secondary)
                if riskyLoaded, on.wrappedValue { Text(RiskyLandingText.help).lookAText(12, line: LookA.line(12)).foregroundStyle(LookA.muted) }
                if !riskyWaits.isEmpty { Text(riskyWaits).lookAText(12, line: LookA.line(12)).foregroundStyle(LookA.muted) }
            }
            .padding(.top, 12)
            Spacer(minLength: 0)
            PhoneSwitchA(isOn: on, label: RiskyLandingText.label)
                .disabled(!riskyLoaded).opacity(riskyLoaded ? 1 : 0.4)
        }
        .padding(.leading, 15).padding(.trailing, 11).padding(.top, 2).padding(.bottom, 14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(LookA.card, in: .rect(cornerRadius: LookA.inputRadius, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: LookA.inputRadius, style: .continuous).strokeBorder(LookA.cardBorder))
    }

    private func rulesCard(_ rules: Binding<Bool>) -> some View {
        HStack(alignment: .top, spacing: 8) {
            VStack(alignment: .leading, spacing: 2) {
                Text("Agents load your rules and skills").lookAText(14, .medium, line: LookA.line(14)).foregroundStyle(LookA.ink).padding(.vertical, 2.5)
                Text(rulesHelp).lookAText(12, line: LookA.line(12)).foregroundStyle(LookA.secondary)
            }
            .padding(.top, 12)
            Spacer(minLength: 0)
            PhoneSwitchA(isOn: rules, label: "Agents load your rules and skills")
        }
        .padding(.leading, 15).padding(.trailing, 11).padding(.top, 2).padding(.bottom, 14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(LookA.card, in: .rect(cornerRadius: LookA.inputRadius, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: LookA.inputRadius, style: .continuous).strokeBorder(LookA.cardBorder))
    }

    private var switchCard: some View {
        HStack(alignment: .top, spacing: 8) { // 12 less the 4 pt the switch's 44 pt frame takes
            VStack(alignment: .leading, spacing: 2) {
                Text("Notifications").lookAText(14, .medium, line: LookA.line(14)).foregroundStyle(LookA.ink).padding(.vertical, 2.5)
                Text(note ?? "Notify me when an agent asks or finishes").lookAText(12, line: LookA.line(12)).foregroundStyle(LookA.secondary)
            }
            .padding(.top, 12) // the card's top padding the switch's frame takes
            Spacer(minLength: 0)
            PhoneSwitchA(isOn: $notifications, label: "Notify me when an agent asks or finishes")
        }
        .padding(.leading, 15).padding(.trailing, 11).padding(.top, 2).padding(.bottom, 14) // 15 and 14 less what the switch's frame takes
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(LookA.card, in: .rect(cornerRadius: LookA.inputRadius, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: LookA.inputRadius, style: .continuous).strokeBorder(LookA.cardBorder))
    }
}

/// The drawing's switch: 36 x 20, grey off, working-blue on, a 14 pt white knob. Its frame is 44 x 44 (the tap target):
/// where it sits, the parent gives up the same room in its padding and spacing.
struct PhoneSwitchA: View {
    @Binding var isOn: Bool
    let label: String

    var body: some View {
        Button { isOn.toggle() } label: {
            Capsule(style: .circular).fill(isOn ? AnyShapeStyle(LookA.working) : AnyShapeStyle(RGB(0x2B2E2D).color))
                .overlay(Capsule(style: .circular).strokeBorder(isOn ? AnyShapeStyle(LookA.working) : AnyShapeStyle(RGB(0x383B3A).color)))
                .overlay(alignment: .leading) {
                    Circle().fill(Color.white).frame(width: 14, height: 14)
                        .shadow(color: .black.opacity(0.45), radius: 1, y: 1)
                        .padding(.leading, 3).offset(x: isOn ? 16 : 0)
                }
                .frame(width: 36, height: 20)
                .frame(width: TapTargets.minimum, height: TapTargets.minimum) // the tap target; the drawing stays 36 x 20
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .animation(.easeOut(duration: 0.16), value: isOn)
        .accessibilityLabel(label)
        .accessibilityValue(isOn ? "on" : "off")
        .accessibilityAddTraits(.isToggle)
    }
}
