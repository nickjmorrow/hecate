// The diagrams behind a conversation: decorative, drawn in and then turning slowly, the finished still under Reduce
// Motion, and paused whenever the app is not in front. The pictures are drawn only when HECATE_RENDER_DIR names a folder.
import Foundation
import SharedUI
import SwiftUI
import Testing
@testable import HecateUI

struct DiagramBackdropTests {
    @Test func reduceMotionIsTheFinishedStill() {
        let still = DiagramPose.still
        #expect(still.drawIn.allSatisfy { $0 == 1 }, "every ring drawn")
        #expect([still.ticksTurn, still.scriptTurn, still.pillarsTurn, still.moonTurn, still.moonBlocksTurn].allSatisfy { $0 == 0 }, "nothing turned")
        #expect(still.glint == nil && still.mist == 0, "no glint, no drift")
    }

    @Test func itDrawsInFrameFirstThenSettlesIntoTheStillsDrawing() {
        let start = DiagramPose(at: 0)
        #expect(start.drawIn.allSatisfy { $0 == 0 }, "nothing drawn when the page appears")
        let early = DiagramPose(at: DiagramPose.drawEach)
        #expect(early.drawIn[0] == 1 && early.drawIn[DiagramPose.rings - 1] == 0, "the frame is drawn before the centre")
        let done = DiagramPose(at: DiagramPose.drawn)
        #expect(done.drawIn.allSatisfy { $0 == 1 })
        #expect(DiagramPose(at: DiagramPose.drawn - 1).glint == nil && done.glint != nil, "the glint runs only once the frame is drawn")
        #expect(DiagramPose.drawn < 10, "drawn in within a few seconds: \(DiagramPose.drawn)")
    }

    @Test func turnsAreSlowAndAlternate() {
        let a = DiagramPose(at: 100), b = DiagramPose(at: 101)
        #expect(abs(b.ticksTurn - a.ticksTurn) < 2 && abs(b.scriptTurn - a.scriptTurn) < 2, "under 2° a second")
        #expect((b.ticksTurn - a.ticksTurn) > 0 && (b.scriptTurn - a.scriptTurn) < 0, "neighbouring rings turn opposite ways")
        #expect(a.runes.allSatisfy { (0.5...1).contains($0) })
    }

    @Test func itNeverRunsInTheBackgroundOrUnderReduceMotionAndRunsAtMost12Frames() throws {
        let here = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        let source = try String(contentsOf: here.appending(path: "Sources/HecateUI/DiagramBackdropA.swift"), encoding: .utf8)
        #expect(source.contains("let still = reduceMotion || held") && source.contains("paused: still || !inFront"))
        #expect(DiagramPose.frame >= 1.0 / 12)
        // The outer isolating ring is stroked with no turn.
        #expect(source.contains("stroke(ctx, frame, r: r, width: 1.8, drawn: d[0])"))
    }

    #if os(macOS)
        @MainActor @Test func renderBehindAConversation() throws {
            guard let dir = ProcessInfo.processInfo.environment["HECATE_RENDER_DIR"] else { return }
            SharedTheme.appDefault = .hecate
            for (name, pose) in [("diagram-still", DiagramPose.still), ("diagram-drawing", DiagramPose(at: 2.5)), ("diagram-turning", DiagramPose(at: 75))] {
                let view = ZStack(alignment: .topLeading) {
                    Canvas { ctx, size in DiagramArt.draw(&ctx, size: size, pose: pose) }.background(LookA.window)
                    VStack(alignment: .leading, spacing: 14) {
                        Text("Fix failing parser tests").textRole(.body).foregroundStyle(LookA.ink)
                        Text("Patched the escaped quote handling in tokenizer.py. All 48 parser tests now pass.")
                            .textRole(.body).foregroundStyle(LookA.ink)
                        Text("Today 7:44 AM").textRole(.caption).foregroundStyle(LookA.muted)
                    }
                    .padding(40)
                }
                let host = NSHostingView(rootView: view.frame(width: 1200, height: 800).environment(\.colorScheme, .dark))
                host.frame = NSRect(x: 0, y: 0, width: 1200, height: 800)
                let window = NSWindow(contentRect: host.frame, styleMask: [.borderless], backing: .buffered, defer: false)
                window.appearance = NSAppearance(named: .darkAqua)
                window.contentView = host
                host.layoutSubtreeIfNeeded()
                RunLoop.main.run(until: Date().addingTimeInterval(0.3))
                let rep = try #require(host.bitmapImageRepForCachingDisplay(in: host.bounds))
                host.cacheDisplay(in: host.bounds, to: rep)
                try #require(rep.representation(using: .png, properties: [:])).write(to: URL(fileURLWithPath: dir).appending(path: "\(name).png"))
            }
        }
    #endif
}
