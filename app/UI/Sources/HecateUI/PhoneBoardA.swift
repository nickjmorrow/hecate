import SharedUI
import SwiftUI

// The iPhone's Board tab, top to bottom: the questions waiting on him (answered in place, on the Inbox's own card and
// its usual-answer / risky button logic), then the projects in progress, then the ones that are done. Goals follow.

/// What the Board shows and counts. Plain, so tests can try it with made-up data.
enum PhoneBoard {
    enum Section: CaseIterable {
        case questions, inProgress, done

        var title: String {
            switch self {
            case .questions: "Waiting on you"
            case .inProgress: "In progress"
            case .done: "Done"
            }
        }
    }

    /// The order the page lists its sections in.
    static let order: [Section] = [.questions, .inProgress, .done]

    struct Sections: Equatable {
        var questions: [InboxItem]
        var inProgress: [ProjectRow]
        var done: [ProjectRow]
        /// Shown folded, after the goals.
        var inactive: [ProjectRow]
    }

    /// The questions and approvals waiting on him, all answerable here: open, not snoozed past `now`, and not from an
    /// archived project. (A one-off chat's question has no project to be archived and stays.)
    static func waiting(inbox: [InboxItem], projects: [ProjectRow], now: Date = .now) -> [InboxItem] {
        let archived = Set(projects.filter { $0.shownStatus == .archived }.map(\.id))
        return inbox.filter { item in
            [.question, .approval].contains(item.kind) && item.status == .open && !archived.contains(item.projectId) && !(item.snoozedUntil.map { $0 > now } ?? false)
        }
    }

    /// In progress: working, waiting on him, checking or paused. Done: marked done.
    /// Inactive ones sit in a folded section at the end; archived ones are left out (the Chats tab lists them).
    static func sections(inbox: [InboxItem], projects: [ProjectRow], now: Date = .now) -> Sections {
        Sections(questions: waiting(inbox: inbox, projects: projects, now: now),
                 inProgress: projects.filter { [.working, .waiting, .checking, .paused].contains($0.shownStatus) },
                 done: projects.filter { $0.shownStatus == .done },
                 inactive: projects.filter { $0.shownStatus == .inactive })
    }
}

/// The Board's body on iPhone: its sections in `PhoneBoard.order`, then goals.
struct PhoneBoardSections: View {
    let board: Board
    /// Opens a project's chat.
    var open: ((String) -> Void)?
    var now: Date = .now
    @Environment(HubStore.self) private var store
    @State private var lock = InboxLock()
    @State private var inactiveOpen = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        // While an answer settles the list stays as it was, so a second tap cannot land on the card that slides up.
        let s = PhoneBoard.sections(inbox: lock.frozen ?? store.inbox, projects: board.projects, now: now)
        PageBodyA(compact: true) {
            if !board.runner.online {
                NoteA(title: "The runner is not running", message: "Live sessions show as stuck until it is back.")
            }
            ForEach(PhoneBoard.order, id: \.self) { section in
                switch section {
                case .questions: questions(s.questions)
                case .inProgress: projects(section, s.inProgress)
                case .done: projects(section, s.done)
                }
            }
            if !board.goals.isEmpty {
                VStack(alignment: .leading, spacing: 10) {
                    SectionHeadA(title: "Goals")
                    VStack(spacing: 8) { ForEach(board.goals) { GoalCardA(goal: $0, compact: true) } }
                }
            }
            if !s.inactive.isEmpty { inactive(s.inactive) }
        }
        .arrivals(BoardMotion.ids(questions: s.questions.map(\.id), sections: [("in", s.inProgress), ("done", s.done), ("inactive", s.inactive)]))
        .environment(lock)
    }

    /// Folded until he opens it.
    private func inactive(_ rows: [ProjectRow]) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            let toggle = { MotionA.run(reduceMotion: reduceMotion) { inactiveOpen.toggle() } }
            Button(action: toggle) {
                HStack(spacing: 6) {
                    Image(systemName: "chevron.right").font(LookA.icon(11, .semibold)).rotationEffect(.degrees(inactiveOpen ? 90 : 0))
                    Text("Inactive (\(rows.count))").textRole(.caption, weight: .medium)
                    Spacer(minLength: 0)
                }
                .foregroundStyle(LookA.label)
                .padding(.vertical, 6)
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .tapTarget(action: toggle)
            .accessibilityValue(inactiveOpen ? "Showing" : "Hidden")
            if inactiveOpen {
                // No `.enters()` here: the fold opens as one (a fade), not every folded card sliding in.
                VStack(spacing: 10) {
                    ForEach(rows) { p in ProjectCardA(project: p, compact: true, picked: false) { open?(p.id) } }
                }
            }
        }
    }

    private func questions(_ items: [InboxItem]) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            SectionHeadA(title: PhoneBoard.Section.questions.title, sub: items.isEmpty ? nil : "\(items.count)")
            if items.isEmpty {
                Text("Nothing is waiting on you.").textRole(.footnote).foregroundStyle(LookA.muted)
            } else {
                VStack(spacing: 12) {
                    ForEach(items) { item in
                        VStack(alignment: .leading, spacing: Space.s) {
                            InboxCard(item: item, compact: true)
                            if item.takesWords { WordsAnswerA(item: item) }
                        }
                        .id(item.id).enters()
                    }
                }
            }
        }
    }

    @ViewBuilder private func projects(_ section: PhoneBoard.Section, _ rows: [ProjectRow]) -> some View {
        if !rows.isEmpty {
            VStack(alignment: .leading, spacing: 10) {
                SectionHeadA(title: section.title, sub: "\(rows.count)")
                VStack(spacing: 10) {
                    ForEach(rows) { p in ProjectCardA(project: p, compact: true, picked: false) { open?(p.id) }.enters() }
                }
            }
        }
    }
}

#if !os(macOS)
    /// The Board tab: the Board page in its own stack; a project picked opens its chat, the same one the Chats tab opens.
    struct PhoneBoardTab: View {
        @Environment(\.tabIsVisible) private var tabIsVisible
        @Environment(HubStore.self) private var store
        @Binding var path: [PhoneChatRoute]

        var body: some View {
            NavigationStack(path: $path) {
                BoardView(open: { path.append(.project($0)) })
                    .task(id: tabIsVisible) {
                        guard tabIsVisible else { return }
                        await store.refresh()
                    }
                    .navigationDestination(for: PhoneChatRoute.self) { route in
                        if case let .project(id) = route { PhoneProjectChat(projectID: id).hidesTabBarA() }
                    }
            }
        }
    }

    /// The Orchestrator tab: the global orchestrator's chat, the one the Chats list pins at its top. Its title is in the
    /// navigation bar, and the tab bar stays under its box (it is a tab's first screen, not a pushed one).
    struct PhoneOrchestratorTab: View {
        var body: some View {
            NavigationStack {
                PhoneOrchestratorChat()
            }
        }
    }

    /// Inbox, Ideas and Schedules, pushed from More: each puts its own title and actions in the navigation bar.
    struct PhoneMorePage: View {
        let tab: AppTab

        var body: some View {
            Group {
                switch tab {
                case .inbox: InboxScreen(compact: true)
                case .ideas: IdeasScreen(compact: true)
                case .schedules: SchedulesScreen(compact: true)
                default: EmptyView()
                }
            }
            .background(LookA.window, ignoresSafeAreaEdges: .all)
        }
    }
#endif
