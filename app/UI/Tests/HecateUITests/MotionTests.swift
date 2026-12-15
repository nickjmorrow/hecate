import Foundation
import SharedUI
import SwiftUI
import Testing
@testable import HecateUI

// Motion (polish batch F): only the orchestrator's live dot pulses, and slowly; a keyboard move in the Inbox scrolls at
// once; cards, Inbox items, sidebar rows and status changes come and go on SharedUI's Motion; Reduce Motion is honoured;
// and no raw animation call is left outside MotionA.swift. Wiring is read from the source where the view cannot be run
// (as PhoneShellTests do).

// MARK: The pulse

@Test func aDotPulsesOnlyWhenAskedAndNeverUnderReduceMotionOrInAStillRender() {
    #expect(MotionA.pulses(true, reduceMotion: false, still: false))
    #expect(!MotionA.pulses(false, reduceMotion: false, still: false))
    #expect(!MotionA.pulses(true, reduceMotion: true, still: false))
    #expect(!MotionA.pulses(true, reduceMotion: false, still: true))
}

@Test func thePulseIsSlowerThanBeforeAndDimsAsFar() {
    // It was 1.1 s each way (2.2 s a breath); now 1.6 s each way.
    #expect(MotionA.pulseHalf * 2 >= 3)
    #expect(MotionA.pulseLow == 0.45)
}

@Test @MainActor func dotsAreSteadyUnlessToldToPulse() {
    #expect(DotA(color: Color.blue).pulse == false)
    #expect(StatusGlyphA(mark: StatusTable.mark(ProjectState.working)).pulse == false)
    #if !os(macOS)
        #expect(PhoneDot(mark: StatusTable.mark(ProjectState.working)).pulse == false)
    #endif
}

// MARK: Reduce Motion

@Test func everyMotionTokenBecomesTheShortFadeUnderReduceMotion() {
    for token in [Motion.press, Motion.standard, Motion.settle] {
        #expect(MotionA.animation(token, reduceMotion: true) == Motion.reduced)
        #expect(MotionA.animation(token, reduceMotion: false) == token)
    }
    #expect(MotionA.animation(reduceMotion: false) == Motion.standard)
}

// MARK: Which list changes animate

@Test func aFewArrivalsOrExitsAnimateAndAWholeListNever() {
    let three = ["a", "b", "c"]
    // The first appearance: nothing to animate from.
    #expect(ListMotion.value(three, settled: nil) == three)
    // Unchanged.
    #expect(ListMotion.value(three, settled: three) == three)
    // One card arrives, one leaves, one moves section (a leave and an arrive): animated.
    #expect(ListMotion.value(three + ["d"], settled: three) == three + ["d"])
    #expect(ListMotion.value(["a", "b"], settled: three) == ["a", "b"])
    #expect(ListMotion.value(["a", "b", "x"], settled: three) == ["a", "b", "x"])
    // A whole list arriving (the first load after an empty one, a filter, a switch): held at the settled value.
    let many = (1...12).map(String.init)
    #expect(ListMotion.value(many, settled: []) == [])
    #expect(ListMotion.value([], settled: many) == many)
    // A reorder alone is not an arrival.
    #expect(ListMotion.value(["c", "b", "a"], settled: three) == three)
}

@Test func theFirstPopulationNeverAnimatesHoweverFewRowsItBrings() {
    // An empty list, or one whose data has not come, is not primed: one or two rows arriving keep the watched value.
    #expect(ListMotion.value(["a"], settled: [], primed: false) == [])
    #expect(ListMotion.value(["tab", "p1"], settled: ["tab"], primed: false) == ["tab"])
    #expect(!ListMotion.primes([String](), ready: true))
    #expect(!ListMotion.primes(["tab"], ready: false), "the sidebar's fixed rows before the board has come")
    #expect(ListMotion.primes(["a"], ready: true))
    // Once primed, the next arrival animates.
    #expect(ListMotion.value(["a", "b"], settled: ["a"], primed: true) == ["a", "b"])
}

@Test func aCardThatChangesSectionIsOneLeavingAndOneArriving() throws {
    let p = try #require(try fxBoard([fxProject("p1", "Kiln", "working")]).projects.first)
    let before = BoardMotion.ids(questions: ["q1"], sections: [("in", [p]), ("done", [])])
    let after = BoardMotion.ids(questions: [], sections: [("in", []), ("done", [p])])
    #expect(before == ["q:q1", "in:p1"])
    #expect(after == ["done:p1"])
    // Three changes (a question answered, a card leaving In progress, arriving in Done): still a few, so it animates.
    #expect(ListMotion.value(after, settled: before) == after)
}

#if os(macOS)
    /// Every Swift file of the app (the UI package and the app targets), with its name and its code without comments.
    private func appSources() throws -> [(name: String, lines: [String])] {
        let app = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent()
        var out: [(String, [String])] = []
        for root in ["UI/Sources", "App"] {
            let dir = app.appendingPathComponent(root)
            guard let e = FileManager.default.enumerator(at: dir, includingPropertiesForKeys: nil) else { continue }
            for case let url as URL in e {
                // Build folders (`.build`, `build-sim.noindex` with its package checkouts) and the project are not the app's code.
                let name = url.lastPathComponent
                if name.hasPrefix(".") || name.hasSuffix(".noindex") || name.hasSuffix(".xcodeproj") || name == "build" {
                    e.skipDescendants()
                    continue
                }
                if url.pathExtension == "swift" { out.append((name, code(try String(contentsOf: url, encoding: .utf8)))) }
            }
        }
        return out.sorted { $0.0 < $1.0 }
    }

    /// A file's code, without comments: lines that are only a comment are dropped, and a trailing `// …` is cut.
    private func code(_ text: String) -> [String] {
        text.split(separator: "\n", omittingEmptySubsequences: false).compactMap { line in
            if line.trimmingCharacters(in: .whitespaces).hasPrefix("//") { return nil }
            guard let cut = line.range(of: #"\s//\s"#, options: .regularExpression) else { return String(line) }
            return String(line[..<cut.lowerBound])
        }
    }

    @MainActor
    struct MotionSourceTests {
        /// The one file where a raw animation call may be written: it routes everything else through SharedUI's Motion.
        static let allowed: Set<String> = ["MotionA.swift"]

        /// Raw animation calls and curves that bypass `Motion` (and its Reduce Motion fallback).
        static let banned = [#"withAnimation\b"#, #"\.animation\("#, #"repeatForever"#, #"phaseAnimator"#, #"keyframeAnimator"#,
                             #"\.easeIn(Out)?\("#, #"\.easeOut\("#, #"\.timingCurve\("#, #"\.spring\b"#, #"\.bouncy\b"#,
                             #"\.interpolatingSpring\("#, #"\.linear\(duration"#, #"\.snappy\("#, #"\.smooth\("#,
                             #"withTransaction\b"#, #"\banimation\s*=[^=]"#]

        @Test func noRawAnimationCallIsLeftOutsideMotionA() throws {
            var found: [String] = []
            let sources = try appSources()
            // It reads both the UI package and the app targets.
            #expect(sources.count > 50 && sources.contains { $0.name == "MotionA.swift" } && sources.contains { $0.name == "HecateApp.swift" })
            for (name, lines) in sources where !Self.allowed.contains(name) {
                for (i, line) in lines.enumerated() {
                    for pattern in Self.banned where line.range(of: pattern, options: .regularExpression) != nil {
                        found.append("\(name):\(i + 1): \(line.trimmingCharacters(in: .whitespaces))")
                    }
                }
            }
            #expect(found.isEmpty, "raw animation calls: \(found.joined(separator: "\n"))")
        }

        @Test func theBanCatchesWhatItShould() {
            let hits = ["withAnimation(.easeOut(duration: 0.15)) { x = 0 }", "withAnimation { proxy.scrollTo(id) }", ".animation(.default, value: x)",
                        ".repeatForever(autoreverses: true)", "glyph.phaseAnimator([1, 0.4])", ".spring(duration: 0.3)", ".timingCurve(0.2, 1, 0.3, 1, duration: 0.2)",
                        "Animation.snappy(duration: 0.2)", ".smooth(duration: 0.4)", "withTransaction(t) { x = 1 }", "t.animation = .default",
                        "transaction.animation = nil"]
            for h in hits { #expect(Self.banned.contains { h.range(of: $0, options: .regularExpression) != nil }, "\(h)") }
            let fine = [".animate(Motion.standard, value: x)", ".enters(from: .bottom)", "MotionA.run(reduceMotion: r) { x.toggle() }",
                        ".transition(.opacity)", "ArrivalMotion.value(count: 2, settled: 1)", "MotionA.instantly { proxy.scrollTo(id) }",
                        "if animation == nil { }"]
            for f in fine { #expect(!Self.banned.contains { f.range(of: $0, options: .regularExpression) != nil }, "\(f)") }
        }

        /// Only the orchestrator's dot asks to pulse: the sidebar's Orchestrator row, and on the iPhone its row in Chats
        /// and its chat's title.
        @Test func onlyTheOrchestratorsLiveDotPulses() throws {
            var asks: [(file: String, line: String, index: Int)] = []
            let sources = try appSources()
            for (name, lines) in sources {
                for (i, line) in lines.enumerated() {
                    // A call that passes something other than its own `pulse` on: `pulse: true`, `pulse: busy`.
                    guard let r = line.range(of: #"pulse: (?!pulse\b|Bool\b)[A-Za-z]"#, options: .regularExpression) else { continue }
                    if line[..<r.lowerBound].contains("var ") || line[..<r.lowerBound].contains("func ") { continue }
                    asks.append((name, line, i))
                }
            }
            #expect(asks.map(\.file).sorted() == ["PhoneChatsA.swift", "PhoneChatsA.swift", "SidebarA.swift"], "\(asks.map(\.line))")
            for a in asks where a.file == "PhoneChatsA.swift" { #expect(a.line.contains("orchestrator") || a.line.contains("Orchestrator"), "\(a.line)") }
            // The sidebar's lives in its Orchestrator row.
            if let sidebar = sources.first(where: { $0.name == "SidebarA.swift" }), let ask = asks.first(where: { $0.file == "SidebarA.swift" }) {
                let above = sidebar.lines[..<ask.index].last { $0.contains("private var ") || $0.contains("private func ") }
                #expect(above?.contains("orchestratorRow") == true, "\(above ?? "")")
            }
            // Nothing pulses by itself any more: no hand-made repeating animation in the dots.
            let dots = sources.filter { ["LookA.swift", "StatusTable.swift", "PhoneChatsA.swift"].contains($0.name) }.flatMap(\.lines)
            #expect(!dots.contains { $0.contains("live && dim") })
        }

        /// A held arrow key in the Inbox moves the mark and the scroll lands at once, without an animation.
        @Test func theInboxsKeyboardScrollIsNotAnimated() throws {
            let shell = try #require(try appSources().first { $0.name == "MacShell.swift" })
            let scroll = shell.lines.filter { $0.contains("onChange(of: marked)") && $0.contains("scrollTo") }
            #expect(scroll.count == 1)
            #expect(scroll.allSatisfy { $0.contains("MotionA.instantly") })
        }

        /// Arrivals and exits: Board cards, the Board's questions, Inbox items and the sidebar's rows watch their ids;
        /// cards and items come in with SharedUI's `.enters`; a card's state change eases on `Motion.standard`.
        @Test func boardInboxAndSidebarAnimateTheirArrivalsOnMotion() throws {
            let s = try appSources()
            func file(_ n: String) -> String { s.first { $0.name == n }?.lines.joined(separator: "\n") ?? "" }
            #expect(file("BoardView.swift").contains(".arrivals(BoardMotion.ids("))
            #expect(file("BoardView.swift").contains(".animate(Motion.standard, value: project.state)"))
            #expect(file("PhoneBoardA.swift").contains(".arrivals(BoardMotion.ids("))
            // The Inbox and the sidebar exist before their data comes: they wait for it before anything animates.
            #expect(file("InboxView.swift").contains(".arrivals((lock.frozen ?? store.inbox).map(\\.id), ready: store.board != nil)"))
            #expect(file("SidebarA.swift").contains(".arrivals(rowOrder, ready: store.board != nil)"))
            // The iPhone's Inactive fold opens as one: its cards don't each slide in.
            let phone = file("PhoneBoardA.swift")
            if let fold = phone.range(of: "if inactiveOpen {"), let end = phone.range(of: "private func questions") {
                #expect(!phone[fold.upperBound..<end.lowerBound].contains(".enters()"))
            } else {
                Issue.record("the Inactive fold moved")
            }
            // The conversation's follower still moves without animation, through the one route.
            #expect(file("LiveViews.swift").contains("MotionA.instantly { position.wrappedValue.scrollTo(edge: .bottom) }"))
            for n in ["BoardView.swift", "PhoneBoardA.swift", "InboxView.swift"] { #expect(file(n).contains(".enters()"), "\(n)") }
            // The sidebar keeps the theme's accent for its selection.
            #expect(file("SidebarA.swift").contains(".tint(ThemeColor.accent)"))
            // A status symbol swaps in place when the status changes.
            #expect(file("StatusTable.swift").contains(".statusChangeA(mark.symbol)"))
        }
    }
#endif
