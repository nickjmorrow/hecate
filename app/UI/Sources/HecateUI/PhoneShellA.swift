import Foundation
import SharedUI
import SwiftUI

// MARK: Shared parts of the iPhone shell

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

    /// The nearest SF Symbols to the drawing's line icons (message, clock, inbox, three dots).
    var symbol: String {
        switch self {
        case .chats: "bubble.left"
        case .schedules: "clock"
        case .inbox: "tray"
        case .more: "ellipsis"
        }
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
/// muted, an amber dot on Inbox while something waits for him, a hairline above.
struct PhoneTabBarA: View {
    let selection: PhoneTab
    /// Something is waiting in the Inbox: the amber dot.
    let inboxWaiting: Bool
    let select: (PhoneTab) -> Void

    var body: some View {
        HStack(spacing: 0) {
            ForEach(PhoneTab.allCases, id: \.self) { tab in
                Button { select(tab) } label: {
                    VStack(spacing: 3) {
                        Image(systemName: tab.symbol).font(LookA.icon(17)).frame(height: 17)
                        Text(tab.title).font(LookA.text(10.5))
                    }
                    .foregroundStyle(tab == selection ? LookA.ink : LookA.muted)
                    .overlay(alignment: .top) {
                        if tab == .inbox, inboxWaiting {
                            Circle().fill(LookA.waiting).frame(width: 6, height: 6).offset(x: 18, y: -2).accessibilityHidden(true)
                        }
                    }
                    .frame(maxWidth: .infinity)
                    .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .accessibilityLabel(tab == .inbox && inboxWaiting ? "Inbox, waiting for you" : tab.title)
                .accessibilityAddTraits(tab == selection ? .isSelected : [])
            }
        }
        .padding(.horizontal, 8).padding(.top, 8).padding(.bottom, 6)
        .background(LookA.window.opacity(0.96))
        .overlay(alignment: .top) { Rectangle().fill(RGB(0x1B1D1C).color).frame(height: 1) }
    }
}

/// The drawing's brand mark: a hand-drawn "h" (a stem and an arch), 14 x 16 pt, in A's grey.
struct BrandMarkA: View {
    var body: some View {
        BrandH().stroke(style: StrokeStyle(lineWidth: 1.4, lineCap: .round, lineJoin: .round))
            .frame(width: 14, height: 16).foregroundStyle(LookA.secondary).accessibilityHidden(true)
    }

    /// The SVG's two paths (viewBox 24 x 28), scaled to the frame.
    private struct BrandH: Shape {
        func path(in rect: CGRect) -> Path {
            let k = min(rect.width / 24, rect.height / 28)
            func pt(_ x: CGFloat, _ y: CGFloat) -> CGPoint { CGPoint(x: rect.minX + x * k, y: rect.minY + y * k) }
            var p = Path()
            p.move(to: pt(7, 4))
            p.addLine(to: pt(7, 22))
            p.move(to: pt(7, 15))
            p.addCurve(to: pt(12, 10), control1: pt(7, 11.8), control2: pt(9.4, 10))
            p.addCurve(to: pt(16.5, 15), control1: pt(14.6, 10), control2: pt(16.5, 11.8))
            p.addLine(to: pt(16.5, 20))
            p.addCurve(to: pt(19.5, 23.5), control1: pt(16.5, 22.2), control2: pt(17.7, 23.5))
            return p
        }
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
                        row(.graph, "Work", "checkmark.square", summary.workDetail)
                        divider
                        row(.board, "Board", "square.grid.2x2", summary.boardDetail)
                        divider
                        row(.costs, "Costs", "dollarsign", summary.costsDetail, mono: true)
                        divider
                        row(.how, "How it works", "questionmark.circle", nil)
                    }
                    .background(LookA.card, in: .rect(cornerRadius: LookA.inputRadius, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: LookA.inputRadius, style: .continuous).strokeBorder(LookA.cardBorder))
                    .clipShape(.rect(cornerRadius: LookA.inputRadius, style: .continuous))
            switchCard
        }
        .padding(.horizontal, 14).padding(.top, 14).padding(.bottom, 20)
    }

    private var divider: some View { Rectangle().fill(RGB(0x191B1A).color).frame(height: 1) }

    private func row(_ tab: AppTab, _ title: String, _ symbol: String, _ detail: String?, mono: Bool = false) -> some View {
        NavigationLink(value: tab) {
            HStack(spacing: 12) {
                HStack(spacing: 10) {
                    Image(systemName: symbol).font(LookA.icon(15)).foregroundStyle(LookA.secondary).frame(width: 15)
                    Text(title).font(LookA.text(14)).foregroundStyle(LookA.ink)
                }
                Spacer(minLength: 12)
                HStack(spacing: 6) {
                    if let detail { Text(detail).font(mono ? LookA.mono(12) : LookA.text(12)).foregroundStyle(LookA.muted) }
                    Image(systemName: "chevron.right").font(LookA.icon(11, .semibold)).foregroundStyle(LookA.muted)
                }
            }
            .padding(.horizontal, 14).padding(.vertical, 13)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .combine)
    }

    private var switchCard: some View {
        HStack(alignment: .top, spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                Text("Notifications").font(LookA.text(14, .medium)).foregroundStyle(LookA.ink)
                Text(note ?? "Notify me when an agent asks or finishes").font(LookA.text(12)).foregroundStyle(LookA.secondary)
                    .lineSpacing(1)
            }
            Spacer(minLength: 12)
            PhoneSwitchA(isOn: $notifications, label: "Notify me when an agent asks or finishes")
        }
        .padding(.horizontal, 14).padding(.vertical, 13)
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
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .animation(.easeOut(duration: 0.16), value: isOn)
        .accessibilityRepresentation { Toggle(label, isOn: $isOn) }
    }
}
