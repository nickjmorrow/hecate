// Renders the Schedules screens from made-up data to PNGs, to compare with their Juice design by eye
// (design/juice/setup-schedules-phone.html). Runs only when HECATE_RENDER_DIR names a folder; otherwise it does nothing.
// The phone's tab is drawn here with the Mac's fixed type at the phone's width: the iPhone build uses Dynamic Type.
#if os(macOS)
    import AppKit
    import Foundation
    import SharedUI
    import SwiftUI
    import Testing
    @testable import HecateUI

    let schedulesSample = """
    {"schedules":[
     {"id":"s1","projectId":"kiln","projectName":"Kiln","brief":"Weekly dependency update","spec":null,"model":"auto","repeat":"weekly",
      "at":"09:00","weekday":1,"everyHours":null,"onceAt":null,"enabled":true,"nextRunAt":"2026-12-09T12:00:00.000Z",
      "lastRunAt":"2026-12-02T15:00:00.000Z","lastTaskId":"t1","lastNote":null,
      "lastRun":{"taskId":"t1","state":"done","finishedAt":"2026-12-02T15:20:00.000Z"},
      "createdAt":"2026-11-01T12:00:00.000Z","updatedAt":"2026-12-02T15:20:00.000Z"},
     {"id":"s2","projectId":"atlas","projectName":"Atlas","brief":"Nightly test run","spec":null,"model":"auto","repeat":"daily",
      "at":"02:00","weekday":null,"everyHours":null,"onceAt":null,"enabled":true,"nextRunAt":"2026-12-08T08:00:00.000Z",
      "lastRunAt":"2026-12-07T08:00:00.000Z","lastTaskId":"t2","lastNote":null,
      "lastRun":{"taskId":"t2","state":"done","finishedAt":"2026-12-07T08:04:00.000Z"},
      "createdAt":"2026-11-01T12:00:00.000Z","updatedAt":"2026-12-07T08:04:00.000Z"},
     {"id":"s3","projectId":"orchard","projectName":"Orchard","brief":"Release notes draft","spec":null,"model":"auto","repeat":"once",
      "at":null,"weekday":null,"everyHours":null,"onceAt":"2026-12-12T16:00:00.000Z","enabled":true,"nextRunAt":"2026-12-12T16:00:00.000Z",
      "lastRunAt":null,"lastTaskId":null,"lastNote":null,"lastRun":null,
      "createdAt":"2026-12-06T12:00:00.000Z","updatedAt":"2026-12-06T12:00:00.000Z"}]}
    """

    @MainActor
    @Test func renderSchedules() throws {
        guard let dir = ProcessInfo.processInfo.environment["HECATE_RENDER_DIR"] else { return }
        SharedTheme.appDefault = .hecate
        struct Out: Decodable { let schedules: [Schedule] }
        let list = try HubJSON.decoder.decode(Out.self, from: Data(schedulesSample.utf8)).schedules
        let now = HubJSON.parse("2026-12-07T12:00:00.000Z") ?? .now
        let store = HubStore(board: nil, inbox: [], schedules: list)
        var draft = ScheduleDraft(projectId: "kiln")
        draft.brief = "Check for outdated dependencies, open a PR if tests stay green."
        let form = ScheduleForm(draft: .constant(draft), projects: [("kiln", "Kiln"), ("atlas", "Atlas"), ("orchard", "Orchard")],
                                drawsFields: false, cancel: {}, clear: {}, submit: {})
            .environment(store)
        let views: [(String, AnyView, CGSize)] = [
            ("schedules-mac", AnyView(SchedulesScreen(now: now, scrolls: false).environment(store)), CGSize(width: 700, height: 520)),
            ("schedules-sheet", AnyView(form), CGSize(width: SchedLook.sheetWidth, height: 460)),
            ("schedules-iphone", AnyView(SchedulesScreen(compact: true, now: now, scrolls: false).environment(store)), CGSize(width: 360, height: 560)),
        ]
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
