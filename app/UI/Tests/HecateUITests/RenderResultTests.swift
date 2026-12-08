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
        for (suffix, compact, size) in [("mac", false, CGSize(width: 900, height: 1500)), ("iphone", true, CGSize(width: 393, height: 1290))] {
            // After sending.
            let after = ResultModel(result: sentResult, ships: [], holdKey: "render")
            try png(TaskResultPage(taskId: "t1", compact: compact, model: after, scrolls: false), "sent-\(suffix)", size)
            // Before sending: two comments written.
            let before = ResultModel(result: freshResult, ships: [], holdKey: "render")
            before.addDraft(.line(line(14)), "Name this constant")
            before.addDraft(.line(line(15)), "Use the system setting as the default")
            if compact {
                try png(TaskResultPage(taskId: "t1", compact: compact, model: before, scrolls: false), "before-\(suffix)", size)
            } else {
                // The Mac page with the Send back dialog open inline, as the design's "Before sending" state draws it.
                try hosted(TaskResultPage(taskId: "t1", compact: false, model: before, sendBackOpen: true).environment(HubStore(board: nil, inbox: [])), size, "before-\(suffix)", dir)
            }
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
        try hosted(SendBackNote(model: withComments, taskId: "t1", project: "Kiln").frame(width: 776).padding(10).environment(HubStore(board: nil, inbox: [])).background(RL.window), CGSize(width: 796, height: 210 + 20), "sendbox-comments", dir)
        try hosted(SendBackNote(model: none, taskId: "t1", project: "Kiln").frame(width: 776).padding(10).environment(HubStore(board: nil, inbox: [])).background(RL.window), CGSize(width: 796, height: 210 + 20), "sendbox-empty", dir)
        try hosted(SendBackNote(model: broken, taskId: "t1", project: "Kiln").frame(width: 776).padding(10).environment(HubStore(board: nil, inbox: [])).background(RL.window), CGSize(width: 796, height: 230 + 20), "sendbox-failed", dir)
    }

    /// A made-up screenshot like the ones in the design's thumbnails: a settings or home screen, light or dark (PNG data).
    @MainActor
    func resultMockScreenshot(_ title: String, light: Bool, home: Bool = false) throws -> Data {
        LookAFonts.register()
        let size = NSSize(width: 480, height: 300)
        let rep = try #require(NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(size.width), pixelsHigh: Int(size.height), bitsPerSample: 8,
                                                samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0))
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
        let bg = light ? NSColor(white: 0.97, alpha: 1) : NSColor(red: 0.075, green: 0.082, blue: 0.08, alpha: 1)
        let ink = light ? NSColor(white: 0.1, alpha: 1) : NSColor(white: 0.9, alpha: 1)
        let line = light ? NSColor(white: 0.86, alpha: 1) : NSColor(white: 0.22, alpha: 1)
        let row = light ? NSColor.white : NSColor(white: 0.12, alpha: 1)
        bg.setFill()
        NSRect(origin: .zero, size: size).fill()
        func text(_ s: String, at p: NSPoint, size: CGFloat) {
            let font = NSFont(name: "Inter-Medium", size: size) ?? NSFont.systemFont(ofSize: size)
            NSAttributedString(string: s, attributes: [.font: font, .foregroundColor: ink]).draw(at: p)
        }
        text(title, at: NSPoint(x: 18, y: 262), size: 15)
        line.setFill()
        NSRect(x: 18, y: 250, width: 444, height: 1).fill()
        if home {
            for i in 0..<2 {
                let card = NSBezierPath(roundedRect: NSRect(x: 18 + CGFloat(i) * 226, y: 20, width: 218, height: 214), xRadius: 8, yRadius: 8)
                row.setFill(); card.fill(); line.setStroke(); card.stroke()
                (i == 0 ? NSColor(red: 0.1, green: 0.55, blue: 0.85, alpha: 1) : line).setFill()
                NSRect(x: 32 + CGFloat(i) * 226, y: 208, width: 60, height: 5).fill()
                line.setFill()
                NSRect(x: 32 + CGFloat(i) * 226, y: 120, width: 120, height: 4).fill()
                NSRect(x: 32 + CGFloat(i) * 226, y: 34, width: 188, height: 4).fill()
            }
        } else {
            for (i, (label, on)) in [("Dark mode", !light), ("Compact list", true)].enumerated() {
                let r = NSRect(x: 18, y: 192 - CGFloat(i) * 56, width: 444, height: 44)
                let path = NSBezierPath(roundedRect: r, xRadius: 8, yRadius: 8)
                row.setFill(); path.fill(); line.setStroke(); path.stroke()
                text(label, at: NSPoint(x: 32, y: r.minY + 13), size: 14)
                let pill = NSBezierPath(roundedRect: NSRect(x: 412, y: r.minY + 12, width: 36, height: 20), xRadius: 10, yRadius: 10)
                (on ? NSColor(red: 0.0, green: 0.55, blue: 0.85, alpha: 1) : NSColor(white: 0.75, alpha: 1)).setFill()
                pill.fill()
                NSColor.white.setFill()
                NSBezierPath(ovalIn: NSRect(x: on ? 430 : 414, y: r.minY + 14, width: 16, height: 16)).fill()
            }
        }
        NSGraphicsContext.restoreGraphicsState()
        return try #require(rep.representation(using: .png, properties: [:]))
    }

    /// The Result page in the state design/juice/result-ship.html draws, from made-up data: five files, three screenshots,
    /// a comment on line 15, and the Ship history with a passed ship of four steps and a refused one.
    @MainActor
    func resultDesignState(phone: Bool = false) throws -> (result: TaskResult, ships: [Ship], store: HubStore) {
        let iso = ISO8601DateFormatter()
        let ago = { (seconds: Double) in iso.string(from: Date(timeIntervalSinceNow: -seconds)) }
        // The iPhone design draws its own short strings, three files and a four-line diff; the Mac design's are longer.
        let phoneDiff = [
            "diff --git a/src/settings/theme.ts b/src/settings/theme.ts", "--- a/src/settings/theme.ts", "+++ b/src/settings/theme.ts",
            "@@ -12,5 +12,9 @@",
            "-export function loadTheme() { return 'light'; }",
            "+export function loadTheme(): ThemeMode {",
            "+  const saved = window.localStorage.getItem(STORAGE_KEY);",
            "+  return saved === 'dark' ? 'dark' : 'light';",
        ].joined(separator: "\n") + "\n"
        let macDiff = [
            "diff --git a/src/settings/theme.ts b/src/settings/theme.ts", "--- a/src/settings/theme.ts", "+++ b/src/settings/theme.ts",
            "@@ -12,11 +12,17 @@ export type ThemeMode = 'light' | 'dark';",
            " const STORAGE_KEY = 'kiln.theme';",
            "-export function loadTheme() { return 'light'; }",
            "+export function loadTheme(): ThemeMode {",
            "+  const saved = window.localStorage.getItem(STORAGE_KEY);",
            "+  return saved === 'dark' ? 'dark' : 'light';",
            "+}",
            " ",
            "+export function applyTheme(mode: ThemeMode): void {",
            "+  document.documentElement.dataset.theme = mode;",
            "+  window.localStorage.setItem(STORAGE_KEY, mode);",
            "+}",
        ].joined(separator: "\n") + "\n"
        let diff = phone ? phoneDiff : macDiff
        func file(_ path: String, _ added: Int, _ removed: Int, outside: Bool = false) -> [String: Any] {
            ["path": path, "added": added, "removed": removed, "outsideOwned": outside]
        }
        let result: [String: Any] = [
            "task": ["id": "t1", "projectId": "kiln", "projectName": "Kiln", "brief": "Add a dark mode toggle to Kiln's settings", "state": "passed",
                     "finishedAt": ago(12 * 60), "commit": "3f9c2ab7d1e0"],
            "verdict": phone ? ["pass": true, "reasons": ["Dark mode toggle updates tokens immediately and persists across relaunch without a light flash."],
                                "checked": ["Switches theme immediately", "Persists after relaunch", "Home & Settings contrast OK", "Unit tests pass"]] : ["pass": true,
                        "reasons": ["The dark mode toggle is wired cleanly into Kiln's settings panel and updates the theme tokens immediately.",
                                    "The chosen preference is stored in local config and restored on relaunch without a flash of light UI.",
                                    "Contrast across settings and home views meets target ratios in both modes."],
                        "checked": ["Toggle switches theme immediately in Settings", "Preference persists across full app relaunch",
                                    "Home and Settings screens render cleanly in dark mode", "Existing unit and settings tests pass without regressions"]],
            "checks": [["name": "project check", "command": "npm test", "passed": true, "ms": 4200, "tail": "Test Files  12 passed (12)\n     Tests  92 passed (92)"],
                       ["name": "acceptance", "command": phone ? "Toggle persists after relaunch" : "toggle persists after relaunch", "passed": true, "ms": 11800, "tail": "Verified data-theme=\"dark\" after relaunch"]],
            "files": phone ? [file("src/settings/theme.ts", 46, 6), file("src/settings/SettingsView.tsx", 38, 9), file("README.md", 3, 2, outside: true)]
                : [file("src/settings/theme.ts", 46, 6), file("src/settings/SettingsView.tsx", 38, 9), file("src/styles/tokens.css", 24, 2),
                   file("src/settings/theme.test.ts", 17, 0), file("README.md", 3, 2, outside: true)],
            "diff": ["base": "0a1b2c3", "truncated": false, "text": diff],
            "screenshots": [["picture": "p1", "name": "Settings light"], ["picture": "p2", "name": "Settings dark"], ["picture": "p3", "name": "Home dark"]],
        ]
        let ships: [[String: Any]] = [
            ["id": "s2", "taskId": "t1", "projectId": "kiln", "trigger": "button", "state": "passed",
             "plan": ["npm test", "npm run build", "./scripts/deploy.sh", "git push"],
             "steps": [["run": "npm test", "exit": 0, "tail": "ok", "ms": 4100], ["run": "npm run build", "exit": 0, "tail": "built", "ms": 28400],
                       ["run": "./scripts/deploy.sh", "exit": 0, "tail": "deployed", "ms": 91000], ["run": "git push", "exit": 0, "tail": "pushed", "ms": 6500]],
             "note": NSNull(), "createdAt": ago(26 * 3600), "startedAt": ago(26 * 3600 - 1), "finishedAt": ago(26 * 3600 - 131)],
            ["id": "s1", "taskId": "t1", "projectId": "kiln", "trigger": "button", "state": "refused", "plan": ["git push"], "steps": [],
             "note": "privacy check found a home folder path in docs/setup.md:14", "createdAt": ago(3 * 86400 + 600), "startedAt": ago(3 * 86400 + 599),
             "finishedAt": ago(3 * 86400 + 598)],
        ]
        let decoded = try HubJSON.decoder.decode(TaskResult.self, from: JSONSerialization.data(withJSONObject: result))
        let shipList = try HubJSON.decoder.decode([Ship].self, from: JSONSerialization.data(withJSONObject: ships))
        let pictures = try ["p1": resultMockScreenshot("Kiln · Settings", light: true), "p2": resultMockScreenshot("Kiln · Settings", light: false),
                            "p3": resultMockScreenshot("Kiln · Home", light: false, home: true)]
        return (decoded, shipList, HubStore(board: nil, inbox: [], pictures: pictures))
    }

    /// The Result page as the design draws it (Mac and iPhone), in an offscreen hosting view: the Mac page is 900 wide, the
    /// iPhone's 393.
    @MainActor
    @Test func renderResultDesignState() throws {
        guard let dir = ProcessInfo.processInfo.environment["HECATE_RENDER_DIR"] else { return }
        for (name, compact, size) in [("fresh-mac", false, CGSize(width: 900, height: 2300)), ("fresh-iphone-hosted", true, CGSize(width: 393, height: 1290))] {
            let state = try resultDesignState(phone: compact)
            let model = ResultModel(result: state.result, ships: state.ships, holdKey: "render")
            // The Mac design draws a comment on line 15; the iPhone design draws none.
            if !compact { model.addDraft(.line(LineKey(file: "src/settings/theme.ts", line: 15, side: "new")), "Use the system setting as the default") }
            let h = NSHostingView(rootView: TaskResultPage(taskId: "t1", compact: compact, model: model).environment(state.store))
            h.frame = CGRect(origin: .zero, size: size)
            let window = NSWindow(contentRect: h.frame, styleMask: [.borderless], backing: .buffered, defer: false)
            window.appearance = NSAppearance(named: .darkAqua)
            window.contentView = h
            for _ in 0..<12 { RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.08)); h.layoutSubtreeIfNeeded() }
            guard let rep = h.bitmapImageRepForCachingDisplay(in: h.bounds) else { Issue.record("no bitmap for \(name)"); continue }
            h.cacheDisplay(in: h.bounds, to: rep)
            guard let png = rep.representation(using: .png, properties: [:]) else { Issue.record("no image for \(name)"); continue }
            try png.write(to: URL(fileURLWithPath: dir).appendingPathComponent("\(name).png"))
        }
    }

    /// The ship recipe sheet (the design's Project Settings window) from made-up data, without a hub.
    @MainActor
    @Test func renderShipRecipeSheet() throws {
        guard let dir = ProcessInfo.processInfo.environment["HECATE_RENDER_DIR"] else { return }
        let recipe = try HubJSON.decoder.decode(ShipRecipe.self, from: Data("""
        {"steps":["npm test","npm run build","./scripts/deploy.sh","git push"],"autoShip":false,"privacyCheck":"./scripts/privacy-check.sh --strict",
         "passEnv":[],"allowEmails":[],"updatedAt":null,"ships":[]}
        """.utf8))
        let sheet = ShipRecipeSheetA(projectId: "kiln", projectName: "Kiln", preset: (recipe, "")).environment(HubStore(board: nil, inbox: []))
        try hosted(sheet, CGSize(width: 822, height: 590), "ship-recipe-mac", dir)
    }

    /// Esc closes the Send back box first (the note and comments stay); only with no box open does it dismiss the sheet.
    @Test func escClosesTheSendBackBoxBeforeTheSheet() {
        #expect(ResultEsc.action(boxOpen: true) == .closeBox)
        #expect(ResultEsc.action(boxOpen: false) == .dismissSheet)
    }

    /// The refusal's reason puts a file path (and its line) in a chip and leaves the words plain.
    @Test func theRefusalSetsItsPathInAChip() {
        let parts = RefusedText.parts("privacy check found a home folder path in docs/setup.md:14")
        #expect(parts.last == .chip("docs/setup.md:14"))
        #expect(parts.first == .word("privacy"))
        #expect(parts.filter { if case .chip = $0 { true } else { false } }.count == 1)
    }

    /// Text is drawn as the designs draw it: the process has Mac font smoothing off once a Look A font is asked for.
    @Test func textIsDrawnWithoutFontSmoothing() {
        _ = LookA.text(13)
        #expect(UserDefaults.standard.object(forKey: "AppleFontSmoothing") as? Int == 0)
    }

    /// Type weight samples for design/proof/weight.ts: the same lines of Inter Regular drawn three ways (ImageRenderer at 2x
    /// and at 1x, and an offscreen hosting view), light on the window colour as in the app, to compare with Chrome's.
    @MainActor
    @Test func renderTypeSamples() throws {
        guard let dir = ProcessInfo.processInfo.environment["HECATE_RENDER_DIR"] else { return }

        func sample(_ size: CGFloat) -> some View {
            VStack(alignment: .leading, spacing: 6) {
                Text("llllllllllllllll").font(LookA.text(size))
                Text("nnnnnnnnnnnnnnnn").font(LookA.text(size))
                Text("The dark mode toggle is wired cleanly").font(LookA.text(size))
            }
            .foregroundStyle(LookA.Fixed.ink).padding(12).frame(width: 640, alignment: .leading).background(LookA.Fixed.window)
        }
        for size in [13.0, 26.0] {
            for scale in [2.0, 1.0] {
                let r = ImageRenderer(content: sample(size))
                r.scale = scale
                guard let image = r.nsImage, let tiff = image.tiffRepresentation, let rep = NSBitmapImageRep(data: tiff),
                      let png = rep.representation(using: .png, properties: [:]) else { Issue.record("no sample"); continue }
                try png.write(to: URL(fileURLWithPath: dir).appendingPathComponent("type-\(Int(size))-ir\(Int(scale)).png"))
            }
            try hosted(sample(size), CGSize(width: 640, height: size * 6), "type-\(Int(size))-host", dir)
        }
    }
#endif
