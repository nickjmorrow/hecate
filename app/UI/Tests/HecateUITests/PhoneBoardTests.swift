// The iPhone Board's sections and badge, and where the Mac window opens, from made-up data.
import Foundation
import Testing
@testable import HecateUI

struct PhoneBoardTests {
    private let now = Date(timeIntervalSince1970: 1_800_000_000)

    private func iso(_ seconds: TimeInterval) -> String {
        Date(timeIntervalSince1970: 1_800_000_000 + seconds).formatted(Date.ISO8601FormatStyle(includingFractionalSeconds: true))
    }

    private func item(_ id: String, project: String, kind: String = "question", snoozedFor: TimeInterval? = nil) throws -> InboxItem {
        let snooze = snoozedFor.map { #""snoozedUntil":"\#(iso($0))","# } ?? ""
        return try fxDecode(InboxItem.self, """
        {"id":"\(id)","projectId":"\(project)","kind":"\(kind)","title":"Title \(id)","detail":null,"command":null,
         "options":[{"label":"Yes","text":""},{"label":"No","text":""}],\(snooze)
         "defaultLabel":"Yes","status":"open","answer":null,"usedDefault":false,"createdAt":"\(iso(-60))","answeredAt":null}
        """)
    }

    private func projects() throws -> [ProjectRow] {
        try [fxProject("kiln", "Kiln", "working", doing: "Glaze"), fxProject("atlas", "Atlas", "waiting", needsYou: true),
             fxProject("orchard", "Orchard", "done", last: "Shipped"), fxProject("old", "Old", "done", status: "archived"),
             fxProject("nap", "Nap", "done", status: "inactive"), fxProject("pause", "Pause", "done", status: "paused")]
            .map { try fxDecode(ProjectRow.self, $0) }
    }

    @Test func sectionsHoldQuestionsThenProgressThenDone() throws {
        let inbox = try [item("q1", project: "kiln"), item("q2", project: "atlas")]
        let s = PhoneBoard.sections(inbox: inbox, projects: try projects(), now: now)
        #expect(s.questions.map(\.id) == ["q1", "q2"])
        #expect(s.inProgress.map(\.id) == ["kiln", "atlas", "pause"])
        #expect(s.done.map(\.id) == ["orchard"])
        #expect(s.inactive.map(\.id) == ["nap"], "inactive ones are in their own folded section; archived ones nowhere")
    }

    @Test func theBadgeCountsApprovalsButLeavesOutSnoozedAndArchived() throws {
        let inbox = try [
            item("q1", project: "kiln"),
            item("snoozed", project: "kiln", snoozedFor: 3600),
            item("woke", project: "kiln", snoozedFor: -60), // its snooze has run out: it counts again
            item("archived", project: "old"),
            item("approval", project: "kiln", kind: "approval"),
            item("chat", project: "chat-1"), // a one-off chat's question has no project to be archived
        ]
        let waiting = PhoneBoard.waiting(inbox: inbox, projects: try projects(), now: now)
        #expect(waiting.map(\.id) == ["q1", "woke", "approval", "chat"], "an approval is answered on the board too")
    }

    @Test func noBoardMeansNothingWaitsExceptWhatTheInboxHolds() throws {
        #expect(PhoneBoard.waiting(inbox: [], projects: [], now: now).isEmpty)
        #expect(try PhoneBoard.waiting(inbox: [item("q", project: "x")], projects: [], now: now).count == 1)
    }
}

#if os(macOS)
    struct MacOpensOnTheOrchestratorTests {
        @Test func aFreshLaunchOpensTheOrchestrator() {
            #expect(MacPick.start(reloaded: nil, lastSeen: nil) == .tab(.orchestrator))
            #expect(MacPick.start(reloaded: "junk", lastSeen: nil) == .tab(.orchestrator))
        }

        @Test func aKeptPlaceIsRestored() {
            #expect(MacPick.start(reloaded: "project:kiln", lastSeen: nil) == .project("kiln"))
            #expect(MacPick.start(reloaded: nil, lastSeen: "tab:board") == .tab(.board))
            #expect(MacPick.start(reloaded: nil, lastSeen: "chat:c1") == .chat("c1"))
            // A reload's place wins over where the old window last was.
            #expect(MacPick.start(reloaded: "tab:inbox", lastSeen: "tab:board") == .tab(.inbox))
        }
    }
#endif
