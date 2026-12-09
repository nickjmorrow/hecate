import Foundation
import Testing
@testable import HecateUI

private func item(_ kind: String, options: [String], default def: String, risky: Bool = false) throws -> InboxItem {
    let opts = options.map { #"{"label":"\#($0)","text":""}"# }.joined(separator: ",")
    let command = kind == "approval" ? #""command":"rm -f build","# : ""
    let json = #"[{"id":"i1","projectId":"kiln","kind":"\#(kind)","title":"Use the system setting as default?",\#(command)"risky":\#(risky),"options":[\#(opts)],"defaultLabel":"\#(def)","status":"open","usedDefault":false,"createdAt":"2026-12-06T04:25:09.603Z"}]"#
    return try HubJSON.decoder.decode([InboxItem].self, from: Data(json.utf8))[0]
}

@Test func anApprovalOffersYesNoOpen() throws {
    let plan = NotifyActions.plan(for: try item("approval", options: ["Allow", "Deny"], default: "Deny"))
    #expect(plan.category == "hecate.approval")
    #expect(plan.actions.map(\.title) == ["Yes", "No", "Open"])
    #expect(plan.actions.map(\.foreground) == [false, false, true], "answers run in the background, Open opens the app")
}

@Test func aRiskyItemNeverOffersAllowYesOrAnOption() throws {
    let approval = NotifyActions.plan(for: try item("approval", options: ["Allow", "Deny"], default: "Deny", risky: true))
    #expect(approval.category == "hecate.risky")
    #expect(approval.actions.map(\.title) == ["Deny", "Open"])
    #expect(!approval.actions.map(\.title).contains("Yes") && !approval.actions.map(\.id).contains("yes"))
    let question = NotifyActions.plan(for: try item("question", options: ["Yes", "No"], default: "No", risky: true))
    #expect(question.category == "hecate.risky")
    #expect(question.actions == [NotifyActions.open])
    #expect(question.labels.isEmpty)
    // An older hub's approval (no risky word) counts as risky too.
    let old = try HubJSON.decoder.decode(InboxItem.self, from: Data(#"{"id":"i1","projectId":"kiln","kind":"approval","title":"t","command":"ls","options":[{"label":"Allow","text":""},{"label":"Deny","text":""}],"defaultLabel":"Deny","status":"open","usedDefault":false,"createdAt":"2026-12-06T04:25:09.603Z"}"#.utf8))
    #expect(NotifyActions.plan(for: old).category == "hecate.risky")
    // Ordinary ones keep their actions.
    #expect(NotifyActions.plan(for: try item("approval", options: ["Allow", "Deny"], default: "Deny")).actions.map(\.title) == ["Yes", "No", "Open"])
}

@Test func aShortQuestionOffersItsOptionsDefaultFirst() throws {
    let two = NotifyActions.plan(for: try item("question", options: ["Yes", "No"], default: "No"))
    #expect(two.actions.map(\.title) == ["No", "Yes", "Open"])
    #expect(two.labels == ["No", "Yes"])
    #expect(two.category == "hecate.q:No|Yes")
    let three = NotifyActions.plan(for: try item("question", options: ["Atlas", "Kiln layout, the long one with the warm reds", "Orchard"], default: "Atlas"))
    #expect(three.actions.count == 4)
    #expect(three.actions[1].title.count <= NotifyActions.titleLimit && three.actions[1].title.hasSuffix("…"))
    #expect(three.labels[1] == "Kiln layout, the long one with the warm reds", "the answer sent is the full label")
}

@Test func aLongQuestionOffersOpenOnly() throws {
    let five = NotifyActions.plan(for: try item("question", options: ["A", "B", "C", "D", "E"], default: "A"))
    #expect(five.category == "hecate.question")
    #expect(five.actions == [NotifyActions.open])
    // A question with free text: the hub always sends 2 to 4 options, so 4 is the same as many.
    #expect(NotifyActions.plan(for: try item("question", options: ["A", "B", "C", "D"], default: "A")).actions.map(\.title) == ["Open"])
}

@Test func aButtonMapsToAnAnswer() throws {
    #expect(NotifyActions.reply(action: "yes", userInfo: [:]) == .answer("Allow"))
    #expect(NotifyActions.reply(action: "no", userInfo: [:]) == .answer("Deny"))
    #expect(NotifyActions.reply(action: "open", userInfo: [:]) == .open)
    let plan = NotifyActions.plan(for: try item("question", options: ["Yes", "No"], default: "No"))
    let info = NotifyActions.userInfo(try item("question", options: ["Yes", "No"], default: "No"), plan)
    #expect(info["inboxId"] as? String == "i1")
    #expect(NotifyActions.reply(action: "answer.0", userInfo: info) == .answer("No"))
    #expect(NotifyActions.reply(action: "answer.1", userInfo: info) == .answer("Yes"))
    #expect(NotifyActions.reply(action: "answer.2", userInfo: info) == nil, "no such option")
    #expect(NotifyActions.reply(action: "com.apple.UNNotificationDefaultActionIdentifier", userInfo: info) == nil, "a plain tap opens")
}

@Test func theTokenAndEnvironmentAreWorkedOut() {
    #expect(PushEnvironment.hex(Data([0x0a, 0xff, 0x01])) == "0aff01")
    let dev = "<dict><key>aps-environment</key>\n\t<string>development</string></dict>"
    #expect(PushEnvironment.environment(profile: dev) == "sandbox")
    #expect(PushEnvironment.environment(profile: dev.replacingOccurrences(of: "development", with: "production")) == "production")
    #expect(PushEnvironment.environment(profile: nil) == "production")
}

@Test func answerButtonsNeedAnUnlockedDeviceAndOpenOpensTheApp() throws {
    for it in [try item("approval", options: ["Allow", "Deny"], default: "Deny"), try item("question", options: ["Yes", "No", "Maybe"], default: "Yes")] {
        let category = NotifyActions.category(NotifyActions.plan(for: it))
        #expect(category.actions.count == 4 || category.actions.count == 3)
        for action in category.actions {
            if action.identifier == "open" {
                #expect(action.options.contains(.foreground) && !action.options.contains(.authenticationRequired))
            } else {
                #expect(action.options.contains(.authenticationRequired) && !action.options.contains(.foreground))
            }
        }
    }
}
