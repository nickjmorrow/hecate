import SharedUI
import SwiftUI

/// The graph of work on iPhone, in its own tab. Look A (design/juice/work-board-costs.html, 07).
public struct GraphView: View {
    @Environment(HubStore.self) private var store

    public init() {}

    public var body: some View {
        ScrollView { GraphContent(compact: true).tapTargets() }
            .scrollContentBackground(.hidden)
            .pageChromeA(title: "Work", fact: store.graph?.requests.first { !$0.tasks.isEmpty }.map { AgoA.short($0.at) })
    }
}

extension Graph {
    /// Every task: those of a request, those the orchestrator started on its own, and his.
    var allTasks: [GraphTask] { requests.flatMap(\.tasks) + unprompted + yours }
}

extension GraphTask {
    /// Finished with the independent check passed: the loop's last step is done.
    var passed: Bool { ended && stages.last?.status == .done }
    var failedOrStopped: Bool { ended && stages.last?.status != .done }

    /// How a task that ended is labelled: Passed, Failed or Stopped. The end stage says which: the hub marks any stage still
    /// open when a task ends as halted, even when it failed. Stopped is for a task he stopped or a spend cap blocked; a
    /// plan or time limit, a session error and a crash end it as failed. VoiceOver says "Check failed" only when the check
    /// stage itself failed; any other failure is "Failed", with the reason when the end stage has one.
    struct Verdict {
        var label: String
        var spoken: String
        var tone: PageTone
    }

    var verdict: Verdict? {
        guard ended else { return nil }
        if passed { return Verdict(label: "Passed", spoken: "Check passed", tone: .done) }
        let end = stages.first { $0.key == .done }
        let stopped = end?.status == .halted || (end?.status != .failed && stages.contains { $0.status == .halted } && !stages.contains { $0.status == .failed })
        if stopped { return Verdict(label: "Stopped", spoken: "Stopped", tone: .neutral) }
        if stages.first(where: { $0.key == .check })?.status == .failed { return Verdict(label: "Failed", spoken: "Check failed", tone: .failed) }
        let reason = end?.note?.trimmingCharacters(in: .whitespacesAndNewlines)
        let spoken = reason.flatMap { $0.isEmpty || $0 == "Failed" ? nil : "Failed. \($0)" } ?? "Failed"
        return Verdict(label: "Failed", spoken: spoken, tone: .failed)
    }
}

/// The graph of work: each thing he asked the orchestrator for, the tasks it started for it, and where each task is in
/// the loop. He can stop or retry a task here, or tell the orchestrator to change the plan for a request.
struct GraphContent: View {
    @Environment(HubStore.self) private var store
    var compact = PagePlatform.compact

    var body: some View {
        Group {
            if let graph = store.graph {
                WorkBody(graph: graph, compact: compact)
            } else {
                LoadingOrError().frame(maxWidth: .infinity).padding(.top, Space.xxl)
            }
        }
        .watchesGraph()
        .task { await store.loadGraph() }
    }
}

/// The Work page's cards: the request with its tasks, then what the orchestrator or he started outside a request.
struct WorkBody: View {
    let graph: Graph
    var compact = false

    var body: some View {
        PageBodyA(compact: compact) {
            if graph.isEmpty {
                EmptyStateA("No work yet", systemImage: "point.3.connected.trianglepath.dotted",
                           message: "Ask the orchestrator for something and its tasks show up here as they run.") {}
                    .frame(maxWidth: .infinity)
                    .padding(.top, Space.xxl)
            }
            ForEach(graph.requests.filter { !$0.tasks.isEmpty }) { request in
                VStack(alignment: .leading, spacing: 10) {
                    if !compact {
                        SectionHeadA(title: request.tasks.contains { !$0.ended } ? "Active request" : "Request",
                                     sub: request.tasks.count == 1 ? "1 task" : "\(request.tasks.count) tasks")
                    }
                    RequestCardA(request: request, compact: compact)
                }
            }
            if let own = Self.group(graph.unprompted, live: true) {
                TaskGroupA(title: "Started by the orchestrator on its own", sub: nil, tasks: own, compact: compact)
            }
            if let mine = Self.group(graph.yours, live: true) {
                TaskGroupA(title: "Started by you", sub: nil, tasks: mine, compact: compact)
            }
            // What ended outside a request, from either: the drawing's "Recent".
            let recent = (graph.unprompted + graph.yours).filter(\.ended)
            if !recent.isEmpty {
                TaskGroupA(title: "Recent", sub: "Finished and failed tasks", tasks: recent, compact: compact, showsHead: !compact)
            }
        }
    }

    private static func group(_ tasks: [GraphTask], live: Bool) -> [GraphTask]? {
        let some = tasks.filter { $0.ended != live }
        return some.isEmpty ? nil : some
    }
}

/// One request: his words on a tinted head, the tasks for it, and the Change the plan button on a darker foot.
private struct RequestCardA: View {
    @Environment(HubStore.self) private var store
    let request: Graph.Request
    var compact: Bool
    @State private var change = ""
    @State private var changing = false

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            head
            Rectangle().fill(LookA.cardBorder).frame(height: 1)
            TaskRowsA(tasks: request.tasks, compact: compact)
            Rectangle().fill(LookA.cardBorder).frame(height: 1)
            foot
        }
        .pageCard()
    }

    private var head: some View {
        HStack(alignment: .top, spacing: 16) {
            Text("\"\(request.text)\"").lookAText(compact ? 13 : 14.5, .medium, line: compact ? 19 : 21)
                .foregroundStyle(LookA.ink).fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
            if !compact {
                Text(AgoA.text(request.at)).font(LookA.text(12)).foregroundStyle(LookA.time).padding(.top, 2)
            }
        }
        .padding(.horizontal, compact ? 13 : 18).padding(.vertical, compact ? 12 : 16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(PageA.headFill)
    }

    private var foot: some View {
        Group {
            if changing {
                HStack(spacing: 8) {
                    TextField("Change the plan", text: $change, prompt: Text("Tell the orchestrator how to adjust this plan…").foregroundStyle(LookA.placeholder))
                        .textFieldStyle(.plain).font(LookA.text(13)).foregroundStyle(LookA.ink)
                        .padding(.horizontal, 10).padding(.vertical, 7)
                        .background(LookA.card, in: RoundedRectangle(cornerRadius: PageA.r7, style: .continuous))
                        .overlay(RoundedRectangle(cornerRadius: PageA.r7, style: .continuous).strokeBorder(LookA.inputBorder))
                        .onSubmit(send)
                    Button("Update", action: send).buttonStyle(SmallButtonA(kind: .primary))
                        .disabled(change.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                        .tapTarget(enabled: !change.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, action: send)
                }
            } else {
                HStack(spacing: 12) {
                    if !compact { Spacer(minLength: 0) }
                    Button("Change the plan") { changing = true }
                        .buttonStyle(SmallButtonA(kind: .secondary, wide: compact))
                        .tapTarget { changing = true }
                }
            }
        }
        .padding(.horizontal, compact ? 13 : 18).padding(.vertical, compact ? 10 : 12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(PageA.footFill)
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

/// Tasks outside a request, in a card of their own under a section head (the drawing's "Recent").
private struct TaskGroupA: View {
    let title: String
    let sub: String?
    let tasks: [GraphTask]
    var compact: Bool
    var showsHead = true

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if showsHead { SectionHeadA(title: title, sub: sub) }
            TaskRowsA(tasks: tasks, compact: compact).pageCard()
        }
    }
}

/// Task rows divided by hairlines.
private struct TaskRowsA: View {
    let tasks: [GraphTask]
    var compact: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(Array(tasks.enumerated()), id: \.element.id) { i, task in
                if i > 0 { Rectangle().fill(PageA.rowRule).frame(height: 1) }
                TaskRowA(task: task, compact: compact)
            }
        }
    }
}

/// A task: its dot, project, objective, model and cost, its line through the loop, and what can be done to it now.
/// Mac: the actions sit at the right. iPhone: Stop goes under the line, Result, Ship and Retry stay at the right and a
/// finished task shows no line (the drawing's 07).
extension GraphTask {
    /// On the phone an ended task's row opens its result page (a failed one has no Result button).
    func rowOpensResult(compact: Bool) -> Bool { compact && ended }
}

private struct TaskRowA: View {
    @Environment(HubStore.self) private var store
    let task: GraphTask
    var compact: Bool
    @State private var confirmingStop = false
    #if !os(macOS)
        @State private var opened = false
    #endif

    private var dot: (color: AnyShapeStyle, live: Bool) {
        switch (task.current?.key, task.current?.status) {
        case (_, .waiting?): (StatusTable.mark(ProjectState.waiting).color, false)
        case (.done?, .done?): (StatusTable.mark(ProjectState.done).color, false)
        case (_, .failed?): (StatusTable.mark(ProjectState.failed).color, false)
        case (_, .halted?): (StatusTable.mark(ProjectState.stopped).color, false)
        case (.check?, _), (.work?, .active?): (StatusTable.mark(ProjectState.working).color, true)
        default: (StatusTable.mark(ProjectState.stopped).color, false)
        }
    }

    private var modelLabel: String? {
        task.model == nil && task.modelUsed == nil ? nil : ModelText.label(choice: task.model, used: task.modelUsed)
    }

    var body: some View {
        let pad = EdgeInsets(top: compact ? 11 : 14, leading: compact ? 13 : 18, bottom: compact ? 11 : 14, trailing: compact ? 13 : 18)
        Group {
            if compact {
                // iPhone: the text, then the line through the loop (while it runs), then the buttons under it.
                VStack(alignment: .leading, spacing: 10) {
                    main
                    HStack(spacing: 8) { actions }
                }
            } else {
                HStack(alignment: .center, spacing: 16) {
                    main
                    Spacer(minLength: 0)
                    HStack(spacing: 8) { actions }
                }
            }
        }
        .padding(pad)
        .frame(maxWidth: .infinity, alignment: .leading)
        #if !os(macOS)
            .contentShape(.rect)
            .onTapGesture { if task.rowOpensResult(compact: compact) { opened = true } }
            .navigationDestination(isPresented: $opened) { TaskResultPage(taskId: task.id, compact: true) }
            .accessibilityAction(named: "Open result") { if task.rowOpensResult(compact: compact) { opened = true } }
        #endif
    }

    private var main: some View {
        VStack(alignment: .leading, spacing: compact ? 6 : 8) {
            if compact {
                FlowLine(spacing: 8) {
                    project
                    if let modelLabel { PillA(text: modelLabel) }
                    if let verdict { verdictPill(verdict) }
                    cost
                }
                Text(task.objective).font(LookA.text(13)).foregroundStyle(LookA.row).fixedSize(horizontal: false, vertical: true)
            } else {
                // The drawing's one line of project, objective, model and cost, wrapping when the window is narrow.
                FlowLine(spacing: 8) {
                    project
                    Text(task.objective).font(LookA.text(14)).foregroundStyle(LookA.row)
                    if task.round > 1 { PillA(text: "Round \(task.round)", tone: .waiting) }
                    if let modelLabel { PillA(text: modelLabel) }
                    if let verdict { verdictPill(verdict) }
                    cost
                }
            }
            if !compact || !task.ended { LoopStepperA(stages: task.stages, compact: compact) }
            if let note = task.current?.note {
                Text(note).font(LookA.text(12)).foregroundStyle(LookA.muted).lineLimit(2)
            }
        }
        .accessibilityElement(children: .combine)
    }

        private func verdictPill(_ v: GraphTask.Verdict) -> some View {
        PillA(text: v.label, tone: v.tone).accessibilityLabel(v.spoken)
    }

    private var project: some View {
        HStack(spacing: 7) {
            DotA(color: dot.color, live: dot.live)
            Text(task.project).font(LookA.text(13, .semibold)).foregroundStyle(LookA.ink)
        }
    }

    private var cost: some View {
        Text(Money.usd(task.costUsd)).font(LookA.mono(12)).monospacedDigit().foregroundStyle(LookA.secondary)
    }

    private var verdict: GraphTask.Verdict? { task.verdict }

    @ViewBuilder private var actions: some View {
        // The result page; for a task that passed, "Ship" opens it too, where the ship button and the diff are.
        // The phone's drawing gives a failed task Retry alone; the Result button is for a task that finished.
        if task.ended, !(compact && task.stages.last?.status != .done) {
            ResultLink(taskId: task.id, title: "Result").buttonStyle(SmallButtonA(kind: .secondary))
                .accessibilityLabel("Result of the task in \(task.project): \(task.objective)")
            if task.stages.last?.status == .done {
                ResultLink(taskId: task.id, title: "Ship", hint: "Opens the result, where you can ship it").buttonStyle(SmallButtonA(kind: .primary))
                    .accessibilityLabel("Ship the task in \(task.project): \(task.objective)")
            }
        }
        if !task.ended {
            // Quiet until pointed at, and it asks first: five running rows would otherwise show five red buttons.
            Button("Stop") { confirmingStop = true }
                .buttonStyle(QuietStopStyle())
                .disabled(store.sending.contains("stop-\(task.id)"))
                .tapTarget(enabled: !store.sending.contains("stop-\(task.id)")) { confirmingStop = true }
                .confirmationDialog("Stop this task?", isPresented: $confirmingStop, titleVisibility: .visible) {
                    Button("Stop task", role: .destructive) { Task { await store.stop(task: task.id) } }
                    Button("Keep running", role: .cancel) {}
                } message: { Text("\(task.project): \(task.objective)") }
                .accessibilityLabel("Stop the task in \(task.project): \(task.objective)")
        } else if task.stages.last?.status != .done, store.project(task.projectId)?.taskId == task.id {
            // Only a project's newest task: an older one that a later task has already followed isn't offered again.
            Button("Retry") { Task { await store.retry(task: task.id) } }
                .buttonStyle(SmallButtonA(kind: .secondary))
                .disabled(store.sending.contains("retry-\(task.id)") || store.project(task.projectId)?.state.isLive == true)
                .tapTarget(enabled: !(store.sending.contains("retry-\(task.id)") || store.project(task.projectId)?.state.isLive == true)) {
                    Task { await store.retry(task: task.id) }
                }
                .accessibilityLabel("Retry the task in \(task.project): \(task.objective)")
        }
    }
}

/// Stop on a running row: the secondary look, red only under the pointer (and while pressed).
private struct QuietStopStyle: ButtonStyle {
    @Environment(\.isEnabled) private var isEnabled
    @Environment(\.tapTargetForwardedPress) private var forwardedPress
    @State private var hovering = false

    func makeBody(configuration: Configuration) -> some View {
        let hot = hovering || configuration.isPressed || forwardedPress
        let shape = RoundedRectangle(cornerRadius: LookA.smallRadius, style: .continuous)
        configuration.label
            .font(LookA.text(12, .medium)).lineLimit(1)
            .foregroundStyle(hot ? PageA.failedText : LookA.secondary)
            .padding(.horizontal, 10).padding(.vertical, 5)
            .background(hot ? AnyShapeStyle(LookA.failed.soft()) : AnyShapeStyle(PageA.buttonFill), in: shape)
            .overlay(shape.strokeBorder(hot ? AnyShapeStyle(LookA.failed.soft(.edge)) : AnyShapeStyle(PageA.buttonBorder)))
            .opacity(isEnabled ? 1 : 0.4)
            .contentShape(shape)
            .onHover { hovering = $0 }
    }
}

/// Items on one line that wrap onto the next when they don't fit (the CSS `flex-wrap`), centred on each line.
struct FlowLine: Layout {
    var spacing: CGFloat

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache _: inout ()) -> CGSize {
        arrange(subviews, width: proposal.width ?? .infinity).size
    }

    func placeSubviews(in bounds: CGRect, proposal _: ProposedViewSize, subviews: Subviews, cache _: inout ()) {
        let laid = arrange(subviews, width: bounds.width)
        for (i, frame) in laid.frames.enumerated() {
            subviews[i].place(at: CGPoint(x: bounds.minX + frame.minX, y: bounds.minY + frame.minY), anchor: .topLeading,
                                proposal: ProposedViewSize(width: frame.width, height: frame.height))
        }
    }

    private func arrange(_ subviews: Subviews, width: CGFloat) -> (size: CGSize, frames: [CGRect]) {
        var frames: [CGRect] = []
        var x: CGFloat = 0
        var y: CGFloat = 0
        var line: CGFloat = 0
        var widest: CGFloat = 0
        // Items of a line share its height; their frames are centred once the line is known.
        var starts = [0]
        for (i, s) in subviews.enumerated() {
            // An item wider than the line is offered the line's width, so its text wraps or truncates instead of overflowing.
            let size = s.sizeThatFits(ProposedViewSize(width: width.isFinite ? width : nil, height: nil))
            if x > 0, x + size.width > width {
                y += line + spacing
                x = 0
                line = 0
                starts.append(i)
            }
            frames.append(CGRect(x: x, y: y, width: size.width, height: size.height))
            x += size.width + spacing
            line = max(line, size.height)
            widest = max(widest, x - spacing)
        }
        for (n, start) in starts.enumerated() {
            let end = n + 1 < starts.count ? starts[n + 1] : frames.count
            let top = frames[start].minY
            let height = frames[start..<end].map(\.height).max() ?? 0
            for i in start..<end { frames[i].origin.y = top + (height - frames[i].height) / 2 }
        }
        return (CGSize(width: widest, height: y + line), frames)
    }
}

/// Brief → Work → Check → Done: each a small tag, coloured by how it went (the CSS `.loop-step`): passed with a green
/// edge, the current one blue, a finished Done green, a failed one red. Arrows between on the Mac, none on the phone.
struct LoopStepperA: View {
    let stages: [GraphTask.Stage]
    var compact = false

    var body: some View {
        // A flow, not a row: at the large Dynamic Type sizes the tags wrap onto a second line instead of running off.
        FlowLine(spacing: compact ? 4 : 6) {
            ForEach(Array(Self.shown(stages).enumerated()), id: \.offset) { i, stage in
                if i > 0, !compact { Text("→").font(LookA.text(11)).foregroundStyle(PageA.arrow) }
                step(stage, last: i == stages.count - 1)
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(stages.map { "\(Self.title($0.key)) \(Self.word($0.status))" }.joined(separator: ", "))
    }

    private func step(_ stage: GraphTask.Stage, last: Bool) -> some View {
        let look = Self.look(stage.status, last: last)
        let shape = RoundedRectangle(cornerRadius: LookA.rowRadius, style: .continuous)
        return Text(Self.title(stage.key)).font(LookA.text(compact ? 11 : 11.5, look.bold ? .medium : .regular))
            .foregroundStyle(look.text)
            .padding(.horizontal, compact ? 6 : 8).padding(.vertical, compact ? 1 : 2)
            .background(look.fill, in: shape)
            .overlay(shape.strokeBorder(look.border))
    }

    private static func look(_ status: GraphTask.Stage.Status, last: Bool) -> (text: AnyShapeStyle, fill: AnyShapeStyle, border: AnyShapeStyle, bold: Bool) {
        func a(_ s: some ShapeStyle) -> AnyShapeStyle { AnyShapeStyle(s) }
        return switch status {
        case .pending: (a(LookA.muted), a(PageA.stepFill), LookA.none, false)
        case .active: (a(LookA.ink), a(LookA.working.soft(.chip)), a(LookA.working.soft(.edge)), true)
        case .waiting: (a(LookA.waiting), a(LookA.waiting.soft(.chip)), a(LookA.waiting.soft(.edge)), true)
        case .done where last: (a(PageA.doneText), a(LookA.done.soft(.chip)), a(LookA.done.soft(.edge)), true)
        case .done: (a(LookA.secondary), a(PageA.stepPassedFill), a(LookA.done.soft(.chip)), false)
        case .failed: (a(PageA.failedText), a(LookA.failed.soft(.chip)), a(LookA.failed.soft(.edge)), true)
        case .halted: (a(LookA.secondary), a(PageA.stepFill), a(LookA.inputBorder), false)
        }
    }

    /// Only the first failed step is red: a failed Check ends the loop, so a Done after it reads as not reached.
    static func shown(_ stages: [GraphTask.Stage]) -> [GraphTask.Stage] {
        var seen = false
        return stages.map { stage in
            guard stage.status == .failed else { return stage }
            defer { seen = true }
            guard seen else { return stage }
            var later = stage
            later.status = .pending
            return later
        }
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
}
