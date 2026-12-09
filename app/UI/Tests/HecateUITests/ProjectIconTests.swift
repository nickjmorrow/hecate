// A project's icon: the symbol he picked, else the app icon the hub found, else a letter tile in a colour that never
// changes for the project. Made-up projects only.
import Foundation
import Testing
@testable import HecateUI

private func project(_ id: String, _ name: String, icon: String? = nil, appIcon: Bool? = nil, at: Double? = nil) throws -> ProjectRow {
    let base = fxProject(id, name, "done")
    let fields = [icon.map { #""icon":"\#($0)""# }, appIcon.map { #""appIcon":\#($0)"# }, at.map { #""appIconAt":\#($0)"# }].compactMap { $0 }
    return try fxDecode(ProjectRow.self, "{" + fields.map { $0 + "," }.joined() + base.dropFirst())
}

@Test func theLetterTilesColourIsTheSameForAnIdEveryTime() {
    // A fixed hash (FNV-1a), not Swift's per-launch one: these values are the same on every launch and every device.
    #expect(ProjectIcon.tile(for: "kiln") == 3)
    #expect(ProjectIcon.tile(for: "orchard") == 4)
    #expect(ProjectIcon.tile(for: "meadow") == 0)
    #expect(ProjectIcon.tile(for: "tide") == 1)
    for _ in 0..<5 { #expect(ProjectIcon.tile(for: "kiln") == 3) }
    for id in ["a", "b", "kiln", "pine-2", "", "ü"] { #expect((0..<ProjectIcon.palette.count).contains(ProjectIcon.tile(for: id))) }
    #expect(Set((0..<64).map { ProjectIcon.tile(for: "project-\($0)") }).count >= 6, "ids spread over the palette")
}

@Test func theLetterIsTheNamesFirstLetterOrDigit() {
    #expect(ProjectIcon.firstLetter("kiln") == "K")
    #expect(ProjectIcon.firstLetter("  meadow lane") == "M")
    #expect(ProjectIcon.firstLetter("7th Pond") == "7")
    #expect(ProjectIcon.firstLetter("- _ ") == "?")
    #expect(ProjectIcon.firstLetter("") == "?")
}

@Test func aPickedSymbolWinsThenTheAppIconThenTheLetter() throws {
    #expect(try ProjectIcon.of(project("kiln", "Kiln", icon: "hammer", appIcon: true, at: 5)) == .symbol("hammer"))
    #expect(try ProjectIcon.of(project("kiln", "Kiln", icon: "hammer")) == .symbol("hammer"))
    #expect(try ProjectIcon.of(project("kiln", "Kiln", appIcon: true, at: 5)) == .app)
    #expect(try ProjectIcon.of(project("kiln", "Kiln", appIcon: false)) == .letter("K", tile: 3))
    #expect(try ProjectIcon.of(project("kiln", "Kiln")) == .letter("K", tile: 3), "an older hub sends neither")
    // "Use default icon" clears the symbol: the app icon, else the letter.
    #expect(try ProjectIcon.of(project("orchard", "Orchard", appIcon: true, at: 5)) == .app)
    #expect(try ProjectIcon.of(project("orchard", "Orchard")) == .letter("O", tile: 4))
}

@Test func theBoardCarriesWhetherAnAppIconExistsAndWhenItChanged() throws {
    let with = try project("kiln", "Kiln", appIcon: true, at: 1_800_000_000_123)
    #expect(with.appIcon == true)
    #expect(with.appIconKey == "kiln@1800000000123")
    #expect(try project("kiln", "Kiln", appIcon: true, at: 1_800_000_009_999).appIconKey != with.appIconKey, "a changed file is fetched again")
    #expect(try project("kiln", "Kiln", appIcon: false).appIconKey == nil)
    #expect(try project("kiln", "Kiln").appIconKey == nil)
}

#if os(macOS)
    import AppKit
    import SharedUI
    import SwiftUI

    /// A small made-up app icon: a rounded square with a gradient and a ring, as PNG bytes.
    private func sampleIcon(_ top: NSColor, _ bottom: NSColor) -> Data {
        let size = NSSize(width: 128, height: 128)
        let image = NSImage(size: size, flipped: false) { rect in
            NSBezierPath(roundedRect: rect.insetBy(dx: 4, dy: 4), xRadius: 28, yRadius: 28).addClip()
            NSGradient(starting: top, ending: bottom)?.draw(in: rect, angle: -90)
            NSColor.white.withAlphaComponent(0.9).setStroke()
            let ring = NSBezierPath(ovalIn: rect.insetBy(dx: 40, dy: 40))
            ring.lineWidth = 12
            ring.stroke()
            return true
        }
        let tiff = image.tiffRepresentation ?? Data()
        return NSBitmapImageRep(data: tiff)?.representation(using: .png, properties: [:]) ?? Data()
    }

    @MainActor
    @Test func renderTheThreeKindsOfProjectIcon() throws {
        guard let dir = ProcessInfo.processInfo.environment["HECATE_RENDER_DIR"] else { return }
        SharedTheme.appDefault = .hecate
        LookAFonts.register()
        UserDefaults.standard.set(false, forKey: "hecate.archivedOpen")
        AppIconCache.shared.clear()
        let rows: [(String, String, String?, Bool)] = [
            ("kiln", "Kiln", "hammer", false), ("orchard", "Orchard", nil, true), ("pine", "Pine Hollow", nil, true),
            ("meadow", "Meadow Lane", nil, false), ("tide", "Tide", nil, false), ("lantern", "Lantern", "lightbulb", false),
            ("quarry", "Quarry", nil, false), ("reed", "Reed Court", nil, false),
        ]
        var projects: [String] = []
        for (id, name, symbol, app) in rows {
            let base = fxProject(id, name, id == "kiln" ? "working" : "done", doing: id == "kiln" ? "Working" : nil, task: "t-\(id)")
            let fields = (symbol.map { #""icon":"\#($0)","# } ?? "") + (app ? #""appIcon":true,"appIconAt":1000,"# : "")
            projects.append("{" + fields + base.dropFirst())
        }
        AppIconCache.shared.seed("orchard@1000", sampleIcon(NSColor(calibratedRed: 0.95, green: 0.55, blue: 0.2, alpha: 1), NSColor(calibratedRed: 0.8, green: 0.2, blue: 0.3, alpha: 1)))
        AppIconCache.shared.seed("pine@1000", sampleIcon(NSColor(calibratedRed: 0.3, green: 0.75, blue: 0.55, alpha: 1), NSColor(calibratedRed: 0.1, green: 0.35, blue: 0.45, alpha: 1)))
        let board = try fxDecode(Board.self, """
        {"at":"2026-12-07T12:00:00.000Z","seq":1,"runner":{"online":true,"lastSeen":"2026-12-07T12:00:00.000Z"},
         "spend":{"monthUsd":4.12,"monthCapUsd":25,"totalUsd":30.5,"planMonthUsd":0,"billing":{"plan":"none"},"byModel":[],"recent":[]},
         "projects":[\(projects.joined(separator: ","))],"chats":[],"questions":[],"goals":[]}
        """)
        let store = fxStore(board: board, inbox: [])
        let view = SidebarA(pick: .constant(.project("kiln")), selection: .constant([]), onNew: {}).environment(store).background(LookA.sidebar)
        let size = CGSize(width: 262, height: 520)
        let host = NSHostingView(rootView: view.frame(width: size.width, height: size.height).environment(\.colorScheme, .dark))
        host.frame = CGRect(origin: .zero, size: size)
        let window = NSWindow(contentRect: host.frame, styleMask: [.borderless], backing: .buffered, defer: false)
        window.appearance = NSAppearance(named: .darkAqua)
        window.contentView = host
        host.layoutSubtreeIfNeeded()
        RunLoop.main.run(until: Date().addingTimeInterval(0.8))
        host.layoutSubtreeIfNeeded()
        let rep = try #require(host.bitmapImageRepForCachingDisplay(in: host.bounds))
        host.cacheDisplay(in: host.bounds, to: rep)
        try #require(rep.representation(using: .png, properties: [:])).write(to: URL(fileURLWithPath: dir).appendingPathComponent("project-icons-sidebar-mac.png"))
    }

    /// The icon beside the project's name in a header is the sidebar's icon, larger by `titleScale`.
    @MainActor
    @Test func theTitleBarIconIsTheSidebarsIconAtATitleSize() throws {
        SharedTheme.appDefault = .hecate
        let store = fxStore(board: nil, inbox: [])
        func size(_ scale: CGFloat, _ p: ProjectRow) -> CGSize {
            NSHostingView(rootView: ProjectIconA(project: p, scale: scale).environment(store)).fittingSize
        }
        for p in try [project("kiln", "Kiln", icon: "hammer"), project("kiln", "Kiln"), project("kiln", "Kiln", appIcon: true, at: 5)] {
            #expect(size(1, p) == CGSize(width: 16, height: 14), "the sidebar's size is unchanged")
            let big = size(ProjectIconA.titleScale, p)
            #expect(big.height > 14 && big.height <= 22, "a title bar's size, not a banner")
            #expect(abs(big.width - 16 * ProjectIconA.titleScale) < 1, "a hosting view rounds to whole points")
        }
    }

    /// Opening a project shows its icon beside its name in the header.
    @MainActor
    @Test func theProjectHeaderCarriesItsIconBesideTheName() throws {
        SharedTheme.appDefault = .hecate
        LookAFonts.register()
        let kiln = try project("kiln", "Kiln", icon: "hammer")
        let store = fxStore(board: nil, inbox: [])
        func width(_ icon: AnyView?) -> CGFloat {
            let header = HeaderA(title: kiln.name, icon: icon) { EmptyView() }.environment(store)
            return NSHostingView(rootView: header.fixedSize(horizontal: true, vertical: false)).fittingSize.width
        }
        let plain = width(nil)
        let with = width(AnyView(ProjectIconA(project: kiln, scale: ProjectIconA.titleScale)))
        #expect(with > plain + 16, "the icon takes room before the title")
    }
#endif
