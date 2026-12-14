import Foundation
import Testing
@testable import HecateUI

@Test func ideaSizeBadgeReadsInWords() {
    #expect(IdeasText.sizeWord("S") == "Small")
    #expect(IdeasText.sizeWord("M") == "Medium")
    #expect(IdeasText.sizeWord("L") == "Large")
    #expect(IdeasText.sizeWord("XL") == "XL")
}

@Test func scheduleTimeRoundTripsThroughThePicker() {
    var cal = Calendar(identifier: .gregorian)
    cal.timeZone = TimeZone(identifier: "UTC")!
    let day = Date(timeIntervalSince1970: 1_800_000_000)
    for text in ["09:00", "00:05", "23:59", "14:30"] {
        let date = ScheduleDraft.date(fromTime: text, calendar: cal, on: day)
        #expect(ScheduleDraft.timeText(date, calendar: cal) == text)
    }
    // Text that is not a time opens the picker at 09:00.
    #expect(ScheduleDraft.timeText(ScheduleDraft.date(fromTime: "late", calendar: cal, on: day), calendar: cal) == "09:00")
    #expect(ScheduleDraft.timeText(ScheduleDraft.date(fromTime: "25:00", calendar: cal, on: day), calendar: cal) == "09:00")
}

@Test func scheduleDraftTimeDateSetsTheText() {
    var draft = ScheduleDraft()
    draft.timeDate = ScheduleDraft.date(fromTime: "07:45")
    #expect(draft.time == "07:45" && draft.timeValid)
}

@Test func failedStepIsRedOnlyOnce() {
    typealias S = GraphTask.Stage
    let stages = [S(key: .brief, status: .done), S(key: .work, status: .done), S(key: .check, status: .failed), S(key: .done, status: .failed)]
    let shown = LoopStepperA.shown(stages).map(\.status)
    #expect(shown == [.done, .done, .failed, .pending])
}

#if os(macOS)
    @Test func boardBadgeSaysQuestions() {
        #expect(SidebarText.questionBadge(1) == "1 question")
        #expect(SidebarText.questionBadge(4) == "4 questions")
    }
#endif
