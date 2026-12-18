import SharedUI
import SwiftUI

/// A plan's steps, as the Mac's hover list and the iPhone's tap view show them: "3 of 8", "Plan changed 10:42" after a
/// re-plan, each step with its tick, and the quiet hint when the orchestrator keeps starting afresh.
struct PlanStepsA: View {
    let plan: PlanProgress
    /// Whose plan: "Orchestrator", a project's name, a worker's title.
    var title: String?
    var strain: String?
    // Text roles: the steps are `.secondary` (11 on the Mac's popover, larger on the phone), the lines around them
    // `.footnote`, the count `.body`.

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            VStack(alignment: .leading, spacing: 2) {
                if let title { Text(title).textRole(.footnote).foregroundStyle(LookA.muted).lineLimit(1) }
                Text(plan.long).textRole(.body, weight: .semibold).monospacedDigit().foregroundStyle(LookA.ink)
                if let changed = plan.changedLine() {
                    Text(changed).textRole(.footnote).foregroundStyle(LookA.time)
                }
            }
            VStack(alignment: .leading, spacing: 5) {
                ForEach(Array(plan.steps.enumerated()), id: \.offset) { _, step in
                    HStack(alignment: .firstTextBaseline, spacing: 7) {
                        Image(systemName: step.done ? "checkmark.circle.fill" : "circle")
                            .textRole(.footnote, weight: .semibold)
                            .foregroundStyle(step.done ? LookA.done : LookA.muted)
                        Text(step.name).textRole(.secondary)
                            .foregroundStyle(step.done ? LookA.secondary : LookA.ink)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel("\(step.name), \(step.done ? "done" : "not done yet")")
                }
            }
            if plan.droppedWork {
                // What the re-plan left out unfinished, so the number reads honestly.
                VStack(alignment: .leading, spacing: 4) {
                    Text("Dropped, not done").textRole(.footnote).foregroundStyle(LookA.time)
                    ForEach(Array(plan.dropped.enumerated()), id: \.offset) { _, name in
                        HStack(alignment: .firstTextBaseline, spacing: 7) {
                            Image(systemName: "minus.circle").textRole(.footnote).foregroundStyle(LookA.muted)
                            Text(name).textRole(.secondary).foregroundStyle(LookA.secondary).strikethrough()
                                .fixedSize(horizontal: false, vertical: true)
                        }
                        .accessibilityElement(children: .ignore)
                        .accessibilityLabel("\(name), dropped, not done")
                    }
                }
            }
            if let strain {
                Text(strain).textRole(.footnote).foregroundStyle(LookA.time).fixedSize(horizontal: false, vertical: true)
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel("\(title.map { "\($0), " } ?? "")\(plan.spoken)")
    }
}

#if !os(macOS)
    /// A plan he tapped open on the iPhone, with whose it is.
    struct PhonePlanShown: Identifiable, Equatable {
        let title: String
        let plan: PlanProgress
        var strain: String?
        var id: String { "\(title)#\(plan.version)" }
    }

    /// "3/8" on a phone row: its own tap target over the row's link, which opens the steps.
    struct PhonePlanCount: View {
        let shown: PhonePlanShown
        let open: () -> Void

        var body: some View {
            Button(action: open) {
                HStack(spacing: 4) {
                    // The quiet mark: a re-plan dropped unfinished steps (grey, never an alarm).
                    if shown.plan.droppedWork { Text("changed").textRole(.fine).foregroundStyle(PhoneLook.secondary) }
                    Text(shown.plan.short).textRole(.fine, weight: .semibold).monospacedDigit()
                        .foregroundStyle(shown.plan.finished ? PhoneLook.done : PhoneLook.secondary)
                }
                .lineLimit(1).fixedSize()
                .padding(.horizontal, 7).padding(.vertical, 2)
                .background(PhoneLook.input, in: Capsule())
            }
            .buttonStyle(.plain)
            .tapTarget(grow: .vertical(top: 8, bottom: 8), action: open)
            .accessibilityLabel("\(shown.title): \(shown.plan.spoken)")
            .accessibilityHint("Shows the steps")
        }
    }

    /// The tap view: "3 of 8", when the plan last changed, and each step with its tick.
    struct PhonePlanSheet: View {
        let shown: PhonePlanShown
        @Environment(\.dismiss) private var dismiss

        var body: some View {
            VStack(spacing: 0) {
                HStack {
                    Text("Progress").textRole(.secondary, weight: .semibold).foregroundStyle(PhoneLook.ink)
                        .accessibilityAddTraits(.isHeader)
                    Spacer()
                    Button { dismiss() } label: {
                        Text("Done").textRole(.secondary, weight: .medium).foregroundStyle(PhoneLook.working)
                    }
                    .buttonStyle(.plain)
                    .tapTarget { dismiss() }
                }
                .padding(.horizontal, 20).padding(.top, 18).padding(.bottom, 12)
                Rectangle().fill(PhoneLook.headerRule).frame(height: 1)
                ScrollView {
                    PlanStepsA(plan: shown.plan, title: shown.title, strain: shown.strain)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(20)
                }
            }
            .tapTargets()
            .background(PhoneLook.window)
            .presentationDetents([.medium, .large])
            .presentationDragIndicator(.visible)
        }
    }
#endif

#if os(macOS)
    /// "3/8" in a row's meta, only when its plan exists; hovering it lists the steps with their ticks.
    struct PlanCountA: View {
        let plan: PlanProgress?
        var title: String?
        var strain: String?
        @State private var hovering = false

        var body: some View {
            if let plan {
                HStack(spacing: 3) {
                    // The quiet mark: a re-plan dropped unfinished steps (grey, never an alarm); the hover card names them.
                    // A small pencil keeps the row's name in view where a word wouldn't fit. No system tooltip here
                    // or on the count: the hover card is the one tooltip.
                    if plan.droppedWork {
                        Image(systemName: "pencil.line").textRole(.caption).foregroundStyle(LookA.muted)
                    }
                    Text(plan.short).textRole(.caption, weight: .medium).monospacedDigit()
                        .foregroundStyle(plan.finished ? LookA.done : LookA.time)
                }
                .lineLimit(1).fixedSize()
                    .padding(.horizontal, 2)
                    .contentShape(.rect)
                    .onHover { hovering = $0 }
                    .popover(isPresented: $hovering, arrowEdge: .trailing) {
                        PlanStepsA(plan: plan, title: title, strain: strain).padding(12).frame(width: 260, alignment: .leading)
                    }
                    .accessibilityLabel(plan.droppedWork ? "\(plan.spoken). Plan changed: \(plan.dropped.count) unfinished step\(plan.dropped.count == 1 ? "" : "s") dropped" : plan.spoken)
            }
        }
    }

    /// The quiet hint beside an orchestrator's row when it keeps starting afresh: a small mark, its words on hover.
    struct StrainMarkA: View {
        let strain: String?

        var body: some View {
            if let strain {
                Image(systemName: "arrow.triangle.2.circlepath").textRole(.caption).foregroundStyle(LookA.muted)
                    .help(strain)
                    .accessibilityLabel(strain)
            }
        }
    }
#endif
