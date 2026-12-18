import Foundation
import Testing
@testable import HecateUI

// The usual answer first and primary; Deny plain; no usual answer on a risky item (the hub's `risky`).

private func make(_ kind: String, _ options: [String], default def: String, risky: Bool?) throws -> InboxItem {
    let opts = options.map { #"{"label":"\#($0)","text":""}"# }.joined(separator: ",")
    let command = kind == "approval" ? #""command":"npm test","# : ""
    let flag = risky.map { #""risky":\#($0),"# } ?? ""
    let json = #"{"id":"i1","projectId":"kiln","kind":"\#(kind)","title":"Fire the kiln?",\#(command)\#(flag)"options":[\#(opts)],"defaultLabel":"\#(def)","status":"open","usedDefault":false,"createdAt":"2026-12-06T04:25:09.603Z"}"#
    return try HubJSON.decoder.decode(InboxItem.self, from: Data(json.utf8))
}

private func labels(_ options: [Option]) -> [String] { options.map(\.label) }

@Suite struct AnswerOrderTests {
    // MARK: Ordinary approvals

    @Test func anOrdinaryApprovalPutsAllowFirstAndPrimaryWhateverTheHubsDefault() throws {
        // The hub stores Deny as an approval's default; the usual answer is still Allow.
        for order in [["Allow", "Deny"], ["Deny", "Allow"]] {
            let item = try make("approval", order, default: "Deny", risky: false)
            #expect(labels(item.answersInOrder) == ["Allow", "Deny"])
            #expect(item.usualAnswer?.label == "Allow")
            #expect(item.isUsual(Option(label: "Allow", text: "")))
            #expect(!item.isUsual(Option(label: "Deny", text: "")), "Deny is never primary on an ordinary approval")
        }
    }

    // MARK: Risky items

    @Test func aRiskyApprovalHasNoPrimaryButTheSameOrder() throws {
        let item = try make("approval", ["Deny", "Allow"], default: "Deny", risky: true)
        #expect(labels(item.answersInOrder) == ["Allow", "Deny"], "the order is the ordinary one")
        #expect(item.usualAnswer == nil)
        #expect(item.options.allSatisfy { !item.isUsual($0) }, "no button is prominent, so none is the Return key's")
    }

    // MARK: The ⌘⇧A shortcut

    @Test func onlyAnOrdinaryApprovalCanBeAllowedByTheShortcut() throws {
        #expect(try make("approval", ["Allow", "Deny"], default: "Deny", risky: false).allowsByShortcut)
        #expect(try !make("approval", ["Allow", "Deny"], default: "Deny", risky: true).allowsByShortcut, "a risky approval is allowed only by its button")
        #expect(try !make("approval", ["Allow", "Deny"], default: "Deny", risky: nil).allowsByShortcut, "an older hub's approval counts as risky")
        #expect(try !make("question", ["Yes", "No"], default: "Yes", risky: false).allowsByShortcut, "a question has no Allow")
    }

    @Test func theMacShellSetsAllowOnlyBehindTheShortcutCheck() throws {
        // ⌘⇧A runs `actions.allow`; with it nil the menu item is greyed out and the key does nothing.
        let here = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        let shell = try String(contentsOf: here.appending(path: "Sources/HecateUI/MacShell.swift"), encoding: .utf8)
        let sets = shell.components(separatedBy: "\n").filter { $0.contains("actions.allow =") }
        #expect(sets.count == 1 && sets.allSatisfy { $0.contains("if item.allowsByShortcut {") }, "every place that sets the shortcut's Allow checks the item first: \(sets)")
    }

    // MARK: How the two cases look

    @Test func anOrdinaryApprovalsAllowIsTheFilledButtonAndNothingWarns() throws {
        let item = try make("approval", ["Deny", "Allow"], default: "Deny", risky: false)
        #expect(item.tone(for: Option(label: "Allow", text: "")) == .suggested)
        #expect(item.tone(for: Option(label: "Deny", text: "")) == .plain)
        #expect(item.riskNote == nil)
    }

    @Test func aRiskyApprovalLooksLikeAChoiceOnPurpose() throws {
        // No default, but not two buttons alike: Allow (what lets it run) is outlined in the waiting colour, Deny plain,
        // and a line says why nothing is picked for him.
        let item = try make("approval", ["Deny", "Allow"], default: "Deny", risky: true)
        #expect(item.tone(for: Option(label: "Allow", text: "")) == .careful)
        #expect(item.tone(for: Option(label: "Deny", text: "")) == .plain)
        #expect(item.options.allSatisfy { item.tone(for: $0) != .suggested }, "nothing is filled, so nothing is on Return")
        #expect(item.riskNote?.hasPrefix("Your call: no default.") == true)
        // An older hub that doesn't say: an approval counts as risky, so it looks the same.
        #expect(try make("approval", ["Deny", "Allow"], default: "Deny", risky: nil).tone(for: Option(label: "Allow", text: "")) == .careful)
    }

    @Test func aRiskyQuestionSaysSoButOutlinesNothing() throws {
        let item = try make("question", ["Slow", "Fast"], default: "Slow", risky: true)
        #expect(item.options.allSatisfy { item.tone(for: $0) == .plain })
        #expect(item.riskNote == "Your call: no default.")
    }

    @Test func aRiskyQuestionHasNoUsualAnswerAndNoSuggestion() throws {
        let item = try make("question", ["Land it", "Leave it", "Close"], default: "Leave it", risky: true)
        #expect(labels(item.answersInOrder) == ["Leave it", "Land it", "Close"])
        #expect(item.usualAnswer == nil)
        #if os(macOS)
            #expect(item.suggestedAnswer == nil, "it is not offered to Use suggested answers")
        #endif
        #expect(item.options.allSatisfy { !item.isUsual($0) })
    }

    @Test func aMissingRiskyFromAnOlderHubMakesAnApprovalRiskyAndAQuestionOrdinary() throws {
        #expect(try make("approval", ["Allow", "Deny"], default: "Deny", risky: nil).usualAnswer == nil)
        #expect(try make("question", ["Yes", "No"], default: "Yes", risky: nil).usualAnswer?.label == "Yes")
    }

    // MARK: Questions

    @Test func anOrdinaryQuestionPutsItsDefaultFirstAndPrimary() throws {
        let item = try make("question", ["Slow", "Fast", "Medium"], default: "Fast", risky: false)
        #expect(labels(item.answersInOrder) == ["Fast", "Slow", "Medium"], "the others keep their own order")
        #expect(item.usualAnswer?.label == "Fast")
        #if os(macOS)
            #expect(item.suggestedAnswer?.label == "Fast")
        #endif
        #expect(item.isUsual(item.options[1]) && !item.isUsual(item.options[0]))
    }

    @Test func aQuestionWhoseDefaultNamesNoOptionKeepsItsOrderWithNoPrimary() throws {
        let item = try make("question", ["Slow", "Fast"], default: "none", risky: false)
        #expect(labels(item.answersInOrder) == ["Slow", "Fast"])
        #expect(item.usualAnswer == nil)
        #if os(macOS)
            #expect(item.suggestedAnswer == nil)
        #endif
    }

    @Test func aQuestionWhoseDefaultIsNamedDenyStillGetsNoSpecialStyleBeyondBeingTheDefault() throws {
        // Only the hub's own approval default is "Deny"; a question the agent wrote with a Deny option is ordinary.
        let item = try make("question", ["Allow", "Deny"], default: "Allow", risky: false)
        #expect(item.usualAnswer?.label == "Allow")
    }

    // MARK: The board and pushes

    @Test func theBoardListsTheDefaultFirstAndPicksNothingOutWhenRisky() throws {
        let q = try fxDecode(BoardQuestion.self, #"{"id":"q1","projectId":"kiln","project":"Kiln","title":"Glaze?","options":["Yes","No","Later"],"defaultLabel":"No","createdAt":"2026-12-07T11:00:00.000Z","stale":false}"#)
        #expect(q.answersInOrder == ["No", "Yes", "Later"])
        #expect(q.usualAnswer(risky: false) == "No")
        #expect(q.usualAnswer(risky: true) == nil)
        #expect(q.risky == nil, "an older board sends none")
        let withRisk = try fxDecode(BoardQuestion.self, #"{"id":"q1","projectId":"kiln","title":"Glaze?","options":["Yes","No"],"defaultLabel":"No","createdAt":"2026-12-07T11:00:00.000Z","stale":false,"risky":true}"#)
        #expect(withRisk.risky == true)
    }

    @Test func aPushOffersAnOrdinaryQuestionItsOptionsDefaultFirstAndARiskyOneOnlyOpen() throws {
        let ordinary = NotifyActions.plan(for: try make("question", ["Yes", "No"], default: "No", risky: false))
        let risky = NotifyActions.plan(for: try make("question", ["Yes", "No"], default: "No", risky: true))
        #expect(ordinary.labels == ["No", "Yes"])
        #expect(risky.labels.isEmpty && risky.actions == [NotifyActions.open])
        let approval = NotifyActions.plan(for: try make("approval", ["Allow", "Deny"], default: "Deny", risky: false))
        #expect(approval.actions.map(\.title) == ["Yes", "No", "Open"], "Allow is first, as ever")
    }

    // MARK: Deny is never loud

    @Test func noItemsPrimaryAnswerIsEverDeny() throws {
        for kind in ["approval", "question"] {
            for risky in [false, true, nil] as [Bool?] {
                let item = try make(kind, ["Deny", "Allow"], default: "Deny", risky: risky)
                if kind == "approval" { #expect(item.usualAnswer?.label != "Deny") }
            }
        }
    }
}
