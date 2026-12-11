import SharedUI
import SwiftUI

#if !os(macOS)
    /// A project's other chats on the phone: "3 working · 1 waiting" with a disclosure (open when one waits), and under it
    /// each worker's mark, name, state and the hub's note ("Waiting for B · both change a.ts", "Merging with A: both changed a.ts").
    struct PhoneWorkers: View {
        let agents: [ChatAgent]
        /// His tap, against the default.
        var flipped = false
        var toggle: () -> Void = {}

        var body: some View {
            let summary = WorkerSummary(agents)
            let open = summary.isOpen(flipped: flipped, holdingPick: false)
            VStack(alignment: .leading, spacing: 4) {
                if let text = summary.text {
                    Button(action: toggle) {
                        HStack(spacing: 6) {
                            Image(systemName: "chevron.right").font(LookA.icon(10, .semibold)).rotationEffect(.degrees(open ? 90 : 0))
                            Text(text).lookARole(.fine)
                            Spacer(minLength: 0)
                        }
                        .foregroundStyle(PhoneLook.time)
                        .padding(.horizontal, 14).padding(.vertical, 5)
                        .contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                    .tapTarget(action: toggle)
                    .accessibilityLabel("\(text). \(open ? "Hide" : "Show") workers")
                }
                if open {
                    ForEach(agents) { PhoneWorkerRow(agent: $0) }
                }
            }
        }
    }

    /// One worker under its project: the state's mark, its name, the state in a word and, below, the reason.
    struct PhoneWorkerRow: View {
        let agent: ChatAgent

        var body: some View {
            let worker = agent.workerState
            HStack(alignment: .top, spacing: 8) {
                PhoneDot(color: WorkerLook.color(agent), live: agent.state == .working && !agent.queued).padding(.top, 5)
                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 6) {
                        Text(agent.title).lookARole(.secondary).foregroundStyle(PhoneLook.secondary).lineLimit(1)
                        Spacer(minLength: 6)
                        if worker != .working {
                            Text(worker.word).lookARole(.fine, .medium).foregroundStyle(WorkerLook.wordColor(worker))
                        }
                    }
                    if let note = agent.workerNote {
                        Text(note).lookAText(12, line: 16).foregroundStyle(PhoneLook.time).lineLimit(3)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                }
            }
            .padding(.leading, 26).padding(.trailing, 12).padding(.vertical, 4)
            .accessibilityElement(children: .combine)
            .accessibilityLabel("\(agent.title), \(worker.word)\(agent.workerNote.map { ". \($0)" } ?? "")")
        }
    }
#endif
