// Renders the result page from made-up data to PNGs, to compare with its Juice design by eye. Runs only when
// HECATE_RENDER_DIR names a folder; otherwise it does nothing.
#if os(macOS)
    import AppKit
    import Foundation
    import SharedUI
    import SwiftUI
    import Testing
    @testable import HecateUI

    @MainActor
    @Test func renderResultPage() throws {
        guard let dir = ProcessInfo.processInfo.environment["HECATE_RENDER_DIR"] else { return }
        let json = """
        {"task":{"id":"t1","projectId":"kiln","projectName":"Kiln","brief":"Add a dark mode toggle to Kiln's settings",
          "state":"passed","finishedAt":"2026-12-07T20:00:00Z","commit":"3f9c2ab7d1e0","branch":null,"merged":null},
         "verdict":{"pass":true,"reasons":["The toggle is wired into the settings panel and updates the theme at once.",
           "The choice is stored and restored on relaunch without a flash of the light theme."],
           "checked":["Toggle switches theme in Settings","Preference persists across relaunch","Dark screens render cleanly","Existing tests pass"]},
         "checks":[{"name":"project check","command":"npm test","passed":true,"tail":"ok 42 tests\\nall passed"},
                   {"name":"acceptance","command":"npm run e2e -- toggle","passed":true,"tail":"1 passing"}],
         "files":[{"path":"src/settings/theme.ts","added":12,"removed":1,"outsideOwned":false},
                  {"path":"src/settings/SettingsView.tsx","added":38,"removed":9,"outsideOwned":false},
                  {"path":"README.md","added":3,"removed":2,"outsideOwned":true},
                  {"path":"notes/todo.md","added":null,"removed":null,"outsideOwned":true,"hadOwnerEdits":true}],
         "diff":{"base":"0a1b2c3","truncated":false,"text":"diff --git a/src/settings/theme.ts b/src/settings/theme.ts\\n--- a/src/settings/theme.ts\\n+++ b/src/settings/theme.ts\\n@@ -12,2 +12,5 @@ export type ThemeMode\\n const STORAGE_KEY = 'kiln.theme';\\n-export function loadTheme() { return 'light'; }\\n+export function loadTheme() {\\n+  const saved = localStorage.getItem(STORAGE_KEY);\\n+  return saved === 'dark' ? 'dark' : 'light';\\n+}\\n"},
         "screenshots":[{"picture":"p1","name":"Settings, light"},{"picture":"p2","name":"Settings, dark"}],
         "screenshotNote":"A third screen was left out: it took too long to load.",
         "comments":[{"id":"c1","on":"diff","file":"src/settings/theme.ts","line":15,"side":"new","text":"Use the system setting as the default","createdAt":"2026-12-07T20:30:00Z"}]}
        """
        let ships = """
        [{"id":"s2","taskId":"t1","projectId":"kiln","trigger":"button","state":"passed","plan":["npm test","npm run build"],
          "steps":[{"run":"npm test","exit":0,"tail":"ok","ms":4100},{"run":"npm run build","exit":0,"tail":"built","ms":28400}],
          "note":null,"createdAt":"2026-12-07T20:05:00Z","startedAt":"2026-12-07T20:05:01Z","finishedAt":"2026-12-07T20:05:34Z"},
         {"id":"s1","taskId":"t1","projectId":"kiln","trigger":"button","state":"refused","plan":["git push"],"steps":[],
          "note":"privacy check: a home folder path in docs/setup.md:14","createdAt":"2026-12-04T20:05:00Z","startedAt":"2026-12-04T20:05:01Z","finishedAt":"2026-12-04T20:05:02Z"}]
        """
        let result = try HubJSON.decoder.decode(TaskResult.self, from: Data(json.utf8))
        let shipList = try HubJSON.decoder.decode([Ship].self, from: Data(ships.utf8))
        for (name, compact, size) in [("result-mac", false, CGSize(width: 900, height: 2000)), ("result-iphone", true, CGSize(width: 393, height: 2400))] {
            let model = ResultModel(result: result, ships: shipList, holdKey: "render")
            model.addDraft(.line(LineKey(file: "src/settings/theme.ts", line: 14, side: "new")), "Name this constant")
            let page = TaskResultPage(taskId: "t1", compact: compact, model: model, scrolls: false)
                .environment(HubStore(board: nil, inbox: []))
                .frame(width: size.width, height: size.height)
            let r = ImageRenderer(content: page)
            r.scale = 2
            guard let image = r.nsImage, let tiff = image.tiffRepresentation, let rep = NSBitmapImageRep(data: tiff),
                  let png = rep.representation(using: .png, properties: [:])
            else { Issue.record("no image for \(name)"); continue }
            try png.write(to: URL(fileURLWithPath: dir).appendingPathComponent("\(name).png"))
        }

        // The page as the app shows it (it scrolls, the diff is lazy), in an offscreen hosting view, with one line wider
        // than the card and a draft and a comment already sent.
        var wide = result
        wide.diff?.text += "+  const longLine = '" + String(repeating: "abcdefghij", count: 40) + "';\n"
        for (name, compact, size) in [("hosted-mac", false, CGSize(width: 900, height: 2600)), ("hosted-iphone", true, CGSize(width: 393, height: 1700))] {
            let model = ResultModel(result: wide, ships: shipList, holdKey: "render")
            model.addDraft(.line(LineKey(file: "src/settings/theme.ts", line: 14, side: "new")), "Name this constant")
            let h = NSHostingView(rootView: TaskResultPage(taskId: "t1", compact: compact, model: model)
                .environment(HubStore(board: nil, inbox: [])))
            h.frame = CGRect(origin: .zero, size: size)
            for _ in 0..<5 { RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.05)); h.layoutSubtreeIfNeeded() }
            guard let rep = h.bitmapImageRepForCachingDisplay(in: h.bounds) else { Issue.record("no bitmap for \(name)"); continue }
            h.cacheDisplay(in: h.bounds, to: rep)
            guard let png = rep.representation(using: .png, properties: [:]) else { Issue.record("no image for \(name)"); continue }
            try png.write(to: URL(fileURLWithPath: dir).appendingPathComponent("\(name).png"))
        }
    }

    /// The page after Send back (header "Sent back", "Sent back as a new task · Open it", the Sent back section, sent
    /// line comments), before it (unsent comments), the Send back box with and without comments, and a failed send; Mac and
    /// iPhone widths, from made-up data (design/juice/sent-back.html).
    @MainActor
    @Test func renderSentBackStates() throws {
        guard let dir = ProcessInfo.processInfo.environment["HECATE_RENDER_DIR"] else { return }
        let iso = ISO8601DateFormatter()
        let threeHoursAgo = iso.string(from: Date(timeIntervalSinceNow: -3 * 3600 - 60))
        let finished = iso.string(from: Date(timeIntervalSinceNow: -12 * 60))
        func json(sent: Bool) -> String {
            let comments = sent ? """
            ,"comments":[
              {"id":"n1","on":"task","text":"Use the system setting as the default","createdAt":"\(threeHoursAgo)"},
              {"id":"c1","on":"diff","file":"src/settings/theme.ts","line":14,"side":"new","text":"Name this constant","createdAt":"\(threeHoursAgo)"},
              {"id":"c2","on":"diff","file":"src/settings/theme.ts","line":15,"side":"new","text":"Use the system setting as the default","createdAt":"\(threeHoursAgo)"}]
            """ : ""
            return """
            {"task":{"id":"t1","projectId":"kiln","projectName":"Kiln","brief":"Add a dark mode toggle to Kiln's settings",
              "state":"passed","finishedAt":"\(sent ? threeHoursAgo : finished)","commit":"3f9c2ab7d1e0","branch":null,"merged":null},
             "verdict":{"pass":true,"reasons":["The dark mode toggle is wired cleanly into Kiln's settings panel and updates the theme tokens immediately.",
               "The chosen preference is stored in local config and restored on relaunch without a flash of light UI."],
               "checked":["Toggle switches theme immediately in Settings","Preference persists across full app relaunch"]},
             "checks":[{"name":"project check","command":"npm test","passed":true,"tail":"ok"},
                       {"name":"Acceptance: toggle persists after relaunch","command":"","passed":true,"tail":""}],
             "files":[{"path":"src/settings/theme.ts","added":46,"removed":6,"outsideOwned":false},
                      {"path":"README.md","added":3,"removed":2,"outsideOwned":true}],
             "diff":{"base":"0a1b2c3","truncated":false,"text":"diff --git a/src/settings/theme.ts b/src/settings/theme.ts\\n--- a/src/settings/theme.ts\\n+++ b/src/settings/theme.ts\\n@@ -12,3 +12,6 @@ export type ThemeMode\\n const STORAGE_KEY = 'kiln.theme';\\n-export function loadTheme() { return 'light'; }\\n+export function loadTheme(): ThemeMode {\\n+  const saved = window.localStorage.getItem(STORAGE_KEY);\\n+  return saved === 'dark' ? 'dark' : 'light';\\n+}\\n"},
             "screenshots":[]\(comments)\(sent ? ",\"sentBackTo\":\"t2\"" : "")}
            """
        }
        let sentResult = try HubJSON.decoder.decode(TaskResult.self, from: Data(json(sent: true).utf8))
        let freshResult = try HubJSON.decoder.decode(TaskResult.self, from: Data(json(sent: false).utf8))
        let line = { (n: Int) in LineKey(file: "src/settings/theme.ts", line: n, side: "new") }
        func png<V: View>(_ view: V, _ name: String, _ size: CGSize) throws {
            let r = ImageRenderer(content: view.environment(HubStore(board: nil, inbox: [])).frame(width: size.width, height: size.height))
            r.scale = 2
            guard let image = r.nsImage, let tiff = image.tiffRepresentation, let rep = NSBitmapImageRep(data: tiff),
                  let data = rep.representation(using: .png, properties: [:])
            else { Issue.record("no image for \(name)"); return }
            try data.write(to: URL(fileURLWithPath: dir).appendingPathComponent("\(name).png"))
        }
        for (suffix, compact, size) in [("mac", false, CGSize(width: 900, height: 1500)), ("iphone", true, CGSize(width: 393, height: 1500))] {
            // After sending.
            let after = ResultModel(result: sentResult, ships: [], holdKey: "render")
            try png(TaskResultPage(taskId: "t1", compact: compact, model: after, scrolls: false), "sent-\(suffix)", size)
            // Before sending: two comments written.
            let before = ResultModel(result: freshResult, ships: [], holdKey: "render")
            before.addDraft(.line(line(14)), "Name this constant")
            before.addDraft(.line(line(15)), "Use the system setting as the default")
            try png(TaskResultPage(taskId: "t1", compact: compact, model: before, scrolls: false), "before-\(suffix)", size)
            // A failed send: the reason in red near the buttons.
            let failed = ResultModel(result: freshResult, ships: [], holdKey: "render", sendError: "Couldn't send back: Kiln worker is offline.")
            failed.addDraft(.line(line(14)), "Name this constant")
            try png(TaskResultPage(taskId: "t1", compact: compact, model: failed, scrolls: false), "failed-\(suffix)", size)
        }
        // The iPhone page as the app shows it (the diff scrolls sideways, which an image renderer cannot draw).
        for (name, model) in [("sent-iphone-hosted", ResultModel(result: sentResult, ships: [], holdKey: "render")),
                              ("before-iphone-hosted", ResultModel(result: freshResult, ships: [], holdKey: "render"))] {
            if name.hasPrefix("before") {
                model.addDraft(.line(line(14)), "Name this constant")
                model.addDraft(.line(line(15)), "Use the system setting as the default")
            }
            let h = NSHostingView(rootView: TaskResultPage(taskId: "t1", compact: true, model: model).environment(HubStore(board: nil, inbox: [])))
            h.frame = CGRect(origin: .zero, size: CGSize(width: 393, height: 1100))
            for _ in 0..<5 { RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.05)); h.layoutSubtreeIfNeeded() }
            guard let rep = h.bitmapImageRepForCachingDisplay(in: h.bounds) else { Issue.record("no bitmap for \(name)"); continue }
            h.cacheDisplay(in: h.bounds, to: rep)
            guard let data = rep.representation(using: .png, properties: [:]) else { Issue.record("no image for \(name)"); continue }
            try data.write(to: URL(fileURLWithPath: dir).appendingPathComponent("\(name).png"))
        }
        // The Send back box, with and without comments, and with the failure inside it.
        let withComments = ResultModel(result: freshResult, ships: [], holdKey: "render")
        withComments.addDraft(.line(line(14)), "Name this constant")
        withComments.addDraft(.line(line(15)), "Use the system setting as the default")
        let none = ResultModel(result: freshResult, ships: [], holdKey: "render")
        let broken = ResultModel(result: freshResult, ships: [], holdKey: "render", sendError: "Couldn't send back: Kiln worker is offline.")
        broken.addDraft(.line(line(14)), "Name this constant")
        try hosted(SendBackNote(model: withComments, taskId: "t1", project: "Kiln").frame(width: 776).environment(HubStore(board: nil, inbox: [])).background(LookA.window), CGSize(width: 776, height: 210), "sendbox-comments", dir)
        try hosted(SendBackNote(model: none, taskId: "t1", project: "Kiln").frame(width: 776).environment(HubStore(board: nil, inbox: [])).background(LookA.window), CGSize(width: 776, height: 210), "sendbox-empty", dir)
        // The page in its fresh state (Send back and Ship, nothing sent): what the Result design shows.
        let freshModel = { ResultModel(result: freshResult, ships: [], holdKey: "render") }
        for (suffix, compact, size) in [("mac", false, CGSize(width: 900, height: 1500)), ("iphone", true, CGSize(width: 393, height: 1500))] {
            try png(TaskResultPage(taskId: "t1", compact: compact, model: freshModel(), scrolls: false), "fresh-\(suffix)", size)
        }
        let hostedFresh = NSHostingView(rootView: TaskResultPage(taskId: "t1", compact: true, model: freshModel()).environment(HubStore(board: nil, inbox: [])))
        hostedFresh.frame = CGRect(origin: .zero, size: CGSize(width: 393, height: 1100))
        for _ in 0..<5 { RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.05)); hostedFresh.layoutSubtreeIfNeeded() }
        if let rep = hostedFresh.bitmapImageRepForCachingDisplay(in: hostedFresh.bounds) {
            hostedFresh.cacheDisplay(in: hostedFresh.bounds, to: rep)
            if let data = rep.representation(using: .png, properties: [:]) { try data.write(to: URL(fileURLWithPath: dir).appendingPathComponent("fresh-iphone-hosted.png")) }
        }
        try hosted(SendBackNote(model: broken, taskId: "t1", project: "Kiln").frame(width: 776).environment(HubStore(board: nil, inbox: [])).background(LookA.window), CGSize(width: 776, height: 230), "sendbox-failed", dir)
    }
#endif
