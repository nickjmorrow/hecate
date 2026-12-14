import SharedUI
import SwiftUI

/// The mark of a worker on every screen: blue while it works, amber when it waits (for him, or behind another worker),
/// grey when done. The Mac sidebar, the phone's chat list and the Board all read this one rule, from StatusTable.
enum WorkerLook {
    static func color(_ agent: ChatAgent) -> AnyShapeStyle { StatusTable.mark(agent).color }

    /// A word's colour on a row: amber for "needs you", quiet for the rest.
    static func wordColor(_ state: WorkerState) -> AnyShapeStyle {
        state == .needsYou ? AnyShapeStyle(LookA.waiting) : AnyShapeStyle(LookA.time)
    }
}
