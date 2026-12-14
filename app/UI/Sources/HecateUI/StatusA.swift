#if os(macOS)
    import AppKit
    import SharedUI
    import SwiftUI

    /// Project status in look A, built from design/juice/status.html (Juice, 6 Dec 2026, on look A): the filter strip
    /// with counts, the status mark and hover control on each project row, inactive rows dimmed below the rest, the
    /// folded Archived section, the bar for several selected rows, the toast with Undo, the header's status pill, the
    /// suggestion line under a project's header and the suggestions card. Its values are copied 1:1 from that file's
    /// CSS. One deliberate difference: project rows keep look A's 14 pt (orch-a.html), as the sidebar's other rows do.
    enum StatusLook {
        /// A status's colour, from the one table (StatusTable.swift).
        static func color(_ s: ProjectStatus) -> AnyShapeStyle { StatusTable.mark(s).color }
        /// The orchestrator's mark in the sidebar: the accent, which no status uses.
        static let orchestrator = ThemeColor.accent

        static let pill = ThemeExtra.well
        static let pillBorder = ThemeColor.line
        static let pillHover = ThemeColor.raised
        static let pillActive = ThemeColor.background
        static let pillActiveBorder = ThemeExtra.lineStrong
        static let selected = ThemeExtra.working.soft(.callout)
        static let check = ThemeExtra.lineStrong
        static let control = ThemeColor.raised
        static let controlBorder = ThemeExtra.lineStrong
        static let bulk = ThemeColor.card
        static let bulkBorder = ThemeColor.line
        static let bulkButton = ThemeColor.field
        static let bulkButtonBorder = ThemeExtra.lineStrong
        static let headerPill = ThemeExtra.well
        static let headerPillBorder = ThemeColor.line
        static let banner = ThemeColor.card
        static let bannerRule = ThemeExtra.rule
        static let card = ThemeColor.card
        static let cardBorder = ThemeColor.line
        static let suggestionRow = ThemeExtra.well
        static let suggestionRowBorder = ThemeColor.line
        static let suggestionPillBorder = ThemeColor.line
        static let inline = ThemeColor.field
        static let inlineBorder = ThemeColor.line
        static let toast = ThemeExtra.well
        static let toastBorder = ThemeColor.line
        static let undo = ThemeExtra.working
        static let dimmed = 0.52
        static let r3: CGFloat = 3
        static let r4: CGFloat = 4
        static let r5: CGFloat = 5
        static let r6: CGFloat = 6
        static let r7: CGFloat = 7
        static let r8: CGFloat = 8
        static let r10: CGFloat = 10
    }

    /// The status mark: its SF Symbol in its colour (never a colour alone), a little larger than the dot it replaces.
    struct StatusDotA: View {
        let status: ProjectStatus
        /// The sidebar's mark for a project whose status just follows its tasks (see `ProjectRow.sidebarMark`).
        var color: AnyShapeStyle?
        /// The symbol of a project whose status follows its tasks; the status's own when nil.
        var symbol: String?
        /// 8 pt in orch-a.html's rows, 7 pt beside status.html's checkbox.
        var size: CGFloat = 7
        var body: some View {
            let mark = StatusTable.mark(status)
            Image(systemName: symbol ?? mark.symbol).font(LookA.icon(size + 3, .bold)).foregroundStyle(color ?? mark.color)
                .frame(width: size + 5, height: size + 5).accessibilityHidden(true)
        }
    }

    extension ProjectRow {
        /// What the sidebar row says: orch-a.html's own words for a project that follows its tasks (queued, waiting, failed,
        /// with the mark to match), the status's colour and name when he or a rule has set it somewhere else.
        /// A kept status that a task state maps to (failed and waiting are both "Waiting on you", queued and working both
        /// "Working") is still that state's row.
        var sidebarMark: (word: String, color: AnyShapeStyle, symbol: String) {
            let follows = status.map { $0.status == ProjectStatus.from(state) } ?? true
            let m = follows ? StatusTable.mark(state) : StatusTable.mark(shownStatus)
            return (m.word.lowercased(), m.color, m.symbol)
        }
    }

    /// The statuses as menu items, for a row's control, its right-click menu, the header pill and the bulk bar.
    struct StatusMenuItems: View {
        @Environment(HubStore.self) private var store
        let ids: [String]
        var current: ProjectStatus?

        var body: some View {
            ForEach(ProjectStatus.allCases) { s in
                Button {
                    Task { await store.setStatus(ids, s) }
                } label: {
                    if s == current { Label(s.label, systemImage: "checkmark") } else { Text(s.label) }
                }
            }
        }
    }

    /// Filter strip: All and each status with its count (statuses with none are left out), wrapping.
    struct StatusFilterStripA: View {
        @Binding var filter: ProjectStatus?
        let projects: [ProjectRow]
        /// The free-standing chats: the filter covers them (and each project's other chats) by their state.
        var chats: [FreeChat] = []

        var body: some View {
            let shown = projects.filter { $0.shownStatus != .archived }
            let states = shown.map(\.shownStatus) + chats.map { SidebarOrder.status($0.state) }
            // status.html's strip wraps onto more lines when the pills outnumber the width.
            FlowLayout(spacing: 4, itemSpacing: 4) {
                pill("All", states.count, filter == nil) { filter = nil }
                ForEach(ProjectStatus.allCases.filter { $0 != .archived }) { s in
                    let n = states.filter { $0 == s }.count
                    if n > 0 || filter == s { pill(s.short, n, filter == s) { filter = filter == s ? nil : s } }
                }
            }
            .padding(.horizontal, 4).padding(.top, 4).padding(.bottom, 8)
        }

        private func pill(_ title: String, _ count: Int, _ on: Bool, _ action: @escaping () -> Void) -> some View {
            FilterPillA(title: title, count: count, on: on, action: action)
        }
    }

    private struct FilterPillA: View {
        let title: String
        let count: Int
        let on: Bool
        let action: () -> Void
        @State private var hovering = false

        var body: some View {
            Button(action: action) {
                HStack(spacing: 4) {
                    Text(title).lookAText(11, on ? .medium : .regular, line: LookA.line(11))
                        .foregroundStyle(on ? AnyShapeStyle(LookA.white) : hovering ? AnyShapeStyle(LookA.ink) : AnyShapeStyle(LookA.secondary))
                    Text("\(count)").lookAText(11, line: LookA.line(11)).monospacedDigit().foregroundStyle(on ? LookA.secondary : LookA.muted)
                }
                .padding(.horizontal, 6).padding(.vertical, 2)
                .background(on ? AnyShapeStyle(StatusLook.pillActive) : hovering ? AnyShapeStyle(StatusLook.pillHover) : AnyShapeStyle(StatusLook.pill),
                            in: RoundedRectangle(cornerRadius: StatusLook.r5, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: StatusLook.r5, style: .continuous)
                    .strokeBorder(on ? AnyShapeStyle(StatusLook.pillActiveBorder) : AnyShapeStyle(StatusLook.pillBorder)))
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .onHover { hovering = $0 }
            .animation(.easeOut(duration: 0.12), value: hovering)
            .accessibilityLabel("\(title), \(count)")
            .accessibilityAddTraits(on ? .isSelected : [])
        }
    }

    /// The folded Archived section: a line with its count, opened by the chevron.
    struct ArchivedFoldA<Rows: View>: View {
        let count: Int
        @Binding var open: Bool
        @ViewBuilder var rows: Rows
        @State private var hovering = false

        var body: some View {
            VStack(alignment: .leading, spacing: 2) {
                Button { open.toggle() } label: {
                    HStack {
                        HStack(spacing: 6) {
                            Image(systemName: "chevron.right").font(LookA.icon(9, .semibold))
                                .rotationEffect(.degrees(open ? 90 : 0))
                            Image(systemName: "archivebox").font(LookA.icon(10))
                            Text("Archived")
                        }
                        Spacer()
                        Text("\(count)").monospacedDigit()
                    }
                    .font(LookA.text(12))
                    .foregroundStyle(hovering ? AnyShapeStyle(LookA.row) : AnyShapeStyle(LookA.muted))
                    .padding(.horizontal, 8).padding(.vertical, 5)
                    .background(hovering ? AnyShapeStyle(LookA.hoverRow) : LookA.none, in: RoundedRectangle(cornerRadius: LookA.rowRadius, style: .continuous))
                    .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .onHover { hovering = $0 }
                .accessibilityLabel("Archived, \(count) projects")
                .accessibilityValue(open ? "open" : "folded")
                if open { rows }
            }
            .animation(.easeOut(duration: 0.15), value: open)
            .padding(.top, 6)
            .overlay(alignment: .top) { Rectangle().fill(LookA.rule).frame(height: 1) }
            .padding(.top, 6)
        }
    }

    /// The bar for several selected projects: how many, then Archive, Mark inactive and Set status….
    struct BulkBarA: View {
        @Environment(HubStore.self) private var store
        let ids: [String]
        let clear: () -> Void

        var body: some View {
            // The design's bar runs past the sidebar and cuts "Set status…" off; here the buttons wrap onto a second line, so
            // none is lost and the bar stays as wide as the sidebar.
            FlowLayout(spacing: 6, itemSpacing: 4) {
                Text("\(ids.count) selected").lookAText(11, .medium, line: LookA.line(11)).foregroundStyle(LookA.ink).fixedSize()
                    .padding(.trailing, 2)
                button("Clear", clear)
                button("Archive") { Task { await store.setStatus(ids, .archived); clear() } }
                button("Mark inactive") { Task { await store.setStatus(ids, .inactive); clear() } }
                Menu {
                    StatusMenuItems(ids: ids)
                } label: {
                    Text("Set status…").modifier(BulkButtonLook())
                }
                .menuStyle(.button).buttonStyle(.plain).menuIndicator(.hidden).fixedSize()
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 8).padding(.vertical, 6)
            .background(StatusLook.bulk, in: RoundedRectangle(cornerRadius: StatusLook.r7, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: StatusLook.r7, style: .continuous).strokeBorder(StatusLook.bulkBorder))
            .padding(.top, 8)
            .onExitCommand(perform: clear)
        }

        private func button(_ title: String, _ action: @escaping () -> Void) -> some View {
            Button(action: action) { Text(title).modifier(BulkButtonLook()) }.buttonStyle(.plain)
        }
    }

    private struct BulkButtonLook: ViewModifier {
        @State private var hovering = false
        func body(content: Content) -> some View {
            content.font(LookA.text(11)).lineLimit(1).fixedSize()
                .foregroundStyle(hovering ? AnyShapeStyle(LookA.white) : AnyShapeStyle(LookA.row))
                .padding(.horizontal, 6).padding(.vertical, 2)
                .background(hovering ? StatusLook.control : StatusLook.bulkButton, in: RoundedRectangle(cornerRadius: StatusLook.r4, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: StatusLook.r4, style: .continuous).strokeBorder(StatusLook.bulkButtonBorder))
                .onHover { hovering = $0 }
        }
    }

    /// The toast above the message box after a status change: what changed, and Undo. It goes after 8 seconds.
    struct StatusToastA: View {
        /// The gap between the toast and the message box under it (status.html).
        static let gap: CGFloat = 10
        @Environment(HubStore.self) private var store
        /// The change whose toast has had its time (⌘Z still undoes it).
        @State private var expired: UUID?
        private static let shownFor: Duration = .seconds(8)

        var body: some View {
            if let undo = store.statusUndo, undo.id != expired {
                HStack(spacing: 12) {
                    Text(undo.text).lookAText(12, line: LookA.line(12)).foregroundStyle(LookA.ink).lineLimit(1)
                    Button("Undo") { Task { await store.undoStatus(undo.id) } }
                        .buttonStyle(.plain).font(LookA.text(12, .medium)).foregroundStyle(StatusLook.undo)
                        .help("Put back what it was (⌘Z)")
                }
                .padding(.horizontal, 12).padding(.vertical, 7)
                .background(StatusLook.toast, in: RoundedRectangle(cornerRadius: StatusLook.r8, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: StatusLook.r8, style: .continuous).strokeBorder(StatusLook.toastBorder))
                .shadow(color: ThemeOverlay.shadowColor, radius: 10, y: 8)
                .transition(.opacity)
                .task(id: undo.id) {
                    try? await Task.sleep(for: Self.shownFor)
                    expired = undo.id
                }
                .accessibilityElement(children: .combine)
            }
        }
    }

    /// The header's status pill: the status, who set it and when; opens the statuses.
    struct HeaderStatusPillA: View {
        let project: ProjectRow
        @State private var hovering = false

        /// What the pill says: the status when it was set, the sidebar's word when the project follows its tasks.
        static func word(_ project: ProjectRow) -> String {
            if project.shownStatus.resting { return project.shownStatus.label }
            let word = project.sidebarMark.word
            return word.prefix(1).uppercased() + word.dropFirst()
        }

        var body: some View {
            let status = project.shownStatus
            // A project that follows its tasks says what the sidebar says (Failed, Queued, Waiting), not the status they map to.
            let word = Self.word(project)
            let who = project.status.map { "\($0.who), \(ProjectRowA.headerAge($0.at))" }
            Menu {
                StatusMenuItems(ids: [project.id], current: project.status?.status)
                if let why = project.status?.why { Divider(); Text(why) }
            } label: {
                HStack(spacing: 6) {
                    StatusDotA(status: status, color: status.resting ? nil : project.sidebarMark.color, symbol: status.resting ? nil : project.sidebarMark.symbol)
                    Text([word, who].compactMap { $0 }.joined(separator: " · ")).lookAText(12, line: LookA.line(12)).lineLimit(1)
                    Image(systemName: "chevron.down").font(LookA.icon(8, .semibold)).foregroundStyle(LookA.muted)
                }
                .foregroundStyle(hovering ? AnyShapeStyle(LookA.white) : AnyShapeStyle(LookA.row))
                .padding(.horizontal, 10).padding(.vertical, 3)
                .background(hovering ? AnyShapeStyle(ThemeColor.field) : AnyShapeStyle(StatusLook.headerPill), in: Capsule(style: .circular))
                .overlay(Capsule(style: .circular).strokeBorder(hovering ? AnyShapeStyle(ThemeExtra.lineStrong) : AnyShapeStyle(StatusLook.headerPillBorder)))
            }
            .menuStyle(.button).buttonStyle(.plain).menuIndicator(.hidden).fixedSize()
            .onHover { hovering = $0 }
            .help("Change \(project.name)'s status")
            .accessibilityLabel("Status: \(word)\(who.map { ", \($0)" } ?? "")")
        }
    }

    /// The line under a project's header when Hecate suggests a status for it: "Kiln is archived but has a new chat:
    /// reactivate?" with Reactivate and Keep archived, or the quiet and first-run suggestions with their own words.
    struct SuggestionLineA: View {
        @Environment(HubStore.self) private var store
        let project: ProjectRow
        let suggestion: StatusSuggestion

        var body: some View {
            let (yes, no) = Self.buttons(suggestion, current: project.status?.status)
            HStack(spacing: 12) {
                Text(Self.text(suggestion, name: project.name)).lookAText(12, line: LookA.line(12)).foregroundStyle(LookA.secondary).lineLimit(2)
                Spacer(minLength: 12)
                HStack(spacing: 8) {
                    Button(yes) { Task { await store.decideSuggestions([suggestion.id], accept: true) } }.buttonStyle(InlineButtonA())
                    Button(no) { Task { await store.decideSuggestions([suggestion.id], accept: false) } }.buttonStyle(InlineButtonA(ghost: true))
                }
                .disabled(store.sending.contains("suggestions"))
            }
            .padding(.horizontal, 28).padding(.vertical, 7)
            .background(StatusLook.banner)
            .overlay(alignment: .bottom) { Rectangle().fill(StatusLook.bannerRule).frame(height: 1) }
        }

        nonisolated static func text(_ s: StatusSuggestion, name: String) -> String {
            s.kind == "reactivate" ? s.why : "Suggested for \(name): \(s.status.label.lowercased()) (\(s.why))."
        }

        nonisolated static func buttons(_ s: StatusSuggestion, current: ProjectStatus?) -> (String, String) {
            if s.kind == "reactivate" { return ("Reactivate", "Keep \(current?.label.lowercased() ?? "as it is")") }
            return (s.status == .inactive ? "Mark inactive" : "Set to \(s.status.label.lowercased())", "Skip")
        }
    }

    /// A's small inline button (Accept, Reactivate), or its ghost (Skip, Keep archived, Dismiss).
    struct InlineButtonA: ButtonStyle {
        var ghost = false
        func makeBody(configuration: Configuration) -> some View {
            InlineButtonBody(configuration: configuration, ghost: ghost)
        }
    }

    private struct InlineButtonBody: View {
        let configuration: ButtonStyle.Configuration
        let ghost: Bool
        @State private var hovering = false
        @Environment(\.isEnabled) private var enabled

        var body: some View {
            configuration.label
                .font(LookA.text(11, .medium)).lineLimit(1).fixedSize()
                .foregroundStyle(ghost ? (hovering ? AnyShapeStyle(LookA.row) : AnyShapeStyle(LookA.muted)) : AnyShapeStyle(LookA.ink))
                .padding(.horizontal, 9).padding(.vertical, 3)
                .background(ghost ? (hovering ? AnyShapeStyle(LookA.hoverRow) : LookA.none) : AnyShapeStyle(hovering ? ThemeColor.raised : StatusLook.inline),
                            in: RoundedRectangle(cornerRadius: StatusLook.r5, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: StatusLook.r5, style: .continuous)
                    .strokeBorder(ghost ? LookA.none : (hovering ? AnyShapeStyle(ThemeExtra.lineStrong) : AnyShapeStyle(StatusLook.inlineBorder))))
                .opacity(enabled ? (configuration.isPressed ? 0.7 : 1) : 0.5)
                .contentShape(.rect)
                .pressScaleA(configuration.isPressed)
                .onHover { hovering = $0 }
        }
    }

    /// The suggestions card at the top of the orchestrator's chat: each project Hecate proposes a status for, with
    /// what it saw and Accept or Skip, then Accept all and Dismiss. Nothing is applied without him.
    struct SuggestionsCardA: View {
        @Environment(HubStore.self) private var store
        let rows: [(ProjectRow, StatusSuggestion)]
        @State private var listHeight: CGFloat = 0

        var body: some View {
            VStack(alignment: .leading, spacing: 10) {
                HStack(spacing: 12) {
                    Text(rows.count == 1 ? "Suggested status for 1 project, from recent activity" : "Suggested statuses for \(rows.count) projects, from recent activity")
                        .font(LookA.text(13, .medium)).foregroundStyle(LookA.ink)
                    Spacer(minLength: 0)
                    Text("Nothing is archived without you").lookAText(11, line: LookA.line(11)).foregroundStyle(LookA.muted)
                }
                // As tall as its rows, up to six, then it scrolls. (A bare ScrollView fills the height it is capped at, which left
                // an empty gap under two rows.) The height is measured from the rows.
                ScrollView { list.onGeometryChange(for: CGFloat.self) { $0.size.height } action: { listHeight = $0 } }
                    .scrollIndicators(.automatic)
                    .frame(height: min(listHeight, 6 * 38))
                HStack(spacing: 8) {
                    Button("Accept all") { Task { await store.decideSuggestions(accept: true) } }.buttonStyle(InlineButtonA())
                    Button("Dismiss") { Task { await store.decideSuggestions(accept: false) } }.buttonStyle(InlineButtonA(ghost: true))
                    Spacer()
                }
                .padding(.top, 4)
                .disabled(store.sending.contains("suggestions"))
            }
            .padding(.horizontal, 16).padding(.vertical, 14)
            .background(StatusLook.card, in: RoundedRectangle(cornerRadius: StatusLook.r10, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: StatusLook.r10, style: .continuous).strokeBorder(StatusLook.cardBorder))
        }

        private var list: some View {
            VStack(spacing: 6) {
                ForEach(rows, id: \.1.id) { p, s in row(p, s) }
            }
        }

        private func row(_ p: ProjectRow, _ s: StatusSuggestion) -> some View {
            HStack(spacing: 10) {
                HStack(spacing: 8) {
                    Text(p.name).lookAText(13, .medium, line: LookA.line(13)).foregroundStyle(LookA.ink).lineLimit(1)
                    Text(s.why).lookAText(12, line: LookA.line(12)).foregroundStyle(LookA.muted).lineLimit(1).truncationMode(.tail)
                }
                Spacer(minLength: 10)
                HStack(spacing: 8) {
                    HStack(spacing: 5) {
                        StatusDotA(status: s.status)
                        Text(s.status.label).lookAText(11, line: LookA.line(11)).foregroundStyle(LookA.row)
                    }
                    .padding(.horizontal, 8).padding(.vertical, 2)
                    .background(StatusLook.pillActive, in: Capsule(style: .circular))
                    .overlay(Capsule(style: .circular).strokeBorder(StatusLook.suggestionPillBorder))
                    Button("Accept") { Task { await store.decideSuggestions([s.id], accept: true) } }.buttonStyle(InlineButtonA())
                    Button("Skip") { Task { await store.decideSuggestions([s.id], accept: false) } }.buttonStyle(InlineButtonA(ghost: true))
                }
                .fixedSize()
            }
            .padding(.horizontal, 10).padding(.vertical, 6)
            .background(StatusLook.suggestionRow, in: RoundedRectangle(cornerRadius: StatusLook.r6, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: StatusLook.r6, style: .continuous).strokeBorder(StatusLook.suggestionRowBorder))
            .accessibilityElement(children: .contain)
            .accessibilityLabel("\(p.name): suggested \(s.status.label), \(s.why)")
        }
    }
#endif

/// Sidebar order: active projects as the hub lists them, then inactive ones; archived ones go in the fold.
enum SidebarOrder {
    /// A chat's state as the status it filters under: working, waiting on him, or done.
    static func status(_ s: AgentState) -> ProjectStatus {
        switch s {
        case .working: .working
        case .waiting: .waiting
        case .done: .done
        }
    }

    /// Whether a chat shows under the filter (always, when there is none).
    static func keeps(_ chat: ChatAgent, filter: ProjectStatus?) -> Bool {
        filter == nil || status(chat.state) == filter
    }

    /// The same for a one-off chat.
    static func keeps(_ chat: FreeChat, filter: ProjectStatus?) -> Bool {
        filter == nil || status(chat.state) == filter
    }

    static func split(_ projects: [ProjectRow], filter: ProjectStatus?) -> (shown: [ProjectRow], archived: [ProjectRow]) {
        let archived = projects.filter { $0.shownStatus == .archived }
        let rest = projects.filter { $0.shownStatus != .archived && (filter == nil || $0.shownStatus == filter) }
        return (rest.filter { !$0.shownStatus.resting } + rest.filter { $0.shownStatus.resting }, archived)
    }
}

#if os(macOS)
    /// The height of the message box with its hint line and the space under it, reported by `ComposerA`, so the toast
    /// sits a fixed gap above the box however tall it is (attachment chips, several lines, a warning).
    struct ComposerHeightKey: PreferenceKey {
        static let defaultValue: CGFloat = 0
        static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) { value = max(value, nextValue()) }
    }

    extension View {
        /// The undo notice over the window's foot: above the message box when the page has one, else 16 pt from the bottom.
        func statusToastOverBox() -> some View {
            overlayPreferenceValue(ComposerHeightKey.self, alignment: .bottom) { height in
                StatusToastA().padding(.bottom, height > 0 ? height + StatusToastA.gap : 16)
            }
        }
    }
#endif
