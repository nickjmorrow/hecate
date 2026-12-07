import SharedUI
import SwiftUI

/// The graph of work on iPhone, in its own tab.
public struct GraphView: View {
    public init() {}

    public var body: some View {
        ScrollView { GraphContent().lookScreen() }
            .screenSurface()
            .navigationTitle("Work")
    }
}

/// The graph of work: each thing he asked the orchestrator for, the tasks it started for it, and where each task is in
/// the loop. He can stop or retry a task here, or tell the orchestrator to change the plan for a request.
struct GraphContent: View {
    @Environment(HubStore.self) private var store

    var body: some View {
        VStack(alignment: .leading, spacing: Look.sectionGap) {
            Text("Each card is something you asked for. Under it are the tasks the orchestrator started for it, and each task's line shows where it is in the loop: brief, work, check, done. Stop or retry a task here, or tell the orchestrator to change the plan.")
                .textRole(.fine).foregroundStyle(ThemeColor.dim).fixedSize(horizontal: false, vertical: true)
            if let graph = store.graph {
                if graph.isEmpty {
                    EmptyState("No work yet", systemImage: "point.3.connected.trianglepath.dotted",
                               message: "Ask the orchestrator for something and its tasks show up here as they run.") {}
                        .frame(maxWidth: .infinity)
                        .padding(.top, Space.xxl)
                }
                ForEach(graph.requests.filter { !$0.tasks.isEmpty }) { RequestCard(request: $0) }
                if !graph.unprompted.isEmpty {
                    TaskGroup(title: "Started by the orchestrator on its own", tasks: graph.unprompted)
                }
                if !graph.yours.isEmpty {
                    TaskGroup(title: "Started by you", tasks: graph.yours)
                }
            } else {
                LoadingOrError()
            }
        }
        .onAppear { store.graphWatchers += 1 }
        .onDisappear { store.graphWatchers -= 1 }
        .task { await store.loadGraph() }
    }
}

/// One request: his words, the tasks for it, and a box to change the plan.
private struct RequestCard: View {
    @Environment(HubStore.self) private var store
    let request: Graph.Request
    @State private var change = ""
    @State private var changing = false

    var body: some View {
        VStack(alignment: .leading, spacing: Space.m) {
            HStack(alignment: .firstTextBaseline, spacing: Space.s) {
                Image(systemName: "text.bubble").foregroundStyle(ThemeColor.accent).accessibilityHidden(true)
                Text(request.text).textRole(.callout, weight: .semibold).foregroundStyle(ThemeColor.text)
                    .fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: Space.s)
                Text(request.at.formatted(.relative(presentation: .named))).textRole(.fine).foregroundStyle(ThemeColor.dim)
            }
            VStack(alignment: .leading, spacing: 0) {
                ForEach(Array(request.tasks.enumerated()), id: \.element.id) { i, task in
                    if i > 0 { Divider().overlay(ThemeColor.line) }
                    TaskRow(task: task)
                }
            }
            if changing {
                HStack(spacing: Space.s) {
                    TextField("Change the plan", text: $change, prompt: Text("What should change?"))
                        .textFieldStyle(.plain).textRole(.callout)
                        .onSubmit(send)
                    Button("Send", action: send).buttonStyle(.pressable)
                        .disabled(change.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
                .padding(Space.s)
                .background(ThemeColor.field, in: RoundedRectangle(cornerRadius: Radius.control, style: .continuous))
            } else {
                Button { changing = true } label: {
                    Label("Change the plan", systemImage: "arrow.triangle.branch").textRole(.fine, weight: .medium)
                }
                .buttonStyle(.pressable)
                .foregroundStyle(ThemeColor.accent)
            }
        }
        .cardSurface(.compact)
    }

    /// Goes to the orchestrator as a message naming the request, so it knows which plan to change.
    private func send() {
        let text = change.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return }
        let message = "About \"\(request.text)\": \(text)"
        change = ""
        changing = false
        Task { if await !store.say(message) { change = text; changing = true } }
    }
}

private struct TaskGroup: View {
    let title: String
    let tasks: [GraphTask]

    var body: some View {
        VStack(alignment: .leading, spacing: Space.s) {
            SectionLabel(title)
            VStack(alignment: .leading, spacing: 0) {
                ForEach(Array(tasks.enumerated()), id: \.element.id) { i, task in
                    if i > 0 { Divider().overlay(ThemeColor.line) }
                    TaskRow(task: task)
                }
            }
            .cardSurface(.compact)
        }
    }
}

/// A task: its project and objective, its line through the loop, and what can be done to it now.
private struct TaskRow: View {
    @Environment(HubStore.self) private var store
    let task: GraphTask

    var body: some View {
        VStack(alignment: .leading, spacing: Space.s) {
            HStack(alignment: .firstTextBaseline, spacing: Space.s) {
                Text(task.project).textRole(.callout, weight: .semibold).foregroundStyle(ThemeColor.text)
                if task.round > 1 { Chip("Round \(task.round)", tone: .warning) }
                Spacer(minLength: Space.s)
                Text("\(ModelText.label(choice: task.model, used: task.modelUsed)) · \(Money.usd(task.costUsd))")
                    .textRole(.fine).monospacedDigit().foregroundStyle(ThemeColor.dim)
            }
            Text(task.objective).textRole(.fine).foregroundStyle(ThemeColor.dim).fixedSize(horizontal: false, vertical: true)
            StageLine(stages: task.stages)
            HStack(alignment: .firstTextBaseline, spacing: Space.s) {
                if let note = task.current?.note {
                    Text(note).textRole(.fine).foregroundStyle(ThemeColor.dim).lineLimit(2)
                }
                Spacer(minLength: Space.s)
                actions
            }
        }
        .padding(.vertical, Space.s)
    }

    @ViewBuilder private var actions: some View {
        // The result page; for a task that passed, "Ship" opens it too, where the ship button and the diff are.
        if task.ended {
            ResultLink(taskId: task.id, title: "Result").buttonStyle(.pressable).foregroundStyle(ThemeColor.accent)
                .accessibilityLabel("Result of the task in \(task.project): \(task.objective)")
            if task.stages.last?.status == .done {
                ResultLink(taskId: task.id, title: "Ship", hint: "Opens the result, where you can ship it").buttonStyle(.pressable).foregroundStyle(ThemeColor.accent)
                    .accessibilityLabel("Ship the task in \(task.project): \(task.objective)")
            }
        }
        if !task.ended {
            Button("Stop") { Task { await store.stop(task: task.id) } }
                .buttonStyle(.pressable).foregroundStyle(ThemeColor.danger)
                .disabled(store.sending.contains("stop-\(task.id)"))
                .accessibilityLabel("Stop the task in \(task.project): \(task.objective)")
        } else if task.stages.last?.status != .done, store.project(task.projectId)?.taskId == task.id {
            // Only a project's newest task: an older one that a later task has already followed isn't offered again.
            Button("Retry") { Task { await store.retry(task: task.id) } }
                .buttonStyle(.pressable).foregroundStyle(ThemeColor.accent)
                .disabled(store.sending.contains("retry-\(task.id)") || store.project(task.projectId)?.state.isLive == true)
                .accessibilityLabel("Retry the task in \(task.project): \(task.objective)")
        }
    }
}

/// Brief → Work → Check → Done, each a dot coloured by how it went, joined by a line.
struct StageLine: View {
    let stages: [GraphTask.Stage]

    var body: some View {
        HStack(spacing: 0) {
            ForEach(Array(stages.enumerated()), id: \.offset) { i, stage in
                if i > 0 {
                    Rectangle().fill(stage.status == .pending ? ThemeColor.line : Self.color(stages[i - 1].status))
                        .frame(height: 1).frame(maxWidth: .infinity)
                }
                VStack(spacing: Space.xxs) {
                    Image(systemName: Self.symbol(stage.status))
                        .textRole(.fine, weight: .bold)
                        .foregroundStyle(Self.color(stage.status))
                        .symbolEffect(.pulse, isActive: stage.status == .active)
                    Text(Self.title(stage.key)).textRole(.fine).foregroundStyle(stage.status == .pending ? ThemeColor.dim : ThemeColor.text)
                }
                .fixedSize()
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(stages.map { "\(Self.title($0.key)) \(Self.word($0.status))" }.joined(separator: ", "))
    }

    static func title(_ key: GraphTask.Stage.Key) -> String {
        switch key {
        case .brief: "Brief"
        case .work: "Work"
        case .check: "Check"
        case .done: "Done"
        }
    }

    static func word(_ status: GraphTask.Stage.Status) -> String {
        switch status {
        case .pending: "not yet"
        case .active: "now"
        case .waiting: "waiting for you"
        case .done: "done"
        case .failed: "failed"
        case .halted: "stopped"
        }
    }

    static func symbol(_ status: GraphTask.Stage.Status) -> String {
        switch status {
        case .pending: "circle"
        case .active: "circle.dotted.circle"
        case .waiting: "questionmark.circle.fill"
        case .done: "checkmark.circle.fill"
        case .failed: "xmark.circle.fill"
        case .halted: "stop.circle.fill"
        }
    }

    static func color(_ status: GraphTask.Stage.Status) -> ThemeColor {
        switch status {
        case .pending: ThemeColor.dim
        case .active: ThemeColor.info
        case .waiting: ThemeColor.warning
        case .done: ThemeColor.done
        case .failed: ThemeColor.danger
        case .halted: ThemeColor.dim
        }
    }
}
