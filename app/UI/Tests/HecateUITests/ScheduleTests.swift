import Foundation
import Testing
@testable import HecateUI

/// A weekly schedule as the hub sends it, with some keys replaced.
private func schedule(_ changes: [String: Any] = [:]) throws -> Schedule {
    var base: [String: Any] = [
        "id": "s1", "projectId": "kiln", "projectName": "Kiln", "brief": "Weekly dependency update\nthen tidy up", "spec": NSNull(),
        "model": "auto", "repeat": "weekly", "at": "09:00", "weekday": 1, "everyHours": NSNull(), "onceAt": NSNull(), "enabled": true,
        "nextRunAt": "2026-12-09T12:00:00.000Z", "lastRunAt": NSNull(), "lastTaskId": NSNull(), "lastNote": NSNull(), "lastRun": NSNull(),
        "createdAt": "2026-11-01T12:00:00.000Z", "updatedAt": "2026-11-01T12:00:00.000Z",
    ]
    base.merge(changes) { _, new in new }
    return try HubJSON.decoder.decode(Schedule.self, from: JSONSerialization.data(withJSONObject: base))
}

@Test func scheduleDecodesTheHubsShape() throws {
    let s = try schedule()
    #expect(s.repeatKind == .weekly && s.weekday == 1 && s.at == "09:00" && s.hasSpec == false)
    #expect(s.nextRunAt != nil && s.lastRun == nil)
}

@Test func scheduleWordsFollowTheDrawing() throws {
    let s = try schedule()
    #expect(ScheduleText.name(s.brief) == "Weekly dependency update")
    #expect(ScheduleText.name(String(repeating: "a", count: 50)) == String(repeating: "a", count: 42) + "…")
    #expect(ScheduleText.name("  ") == "Scheduled task")
    #expect(ScheduleText.when(s) == "Mondays 9:00")
    #expect(ScheduleText.clock("02:00") == "2:00")
    let now = try #require(s.nextRunAt).addingTimeInterval(-2 * 86400 - 60)
    #expect(ScheduleText.next(s, now: now) == "next in 2 days")
    #expect(ScheduleText.ago(now.addingTimeInterval(-5 * 86400), now: now) == "5 days ago")
    #expect(ScheduleText.result(s, now: now) == .init(tone: .quiet, label: "Not run yet", detail: nil))
}

@Test func lastResultSaysHowItEnded() throws {
    let s = try schedule(["lastRun": ["taskId": "t", "state": "failed", "finishedAt": "2026-12-02T15:20:00.000Z"], "lastNote": "skipped: Kiln was busy"])
    let now = HubJSON.parse("2026-12-07T15:20:00.000Z") ?? .now
    let r = ScheduleText.result(s, now: now)
    #expect(r.tone == .failed && r.label == "Last failed" && r.detail == "Skipped: Kiln was busy")
}

@Test func draftSendsWhatTheHubChecks() {
    var d = ScheduleDraft(projectId: "kiln")
    #expect(!d.isValid) // no brief yet
    d.brief = "  Check things  "
    #expect(d.isValid)
    var body = d.payload()
    #expect(body["brief"] as? String == "Check things" && body["repeat"] as? String == "weekly")
    #expect(body["at"] as? String == "09:00" && body["weekday"] as? Int == 1)
    d.time = "9:00"
    #expect(!d.isValid) // the hub wants 09:00
    d.repeatKind = .hours
    d.hours = "0"
    #expect(!d.isValid)
    d.hours = "6"
    body = d.payload()
    #expect(body["everyHours"] as? Int == 6 && body["at"] == nil)
    d.repeatKind = .once
    #expect(d.payload()["onceAt"] is String)
}

@Test func editingKeepsASpecBriefUntilItChanges() throws {
    let s = try schedule(["spec": ["goal": "x"]])
    #expect(s.hasSpec)
    var d = ScheduleDraft(editing: s)
    #expect(d.payload()["brief"] == nil)
    d.brief = "Something else"
    #expect(d.payload()["brief"] as? String == "Something else")
}
