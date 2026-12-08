import Foundation
import SharedUI
import SwiftUI

// MARK: Shared parts of the iPhone shell

// MARK: Hit areas

/// How far a control's tap region may grow past what is drawn, per side. A control hemmed in by a neighbour caps the
/// side that faces it, so two enlarged regions never overlap and a tap lands on the control it was aimed at.
struct HitRoom: Equatable {
    var top: CGFloat = .infinity
    var leading: CGFloat = .infinity
    var bottom: CGFloat = .infinity
    var trailing: CGFloat = .infinity

    static let free = HitRoom()
    static func vertical(_ n: CGFloat) -> HitRoom { HitRoom(top: n, bottom: n) }
}

enum HitArea {
    /// Apple's minimum for a touch target, in points.
    static let minimum: CGFloat = 44

    /// `rect` grown on each axis to `minimum` (never shrunk): half on each side, each side capped by `room`; what a
    /// capped side cannot take moves to the other side, up to that side's own cap.
    static func expanded(_ rect: CGRect, minimum: CGFloat = HitArea.minimum, room: HitRoom = .free) -> CGRect {
        let (x, w) = grow(rect.minX, rect.width, minimum, room.leading, room.trailing)
        let (y, h) = grow(rect.minY, rect.height, minimum, room.top, room.bottom)
        return CGRect(x: x, y: y, width: w, height: h)
    }

    private static func grow(_ origin: CGFloat, _ length: CGFloat, _ minimum: CGFloat,
                             _ beforeCap: CGFloat, _ afterCap: CGFloat) -> (CGFloat, CGFloat) {
        let half = max(0, minimum - length) / 2
        let before = min(half, beforeCap), after = min(half, afterCap)
        let moreBefore = min(beforeCap, before + (half - after)) // what the after side could not take
        let moreAfter = min(afterCap, after + (half - before))
        return (origin - moreBefore, length + moreBefore + moreAfter)
    }
}

/// The tap region of a view: its drawn frame, grown to `HitArea.minimum` where it is smaller. Layout and drawing do not move.
struct HitAreaShape: Shape {
    var minimum: CGFloat = HitArea.minimum
    var room: HitRoom = .free

    func path(in rect: CGRect) -> Path {
        Path(HitArea.expanded(rect, minimum: minimum, room: room))
    }
}

extension View {
    /// Gives the view at least a 44 x 44 pt tap region without changing its size or look. Use it on a control's label.
    /// Where a neighbour sits closer than the growth needs, pass a `room` that stops short of it.
    func hitArea(_ minimum: CGFloat = HitArea.minimum, room: HitRoom = .free) -> some View {
        contentShape(HitAreaShape(minimum: minimum, room: room))
    }
}

/// The iPhone's tabs, as the drawing's tab bar: Chats, Schedules, Inbox, More (design/juice/work-board-costs.html, 05-06).
/// More holds the screens the bar has no room for (Work, Board, Costs, How it works). Plain, so the render test and the
/// Mac's test host can draw them.
enum PhoneTab: Hashable, CaseIterable {
    case chats, schedules, inbox, more

    var title: String {
        switch self {
        case .chats: "Chats"
        case .schedules: "Schedules"
        case .inbox: "Inbox"
        case .more: "More"
        }
    }

    /// The drawing's line icon.
    var icon: FeatherIcon.Name {
        switch self {
        case .chats: .chat
        case .schedules: .clock
        case .inbox: .inbox
        case .more: .more
        }
    }

    /// What VoiceOver says: the tab's name, and for Inbox how many items wait ("Inbox, 3 waiting"); nothing extra at 0.
    func accessibilityName(waiting: Int) -> String {
        self == .inbox && waiting > 0 ? "\(title), \(waiting) waiting" : title
    }

    /// The tab a `hecate://open?tab=` link opens, and the screen inside More it pushes, if any.
    static func opening(_ tab: AppTab) -> (PhoneTab, AppTab?) {
        switch tab {
        case .orchestrator: (.chats, nil)
        case .inbox: (.inbox, nil)
        case .schedules: (.schedules, nil)
        case .graph, .board, .costs, .how: (.more, tab)
        }
    }
}

/// The drawing's tab bar: four equal tabs, icon over a 10.5 pt label, the picked one in the ink colour and the others
/// muted, an amber dot on Inbox while something waits for him, a hairline above. SwiftUI has no tab-bar trait, so each
/// tab says "tab N of 4" as its value and the group is a container named "Tabs".
struct PhoneTabBarA: View {
    let selection: PhoneTab
    /// How many items wait in the Inbox: the amber dot, and the count in the tab's spoken name.
    let inboxCount: Int
    let select: (PhoneTab) -> Void

    var body: some View {
        HStack(spacing: 0) {
            ForEach(Array(PhoneTab.allCases.enumerated()), id: \.element) { index, tab in
                Button { select(tab) } label: {
                    VStack(spacing: 3) {
                        FeatherIcon(name: tab.icon, size: 17, stroke: 1.8)
                        Text(tab.title).font(LookA.text(10.5))
                    }
                    .foregroundStyle(tab == selection ? LookA.ink : LookA.muted)
                    .overlay(alignment: .top) {
                        if tab == .inbox, inboxCount > 0 {
                            Circle().fill(LookA.waiting).frame(width: 6, height: 6).offset(x: 18, y: -2).accessibilityHidden(true)
                        }
                    }
                    .frame(maxWidth: .infinity)
                    .hitArea()
                }
                .buttonStyle(.plain)
                .accessibilityLabel(tab.accessibilityName(waiting: inboxCount))
                .accessibilityValue("tab \(index + 1) of \(PhoneTab.allCases.count)")
                .accessibilityAddTraits(tab == selection ? .isSelected : [])
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Tabs")
        .padding(.horizontal, 8).padding(.top, 8).padding(.bottom, 6)
        .background(LookA.window.opacity(0.96))
        .overlay(alignment: .top) { Rectangle().fill(RGB(0x1B1D1C).color).frame(height: 1) }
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

    init(active: Int?, projects: Int?, monthUsd: Double?, capUsd: Double?) {
        self.active = active
        self.projects = projects
        self.monthUsd = monthUsd
        self.capUsd = capUsd
    }

    @MainActor init(store: HubStore) {
        let all = (store.graph?.requests.flatMap(\.tasks) ?? []) + (store.graph?.unprompted ?? [])
        self.init(active: store.graph == nil ? nil : all.filter { !$0.ended }.count,
                  projects: store.board?.projects.count,
                  monthUsd: store.board?.spend.monthUsd,
                  capUsd: store.board?.spend.monthCapUsd)
    }

    var workDetail: String? { active.map { "\($0) active" } }
    var boardDetail: String? { projects.map { $0 == 1 ? "1 project" : "\($0) projects" } }
    var costsDetail: String? { monthUsd.map { Money.usd($0) } }
    var header: String? {
        guard let monthUsd, let capUsd else { return nil }
        return PhoneChatLine.spend(month: monthUsd, cap: capUsd)
    }
}

/// 06: the More tab: a header with the month's spend, a card of rows (Work, Board, Costs, How it works), and the
/// notifications switch. A row opens its screen through `NavigationLink(value: AppTab)`.
struct PhoneMoreScreen: View {
    let summary: PhoneMoreSummary
    @Binding var notifications: Bool
    /// Why notifications aren't working, in words, when they aren't: shown in place of the help line.
    var note: String?
    /// False in the render test, whose image renderer can't draw a scroll view's content.
    var scrolls = true

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 10) {
                Text("More").font(LookA.text(15, .semibold)).foregroundStyle(LookA.ink).accessibilityAddTraits(.isHeader)
                Spacer(minLength: 10)
                if let header = summary.header {
                    Text(header).font(LookA.text(12)).monospacedDigit().foregroundStyle(LookA.header)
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
                        row(.graph, "Work", .work, summary.workDetail)
                        divider
                        row(.board, "Board", .board, summary.boardDetail)
                        divider
                        row(.costs, "Costs", .costs, summary.costsDetail, mono: true)
                        divider
                        row(.how, "How it works", .how, nil)
                    }
                    .padding(1) // the border is outside the rows, as in the CSS
                    .background(LookA.card, in: .rect(cornerRadius: LookA.inputRadius, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: LookA.inputRadius, style: .continuous).strokeBorder(LookA.cardBorder))
                    .clipShape(.rect(cornerRadius: LookA.inputRadius, style: .continuous))
            switchCard
        }
        .padding(.horizontal, 14).padding(.top, 14).padding(.bottom, 20)
    }

    private var divider: some View { Rectangle().fill(RGB(0x191B1A).color).frame(height: 1) }

    private func row(_ tab: AppTab, _ title: String, _ icon: FeatherIcon.Name, _ detail: String?, mono: Bool = false) -> some View {
        NavigationLink(value: tab) {
            HStack(spacing: 12) {
                HStack(spacing: 10) {
                    FeatherIcon(name: icon, size: 15).foregroundStyle(LookA.secondary)
                    Text(title).font(LookA.text(14)).foregroundStyle(LookA.ink)
                }
                Spacer(minLength: 12)
                HStack(spacing: 6) {
                    if let detail { Text(detail).font(mono ? LookA.mono(12) : LookA.text(12)).foregroundStyle(LookA.muted) }
                    FeatherIcon(name: .chevron, size: 14, stroke: 1.8).foregroundStyle(LookA.muted)
                }
            }
            .frame(minHeight: 17)
            .padding(.horizontal, 14).padding(.vertical, 13)
            .hitArea()
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .combine)
    }

    private var switchCard: some View {
        HStack(alignment: .top, spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                Text("Notifications").font(LookA.text(14, .medium)).foregroundStyle(LookA.ink).padding(.vertical, 2.5)
                Text(note ?? "Notify me when an agent asks or finishes").font(LookA.text(12)).foregroundStyle(LookA.secondary)
            }
            Spacer(minLength: 0)
            PhoneSwitchA(isOn: $notifications, label: "Notify me when an agent asks or finishes")
        }
        .padding(.horizontal, 15).padding(.vertical, 14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(LookA.card, in: .rect(cornerRadius: LookA.inputRadius, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: LookA.inputRadius, style: .continuous).strokeBorder(LookA.cardBorder))
    }
}

/// The drawing's switch: 36 x 20, grey off, working-blue on, a 14 pt white knob.
struct PhoneSwitchA: View {
    @Binding var isOn: Bool
    let label: String

    var body: some View {
        Button { isOn.toggle() } label: {
            Capsule().fill(isOn ? AnyShapeStyle(LookA.working) : AnyShapeStyle(RGB(0x2B2E2D).color))
                .overlay(Capsule().strokeBorder(isOn ? AnyShapeStyle(LookA.working) : AnyShapeStyle(RGB(0x383B3A).color)))
                .overlay(alignment: .leading) {
                    Circle().fill(Color.white).frame(width: 14, height: 14)
                        .shadow(color: .black.opacity(0.45), radius: 1, y: 1)
                        .padding(.leading, 3).offset(x: isOn ? 16 : 0)
                }
                .frame(width: 36, height: 20)
                .hitArea()
        }
        .buttonStyle(.plain)
        .animation(.easeOut(duration: 0.16), value: isOn)
        .accessibilityLabel(label)
        .accessibilityValue(isOn ? "on" : "off")
        .accessibilityAddTraits(.isToggle)
    }
}
