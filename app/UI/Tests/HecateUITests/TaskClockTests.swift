#if os(macOS)
    import Foundation
    import Testing
    @testable import HecateUI

    /// Where a task row's "3 min" starts counting (the orchestrator's task list).
    @Suite struct TaskClockTests {
        let created = Date(timeIntervalSince1970: 1_000)
        let claimed = Date(timeIntervalSince1970: 2_000)
        let waitingSince = Date(timeIntervalSince1970: 5_000)

        @Test func aRunningTaskCountsFromWhenTheRunnerTookItUp() {
            let start = ConversationPane.clockStart(waiting: false, claimedAt: claimed, createdAt: created, stateAt: waitingSince)
            #expect(start == claimed)
        }

        /// It gave up its slot to wait for his answer, so claimedAt is empty: the time since it began waiting, not since it was made.
        @Test func aTaskWaitingOnHimCountsFromWhenItBeganWaiting() {
            #expect(ConversationPane.clockStart(waiting: true, claimedAt: nil, createdAt: created, stateAt: waitingSince) == waitingSince)
            #expect(ConversationPane.clockStart(waiting: true, claimedAt: claimed, createdAt: created, stateAt: waitingSince) == waitingSince)
        }

        @Test func anOlderHubThatSendsNoClaimedAtFallsBackToCreation() {
            #expect(ConversationPane.clockStart(waiting: false, claimedAt: nil, createdAt: created, stateAt: nil) == created)
            #expect(ConversationPane.clockStart(waiting: true, claimedAt: nil, createdAt: created, stateAt: nil) == created)
        }
    }
#endif
