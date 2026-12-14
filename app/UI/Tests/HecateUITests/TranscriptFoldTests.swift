import Testing
@testable import HecateUI

@Test func olderMessagesShowTheLatestOpenWhenNothingNewerExists() {
    let few = TranscriptFold.split([1, 2, 3], hasTurns: false)
    #expect(few.earlier.isEmpty && few.open == [1, 2, 3])
    let many = TranscriptFold.split(Array(1...9), hasTurns: false)
    #expect(many.earlier == [1, 2, 3, 4] && many.open == [5, 6, 7, 8, 9])
    #expect(TranscriptFold.split([Int](), hasTurns: false).open.isEmpty)
}

@Test func olderMessagesKeepThreeOpenBeforeNewerTurns() {
    let split = TranscriptFold.split(Array(1...6), hasTurns: true)
    #expect(split.earlier == [1, 2, 3] && split.open == [4, 5, 6])
    #expect(TranscriptFold.label(earlier: 3, expanded: false) == "Show earlier (3)")
    #expect(TranscriptFold.label(earlier: 3, expanded: true) == "Hide earlier (3)")
}

@Test func anApprovalShowsItsCodeBoxOnlyWhenItDiffersFromTheTitle() {
    #expect(ApprovalCommandText.shown(command: "Write /tmp/GREETING.md", title: "Write /tmp/GREETING.md") == nil)
    #expect(ApprovalCommandText.shown(command: " Write  /tmp/GREETING.md\n", title: "Write /tmp/GREETING.md") == nil)
    #expect(ApprovalCommandText.shown(command: nil, title: "Write /tmp/x") == nil)
    #expect(ApprovalCommandText.shown(command: "  ", title: "Run a command") == nil)
    #expect(ApprovalCommandText.shown(command: "npm test", title: "Run the tests") == "npm test")
}
