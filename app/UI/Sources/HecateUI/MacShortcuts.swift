#if os(macOS)
    import SharedUI
    import SwiftUI

    /// The Mac's keyboard shortcuts, in one table: the menus and the shortcuts list (⌘/) are both drawn from it, and
    /// the tests check its keys against each other and against the ones macOS keeps for itself.
    public enum MacShortcut: CaseIterable, Sendable {
        case newRequest
        case jumpToProject, orchestrator, inbox, work, board, costs, how
        case messageBox, talk, modelPicker, readAloud, stopTask, retryTask
        case nextWaiting, previousWaiting, useSuggestion, allow, deny
        case archive, markInactive, pause, makeActive
        case shortcuts

        /// The menu each one sits in, in the menu bar's order.
        public enum Menu: CaseIterable, Sendable {
            case file, go, task, inbox, project, help

            public var title: String {
                switch self {
                case .file: "File"
                case .go: "Go"
                case .task: "Task"
                case .inbox: "Inbox"
                case .project: "Project"
                case .help: "Help"
                }
            }
        }

        public var menu: Menu {
            switch self {
            case .newRequest: .file
            case .jumpToProject, .orchestrator, .inbox, .work, .board, .costs, .how: .go
            case .messageBox, .talk, .modelPicker, .readAloud, .stopTask, .retryTask: .task
            case .nextWaiting, .previousWaiting, .useSuggestion, .allow, .deny: .inbox
            case .archive, .markInactive, .pause, .makeActive: .project
            case .shortcuts: .help
            }
        }

        public var title: String {
            switch self {
            case .newRequest: "New Chat"
            case .jumpToProject: "Project…"
            case .orchestrator: "Orchestrator"
            case .inbox: "Inbox"
            case .work: "Work"
            case .board: "Board"
            case .costs: "Costs"
            case .how: "How It Works"
            case .messageBox: "Message Box"
            case .talk: "Talk"
            case .modelPicker: "Model…"
            case .readAloud: "Read Replies Aloud"
            case .stopTask: "Stop Task"
            case .retryTask: "Retry Task"
            case .nextWaiting: "Next Waiting Item"
            case .previousWaiting: "Previous Waiting Item"
            case .useSuggestion: "Use Suggestion"
            case .allow: "Allow"
            case .deny: "Deny"
            case .archive: "Archive"
            case .markInactive: "Mark Inactive"
            case .pause: "Pause"
            case .makeActive: "Make Active"
            case .shortcuts: "Keyboard Shortcuts"
            }
        }

        /// What it does, for the shortcuts list.
        public var detail: String {
            switch self {
            case .newRequest: "A new chat of its own, not tied to a project"
            case .jumpToProject: "Find a project by name and open it"
            case .orchestrator: "The orchestrator's chat"
            case .inbox: "Questions and approvals waiting on you"
            case .work: "Each request and the tasks started for it"
            case .board: "Every project and its state"
            case .costs: "What the agents have spent"
            case .how: "The loop, the harness and how models are picked"
            case .messageBox: "Put the cursor in the message box"
            case .talk: "Start or stop talking into the message box"
            case .modelPicker: "Open the model picker by the message box"
            case .readAloud: "Turn reading replies aloud on or off"
            case .stopTask: "Stop the shown task, or the chat's or orchestrator's turn"
            case .retryTask: "Retry the shown project's task"
            case .nextWaiting: "Go to the next question or approval"
            case .previousWaiting: "Go to the previous question or approval"
            case .useSuggestion: "Answer the marked item with its suggestion"
            case .allow: "Allow the marked approval"
            case .deny: "Deny the marked approval"
            case .archive: "Archive the selected projects, or the one shown (Undo puts it back)"
            case .markInactive: "Mark the selected projects, or the one shown, inactive"
            case .pause: "Pause the selected projects, or the one shown"
            case .makeActive: "Bring the selected projects, or the one shown, back to what their tasks say"
            case .shortcuts: "This list"
            }
        }

        /// The key and its modifiers, as "⇧⌘I" reads: the key first, then the modifiers.
        public var key: (Character, EventModifiers) {
            switch self {
            case .newRequest: ("n", .command)
            case .jumpToProject: ("o", [.command, .shift])
            case .orchestrator: ("0", .command)
            case .inbox: ("i", [.command, .shift])
            case .work: ("g", [.command, .shift])
            case .board: ("b", [.command, .shift])
            case .costs: ("c", [.command, .shift])
            case .how: ("h", [.command, .shift])
            case .messageBox: ("l", .command)
            case .talk: ("t", [.command, .shift])
            case .modelPicker: ("m", [.command, .shift])
            case .readAloud: ("r", [.command, .shift])
            case .stopTask: (".", .command)
            case .retryTask: ("r", .command)
            case .nextWaiting: ("]", .command)
            case .previousWaiting: ("[", .command)
            case .useSuggestion: ("\r", .command)
            case .allow: ("a", [.command, .shift])
            case .deny: ("d", [.command, .shift])
            case .archive: ("a", [.command, .control])
            case .markInactive: ("i", [.command, .control])
            case .pause: ("p", [.command, .control])
            case .makeActive: ("r", [.command, .control])
            case .shortcuts: ("/", .command)
            }
        }

        /// ⌘1 to ⌘9 open the projects in the sidebar's order.
        public static func project(_ index: Int) -> (Character, EventModifiers)? {
            (0..<9).contains(index) ? (Character(String(index + 1)), .command) : nil
        }

        /// The shortcuts in one menu, in the table's order.
        public static func items(in menu: Menu) -> [MacShortcut] {
            allCases.filter { $0.menu == menu }
        }

        /// A key as the menus print it: modifiers in macOS's order (⌃⌥⇧⌘), then the key.
        public static func label(_ key: (Character, EventModifiers)) -> String {
            let (char, mods) = key
            var text = ""
            if mods.contains(.control) { text += "⌃" }
            if mods.contains(.option) { text += "⌥" }
            if mods.contains(.shift) { text += "⇧" }
            if mods.contains(.command) { text += "⌘" }
            switch char {
            case "\r": text += "↩"
            case " ": text += "Space"
            default: text += char.uppercased()
            }
            return text
        }

        /// Keys that aren't in Hecate's menus: the system's Toggle Sidebar, the message box's, holding to talk, and the
        /// project finder's.
        public static let otherKeys: [(keys: String, what: String)] = [
            ("⌃⌘S", "Show or hide the sidebar (View › Toggle Sidebar)"),
            ("Hold right ⌥", "Talk into the message box while the key is held"),
            ("↩", "Send the message"),
            ("⇧↩", "A new line in the message"),
            ("Esc", "In a message box: leave it (in the orchestrator's, also stop reading a reply aloud); it never stops a task"),
            ("↑ ↓ ↩", "In the project finder: pick a project and open it"),
        ]

        /// Shortcuts macOS or every Mac app already uses: none of Hecate's may take one of these.
        public static let reserved: [(Character, EventModifiers)] = [
            ("q", .command), ("w", .command), ("h", .command), ("m", .command), (",", .command), ("h", [.command, .option]),
            ("w", [.command, .option]), ("f", [.command, .control]), ("c", .command), ("v", .command), ("x", .command),
            ("a", .command), ("z", .command), ("z", [.command, .shift]), ("`", .command), ("?", [.command, .shift]),
            ("/", [.command, .shift]), ("e", [.command, .control]), (" ", [.command, .control]),
            ("f", .command), ("t", .command), ("k", .command), ("y", .command), ("q", [.command, .control]),
            ("3", [.command, .shift]), ("4", [.command, .shift]), ("5", [.command, .shift]), ("d", [.command, .option]),
            ("d", [.command, .control]), ("s", [.command, .control]),
        ]
    }

    /// What the menus can do in the window in front: its screen, its projects, and the task or item on the screen.
    struct ShellActions {
        var projects: [ProjectRow]
        var go: (MacPick) -> Void
        var newRequest: () -> Void
        var jumpToProject: () -> Void
        var showShortcuts: () -> Void
        /// Set when the screen has a message box (with its model picker).
        var focusBox: (() -> Void)?
        var talk: (() -> Void)?
        var pickModel: (() -> Void)?
        /// Set when the screen has something to stop (`HubStore.stopAction(for:)`); retry: a project with a task to retry.
        var stop: (() -> Void)?
        var retry: (() -> Void)?
        /// Set while something waits on him.
        var next: (() -> Void)?
        var previous: (() -> Void)?
        /// Set on the Inbox for the marked item; allow and deny only when it is an approval.
        var useSuggestion: (() -> Void)?
        var allow: (() -> Void)?
        var deny: (() -> Void)?
        /// Set when projects are selected in the sidebar, or one is shown.
        var setStatus: ((ProjectStatus) -> Void)?
        var reactivate: (() -> Void)?

        /// The action a shortcut runs here, or nil when the screen doesn't offer it (its menu item is greyed out).
        func action(_ s: MacShortcut) -> (() -> Void)? {
            switch s {
            case .newRequest: newRequest
            case .jumpToProject: projects.isEmpty ? nil : jumpToProject
            case .orchestrator: { go(.tab(.orchestrator)) }
            case .inbox: { go(.tab(.inbox)) }
            case .work: { go(.tab(.graph)) }
            case .board: { go(.tab(.board)) }
            case .costs: { go(.tab(.costs)) }
            case .how: { go(.tab(.how)) }
            case .messageBox: focusBox
            case .talk: talk
            case .modelPicker: pickModel
            case .readAloud: { MainActor.assumeIsolated { Speaker.shared.isOn.toggle() } }
            case .stopTask: stop
            case .retryTask: retry
            case .nextWaiting: next
            case .previousWaiting: previous
            case .useSuggestion: useSuggestion
            case .allow: allow
            case .deny: deny
            case .archive: setStatus.map { set in { set(.archived) } }
            case .markInactive: setStatus.map { set in { set(.inactive) } }
            case .pause: setStatus.map { set in { set(.paused) } }
            case .makeActive: reactivate
            case .shortcuts: showShortcuts
            }
        }
    }

    extension FocusedValues {
        @Entry var hecateShell: ShellActions?
    }

    /// Asks the message box on screen to take the keyboard (⌘L).
    @MainActor @Observable final class BoxFocus {
        static let shared = BoxFocus()
        private(set) var asks = 0
        func ask() { asks += 1 }
    }

    /// Asks the message box on screen to start or stop talking (⇧⌘T).
    @MainActor @Observable final class TalkRequest {
        static let shared = TalkRequest()
        private(set) var asks = 0
        func ask() { asks += 1 }
    }

    /// Which waiting item the Inbox keys act on: the one he moved to, else the first.
    @MainActor @Observable final class InboxCursor {
        static let shared = InboxCursor()
        var current: String?

        /// The marked item among the open ones: the one moved to if it is still open, else the first.
        nonisolated static func marked(_ ids: [String], _ current: String?) -> String? {
            if let current, ids.contains(current) { return current }
            return ids.first
        }

        /// One step forward or back from an item, wrapping around; from none, the first (forward) or the last (back).
        nonisolated static func step(_ ids: [String], from: String?, by: Int) -> String? {
            guard !ids.isEmpty else { return nil }
            guard let from, let i = ids.firstIndex(of: from) else { return by >= 0 ? ids.first : ids.last }
            return ids[((i + by) % ids.count + ids.count) % ids.count]
        }

        /// What to mark once an item is answered: the one after it, else the one before.
        nonisolated static func after(_ ids: [String], answering id: String) -> String? {
            guard let i = ids.firstIndex(of: id) else { return nil }
            let rest = ids.filter { $0 != id }
            return rest.isEmpty ? nil : rest[min(i, rest.count - 1)]
        }
    }

    /// The menu bar's commands, drawn from the MacShortcut table: File, Go, Task, Inbox and Help.
    public struct HecateCommands: Commands {
        @FocusedValue(\.hecateShell) private var shell

        public init() {}

        public var body: some Commands {
            CommandGroup(replacing: .newItem) {
                items(.file)
            }
            CommandMenu("Go") {
                // The finder and the orchestrator, then the projects by number, then the screens.
                let go = MacShortcut.items(in: .go)
                ForEach(go.prefix(2), id: \.self) { item($0) }
                projectItems
                Divider()
                ForEach(go.dropFirst(2), id: \.self) { item($0) }
            }
            CommandMenu("Task") { items(.task) }
            CommandMenu("Inbox") { items(.inbox) }
            CommandMenu("Project") { items(.project) }
            CommandGroup(replacing: .help) { items(.help) }
        }

        /// ⌘1 to ⌘9: the projects in the sidebar's order.
        private var projectItems: some View {
            ForEach(Array((shell?.projects ?? []).prefix(9).enumerated()), id: \.element.id) { i, p in
                if let (key, mods) = MacShortcut.project(i) {
                    Button(p.name) { shell?.go(.project(p.id)) }.keyboardShortcut(KeyEquivalent(key), modifiers: mods)
                }
            }
        }

        private func items(_ menu: MacShortcut.Menu) -> some View {
            ForEach(MacShortcut.items(in: menu), id: \.self) { item($0) }
        }

        @ViewBuilder private func item(_ s: MacShortcut) -> some View {
            if s == .readAloud {
                Toggle(s.title, isOn: Binding(get: { Speaker.shared.isOn }, set: { Speaker.shared.isOn = $0 }))
                    .keyboardShortcut(KeyEquivalent(s.key.0), modifiers: s.key.1)
                    .disabled(shell == nil)
            } else {
                let run = shell?.action(s)
                Button(s.title) { run?() }
                    .keyboardShortcut(KeyEquivalent(s.key.0), modifiers: s.key.1)
                    .disabled(run == nil)
            }
        }
    }

    /// The shortcuts list (⌘/): every menu's shortcuts from the same table the menus use, then the other keys.
    struct ShortcutsSheet: View {
        @Environment(\.dismiss) private var dismiss

        var body: some View {
            VStack(alignment: .leading, spacing: 0) {
                HStack {
                    Text("Keyboard shortcuts").textRole(.titleSmall).foregroundStyle(LookA.ink)
                    Spacer()
                    Button("Done") { dismiss() }.textRole(.body, weight: .medium).keyboardShortcut(.cancelAction)
                }
                .padding(.horizontal, 20).padding(.vertical, 14)
                Rectangle().fill(LookA.rule).frame(height: 1)
                ScrollView { ShortcutsList().padding(20) }
            }
            .frame(width: 520, height: 600)
            .background(LookA.window)
            .sharedTheme(.hecate) // a Mac sheet's root takes the theme itself
        }
    }

    /// The shortcuts list's rows: each menu's shortcuts in the table's order, then the keys outside the menus.
    struct ShortcutsList: View {
        var body: some View {
            VStack(alignment: .leading, spacing: 18) {
                ForEach(MacShortcut.Menu.allCases, id: \.self) { menu in
                    group(menu.title, rows: rows(menu))
                }
                group("Other keys", rows: MacShortcut.otherKeys.map { ($0.keys, $0.what, nil) })
            }
        }

        private func rows(_ menu: MacShortcut.Menu) -> [(String, String, String?)] {
            var rows: [(String, String, String?)] = []
            for s in MacShortcut.items(in: menu) {
                rows.append((MacShortcut.label(s.key), s.title, s.detail))
                if s == .orchestrator { rows.append(("⌘1 – ⌘9", "Projects", "The projects in the sidebar's order")) }
            }
            return rows
        }

        private func group(_ title: String, rows: [(String, String, String?)]) -> some View {
            VStack(alignment: .leading, spacing: 6) {
                Text(title).textRole(.callout, weight: .medium).foregroundStyle(LookA.muted)
                ForEach(rows, id: \.1) { keys, name, detail in
                    HStack(alignment: .firstTextBaseline, spacing: 12) {
                        Text(keys).textRole(.figure, weight: .medium).foregroundStyle(LookA.ink)
                            .frame(width: 110, alignment: .leading)
                        VStack(alignment: .leading, spacing: 1) {
                            Text(name).textRole(.body).foregroundStyle(LookA.ink)
                            if let detail { Text(detail).textRole(.callout).foregroundStyle(LookA.muted) }
                        }
                    }
                    .accessibilityElement(children: .combine)
                }
            }
        }
    }

    /// Finds a project by name (⇧⌘O): type to narrow, ↑ ↓ to move, ↩ to open, Esc to close.
    struct ProjectFinder: View {
        let projects: [ProjectRow]
        let open: (String) -> Void
        @Environment(\.dismiss) private var dismiss
        @State private var query = ""
        @State private var index = 0
        @FocusState private var focused: Bool

        /// The projects whose names contain the text, those starting with it first, each group in sidebar order.
        nonisolated static func matches(_ projects: [ProjectRow], _ query: String) -> [ProjectRow] {
            let q = query.trimmingCharacters(in: .whitespaces).lowercased()
            guard !q.isEmpty else { return projects }
            let hits = projects.filter { $0.name.lowercased().contains(q) }
            return hits.filter { $0.name.lowercased().hasPrefix(q) } + hits.filter { !$0.name.lowercased().hasPrefix(q) }
        }

        var body: some View {
            let found = Self.matches(projects, query)
            VStack(spacing: 0) {
                TextField("Project", text: $query, prompt: Text("Go to a project…").foregroundStyle(LookA.placeholder))
                    .textFieldStyle(.plain).textRole(.titleSmall, weight: .regular).foregroundStyle(LookA.ink)
                    .padding(14)
                    .focused($focused)
                    .onChange(of: query) { index = 0 }
                    .onKeyPress(.downArrow) {
                        index = min(index + 1, max(found.count - 1, 0))
                        return .handled
                    }
                    .onKeyPress(.upArrow) {
                        index = max(index - 1, 0)
                        return .handled
                    }
                    .onSubmit { choose(found.indices.contains(index) ? found[index] : nil) }
                    .onExitCommand { dismiss() }
                Rectangle().fill(LookA.rule).frame(height: 1)
                ScrollViewReader { proxy in
                    ScrollView {
                        VStack(spacing: 0) {
                            ForEach(Array(found.enumerated()), id: \.element.id) { i, p in
                                Button { choose(p) } label: {
                                    HStack {
                                        Text(p.name).textRole(.body).foregroundStyle(LookA.ink)
                                        Spacer()
                                        Text(p.state.label).textRole(.callout).foregroundStyle(LookA.muted)
                                    }
                                    .padding(.horizontal, 14).padding(.vertical, 7)
                                    .background(i == index ? AnyShapeStyle(ThemeColor.accent.soft()) : LookA.none, in: RoundedRectangle(cornerRadius: LookA.rowRadius))
                                    .contentShape(Rectangle())
                                }
                                .buttonStyle(.plain)
                                .id(p.id)
                            }
                            if found.isEmpty {
                                Text("No project called that").textRole(.body).foregroundStyle(LookA.muted).padding(14)
                            }
                        }
                        .padding(6)
                    }
                    .onChange(of: index) { if found.indices.contains(index) { proxy.scrollTo(found[index].id) } }
                }
            }
            .frame(width: 440, height: 360)
            .background(LookA.window)
            .sharedTheme(.hecate) // a Mac sheet's root takes the theme itself
            .onAppear { focused = true }
        }

        private func choose(_ p: ProjectRow?) {
            guard let p else { return }
            dismiss()
            open(p.id)
        }
    }
#endif
