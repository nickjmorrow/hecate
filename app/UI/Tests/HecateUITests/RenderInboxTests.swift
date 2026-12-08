// Renders the Inbox from made-up data to PNGs, to compare with its Juice design by eye
// (design/juice/work-board-costs.html "05 iPhone — Inbox", design/juice/updates.html for the Mac's question card).
// Runs only when HECATE_RENDER_DIR names a folder; otherwise it does nothing. The phone is drawn here with the Mac's
// fixed type at the phone's width: the iPhone build uses Dynamic Type.
#if os(macOS)
    import AppKit
    import Foundation
    import SharedUI
    import SwiftUI
    import Testing
    @testable import HecateUI

    private func project(_ id: String, _ name: String, _ state: String) -> String {
        """
        {"id":"\(id)","name":"\(name)","state":"\(state)","stateAt":null,"doing":null,"lastDone":null,"lastDoneAt":null,"verdict":null,
         "needsYou":false,"openItems":0,"costUsd":0,"monthCostUsd":0,"budgetUsd":null}
        """
    }

    private func item(_ id: String, _ project: String, _ kind: String, _ title: String, detail: String? = nil, command: String? = nil,
                      options: [(String, String)], suggested: String, status: String = "open", answer: String? = nil,
                      usedDefault: Bool = false, created: String, answeredAt: String? = nil) throws -> InboxItem {
        let opts = options.map { #"{"label":"\#($0.0)","text":"\#($0.1)"}"# }.joined(separator: ",")
        let json = """
        {"id":"\(id)","projectId":"\(project)","kind":"\(kind)","title":"\(title)","detail":\(detail.map { "\"\($0)\"" } ?? "null"),
         "command":\(command.map { "\"\($0)\"" } ?? "null"),"options":[\(opts)],"defaultLabel":"\(suggested)","status":"\(status)",
         "answer":\(answer.map { "\"\($0)\"" } ?? "null"),"usedDefault":\(usedDefault),"createdAt":"\(created)",
         "answeredAt":\(answeredAt.map { "\"\($0)\"" } ?? "null")}
        """
        return try HubJSON.decoder.decode(InboxItem.self, from: Data(json.utf8))
    }

    @MainActor
    @Test func renderInbox() throws {
        guard let dir = ProcessInfo.processInfo.environment["HECATE_RENDER_DIR"] else { return }
        SharedTheme.appDefault = .hecate
        let board = try HubJSON.decoder.decode(Board.self, from: Data("""
        {"at":"2026-12-07T12:00:00.000Z","seq":1,"runner":{"online":true,"lastSeen":"2026-12-07T12:00:00.000Z"},
         "spend":{"monthUsd":4.12,"monthCapUsd":25,"totalUsd":30.5},
         "projects":[\(project("kiln", "Kiln", "waiting")),\(project("orchard", "Orchard", "waiting")),\(project("demo", "Demo", "done"))],
         "goals":[]}
        """.utf8))
        let now = HubJSON.parse("2026-12-07T12:00:00.000Z") ?? .now
        let open = [
            try item("q1", "kiln", "question", "Which parser should the importer use?",
                     detail: "Found both tree-sitter and the existing hand-rolled lexer in packages/importer.",
                     options: [("Keep hand-rolled", "Stay on the lexer."), ("Use tree-sitter", "Switch to tree-sitter.")], suggested: "Use tree-sitter",
                     created: "2026-12-07T11:58:00.000Z"),
            // Real shapes (the runner's guard.ts describeCall). Bash with the agent's description and a short command:
            // "Orchard asks to run" with the chip, the description under it.
            try item("a1", "orchard", "approval", "Run database migration", command: "npm run migrate",
                     options: [("Allow", "Let this one call run."), ("Deny", "Refuse it.")], suggested: "Deny", created: "2026-12-07T11:52:00.000Z"),
            // A tool with a path: title and command are the same, so the title stands alone.
            try item("a3", "kiln", "approval", "Write src/settings/theme.ts", command: "Write src/settings/theme.ts",
                     options: [("Allow", "Let this one call run."), ("Deny", "Refuse it.")], suggested: "Deny", created: "2026-12-07T11:45:00.000Z"),
            // A long command stays in a box under the title.
            try item("a2", "demo", "approval", "Deploy to production", command: "npm run build && npm run deploy -- --env=production --force",
                     options: [("Allow", "Let this one call run."), ("Deny", "Refuse it.")], suggested: "Deny", created: "2026-12-07T11:40:00.000Z"),
        ]
        let answered = [
            try item("q0", "kiln", "question", "Use the system setting as default?", options: [("Yes", ""), ("No", "")], suggested: "Yes",
                     status: "answered", answer: "Yes", created: "2026-12-07T11:30:00.000Z", answeredAt: "2026-12-07T11:46:00.000Z"),
            try item("a0", "demo", "approval", "Write GREETING.md in repo root", options: [("Allow", ""), ("Deny", "")], suggested: "Deny",
                     status: "answered", answer: "Allowed", created: "2026-12-07T09:00:00.000Z", answeredAt: "2026-12-07T10:00:00.000Z"),
        ]
        var phoneOpen = open
        phoneOpen[0].detail = nil // the phone drawing has no context line
        let store = HubStore(board: board, inbox: open, answered: answered, live: true)
        let phoneStore = HubStore(board: board, inbox: phoneOpen, answered: answered)
        let views: [(String, AnyView, CGSize)] = [
            ("inbox-iphone", AnyView(InboxScreen(compact: true, now: now, scrolls: false).environment(phoneStore)), CGSize(width: 358, height: 1100)),
        ]
        // The Mac's Inbox in its window, beside the sidebar, as updates.html draws it (880 by 760).
        let window = HStack(spacing: 0) {
            SidebarA(pick: .constant(.tab(.inbox)), selection: .constant([]), onNew: {})
            MacInbox(now: now)
        }
        .environment(store).background(LookA.window)
        try hosted(window, CGSize(width: 880, height: 760), "inbox-mac", dir)
        for (name, view, size) in views {
            let r = ImageRenderer(content: view.frame(width: size.width, height: size.height).environment(\.colorScheme, .dark))
            r.scale = 2
            guard let image = r.nsImage, let tiff = image.tiffRepresentation, let rep = NSBitmapImageRep(data: tiff),
                  let png = rep.representation(using: .png, properties: [:])
            else { Issue.record("no image for \(name)"); continue }
            try png.write(to: URL(fileURLWithPath: dir).appendingPathComponent("\(name).png"))
        }
    }
#endif
