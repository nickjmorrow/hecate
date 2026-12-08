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
        static func color(_ s: ProjectStatus) -> Color {
            switch s {
            case .working: RGB(0x0098D6).color
            case .waiting: RGB(0xD4A72C).color
            case .checking: RGB(0x9B72CF).color
            case .done: RGB(0x00875A).color
            case .paused: RGB(0x777777).color
            case .inactive: RGB(0x525453).color
            case .archived: RGB(0x404241).color
            }
        }

        static let pill = RGB(0x161818).color
        static let pillBorder = RGB(0x262827).color
        static let pillHover = RGB(0x222524).color
        static let pillActive = RGB(0x0B0E0D).color
        static let pillActiveBorder = RGB(0x3D403F).color
        static let selected = RGB(0x0098D6).color.opacity(0.12)
        static let check = RGB(0x3C3F3E).color
        static let control = RGB(0x252827).color
        static let controlBorder = RGB(0x343736).color
        static let bulk = RGB(0x121413).color
        static let bulkBorder = RGB(0x2C2F2E).color
        static let bulkButton = RGB(0x1F2221).color
        static let bulkButtonBorder = RGB(0x303332).color
        static let headerPill = RGB(0x161817).color
        static let headerPillBorder = RGB(0x262928).color
        static let banner = RGB(0x131514).color
        static let bannerRule = RGB(0x1D201F).color
        static let card = RGB(0x111312).color
        static let cardBorder = RGB(0x222524).color
        static let suggestionRow = RGB(0x161817).color
        static let suggestionRowBorder = RGB(0x1F2221).color
        static let suggestionPillBorder = RGB(0x282B2A).color
        static let inline = RGB(0x1D201F).color
        static let inlineBorder = RGB(0x2E3130).color
        static let toast = RGB(0x191B1A).color
        static let toastBorder = RGB(0x2C2F2E).color
        static let undo = RGB(0x0098D6).color
        static let dimmed = 0.52
        static let r3: CGFloat = 3
        static let r4: CGFloat = 4
        static let r5: CGFloat = 5
        static let r6: CGFloat = 6
        static let r7: CGFloat = 7
        static let r8: CGFloat = 8
        static let r10: CGFloat = 10
    }

    /// The 7-pt status mark.
    struct StatusDotA: View {
        let status: ProjectStatus
        /// The sidebar's mark for a project whose status just follows its tasks (see `ProjectRow.sidebarMark`).
        var color: Color?
        /// 8 pt in orch-a.html's rows, 7 pt beside status.html's checkbox.
        var size: CGFloat = 7
        var body: some View {
            Circle().fill(color ?? StatusLook.color(status)).frame(width: size, height: size).accessibilityHidden(true)
        }
    }

    extension ProjectRow {
        /// What the sidebar row says: orch-a.html's own words for a project that follows its tasks (queued, waiting, failed,
        /// with the mark to match), the status's colour and name when he or a rule has set it somewhere else.
        /// A kept status that a task state maps to (failed and waiting are both "Waiting on you", queued and working both
        /// "Working") is still that state's row.
        var sidebarMark: (word: String, color: Color) {
            let follows = status.map { $0.status == ProjectStatus.from(state) } ?? true
            guard follows else { return (shownStatus.label.lowercased(), StatusLook.color(shownStatus)) }
            switch state {
            case .queued: return ("queued", StatusLook.color(.paused))
            case .waiting: return ("waiting", StatusLook.color(.waiting))
            case .failed: return ("failed", RGB(0xD63039).color)
            case .working, .stuck: return ("working", StatusLook.color(.working))
            case .checking: return ("checking", StatusLook.color(.checking))
            case .done, .idle: return ("done", StatusLook.color(.done))
            case .paused, .stopped: return (shownStatus.label.lowercased(), StatusLook.color(shownStatus))
            }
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

        var body: some View {
            let shown = projects.filter { $0.shownStatus != .archived }
            // status.html's strip wraps onto more lines when the pills outnumber the width.
            FlowLayout(spacing: 4, itemSpacing: 4) {
                pill("All", shown.count, filter == nil) { filter = nil }
                ForEach(ProjectStatus.allCases.filter { $0 != .archived }) { s in
                    let n = shown.filter { $0.shownStatus == s }.count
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
                .background(on ? StatusLook.pillActive : hovering ? StatusLook.pillHover : StatusLook.pill, in: RoundedRectangle(cornerRadius: StatusLook.r5, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: StatusLook.r5, style: .continuous).strokeBorder(on ? StatusLook.pillActiveBorder : StatusLook.pillBorder))
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .onHover { hovering = $0 }
            .animation(.easeOut(duration: 0.12), value: hovering)
            .accessibilityLabel("\(title), \(count)")
            .accessibilityAddTraits(on ? .isSelected : [])
        }
    }

    /// A project in the sidebar: its status mark, name and status word (or how long it has been quiet, when inactive);
    /// on hover a checkbox and a status control. A click opens it; ⌘-click or the checkbox selects it, ⇧-click a range.
    struct ProjectRowA: View {
        @Environment(HubStore.self) private var store
        let project: ProjectRow
        let picked: Bool
        let selected: Bool
        /// Applied to: the selection when this row is in it, else this row.
        let targets: [String]
        let open: () -> Void
        let select: (_ range: Bool) -> Void
        @State private var hovering = false

        private var status: ProjectStatus { project.shownStatus }
        private var dim: Bool { status.resting && !picked && !hovering }

        var body: some View {
            HStack(spacing: 8) {
                // orch-a.html's row: an 8 pt dot, 9 pt to the name (the Orchestrator row's own spacing); with the checkbox showing,
                // status.html's: 8 pt gaps and a 7 pt dot.
                HStack(spacing: hovering || selected ? 8 : 9) {
                    // status.html: a selected row keeps its status mark beside the checkbox.
                    if hovering || selected { checkbox }
                    if selected || !hovering {
                        StatusDotA(status: status, color: status.resting ? nil : project.sidebarMark.color, size: selected ? 7 : 8)
                    }
                    Text(project.name).lookAText(14, line: LookA.line(14)).lineLimit(1).truncationMode(.tail)
                        .foregroundStyle(selected ? AnyShapeStyle(LookA.white) : picked || hovering ? AnyShapeStyle(LookA.ink) : AnyShapeStyle(LookA.row))
                }
                Spacer(minLength: 8)
                if hovering { control } else { meta }
            }
            .padding(.horizontal, 10).padding(.vertical, 8)
            .background(background, in: RoundedRectangle(cornerRadius: LookA.rowRadius, style: .continuous))
            .opacity(status.resting ? (dim ? StatusLook.dimmed : 0.85) : 1)
            .contentShape(.rect)
            .onTapGesture {
                let mods = NSEvent.modifierFlags
                if mods.contains(.command) { select(false) } else if mods.contains(.shift) { select(true) } else { open() }
            }
            .onHover { hovering = $0 }
            .animation(.easeOut(duration: 0.14), value: hovering)
            .contextMenu {
                if targets.count > 1 { Text("\(targets.count) projects") }
                StatusMenuItems(ids: targets, current: targets.count == 1 ? project.status?.status : nil)
            }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("\(project.name), \(status.resting ? status.label : project.sidebarMark.word)")
            .accessibilityAddTraits(.isButton)
            .accessibilityAddTraits(picked || selected ? .isSelected : [])
            .accessibilityAction { open() }
            .accessibilityAction(named: selected ? "Deselect" : "Select") { select(false) }
        }

        private var background: AnyShapeStyle {
            if selected { return AnyShapeStyle(StatusLook.selected) }
            if picked { return AnyShapeStyle(LookA.activeRow) }
            return hovering ? AnyShapeStyle(LookA.hoverRow) : LookA.none
        }

        private var checkbox: some View {
            Button { select(false) } label: {
                RoundedRectangle(cornerRadius: StatusLook.r3, style: .continuous)
                    .fill(selected ? StatusLook.color(.working) : .clear)
                    .overlay(RoundedRectangle(cornerRadius: StatusLook.r3, style: .continuous).strokeBorder(selected ? StatusLook.color(.working) : StatusLook.check))
                    .overlay { if selected { Image(systemName: "checkmark").font(LookA.icon(8, .bold)).foregroundStyle(LookA.window) } }
                    .frame(width: 13, height: 13)
                    .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .help(selected ? "Deselect" : "Select (⌘-click)")
        }

        /// The status word, or for a resting project how long since anything happened.
        @ViewBuilder private var meta: some View {
            let text = status == .inactive ? (project.status.map { Self.quiet($0.at) } ?? "inactive") : status.resting ? status.label.lowercased() : project.sidebarMark.word
            Text(text).lookAText(12, line: LookA.line(12)).foregroundStyle(LookA.time)
        }

        /// The header's age, as status.html writes it: "2 min ago", then "3h ago" and "14d ago".
        static func headerAge(_ date: Date, now: Date = .now) -> String {
            let s = max(0, now.timeIntervalSince(date))
            return s < 3600 ? "\(max(1, Int(s / 60))) min ago" : quiet(date, now: now)
        }

        /// How long it has been quiet, as status.html writes it: "14d ago".
        static func quiet(_ date: Date, now: Date = .now) -> String {
            let s = max(0, now.timeIntervalSince(date))
            switch s {
            case ..<3600: return "\(max(1, Int(s / 60)))m ago"
            case ..<86400: return "\(Int(s / 3600))h ago"
            default: return "\(Int(s / 86400))d ago"
            }
        }

        private var control: some View {
            Menu {
                StatusMenuItems(ids: targets, current: targets.count == 1 ? project.status?.status : nil)
            } label: {
                HStack(spacing: 3) {
                    Text(status.short).lookAText(11, line: LookA.line(11))
                    Image(systemName: "chevron.down").font(LookA.icon(7, .semibold))
                }
                .foregroundStyle(LookA.ink)
                .padding(.horizontal, 5).padding(.vertical, 1)
                .background(StatusLook.control, in: RoundedRectangle(cornerRadius: StatusLook.r4, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: StatusLook.r4, style: .continuous).strokeBorder(StatusLook.controlBorder))
            }
            .menuStyle(.button).buttonStyle(.plain).menuIndicator(.hidden).fixedSize()
            .help("Change \(project.name)'s status")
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
                            Text("Archived")
                        }
                        Spacer()
                        Text("\(count)").monospacedDigit()
                    }
                    .font(LookA.text(12))
                    .foregroundStyle(hovering ? LookA.row : LookA.muted)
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
                .foregroundStyle(hovering ? LookA.white : LookA.row)
                .padding(.horizontal, 6).padding(.vertical, 2)
                .background(hovering ? RGB(0x2A2D2C).color : StatusLook.bulkButton, in: RoundedRectangle(cornerRadius: StatusLook.r4, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: StatusLook.r4, style: .continuous).strokeBorder(StatusLook.bulkButtonBorder))
                .onHover { hovering = $0 }
        }
    }

    /// The toast above the message box after a status change: what changed, and Undo. It goes after 8 seconds.
    struct StatusToastA: View {
        /// The gap between the toast and the message box under it (status.html).
        static let gap: CGFloat = 12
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
                .shadow(color: .black.opacity(0.45), radius: 10, y: 8)
                .padding(.bottom, 10)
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
            project.shownStatus.resting ? project.shownStatus.label : project.sidebarMark.word.capitalized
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
                    StatusDotA(status: status, color: status.resting ? nil : project.sidebarMark.color)
                    Text([word, who].compactMap { $0 }.joined(separator: " · ")).lookAText(12, line: LookA.line(12)).lineLimit(1)
                    Image(systemName: "chevron.down").font(LookA.icon(8, .semibold)).foregroundStyle(LookA.muted)
                }
                .foregroundStyle(hovering ? LookA.white : LookA.row)
                .padding(.horizontal, 10).padding(.vertical, 3)
                .background(hovering ? RGB(0x1D201F).color : StatusLook.headerPill, in: Capsule())
                .overlay(Capsule().strokeBorder(hovering ? RGB(0x363938).color : StatusLook.headerPillBorder))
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
                .background(ghost ? (hovering ? Color.white.opacity(0.04) : .clear) : (hovering ? RGB(0x272A29).color : StatusLook.inline),
                            in: RoundedRectangle(cornerRadius: StatusLook.r5, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: StatusLook.r5, style: .continuous).strokeBorder(ghost ? .clear : (hovering ? RGB(0x424544).color : StatusLook.inlineBorder)))
                .opacity(enabled ? (configuration.isPressed ? 0.7 : 1) : 0.5)
                .contentShape(.rect)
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
                    .background(StatusLook.pillActive, in: Capsule())
                    .overlay(Capsule().strokeBorder(StatusLook.suggestionPillBorder))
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
