import SharedUI
import SwiftUI

/// Motion in both apps, on SharedUI's `Motion` tokens. This file is the one place a raw animation call may appear
/// (`MotionSourceTests` checks): views use `.animate(_:value:)`, `.enters(from:)`, `.arrivals(_:)` and the helpers here,
/// all of which fall back to a short fade, or nothing, under Reduce Motion.
enum MotionA {
    /// `Motion.standard`, or SharedUI's short fade under Reduce Motion: for a `withAnimation` he caused (a fold opening).
    static func animation(_ animation: Animation = Motion.standard, reduceMotion: Bool) -> Animation {
        Motion.resolved(animation, reduceMotion: reduceMotion)
    }

    /// Runs `body` in a Motion token's animation (the short fade under Reduce Motion).
    @MainActor static func run(_ animation: Animation = Motion.standard, reduceMotion: Bool, _ body: () -> Void) {
        withAnimation(Self.animation(animation, reduceMotion: reduceMotion), body)
    }

    /// Runs `body` with no animation at all, even inside an animated update: a keyboard move's scroll lands at once,
    /// and the conversation's follower moves to the end with nothing left half way.
    @MainActor static func instantly(_ body: () -> Void) {
        var t = Transaction()
        t.disablesAnimations = true
        withTransaction(t, body)
    }

    // MARK: The live pulse

    /// Only the orchestrator's live dot pulses (one at a time, never a sidebar full of them); every other live dot is
    /// steady. Its breath is slow: 1.6 s to dim, 1.6 s back.
    static let pulseHalf = 1.6
    /// How far the pulse dims the dot.
    static let pulseLow = 0.45
    /// The pulse's curve, one half at a time.
    static let pulse = Animation.easeInOut(duration: pulseHalf)

    /// Whether a dot pulses: it asked to (the orchestrator's, while it works), Reduce Motion is off, and the render tests
    /// have not asked for a still frame.
    static func pulses(_ pulse: Bool, reduceMotion: Bool, still: Bool) -> Bool { pulse && !reduceMotion && !still }
}

/// The orchestrator's live pulse: the dot's opacity, 1 → 0.45 → 1, and nothing else (a repeating animation put on
/// the view itself also took a header's layout settling and left the mark drifting). Steady under Reduce Motion.
struct PulseA: ViewModifier {
    let on: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    /// Set by the render tests: a still frame is drawn (a pulsing layer renders at the wrong place in a snapshot).
    @MainActor static var still = false

    func body(content: Content) -> some View {
        if MotionA.pulses(on, reduceMotion: reduceMotion, still: Self.still) {
            content.phaseAnimator([1.0, MotionA.pulseLow]) { view, phase in view.opacity(phase) } animation: { _ in MotionA.pulse }
        } else {
            content
        }
    }
}

/// Which list changes animate: a few rows arriving or leaving (a new card, an answered question), never a whole list
/// appearing (the first load, a project switch, a filter) — those come at once.
enum ListMotion {
    static let most = 3

    /// The value a list's animation watches: the new ids when at most `most` rows came or went since the last
    /// settled ids, else the settled ones (so nothing animates). Before the list is `primed` (its first population
    /// seen) the watched value never changes, so the first load comes at once however few rows it brings.
    static func value<ID: Hashable>(_ ids: [ID], settled: [ID]?, primed: Bool = true) -> [ID] {
        guard let settled else { return ids }
        guard primed else { return settled }
        guard ids != settled else { return ids }
        let changed = Set(ids).symmetricDifference(settled).count
        return changed > 0 && changed <= most ? ids : settled
    }

    /// Whether a list has had its first population: its data is in (`ready`, e.g. the board has come) and it showed
    /// something. Changes after that animate; the population itself does not.
    static func primes<ID>(_ ids: [ID], ready: Bool) -> Bool { ready && !ids.isEmpty }
}

private struct ListArrivals<ID: Hashable>: ViewModifier {
    let ids: [ID]
    let ready: Bool
    @State private var settled: [ID]?
    @State private var primed = false

    func body(content: Content) -> some View {
        content
            .animate(Motion.standard, value: ListMotion.value(ids, settled: settled, primed: primed))
            .onAppear {
                settled = ids
                primed = ListMotion.primes(ids, ready: ready)
            }
            .onChange(of: ids) {
                settled = ids
                if !primed { primed = ListMotion.primes(ids, ready: ready) }
            }
            .onChange(of: ready) { if !primed { primed = ListMotion.primes(ids, ready: ready) } }
    }
}

extension View {
    /// Pulses this dot while `on` (only the orchestrator's live dot asks); see `PulseA`.
    func pulseA(_ on: Bool) -> some View { modifier(PulseA(on: on)) }

    /// Animates a list's rows in and out (they carry `.enters(from:)`) when a few arrive or leave, once its first
    /// population has come (`ready`: its data has loaded); see `ListMotion`.
    func arrivals<ID: Hashable>(_ ids: [ID], ready: Bool = true) -> some View { modifier(ListArrivals(ids: ids, ready: ready)) }

    /// A status symbol that changes (working to done) swaps in place, its colour easing across; a fade under
    /// Reduce Motion.
    func statusChangeA(_ symbol: String) -> some View { modifier(StatusSwapA(symbol: symbol)) }
}

private struct StatusSwapA: ViewModifier {
    let symbol: String
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func body(content: Content) -> some View {
        content
            .contentTransition(reduceMotion ? .opacity : .symbolEffect(.replace))
            .animate(Motion.standard, value: symbol)
    }
}
