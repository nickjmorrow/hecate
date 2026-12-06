#if os(macOS)
    import SwiftUI

    /// The Mac's keyboard shortcuts, in one table so they can be checked against each other and against the ones
    /// macOS keeps for itself (see the tests).
    public enum MacShortcut: CaseIterable, Sendable {
        case newRequest, orchestrator, inbox, work, board, costs, how, messageBox, stopTask, retryTask

        public var title: String {
            switch self {
            case .newRequest: "New Request"
            case .orchestrator: "Orchestrator"
            case .inbox: "Inbox"
            case .work: "Work"
            case .board: "Board"
            case .costs: "Costs"
            case .how: "How It Works"
            case .messageBox: "Message Box"
            case .stopTask: "Stop Task"
            case .retryTask: "Retry Task"
            }
        }

        /// The key and its modifiers, as "⇧⌘I" reads: the key first, then the modifiers.
        public var key: (Character, EventModifiers) {
            switch self {
            case .newRequest: ("n", .command)
            case .orchestrator: ("0", .command)
            case .inbox: ("i", [.command, .shift])
            case .work: ("g", [.command, .shift])
            case .board: ("b", [.command, .shift])
            case .costs: ("c", [.command, .shift])
            case .how: ("h", [.command, .shift])
            case .messageBox: ("l", .command)
            case .stopTask: (".", [.command, .option])
            case .retryTask: ("r", .command)
            }
        }

        /// ⌘1 to ⌘9 open the projects in the sidebar's order.
        public static func project(_ index: Int) -> (Character, EventModifiers)? {
            (0..<9).contains(index) ? (Character(String(index + 1)), .command) : nil
        }

        /// Shortcuts macOS or every Mac app already uses: none of Hecate's may take one of these.
        public static let reserved: [(Character, EventModifiers)] = [
            ("q", .command), ("w", .command), ("h", .command), ("m", .command), (",", .command), ("h", [.command, .option]),
            ("w", [.command, .option]), ("f", [.command, .control]), ("c", .command), ("v", .command), ("x", .command),
            ("a", .command), ("z", .command), ("z", [.command, .shift]), ("`", .command), ("?", [.command, .shift]),
            ("e", [.command, .control]), (" ", [.command, .control]), (".", .command), ("f", .command), ("t", .command),
            ("k", .command), ("y", .command),
        ]
    }

    /// What the menus can do in the window in front: its screen, its projects, and the task on the screen.
    struct ShellActions {
        var projects: [ProjectRow]
        var go: (MacPick) -> Void
        var newRequest: () -> Void
        /// Set when the screen has a message box.
        var focusBox: (() -> Void)?
        /// Set when the screen is a project with a task that can be stopped, or retried.
        var stop: (() -> Void)?
        var retry: (() -> Void)?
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

    /// The menu bar's commands: New Request in File, the screens and projects in Go, and the shown task in Task.
    public struct HecateCommands: Commands {
        @FocusedValue(\.hecateShell) private var shell

        public init() {}

        public var body: some Commands {
            CommandGroup(replacing: .newItem) {
                item(.newRequest) { shell?.newRequest() }.disabled(shell == nil)
            }
            CommandMenu("Go") {
                item(.orchestrator) { shell?.go(.tab(.orchestrator)) }.disabled(shell == nil)
                ForEach(Array((shell?.projects ?? []).prefix(9).enumerated()), id: \.element.id) { i, p in
                    if let (key, mods) = MacShortcut.project(i) {
                        Button(p.name) { shell?.go(.project(p.id)) }.keyboardShortcut(KeyEquivalent(key), modifiers: mods)
                    }
                }
                Divider()
                item(.inbox) { shell?.go(.tab(.inbox)) }.disabled(shell == nil)
                item(.work) { shell?.go(.tab(.graph)) }.disabled(shell == nil)
                item(.board) { shell?.go(.tab(.board)) }.disabled(shell == nil)
                item(.costs) { shell?.go(.tab(.costs)) }.disabled(shell == nil)
                item(.how) { shell?.go(.tab(.how)) }.disabled(shell == nil)
            }
            CommandMenu("Task") {
                item(.messageBox) { shell?.focusBox?() }.disabled(shell?.focusBox == nil)
                item(.stopTask) { shell?.stop?() }.disabled(shell?.stop == nil)
                item(.retryTask) { shell?.retry?() }.disabled(shell?.retry == nil)
            }
        }

        private func item(_ s: MacShortcut, _ action: @escaping () -> Void) -> some View {
            Button(s.title, action: action).keyboardShortcut(KeyEquivalent(s.key.0), modifiers: s.key.1)
        }
    }
#endif
