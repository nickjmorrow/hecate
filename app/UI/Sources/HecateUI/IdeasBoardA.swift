import Foundation
import SharedUI
import SwiftUI

// The Ideas page: what the lead engineer and the product manager filed, for him to approve or dismiss
// (standing-roles-design.md section 4; the mocks ideas-mac.png and ideas-iphone.png). Built on the Schedules look
// (SchedLook, look A): the Mac in columns, the iPhone one list under a segmented bar.
//
// Deliberate differences from the mocks, each because the hub has nothing behind it:
// - No "Not now": the hub has approve and dismiss only. Nothing hides an idea without an answer.
// - The mocks' In work and Shipped columns are not drawn: an idea's task state is not in GET /v1/ideas. Approved holds
//   every approved idea; Start is the Next card's own Start (POST /v1/projects/:id/next/idea:<id>/start).
// - Evidence reads what the hub holds: code as file:line, history as the event's number and kind, web as the host. The
//   mock's "ui" tag has no data behind it yet.
// - The sidebar row has no unseen dot: the hub keeps no per-idea "seen" mark.
// - Every word of an idea is an agent's: shown as plain text, never as markdown or a link.

// MARK: Words

/// What the Ideas page says: plain logic, so the tests can reach it.
enum IdeasText {
    static let subtitle = "From the lead engineer and the product manager. Nothing is built until you approve it."

    static let emptyTitle = "No ideas yet"
    static let emptyBody = "The lead engineer reads a project's code and history and files problems worth fixing; the product manager reads what a project is for and files things worth adding. Each looks at one project, read-only, and files at most three ideas. Nothing runs on its own: a role looks only when you press Run now. Ideas wait here for your OK."

    static let runHelp = "Reads one project, read-only, and files at most three ideas. It may use up to $1.50 of that role's weekly budget."

    static let pausedLine = "Both roles are paused because Ideas was not opened for two weeks. Opening it starts them again."

    /// An idea's size badge in words: S, M, L (as the hub sends them) read Small, Medium, Large; anything else as sent.
    static func sizeWord(_ size: String) -> String {
        switch size.uppercased() {
        case "S": "Small"
        case "M": "Medium"
        case "L": "Large"
        default: size
        }
    }

    /// "today", "1 day ago", "3 days ago": an idea's age.
    static func age(_ date: Date, now: Date) -> String {
        let days = Int(max(0, now.timeIntervalSince(date)) / 86400)
        switch days {
        case 0: return "today"
        case 1: return "1 day ago"
        default: return "\(days) days ago"
        }
    }

    /// The tag and the words of a piece of evidence; nil for a kind this build does not know.
    static func evidence(_ e: IdeaEvidence) -> (tag: String, text: String)? {
        switch e {
        case let .code(file, line): ("code", "\(file):\(line)")
        case let .history(seq, kind): ("history", "Event \(seq), \(kind)")
        case let .web(url): ("web", URL(string: url)?.host ?? url)
        case .other: nil
        }
    }

    static func role(_ idea: Idea) -> String { (RoleKind(rawValue: idea.role) ?? .engineer).short }

    /// The ideas a filter leaves, newest first.
    static func filter(_ ideas: [Idea], role: RoleKind?, project: String?) -> [Idea] {
        ideas.filter { (role == nil || $0.role == role?.rawValue) && (project == nil || $0.projectId == project) }
            .sorted { $0.createdAt > $1.createdAt }
    }

    /// The projects a role may be run on: any the hub has not set aside.
    static func runnable(_ projects: [ProjectRow]) -> [ProjectRow] {
        projects.filter { p in
            guard let s = p.status?.status else { return true }
            return ![ProjectStatus.paused, .inactive, .archived].contains(s)
        }
    }

    /// What VoiceOver says for a card.
    /// Where an approved idea's work stands, in words: nil while nothing has started (the card then says it is on the Next list).
    /// `started`: he pressed Start on this device in this session, before the hub's own record says so.
    static func progress(_ idea: Idea, started: Bool = false) -> String? {
        if idea.work == "done" { return "Done" }
        if idea.work == "in_work" || started { return "In work: \(idea.project ?? "the project")'s orchestrator has it" }
        return nil
    }

    static func spoken(_ idea: Idea, now: Date) -> String {
        let evidence = idea.evidence.compactMap(evidence).map { "\($0.tag): \($0.text)" }.joined(separator: ". ")
        return [idea.project, role(idea), "size \(sizeWord(idea.size))", idea.title, idea.why, evidence, age(idea.createdAt, now: now)]
            .compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: ". ")
    }
}

/// The phone's three lists.
enum IdeasList: String, CaseIterable, Identifiable {
    case suggested, approved, dismissed
    var id: String { rawValue }
    var title: String { rawValue.prefix(1).uppercased() + rawValue.dropFirst() }
    var state: String { self == .suggested ? "new" : rawValue }
}

// MARK: Screen

/// The Ideas page. `compact`: the iPhone's one list. `scrolls` is false where a scroll view cannot be drawn (the render test).
struct IdeasScreen: View {
    @Environment(HubStore.self) private var store
    var compact = false
    var now: Date = .now
    var scrolls = true
    @State private var role: RoleKind?
    @State private var project: String?
    @State private var list: IdeasList = .suggested
    @State private var dismissedOpen = false

    var body: some View {
        VStack(spacing: 0) {
            // The Mac's header is the window's toolbar (window-b.html); the phone keeps its own.
            if compact { header }
            if scrolls {
                ScrollView { content }.scrollBounceBehavior(.basedOnSize)
            } else {
                content
                Spacer(minLength: 0)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .background(SchedLook.window)
        .pageToolbar("Ideas", subtitle: macSubtitle, on: !compact) {
            ToolbarItem { RunNowMenus() }
        }
        .watchesIdeas()
        .task { await store.loadIdeas() }
    }

    // MARK: Header

    /// The Mac toolbar's subtitle: how many ideas wait on him and how many he approved.
    private var macSubtitle: String? {
        guard store.ideasLoaded else { return nil }
        let waiting = all.filter { $0.state == "new" }.count, approved = all.filter { $0.state == "approved" }.count
        return "\(waiting) suggested · \(approved) approved"
    }

    private var header: some View {
        VStack(spacing: 0) {
            HStack(alignment: .top, spacing: 16) {
                Text("Ideas").textRole(.titleSmall).foregroundStyle(SchedLook.ink).accessibilityAddTraits(.isHeader)
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 16).padding(.top, 8).padding(.bottom, 12)
            Rectangle().fill(SchedLook.rule).frame(height: 1)
        }
    }

    // MARK: Body

    private var all: [Idea] { store.shownIdeas }
    private func ideas(_ state: String) -> [Idea] {
        IdeasText.filter(all.filter { $0.state == state }, role: role, project: project)
    }

    private var content: some View {
        VStack(alignment: .leading, spacing: compact ? 14 : 16) {
            if compact {
                Text(IdeasText.subtitle).textRole(.body).foregroundStyle(SchedLook.header).fixedSize(horizontal: false, vertical: true)
            }
            if let note = store.ideaNote {
                Text(note.text).textRole(.callout).foregroundStyle(note.failed ? AnyShapeStyle(SchedLook.waiting) : AnyShapeStyle(SchedLook.done))
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityAddTraits(.updatesFrequently)
            }
            if store.ideasPaused {
                Text(IdeasText.pausedLine).textRole(.callout).foregroundStyle(SchedLook.waiting).fixedSize(horizontal: false, vertical: true)
            }
            if !store.ideasLoaded {
                Text("Reading the ideas…").textRole(.body).foregroundStyle(SchedLook.muted)
            } else if all.isEmpty {
                IdeasEmpty(compact: compact)
            } else {
                if compact { RunNowRow(compact: true) }
                if compact { segments }
                filters
                if compact { phoneList } else { columns }
            }
        }
        .padding(.horizontal, compact ? 14 : 26).padding(.top, compact ? 14 : 20).padding(.bottom, compact ? 20 : 24)
        .frame(maxWidth: .infinity, alignment: .leading)
        .tapTargets()
    }

    // MARK: Filters

    private var filters: some View {
        HStack(spacing: 8) {
            ForEach([nil, .pm, .engineer] as [RoleKind?], id: \.self) { r in
                IdeaPill(title: r.map { $0.short } ?? "All", on: role == r) { role = r }
            }
            Spacer(minLength: 8)
            Menu {
                Button("All projects") { project = nil }
                ForEach(projects, id: \.id) { p in Button(p.name) { project = p.id } }
            } label: {
                // The Mac's menus carry SF Symbol chevrons (polish D, finding 27); the phone keeps its drawn ▾ until batch E.
                HStack(spacing: 4) {
                    Text(projects.first { $0.id == project }?.name ?? "All projects")
                    if compact { Text("▾") } else { Image(systemName: "chevron.down").font(LookA.icon(9, .semibold)) }
                }
                .textRole(.callout, weight: .medium).foregroundStyle(SchedLook.secondary)
                    .padding(.horizontal, 10).padding(.vertical, 4)
                    .overlay(Capsule(style: .circular).strokeBorder(SchedLook.fieldBorder))
                    .frame(minHeight: compact ? 44 : 0)
                    .contentShape(.rect)
            }
            .buttonStyle(.plain).menuIndicator(.hidden).fixedSize()
            .accessibilityLabel("Project: \(projects.first { $0.id == project }?.name ?? "all")")
        }
    }

    /// Projects that have an idea, for the filter.
    private var projects: [(id: String, name: String)] {
        var seen = Set<String>()
        return all.compactMap { i in seen.insert(i.projectId).inserted ? (i.projectId, i.project ?? i.projectId) : nil }
            .sorted { $0.name < $1.name }
    }

    // MARK: Mac

    private var columns: some View {
        VStack(alignment: .leading, spacing: 18) {
            HStack(alignment: .top, spacing: 20) {
                column("SUGGESTED", ideas("new"), empty: "Nothing is waiting for you.")
                column("APPROVED", ideas("approved"), empty: "Nothing approved yet.")
            }
            dismissedFold
        }
    }

    private func column(_ title: String, _ items: [Idea], empty: String) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(title).textRole(.caption, weight: .bold).tracking(0.4).foregroundStyle(SchedLook.muted).accessibilityAddTraits(.isHeader)
            if items.isEmpty { Text(empty).textRole(.callout).foregroundStyle(SchedLook.muted) }
            ForEach(items) { card($0) }
        }
        .frame(maxWidth: .infinity, alignment: .topLeading)
    }

    // MARK: iPhone

    private var segments: some View {
        HStack(spacing: 0) {
            ForEach(IdeasList.allCases) { l in
                Button { list = l } label: {
                    Text(l.title).textRole(.body, weight: list == l ? .semibold : .regular)
                        .foregroundStyle(list == l ? SchedLook.ink : SchedLook.secondary)
                        .frame(maxWidth: .infinity, minHeight: 36)
                        .background(list == l ? AnyShapeStyle(LookA.input) : AnyShapeStyle(Color.clear), in: .rect(cornerRadius: Radius.small, style: .continuous))
                        .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .tapTarget { list = l }
                .accessibilityAddTraits(list == l ? .isSelected : [])
            }
        }
        .padding(2)
        .overlay(RoundedRectangle(cornerRadius: Radius.control, style: .continuous).strokeBorder(SchedLook.fieldBorder))
    }

    @ViewBuilder private var phoneList: some View {
        let items = ideas(list.state)
        if items.isEmpty {
            Text(list == .suggested ? "Nothing is waiting for you." : list == .approved ? "Nothing approved yet." : "Nothing dismissed.")
                .textRole(.body).foregroundStyle(SchedLook.muted)
        }
        ForEach(items) { list == .dismissed ? AnyView(dismissedRow($0)) : AnyView(card($0)) }
    }

    // MARK: Cards

    private func card(_ idea: Idea) -> some View {
        IdeaCard(idea: idea, compact: compact, now: now, busy: store.sending.contains("idea-\(idea.id)"),
                 started: store.hiddenNext.contains(idea.nextKey),
                 starting: store.sending.contains("next-\(idea.nextKey)"),
                 approve: { Task { await store.approveIdea(idea) } },
                 dismiss: { Task { await store.dismissIdea(idea) } },
                 start: { Task { await store.startNext(project: idea.projectId, key: idea.nextKey) } })
    }

    private func dismissedRow(_ idea: Idea) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(verbatim: "\(idea.project ?? "Project") · \(IdeasText.role(idea))").textRole(.callout).foregroundStyle(SchedLook.muted)
            Text(verbatim: idea.title).textRole(.body).foregroundStyle(SchedLook.secondary).fixedSize(horizontal: false, vertical: true)
        }
        .padding(.vertical, 4)
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder private var dismissedFold: some View {
        let dismissed = ideas("dismissed")
        if !dismissed.isEmpty {
            VStack(alignment: .leading, spacing: 8) {
                Button { dismissedOpen.toggle() } label: {
                    Group {
                        if compact {
                            Text("Dismissed ideas \(dismissedOpen ? "⌄" : "›")")
                        } else {
                            HStack(spacing: 4) {
                                Text("Dismissed ideas")
                                Image(systemName: "chevron.right").font(LookA.icon(9, .semibold)).rotationEffect(.degrees(dismissedOpen ? 90 : 0))
                            }
                        }
                    }
                    .textRole(.callout).foregroundStyle(SchedLook.muted)
                    .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Dismissed ideas, \(dismissed.count)")
                .accessibilityValue(dismissedOpen ? "shown" : "hidden")
                if dismissedOpen { ForEach(dismissed) { dismissedRow($0) } }
            }
        }
    }
}

// MARK: Pieces

/// What a role does and that nothing runs on its own, then the same Run now buttons.
private struct IdeasEmpty: View {
    let compact: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(IdeasText.emptyTitle).textRole(.titleSmall).foregroundStyle(SchedLook.ink).accessibilityAddTraits(.isHeader)
            Text(IdeasText.emptyBody).textRole(.body).foregroundStyle(SchedLook.secondary).fixedSize(horizontal: false, vertical: true)
            if compact { RunNowRow(compact: true) }
        }
        .padding(16)
        .frame(maxWidth: compact ? .infinity : 520, alignment: .leading)
        .background(SchedLook.card, in: .rect(cornerRadius: SchedLook.cardRadius, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: SchedLook.cardRadius, style: .continuous).strokeBorder(SchedLook.cardBorder))
    }
}

/// The Mac toolbar's Run Now menu: a role, then a project, queues one look (the phone's two buttons in one menu).
struct RunNowMenus: View {
    @Environment(HubStore.self) private var store

    var body: some View {
        let projects = IdeasText.runnable(store.board?.projects ?? [])
        Menu {
            ForEach(RoleKind.allCases, id: \.self) { role in
                Menu(role == .pm ? "Product Manager" : "Engineer") {
                    ForEach(projects) { p in
                        Button("Look at \(p.name)") { Task { await store.runRole(project: p, role: role) } }
                    }
                }
            }
        } label: {
            Label("Run Now", systemImage: "play").labelStyle(.titleAndIcon)
        }
        .disabled(projects.isEmpty)
        .help(IdeasText.runHelp)
    }
}

/// One Run now button per role: it asks which project, then queues one look. The hub's own words say why when it won't.
struct RunNowRow: View {
    @Environment(HubStore.self) private var store
    let compact: Bool

    var body: some View {
        let projects = IdeasText.runnable(store.board?.projects ?? [])
        VStack(alignment: compact ? .leading : .trailing, spacing: 6) {
            HStack(spacing: 8) {
                ForEach(RoleKind.allCases, id: \.self) { role in
                    Menu {
                        ForEach(projects) { p in
                            Button("Look at \(p.name)") { Task { await store.runRole(project: p, role: role) } }
                        }
                    } label: {
                        Text("Run \(role == .pm ? "product manager" : "engineer") now").textRole(.callout, weight: .medium).foregroundStyle(SchedLook.ink)
                            .padding(.horizontal, 10).padding(.vertical, 5)
                            .frame(minHeight: compact ? 44 : 0)
                            .background(SchedLook.buttonFill, in: .rect(cornerRadius: SchedLook.buttonRadius, style: .continuous))
                            .overlay(RoundedRectangle(cornerRadius: SchedLook.buttonRadius, style: .continuous).strokeBorder(SchedLook.buttonBorder))
                            .contentShape(.rect)
                    }
                    .buttonStyle(.plain).menuIndicator(.hidden).fixedSize()
                    .disabled(projects.isEmpty)
                    .help(IdeasText.runHelp)
                    .accessibilityLabel("Run \(role.spoken) now")
                    .accessibilityHint("Pick a project. \(IdeasText.runHelp)")
                }
            }
            if compact { Text(IdeasText.runHelp).textRole(.callout).foregroundStyle(SchedLook.muted).fixedSize(horizontal: false, vertical: true) }
        }
    }
}

/// A role or list filter: a small outlined pill, the picked one filled.
private struct IdeaPill: View {
    let title: String
    let on: Bool
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Text(title).textRole(.callout, weight: .medium).foregroundStyle(on ? SchedLook.ink : SchedLook.secondary)
                .padding(.horizontal, 12).padding(.vertical, 4)
                .background(on ? AnyShapeStyle(LookA.input) : AnyShapeStyle(Color.clear), in: Capsule(style: .circular))
                .overlay(Capsule(style: .circular).strokeBorder(SchedLook.fieldBorder))
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .tapTarget(action: action)
        .accessibilityAddTraits(on ? .isSelected : [])
    }
}

/// One piece of evidence: its kind as a small neutral tag (code, history, web) and where to look. Blue and amber are
/// status colours (working, waiting on him), so a kind of evidence takes neither.
private struct EvidenceRow: View {
    let tag: String
    let text: String

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Text(tag).textRole(.secondary, weight: .semibold).foregroundStyle(SchedLook.secondary)
                .padding(.horizontal, 7).padding(.vertical, 1)
                .background(ThemeExtra.well, in: Capsule(style: .circular))
                .overlay(Capsule(style: .circular).strokeBorder(ThemeColor.line))
            Text(verbatim: text).textRole(.callout).foregroundStyle(LookA.row).fixedSize(horizontal: false, vertical: true)
        }
    }
}

/// An idea's card: the project and role, its size, the title, why, the evidence, then Approve and Dismiss; an approved
/// idea says where it is and offers Start.
struct IdeaCard: View {
    let idea: Idea
    let compact: Bool
    let now: Date
    var busy = false
    var started = false
    var starting = false
    let approve: () -> Void
    let dismiss: () -> Void
    let start: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 6) {
                Text(verbatim: idea.project ?? "Project").textRole(.body, weight: .semibold).foregroundStyle(SchedLook.ink)
                Text("·").textRole(.body).foregroundStyle(SchedLook.muted)
                Text(verbatim: IdeasText.role(idea)).textRole(.body).foregroundStyle(SchedLook.muted)
                Text("·").textRole(.body).foregroundStyle(SchedLook.muted)
                Text(IdeasText.age(idea.createdAt, now: now)).textRole(.body).foregroundStyle(SchedLook.muted).lineLimit(1)
                Spacer(minLength: 6)
                Text(verbatim: IdeasText.sizeWord(idea.size)).textRole(.secondary, weight: .semibold).foregroundStyle(SchedLook.secondary)
                    .padding(.horizontal, 7).padding(.vertical, 1)
                    .overlay(Capsule(style: .circular).strokeBorder(SchedLook.fieldBorder))
                    .accessibilityHidden(true)
            }
            Text(verbatim: idea.title).textRole(.titleSmall).foregroundStyle(SchedLook.ink).fixedSize(horizontal: false, vertical: true)
            Text(verbatim: idea.why).textRole(.body).foregroundStyle(SchedLook.secondary).fixedSize(horizontal: false, vertical: true)
            VStack(alignment: .leading, spacing: 4) {
                ForEach(Array(idea.evidence.compactMap(IdeasText.evidence).enumerated()), id: \.offset) { _, e in
                    EvidenceRow(tag: e.tag, text: e.text)
                }
            }
            .padding(.top, 2)
            footer.padding(.top, 4)
        }
        .padding(compact ? 14 : 16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(SchedLook.card, in: .rect(cornerRadius: SchedLook.cardRadius, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: SchedLook.cardRadius, style: .continuous).strokeBorder(SchedLook.cardBorder))
        .opacity(busy ? 0.6 : 1)
        .accessibilityElement(children: .contain)
        .accessibilityLabel(IdeasText.spoken(idea, now: now))
    }

    @ViewBuilder private var footer: some View {
        if idea.state == "approved" {
            let inWork = started || idea.work == "in_work"
            HStack(spacing: 10) {
                Text(IdeasText.progress(idea, started: started) ?? "On \(idea.project ?? "the project")'s Next list")
                    .textRole(.callout).foregroundStyle(SchedLook.muted).fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 6)
                if !inWork && idea.work != "done" {
                    Button("Start", action: start).buttonStyle(SchedButtonStyle(kind: .primary)).disabled(starting)
                        .tapTarget(enabled: !starting, action: start)
                        .accessibilityLabel("Start: \(idea.title)")
                }
            }
        } else if idea.state == "new" {
            HStack(spacing: 10) {
                Button("Approve", action: approve).buttonStyle(SchedButtonStyle(kind: .primary)).disabled(busy)
                    .tapTarget(enabled: !busy, action: approve)
                    .accessibilityLabel("Approve: \(idea.title)")
                Spacer(minLength: 6)
                Button(action: dismiss) {
                    Text("Dismiss").textRole(.callout, weight: .medium).foregroundStyle(SchedLook.muted).padding(.horizontal, 6).padding(.vertical, 5).contentShape(.rect)
                }
                .buttonStyle(.plain).disabled(busy)
                .tapTarget(enabled: !busy, action: dismiss)
                .accessibilityLabel("Dismiss: \(idea.title)")
            }
        }
    }
}

// MARK: Reading while it is open

/// Keeps the ideas read live while the Ideas page is on screen in a visible tab, and stops when it is not: the hub counts
/// each read as his looking, so a hidden page must never read.
private struct WatchesIdeas: ViewModifier {
    @Environment(HubStore.self) private var store
    @Environment(\.tabIsVisible) private var tabIsVisible
    @State private var onScreen = false
    @State private var counted = false

    func body(content: Content) -> some View {
        content
            .onAppear { onScreen = true; update() }
            .onDisappear { onScreen = false; update() }
            .onChange(of: tabIsVisible) { update() }
    }

    private func update() {
        let wanted = onScreen && tabIsVisible
        if wanted, !counted { store.ideasWatchers += 1 } else if !wanted, counted { store.ideasWatchers -= 1 }
        counted = wanted
    }
}

extension View {
    func watchesIdeas() -> some View { modifier(WatchesIdeas()) }
}
