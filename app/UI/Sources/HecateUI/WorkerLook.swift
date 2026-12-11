import SharedUI
import SwiftUI

/// The mark of a worker on every screen: blue while it works, amber when it waits (for him, or behind another worker),
/// green when done. The Mac sidebar, the phone's chat list and the Board all read this one rule.
enum WorkerLook {
    static func color(_ agent: ChatAgent) -> ThemeExtra {
        if agent.workerState == .waiting { return LookA.waiting }
        switch agent.state {
        case .working: return LookA.working
        case .waiting: return LookA.waiting
        case .done: return LookA.done
        }
    }

    /// A word's colour on a row: amber for "needs you", quiet for the rest.
    static func wordColor(_ state: WorkerState) -> ThemeExtra { state == .needsYou ? LookA.waiting : LookA.time }
}
