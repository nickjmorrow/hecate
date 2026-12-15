#if os(macOS)
    import AppKit
#endif
import Foundation
import SharedUI
import SwiftUI
import Testing
@testable import HecateUI

// The conversation, look A (design/juice/conversation-1.html): messages' times and Copy, the box's measures, the folded
// steps, when rows animate in, and the question and approval cards' buttons.

private let gmt: Calendar = {
    var c = Calendar(identifier: .gregorian)
    c.timeZone = TimeZone(identifier: "GMT")!
    return c
}()

private let us = Locale(identifier: "en_US")

/// 14 Dec 2026, 15:00 GMT, and a time on another day.
private func at(_ day: Int, _ hour: Int, _ minute: Int, year: Int = 2026, month: Int = 12) -> Date {
    gmt.date(from: DateComponents(year: year, month: month, day: day, hour: hour, minute: minute))!
}

/// The formatter may put a narrow no-break space before AM/PM; the tests read it as a space.
private func plain(_ s: String) -> String { s.replacingOccurrences(of: "\u{202F}", with: " ").replacingOccurrences(of: "\u{00A0}", with: " ") }

@Test func aMessageFromTodaySaysTodayAndItsTime() {
    let label = plain(MessageTime.label(at(14, 9, 41), now: at(14, 15, 0), calendar: gmt, locale: us))
    #expect(label == "Today 9:41 AM")
}

@Test func aMessageFromYesterdaySaysYesterday() {
    let label = plain(MessageTime.label(at(13, 21, 5), now: at(14, 8, 0), calendar: gmt, locale: us))
    #expect(label == "Yesterday 9:05 PM")
}

@Test func anOlderMessageSaysItsDayAndTimeAndTheYearOnlyWhenItIsAnotherYears() {
    let thisYear = plain(MessageTime.label(at(2, 9, 41), now: at(14, 15, 0), calendar: gmt, locale: us))
    #expect(thisYear == "Dec 2, 9:41 AM")
    let lastYear = plain(MessageTime.label(at(30, 18, 0, year: 2025, month: 11), now: at(14, 15, 0), calendar: gmt, locale: us))
    #expect(lastYear.hasPrefix("Nov 30, 2025") && lastYear.hasSuffix("6:00 PM"))
}

@Test func theFullTimeNamesTheWeekdayForVoiceOverAndTheTooltip() {
    let full = plain(MessageTime.full(at(14, 9, 41), calendar: gmt, locale: us))
    #expect(full.contains("Monday") && full.contains("December 14, 2026") && full.contains("9:41 AM"))
}

@Test func copyTakesTheMessageAsWrittenWithoutTheBlankLinesAroundIt() {
    #expect(MessageCopy.text("\n  **Done.** Tests pass.\n\n- one\n- two\n\n") == "**Done.** Tests pass.\n\n- one\n- two")
    #expect(MessageCopy.text("   ").isEmpty)
}

#if os(macOS)
    @Test func copyPutsTheMessageOnThePasteboard() {
        let board = NSPasteboard(name: NSPasteboard.Name("hecate-test-\(UUID().uuidString)"))
        defer { board.releaseGlobally() }
        board.setString("something else", forType: .string)
        MessageCopy.copy("\nShip it.\n", to: board)
        #expect(board.string(forType: .string) == "Ship it.")
    }

    /// A short message's bubble is as wide as its time and Copy line, not the column; a long one wraps at the bubble's
    /// widest (86% of the column).
    @MainActor @Test func aBubbleIsAsWideAsItsWordsUpToItsMost() {
        func width(_ text: String) -> CGFloat {
            let stack = BubbleStack {
                Text(text).textRole(.body)
                Text("Today 9:41 AM    Copy").textRole(.caption)
            }
            return NSHostingController(rootView: stack.sharedTheme(.hecate)).sizeThatFits(in: CGSize(width: ConvA.bubbleWidth, height: 2000)).width
        }
        let short = width("Hi")
        let long = width(String(repeating: "The parser tests pass on the stand-in project. ", count: 12))
        #expect(short < ConvA.bubbleWidth / 2)
        #expect(long <= ConvA.bubbleWidth && long > ConvA.bubbleWidth - 40)
    }

    /// A short reply still being written keeps its time's room, so its bubble is as wide as when it is stored.
    @MainActor @Test func aShortLiveReplyIsAsWideAsItWillBeOnceStored() {
        func width(time: Date?, reserves: Bool) -> CGFloat {
            let stack = BubbleStack {
                Text("Yes.").textRole(.body)
                MessageMetaA(time: time, copy: "Yes.", who: "the reply", reservesTime: reserves)
            }
            return NSHostingController(rootView: stack.sharedTheme(.hecate)).sizeThatFits(in: CGSize(width: ConvA.bubbleWidth, height: 2000)).width
        }
        let stored = width(time: .now, reserves: false)
        #expect(width(time: nil, reserves: true) == stored)
        #expect(width(time: nil, reserves: false) < stored, "without the kept room the bubble would widen when stored")
    }

    /// The measure cache never keeps an old size: a reply's bubble grows with its words as they stream in.
    @MainActor @Test func aBubbleGrowsWithItsTextDespiteTheMeasureCache() {
        func stack(_ text: String) -> some View {
            BubbleStack {
                Text(text).textRole(.body)
                Text("Copy").textRole(.caption)
            }
            .sharedTheme(.hecate)
        }
        let host = NSHostingController(rootView: stack("Hi"))
        let bounds = CGSize(width: ConvA.bubbleWidth, height: 2000)
        let before = host.sizeThatFits(in: bounds)
        host.rootView = stack(String(repeating: "The parser tests pass. ", count: 20))
        let after = host.sizeThatFits(in: bounds)
        #expect(after.width > before.width && after.height > before.height)
    }
#endif

@MainActor @Test func messageTimesMoveOnWhenTheDayChanges() {
    let clock = DayClock.shared
    let before = clock.day
    NotificationCenter.default.post(name: .NSCalendarDayChanged, object: nil)
    #expect(clock.day == before + 1, "a new day redraws every time label")
}

@Test func theIPhonesCopyIsAFullTapTarget() {
    // The Copy label is a caption with 2 pt over and under it (16 to 20 pt tall): its region reaches 44 by 44.
    for height in [16.0, 18, 20] {
        let region = TapTargets.resolve([.init(rect: CGRect(x: 300, y: 100, width: 38, height: height), growth: MessageMetaA.copyGrowth)])[0]
        #expect(region.height >= TapTargets.minimum && region.width >= TapTargets.minimum, "\(height) pt tall: \(region.size)")
    }
}

@Test func theBoxIsPaddedEvenlyAndItsControlsShareOneRow() {
    // As much space over the text as under the controls' row, on both platforms; the drawing's numbers.
    #expect(ComposerMetrics.evenPadding(ComposerMetrics.mac) && ComposerMetrics.evenPadding(ComposerMetrics.phone))
    #expect(ComposerMetrics.mac.top == 12 && ComposerMetrics.mac.leading == 14)
    #expect(ComposerMetrics.phone.top == 10 && ComposerMetrics.phone.leading == 12)
    #expect(!ComposerMetrics.evenPadding(EdgeInsets(top: 12, leading: 14, bottom: 22, trailing: 14)))
    // Send, Stop and the microphone fill the row; attach and the model are smaller and centred on it.
    #expect(ActionButtonA.size == ComposerMetrics.control && ComposerMetrics.control == 32)
    #expect(ComposerMetrics.small == 28 && ComposerMetrics.small < ComposerMetrics.control)
    #expect(ComposerMetrics.lines == 6)
}

@Test func theMicrophoneShowsUnlessTheHubIsOutOfReachAndNeverHidesATakeStillGoing() {
    #expect(ComposerMetrics.showsMic(offline: false, listening: false))
    #expect(!ComposerMetrics.showsMic(offline: true, listening: false))
    // The hub dropped mid-take: the microphone stays, so Listening is never hidden with the take still running.
    #expect(ComposerMetrics.showsMic(offline: true, listening: true))
}

@MainActor @Test func sendingWhileListeningEndsTheTakeFirstOnBothPlatforms() {
    let dictation = Dictation()
    dictation.state = .listening
    var sentWhileListening: Bool?
    MessageBox.submit(dictation) { sentWhileListening = dictation.isActive }
    #expect(sentWhileListening == false, "the take ended before the message went")
    #expect(dictation.state == .idle)
    // A take that is finishing (released, waiting for its last words) ends too: none land in the emptied box.
    dictation.state = .finishing
    MessageBox.submit(dictation) {}
    #expect(dictation.state == .idle)
}

@MainActor @Test func goingOfflineStopsATakeThatIsWaitingOnItsPermission() {
    // The box calls stop() when the hub drops; a take with no microphone open yet goes straight back to idle.
    let dictation = Dictation()
    dictation.state = .listening
    #expect(dictation.isAsking)
    dictation.stop()
    #expect(!dictation.isActive)
}

@Test func leavingTheForegroundEndsATakeButNotThePermissionPromptsMoment() {
    #expect(Dictation.endsOnLeaving(active: false, asking: false), "backgrounded or interrupted: the take ends")
    #expect(!Dictation.endsOnLeaving(active: false, asking: true), "the permission prompt made the app inactive: keep going")
    #expect(!Dictation.endsOnLeaving(active: true, asking: false))
}

@Test func theFirstTapAfterAllowingListensOnIPhoneButTheMacKeyWaitsForTheNextPress() {
    #if os(macOS)
        #expect(!Dictation.listensAfterAsking, "the prompts took the keyboard, so the key's release was never seen")
    #else
        #expect(Dictation.listensAfterAsking, "a tap has no release to miss")
    #endif
}

private func step(_ id: String, failed: Bool = false, running: Bool = false, at: Date? = nil) -> StepLine {
    StepLine(id: id, title: "Read src/\(id).css", failed: failed, running: running, at: at)
}

@Test func foldedStepsSayHowManyAndHowTheyWent() {
    #expect(StepsSummary.count(1) == "1 step" && StepsSummary.count(3) == "3 steps")
    #expect(StepsSummary.badge([step("a"), step("b")]) == .done)
    #expect(StepsSummary.badge([step("a"), step("b", failed: true)]) == .failed(1))
    #expect(StepsSummary.badge([step("a", failed: true), step("b", failed: true)]).word == "2 failed")
    #expect(StepsSummary.badge([step("a", failed: true), step("b", running: true)]) == .running)
    #expect(StepsSummary.Badge.done.word == "done" && StepsSummary.Badge.failed(1).word == "failed")
}

@Test func foldedStepsSayHowLongTheyTookOnlyWhenItIsASecondOrMore() {
    let t = at(14, 9, 0)
    #expect(StepsSummary.duration([step("a", at: t), step("b", at: t.addingTimeInterval(1.4))]) == "1.4s")
    #expect(StepsSummary.duration([step("a", at: t), step("b", at: t.addingTimeInterval(0.3))]) == nil)
    #expect(StepsSummary.duration([step("a", at: t), step("b", at: t.addingTimeInterval(190))]) == "3 min")
    #expect(StepsSummary.duration([step("a"), step("b")]) == nil)
}

@Test func aStepsVerbAndTargetSplitOnlyWhenTheTargetIsOneWord() {
    #expect(StepsSummary.split("Read src/footer.css")?.verb == "Read")
    #expect(StepsSummary.split("Read src/footer.css")?.target == "src/footer.css")
    #expect(StepsSummary.split("Run the parser tests") == nil)
    #expect(StepsSummary.split("Thinking") == nil)
}

@Test func aRunOfToolCallsFoldsIntoOneGroupThatKeepsItsFirstCallsId() {
    let items: [TranscriptItem] = [
        .owner(id: 1, text: "Fix the footer"),
        .tool(id: 2, title: "Read footer.css", result: "ok", failed: false),
        .tool(id: 3, title: "Edit footer.css", result: nil, failed: false),
        .agent(id: 4, text: "Done."),
        .tool(id: 5, title: "Ran tests", result: "passed", failed: false),
    ]
    let entries = StepGrouping.entries(items)
    #expect(entries.map(\.id) == ["i1", "s2", "i4", "s5"])
    if case let .steps(calls) = entries[1] { #expect(calls.map(\.id) == [2, 3]) } else { Issue.record("no group") }
    // A call that joins the last group keeps the group's identity: the rows above don't redraw.
    let more = StepGrouping.entries(items + [.tool(id: 6, title: "Ran lint", result: nil, failed: false)])
    #expect(more.map(\.id) == ["i1", "s2", "i4", "s5"])
}

@Test func aCallWithNoResultIsRunningOnlyWhileTheTaskIs() {
    let call = TranscriptItem.tool(id: 7, title: "Ran tests", result: nil, failed: false)
    #expect(StepGrouping.line(call, at: nil, live: true)?.running == true)
    #expect(StepGrouping.line(call, at: nil, live: false)?.running == false)
    #expect(StepGrouping.line(.agent(id: 8, text: "Hi"), at: nil, live: true) == nil)
    let failed = StepGrouping.line(.tool(id: 9, title: "Ran tests", result: "1 failed", failed: true), at: nil, live: true)
    #expect(failed?.failed == true && failed?.running == false && failed?.id == "e9")
}

@Test func onlyAFewNewRowsAnimateInNeverTheFirstLoad() {
    // First appearance: nothing settled yet, so the value is just the count (no change to animate from).
    #expect(ArrivalMotion.value(count: 40, settled: nil) == 40)
    // One to three rows arriving: the value moves with them, so they animate.
    #expect(ArrivalMotion.value(count: 11, settled: 10) == 11)
    #expect(ArrivalMotion.value(count: 13, settled: 10) == 13)
    // "Show earlier" opening many rows at once: the value holds, nothing slides.
    #expect(ArrivalMotion.value(count: 30, settled: 10) == 10)
    // Rows going (a card answered): the value holds.
    #expect(ArrivalMotion.value(count: 9, settled: 10) == 10)
}

@Test func showEarlierNeverAnimatesHoweverFewRowsItOpensOrCloses() {
    // Two earlier rows opening would pass as "a few arriving"; the toggle that brought them says otherwise.
    #expect(ArrivalMotion.value(count: 12, settled: 10, quiet: true) == 10)
    #expect(ArrivalMotion.value(count: 8, settled: 10, quiet: true) == 10)
    // The same two rows arriving on their own still animate.
    #expect(ArrivalMotion.value(count: 12, settled: 10, quiet: false) == 12)
}

@Test func theUsualAnswerIsTheOneVioletPrimaryAndDenyIsPlain() {
    // A question: its suggested answer is the primary, with the "Suggested" tag; the rest plain.
    let question = [true, false, false].map { ChoiceTone.of(usual: $0) }
    #expect(question == [.suggested, .plain, .plain])
    #expect(ChoiceTone.tagged(.suggested, approval: false) && !ChoiceTone.tagged(.plain, approval: false))
    // An approval: the usual answer is the same primary (no tag, as in the Inbox); Deny is a plain button like any other.
    let approval = [("Allow", true), ("Deny", false), ("Allow always", false)].map { ChoiceTone.of(usual: $0.1) }
    #expect(approval == [.suggested, .plain, .plain])
    #expect(!ChoiceTone.tagged(.suggested, approval: true))
    // Where Deny is the usual answer it is the primary, and Allow is plain: nothing is coloured by its words.
    #expect([("Allow", false), ("Deny", true)].map { ChoiceTone.of(usual: $0.1) } == [.plain, .suggested])
    // A risky item has no usual answer: nothing is prominent.
    #expect([false, false].map { ChoiceTone.of(usual: $0) }.allSatisfy { $0 == .plain })
}

@Test func anAnsweredCardSaysWhatHeChose() {
    #expect(AskedText.resolved(approval: true, answer: "Allow") == "You chose Allow")
    #expect(AskedText.resolved(approval: false, answer: "Keep both") == "You answered \u{201C}Keep both\u{201D}")
    #expect(AskedText.resolved(approval: false, answer: nil) == "Withdrawn")
}

@Test func aStepRowsSymbolSaysWhatKindOfStepItWas() {
    #expect(StepSymbol.forTool("Edit footer.css") == "pencil" && StepSymbol.forTool("Write notes.md") == "pencil")
    #expect(StepSymbol.forTool("Ran tests") == "terminal" && StepSymbol.forTool("Read a.swift") == "checkmark")
    #expect(StepSymbol.forStep("Started an agent on Kiln") == "terminal")
    #expect(StepSymbol.forStep("Asked you about the footer") == "questionmark")
    #expect(StepSymbol.forStep("Stopped the task") == "stop" && StepSymbol.forStep("Wrote a brief") == "text.bubble")
}
