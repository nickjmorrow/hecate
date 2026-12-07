import SharedUI
import SwiftUI

/// The task result page, as Juice drew it (design/juice/result-ship.html): on the Mac a sheet over the window (header
/// with the brief, project, time and commit and the Send back and Ship buttons; then Verdict, Checks that ran,
/// Screenshots, Files changed, Diff and Ship); on iPhone the same page stacked, pushed from Work, with Send back and
/// Ship in a bar at the foot and the diff scrolling sideways. Values are copied 1:1 from that file's CSS. The Mac draws
/// the design's fixed sizes (LookA's type); the iPhone keeps them as text styles so they follow Dynamic Type.
/// Left out for a later batch: the comment on a screenshot or a diff line.
enum RL {
    static let window = RGB(0x0B0E0D).color
    static let card = RGB(0x111312).color
    static let border = RGB(0x1E201F).color
    static let inputBorder = RGB(0x242625).color
    static let ink = RGB(0xEEEEEE).color
    static let row = RGB(0xC4C4C4).color
    static let secondary = RGB(0x999999).color
    static let label = RGB(0x929292).color
    static let header = RGB(0x8E8E8E).color
    static let time = RGB(0x7B7B7B).color
    static let muted = RGB(0x777777).color
    static let sep = RGB(0x444746).color
    static let done = RGB(0x00875A).color
    static let failed = RGB(0xD63039).color
    static let waiting = RGB(0xD4A72C).color
    static let working = RGB(0x0098D6).color
    static let okInk = RGB(0x4ADE80).color
    static let badInk = RGB(0xF87171).color
    static let addInk = RGB(0x6EE7B7).color
    static let delInk = RGB(0xFCA5A5).color
    static let refusedInk = RGB(0xF4C2C4).color
    static let chip = RGB(0x171918).color
    static let headRule = RGB(0x161817).color
    static let rowRule = RGB(0x191B1A).color
    static let fileBar = RGB(0x161817).color
    static let hunk = RGB(0x141817).color
    static let output = RGB(0x090B0A).color
    static let buttonFill = RGB(0x1C1E1D).color
    static let buttonBorder = RGB(0x353837).color
    static let r4: CGFloat = 4
    static let r6: CGFloat = 6
    static let r7: CGFloat = 7
    static let r8: CGFloat = 8
    static let r9: CGFloat = 9
    static let r10: CGFloat = 10

    /// The design's size on the Mac; a text style of about that size on iPhone.
    static func text(_ size: CGFloat, _ weight: Font.Weight = .regular) -> Font {
        #if os(macOS)
            LookA.text(size, weight)
        #else
            Font.system(style(size), weight: weight)
        #endif
    }

    static func mono(_ size: CGFloat) -> Font {
        #if os(macOS)
            LookA.mono(size)
        #else
            Font.system(style(size), design: .monospaced)
        #endif
    }

    #if !os(macOS)
        private static func style(_ size: CGFloat) -> Font.TextStyle {
            switch size {
            case 16...: .callout
            case 14...: .subheadline
            case 13...: .footnote
            case 12...: .caption
            default: .caption2
            }
        }
    #endif

    static func stateColor(_ state: String) -> Color {
        switch state {
        case "passed": done
        case "failed": failed
        case "running": working
        case "waiting", "stuck": waiting
        default: muted
        }
    }
}

/// A flat 8-pt dot, as the design's status dot.
struct ResultDot: View {
    let color: Color
    var body: some View { Circle().fill(color).frame(width: 8, height: 8).accessibilityHidden(true) }
}

/// The design's three buttons: primary (light), secondary (dark with a border) and ghost.
struct ResultButtonStyle: ButtonStyle {
    enum Kind { case primary, secondary, ghost }
    var kind: Kind
    var wide = false
    @Environment(\.isEnabled) private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        let shape = RoundedRectangle(cornerRadius: RL.r7, style: .continuous)
        let fill: Color = switch kind {
        case .primary: configuration.isPressed ? .white : RL.ink
        case .secondary: configuration.isPressed ? RGB(0x252827).color : RL.buttonFill
        case .ghost: .clear
        }
        let line: Color = kind == .primary ? RL.ink : kind == .secondary ? RL.buttonBorder : RL.inputBorder
        configuration.label
            .font(RL.text(13, kind == .primary ? .semibold : .medium))
            .foregroundStyle(kind == .primary ? RL.window : kind == .secondary ? RL.ink : RL.secondary)
            .padding(.horizontal, wide ? 12 : 14).padding(.vertical, wide ? 9 : 7)
            .frame(maxWidth: wide ? .infinity : nil)
            .background(fill, in: shape)
            .overlay(shape.strokeBorder(line))
            .opacity(isEnabled ? 1 : 0.4)
            .contentShape(shape)
    }
}

/// A section: a 12-pt title in the label grey, a quiet line on the right, then its content.
struct ResultSection<Content: View>: View {
    let title: String
    var sub: String?
    @ViewBuilder var content: Content

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 12) {
                Text(title).font(RL.text(12, .medium)).foregroundStyle(RL.label).accessibilityAddTraits(.isHeader)
                Spacer(minLength: 0)
                if let sub { Text(sub).font(RL.text(12)).monospacedDigit().foregroundStyle(RL.muted) }
            }
            content
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// A card with the design's hairline edge.
extension View {
    func resultCard(radius: CGFloat = RL.r8, fill: Color = RL.card) -> some View {
        background(fill, in: RoundedRectangle(cornerRadius: radius, style: .continuous))
            .clipShape(RoundedRectangle(cornerRadius: radius, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: radius, style: .continuous).strokeBorder(RL.border))
    }
}

/// The short sha in a small mono chip.
struct ShaChip: View {
    let text: String
    var body: some View {
        Text(text).font(RL.mono(11)).foregroundStyle(RL.ink)
            .padding(.horizontal, 6).padding(.vertical, 1)
            .background(RL.chip, in: RoundedRectangle(cornerRadius: RL.r4, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: RL.r4, style: .continuous).strokeBorder(RL.inputBorder))
    }
}

/// A folded row: a dot and a title, a pill and a time on the right, and the output (mono) when opened.
struct FoldRow: View {
    var dot: Color?
    let title: String
    var mono = false
    let pill: String
    let pillColor: Color
    var time: String?
    let output: String
    var compact = false
    /// Inside a card of its own (a ship's steps): no edge of its own.
    var bare = false
    @State private var open = false

    var body: some View {
        let canOpen = !output.isEmpty
        VStack(alignment: .leading, spacing: 0) {
            Button { if canOpen { open.toggle() } } label: {
                HStack(spacing: 12) {
                    HStack(spacing: 9) {
                        if let dot { ResultDot(color: dot) }
                        Text(title).font(mono ? RL.mono(12.5) : RL.text(compact ? 12 : 13)).foregroundStyle(RL.ink).lineLimit(2)
                    }
                    Spacer(minLength: 12)
                    HStack(spacing: 10) {
                        Text(pill).font(RL.text(11, .medium)).foregroundStyle(pillColor)
                        if let time, !compact { Text(time).font(RL.text(12)).monospacedDigit().foregroundStyle(RL.time) }
                        if !compact {
                            Image(systemName: "chevron.right").font(RL.text(11)).foregroundStyle(RL.muted)
                                .rotationEffect(.degrees(open ? 90 : 0)).opacity(canOpen ? 1 : 0)
                        }
                    }
                }
                .padding(.horizontal, compact ? 11 : 14).padding(.vertical, compact ? 8 : 10)
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityHint(canOpen ? (open ? "Hides the output" : "Shows the output") : "")
            if open {
                Rectangle().fill(RL.border).frame(height: 1)
                Text(output).font(RL.mono(11.5)).lineSpacing(3).foregroundStyle(RL.secondary).textSelection(.enabled)
                    .padding(.horizontal, 14).padding(.vertical, 10)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(RL.output)
            }
        }
        .modifier(BareOrCard(bare: bare))
        .animation(.easeOut(duration: 0.16), value: open)
    }

    private struct BareOrCard: ViewModifier {
        let bare: Bool
        func body(content: Content) -> some View {
            if bare { content } else { content.resultCard() }
        }
    }
}

// MARK: The page

/// One task's result. Mac: a sheet (ResultSheetA). iPhone: pushed (compact).
struct TaskResultPage: View {
    @Environment(HubStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let taskId: String
    var compact = false
    @State private var model: ResultModel
    @State private var shot: ShotTarget?
    @State private var sendBackError: String?

    /// Off only to render the whole page to an image (an image renderer draws nothing inside a scroll view).
    var scrolls = true

    init(taskId: String, compact: Bool = false, model: ResultModel? = nil, scrolls: Bool = true) {
        self.taskId = taskId
        self.scrolls = scrolls
        self.compact = compact
        _model = State(initialValue: model ?? ResultModel())
    }

    var body: some View {
        VStack(spacing: 0) {
            header
            if let r = model.result {
                let page = content(r).padding(.horizontal, compact ? 14 : 28).padding(.top, compact ? 14 : 24).padding(.bottom, compact ? 20 : 32)
                if scrolls { ScrollView { page } } else { page.frame(maxHeight: .infinity, alignment: .top) }
            } else {
                Spacer()
                if let error = model.loadError {
                    Text(error).font(RL.text(13)).foregroundStyle(RL.badInk).padding(28)
                } else {
                    ProgressView().controlSize(.small)
                }
                Spacer()
            }
            if compact { bottomBar }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(RL.window)
        .preferredColorScheme(.dark)
        .task(id: "\(taskId)#\(model.kick)") {
            await model.load(store.client, task: taskId)
            await model.watch(store.client, task: taskId)
        }
        .sheet(item: $shot) { ShotSheet(target: $0) }
        #if !os(macOS)
        .navigationBarTitleDisplayMode(.inline)
        #endif
    }

    // MARK: Header

    private var info: TaskResult.Info? { model.result?.task }

    @ViewBuilder private var header: some View {
        let state = info?.state ?? "idle"
        VStack(spacing: 0) {
            if compact {
                VStack(alignment: .leading, spacing: 4) {
                    HStack {
                        HStack(spacing: 6) {
                            ResultDot(color: RL.stateColor(state))
                            Text(info?.projectName ?? "").font(RL.text(12, .medium)).foregroundStyle(RL.row)
                        }
                        Spacer(minLength: 8)
                        HStack(spacing: 4) {
                            if let when = finished { Text(when) }
                            if let sha = info?.shortCommit { ShaChip(text: sha) }
                        }
                        .font(RL.text(12)).foregroundStyle(RL.header)
                    }
                    Text(info?.brief ?? "Result").font(RL.text(15, .semibold)).foregroundStyle(RL.ink).fixedSize(horizontal: false, vertical: true)
                }
                .padding(.horizontal, 16).padding(.top, 8).padding(.bottom, 12)
                .frame(maxWidth: .infinity, alignment: .leading)
            } else {
                HStack(alignment: .center, spacing: 20) {
                    VStack(alignment: .leading, spacing: 5) {
                        Text(info?.brief ?? "Result").font(RL.text(16, .semibold)).foregroundStyle(RL.ink).fixedSize(horizontal: false, vertical: true)
                        HStack(spacing: 8) {
                            HStack(spacing: 6) {
                                ResultDot(color: RL.stateColor(state))
                                Text(info?.projectName ?? "").fontWeight(.medium).foregroundStyle(RL.row)
                            }
                            if let when = finished {
                                Text("·").foregroundStyle(RL.sep)
                                Text(when)
                            }
                            if let sha = info?.shortCommit {
                                Text("·").foregroundStyle(RL.sep)
                                HStack(spacing: 4) { Text("Commit"); ShaChip(text: sha) }
                            }
                        }
                        .font(RL.text(12)).foregroundStyle(RL.header)
                    }
                    Spacer(minLength: 0)
                    VStack(alignment: .trailing, spacing: 6) {
                        HStack(spacing: 8) {
                            Button("Close") { dismiss() }.buttonStyle(ResultButtonStyle(kind: .ghost)).keyboardShortcut(.cancelAction)
                            buttons
                        }
                        notes
                    }
                }
                .padding(.horizontal, 28).padding(.vertical, 16)
            }
            Rectangle().fill(RL.headRule).frame(height: 1)
        }
    }

    private var finished: String? {
        guard let info else { return nil }
        if let at = info.finishedAt { return compact ? DisplayFormat.ago(at) : "Finished \(DisplayFormat.ago(at))" }
        return compact ? nil : "Not finished yet"
    }

    // MARK: Actions

    private var project: ProjectRow? { info.flatMap { store.project($0.projectId) } }

    /// Send back runs the task's brief again; only the project's newest task, while nothing is running.
    private var canSendBack: Bool {
        guard let p = project, p.taskId == taskId else { return false }
        return !p.state.isLive && p.state != .queued && !store.sending.contains("retry-\(taskId)")
    }

    private var shipBlocked: String? { ShipText.blocked(state: info?.state ?? "idle", active: model.active || model.starting) }

    @ViewBuilder private var buttons: some View {
        Button("Send back") {
            Task {
                if await store.retry(task: taskId) { dismiss() } else { sendBackError = store.lastError }
            }
        }
        .buttonStyle(ResultButtonStyle(kind: .secondary, wide: compact))
        .disabled(!canSendBack || model.result == nil)
        .help(canSendBack ? "Queue this task's brief again" : "Only the project's newest task can be sent back, and not while something is running.")
        Button("Ship") { Task { await model.ship(store.client, task: taskId) } }
            .buttonStyle(ResultButtonStyle(kind: .primary, wide: compact))
            .disabled(shipBlocked != nil || model.result == nil)
            .help(shipBlocked ?? "Run the project's ship recipe on this task's code")
    }

    /// Why Ship is off, or what the hub said when it refused (plain words, near the button).
    @ViewBuilder private var notes: some View {
        if let error = model.shipError ?? sendBackError {
            Text(error).font(RL.text(12)).foregroundStyle(RL.badInk).multilineTextAlignment(.trailing).fixedSize(horizontal: false, vertical: true)
        } else if let why = shipBlocked, model.result != nil {
            Text(why).font(RL.text(12)).foregroundStyle(RL.muted).multilineTextAlignment(.trailing)
        }
    }

    private var bottomBar: some View {
        VStack(alignment: .trailing, spacing: 8) {
            notes
            HStack(spacing: 8) { buttons }
        }
        .padding(.horizontal, 14).padding(.top, 10).padding(.bottom, 18)
        .background(RL.window.opacity(0.94))
        .overlay(alignment: .top) { Rectangle().fill(RGB(0x1B1D1C).color).frame(height: 1) }
    }

    // MARK: Sections

    private func content(_ r: TaskResult) -> some View {
        VStack(alignment: .leading, spacing: compact ? 16 : 24) {
            verdict(r.verdict)
            if !r.checks.isEmpty { checks(r.checks) }
            if !r.screenshots.isEmpty { screenshots(r.screenshots) }
            if !r.files.isEmpty { files(r) }
            if r.diff.map({ !$0.text.isEmpty }) ?? false { diff(r.diff) }
            ShipSection(ships: model.ships, project: r.task.projectName, compact: compact)
        }
    }

    private func verdict(_ v: TaskResult.Verdict?) -> some View {
        ResultSection(title: "Verdict", sub: compact ? nil : "Reviewed by Hecate") {
            VerdictCard(verdict: v, compact: compact)
        }
    }

    private func checks(_ list: [TaskResult.Check]) -> some View {
        let passed = list.filter(\.passed).count
        let sub = passed == list.count ? "\(passed) passed" : "\(passed) passed · \(list.count - passed) failed"
        return ResultSection(title: compact ? "Checks" : "Checks that ran", sub: compact ? nil : sub) {
            VStack(spacing: 6) {
                ForEach(list) { c in
                    FoldRow(dot: c.passed ? RL.done : RL.failed, title: c.label, mono: c.isCommand,
                            pill: c.passed ? "passed" : "failed", pillColor: c.passed ? RL.okInk : RL.badInk, output: c.tail, compact: compact)
                }
            }
        }
    }

    private func screenshots(_ ids: [String]) -> some View {
        ResultSection(title: "Screenshots", sub: compact ? nil : "Click any screen to inspect") {
            if compact {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) { ForEach(Array(ids.enumerated()), id: \.offset) { shotCard($0.offset, $0.element) } }
                }
            } else {
                LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 12), count: 3), spacing: 12) {
                    ForEach(Array(ids.enumerated()), id: \.offset) { shotCard($0.offset, $0.element) }
                }
            }
        }
    }

    private func shotCard(_ index: Int, _ id: String) -> some View {
        Button { shot = ShotTarget(id: id, title: "Screenshot \(index + 1)") } label: {
            VStack(spacing: compact ? 6 : 8) {
                Color.clear.aspectRatio(16 / 10, contentMode: .fit)
                    .overlay { ShotImage(id: id) }
                    .clipShape(RoundedRectangle(cornerRadius: RL.r6, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: RL.r6, style: .continuous).strokeBorder(Color.white.opacity(0.06)))
                HStack {
                    Text("Screenshot \(index + 1)").font(RL.text(compact ? 11 : 12)).foregroundStyle(RL.row)
                    Spacer(minLength: 0)
                    if !compact { Text("Inspect").font(RL.text(11)).foregroundStyle(RL.muted) }
                }
                .padding(.horizontal, 2)
            }
            .padding(compact ? 6 : 8)
            .frame(width: compact ? 156 : nil)
            .resultCard(radius: RL.r9)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Screenshot \(index + 1)")
        .accessibilityHint("Opens it large")
    }

    private func files(_ r: TaskResult) -> some View {
        let t = r.totals
        return ResultSection(title: compact ? "Files changed (\(r.files.count))" : "Files changed",
                             sub: compact ? nil : "\(r.files.count) \(r.files.count == 1 ? "file" : "files") · +\(t.added) -\(t.removed)") {
            VStack(spacing: 0) {
                ForEach(Array(r.files.enumerated()), id: \.element.id) { i, f in
                    if i > 0 { Rectangle().fill(RL.rowRule).frame(height: 1) }
                    FileRow(file: f, compact: compact)
                }
            }
            .resultCard()
        }
    }

    private func diff(_ d: TaskResult.Diff?) -> some View {
        ResultSection(title: "Diff", sub: compact ? "Swipe →" : nil) {
            VStack(alignment: .leading, spacing: 8) {
                if model.diffFiles.isEmpty, let text = d?.text {
                    Text(text).font(RL.mono(12)).foregroundStyle(RL.row).textSelection(.enabled).padding(12)
                        .frame(maxWidth: .infinity, alignment: .leading).resultCard()
                }
                ForEach(model.diffFiles) { DiffFileCard(file: $0, compact: compact) }
                if d?.truncated == true {
                    Text("This diff was cut short; the rest of the changes are not shown.").font(RL.text(12)).foregroundStyle(RL.muted)
                }
            }
        }
    }
}

// MARK: Pieces

private struct VerdictCard: View {
    let verdict: TaskResult.Verdict?
    let compact: Bool

    var body: some View {
        let pass = verdict?.pass ?? false
        let tint = verdict == nil ? RL.muted : pass ? RL.done : RL.failed
        let shape = RoundedRectangle(cornerRadius: RL.r10, style: .continuous)
        VStack(alignment: .leading, spacing: compact ? 10 : 14) {
            if let verdict {
                badge(pass)
                VStack(alignment: .leading, spacing: 6) {
                    ForEach(Array(verdict.reasons.enumerated()), id: \.offset) { _, line in
                        Text(line).font(RL.text(compact ? 13 : 14)).lineSpacing(compact ? 6 : 8).foregroundStyle(RL.ink)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                if !verdict.checked.isEmpty { checked(verdict.checked) }
            } else {
                Text("No verdict was recorded for this task.").font(RL.text(14)).foregroundStyle(RL.secondary)
            }
        }
        .padding(.horizontal, compact ? 14 : 18).padding(.vertical, compact ? 12 : 16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(RL.card, in: shape)
        .overlay(shape.strokeBorder(RL.inputBorder))
        .overlay(alignment: .leading) { UnevenRoundedRectangle(topLeadingRadius: RL.r10, bottomLeadingRadius: RL.r10).fill(tint).frame(width: 2) }
    }

    private func badge(_ pass: Bool) -> some View {
        HStack(spacing: 6) {
            Image(systemName: pass ? "checkmark" : "xmark").font(RL.text(11, .bold))
            Text(pass ? "Passed" : "Failed").font(RL.text(13, .semibold))
        }
        .foregroundStyle(pass ? RL.okInk : RL.badInk)
        .padding(.horizontal, 9).padding(.vertical, 2)
        .background((pass ? RL.done : RL.failed).opacity(0.16), in: Capsule())
        .overlay(Capsule().strokeBorder((pass ? RL.done : RL.failed).opacity(0.35)))
        .accessibilityElement(children: .combine)
    }

    private func checked(_ items: [String]) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Rectangle().fill(RL.border).frame(height: 1)
            if !compact { Text("What was checked").font(RL.text(12)).foregroundStyle(RL.label).padding(.top, 4) }
            LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 16, alignment: .topLeading), count: compact ? 1 : 2), alignment: .leading, spacing: compact ? 5 : 7) {
                ForEach(Array(items.enumerated()), id: \.offset) { _, item in
                    HStack(alignment: .top, spacing: 8) {
                        Image(systemName: "checkmark").font(RL.text(11, .semibold)).foregroundStyle(RL.done).frame(width: 15, height: 19)
                        Text(item).font(RL.text(compact ? 12 : 13)).foregroundStyle(RL.row).fixedSize(horizontal: false, vertical: true)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
        }
    }
}

private struct FileRow: View {
    let file: TaskResult.File
    let compact: Bool

    var body: some View {
        let flagged = file.outsideOwned || file.hadEdits
        HStack(spacing: 12) {
            HStack(spacing: compact ? 5 : 10) {
                Text(file.path).font(RL.mono(compact ? 11.5 : 12.5)).foregroundStyle(RL.ink).lineLimit(1).truncationMode(.middle)
                if file.outsideOwned { flag(compact ? "outside task" : "outside this task's files") }
                if file.hadEdits { flag(compact ? "had your edits" : "had your edits before") }
            }
            Spacer(minLength: 0)
            HStack(spacing: 8) {
                if let a = file.added, let r = file.removed {
                    Text("+\(a)").foregroundStyle(RL.okInk)
                    Text("-\(r)").foregroundStyle(RL.badInk)
                } else {
                    Text("–").foregroundStyle(RL.muted)
                }
            }
            .font(RL.mono(compact ? 11 : 12)).monospacedDigit().fixedSize()
        }
        .padding(.horizontal, compact ? 10 : 14).padding(.vertical, compact ? 7 : 9)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(flagged ? RL.waiting.opacity(0.04) : .clear)
        .overlay(alignment: .leading) { if flagged { Rectangle().fill(RL.waiting).frame(width: 2) } }
        .accessibilityElement(children: .combine)
    }

    private func flag(_ text: String) -> some View {
        Text(text).font(RL.text(compact ? 10 : 11, .medium)).foregroundStyle(RL.waiting)
            .padding(.horizontal, 7)
            .background(RL.waiting.opacity(0.12), in: Capsule())
            .overlay(Capsule().strokeBorder(RL.waiting.opacity(0.28)))
            .fixedSize()
    }
}

/// One file of the diff: its bar (path, counts) and its hunks with old and new line numbers.
private struct DiffFileCard: View {
    let file: DiffFile
    let compact: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text(file.path).lineLimit(1).truncationMode(.middle)
                Spacer(minLength: 8)
                if !compact { Text("+\(file.added) -\(file.removed)").monospacedDigit() }
            }
            .font(RL.mono(compact ? 11 : 12)).foregroundStyle(RL.row)
            .padding(.horizontal, compact ? 10 : 14).padding(.vertical, compact ? 6 : 8)
            .background(RL.fileBar)
            .overlay(alignment: .bottom) { Rectangle().fill(RL.border).frame(height: 1) }
            // Fits: full width. Wider than the card: the lines scroll sideways, each row as wide as the longest.
            ViewThatFits(in: .horizontal) {
                rows
                ScrollView(.horizontal) { rows }.scrollBounceBehavior(.basedOnSize)
            }
        }
        .resultCard()
    }

    private var rows: some View {
        let number: CGFloat = compact ? 28 : 42
        let height: CGFloat = compact ? 18 : 20
        return VStack(alignment: .leading, spacing: 0) {
            ForEach(Array(file.hunks.enumerated()), id: \.offset) { _, hunk in
                Text(hunk.header).font(RL.mono(compact ? 11 : 11.5)).foregroundStyle(RL.muted).lineLimit(1).fixedSize(horizontal: true, vertical: false)
                    .padding(.horizontal, 12).padding(.vertical, 4)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(RL.hunk)
                    .overlay(alignment: .top) { Rectangle().fill(RL.border).frame(height: 1) }
                    .overlay(alignment: .bottom) { Rectangle().fill(RL.border).frame(height: 1) }
                ForEach(Array(hunk.lines.enumerated()), id: \.offset) { _, line in
                    HStack(spacing: 0) {
                        gutter(line.old, number)
                        gutter(line.new, number)
                        Text(line.text).font(RL.mono(compact ? 11 : 12)).foregroundStyle(ink(line.kind)).lineLimit(1)
                            .fixedSize(horizontal: true, vertical: false).padding(.horizontal, 12)
                    }
                    .frame(maxWidth: .infinity, minHeight: height, alignment: .leading)
                    .background(fill(line.kind))
                }
            }
        }
    }

    private func gutter(_ n: Int?, _ width: CGFloat) -> some View {
        Text(n.map(String.init) ?? "").font(RL.mono(11)).foregroundStyle(RL.muted)
            .padding(.horizontal, 8)
            .frame(width: width + 16, alignment: .trailing)
            .overlay(alignment: .trailing) { Rectangle().fill(Color.white.opacity(0.04)).frame(width: 1) }
            .accessibilityHidden(true)
    }

    private func fill(_ kind: DiffLine.Kind) -> Color {
        switch kind {
        case .add: RL.done.opacity(0.14)
        case .del: RL.failed.opacity(0.14)
        case .context: .clear
        }
    }

    private func ink(_ kind: DiffLine.Kind) -> Color {
        switch kind {
        case .add: RL.addInk
        case .del: RL.delInk
        case .context: RL.row
        }
    }
}

// MARK: Screenshots

struct ShotTarget: Identifiable {
    let id: String
    let title: String
}

/// A thumbnail: the picture filling its box, or a quiet stand-in while it loads or when the hub can't give it.
private struct ShotImage: View {
    @Environment(HubStore.self) private var store
    let id: String
    @State private var image: Image?
    @State private var failed = false

    var body: some View {
        ZStack {
            RL.output
            if let image {
                image.resizable().scaledToFill()
            } else if failed {
                Image(systemName: "photo.badge.exclamationmark").foregroundStyle(RL.muted)
            } else {
                ProgressView().controlSize(.small)
            }
        }
        .task(id: id) {
            guard let data = await store.picture(id), let loaded = PictureView.image(data) else {
                failed = true
                return
            }
            image = loaded
        }
    }
}

/// A screenshot large, in the design's modal (its comment box comes in a later batch).
private struct ShotSheet: View {
    @Environment(\.dismiss) private var dismiss
    let target: ShotTarget

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Text(target.title).font(RL.text(13, .medium)).foregroundStyle(RL.ink)
                Spacer()
                Button { dismiss() } label: {
                    Image(systemName: "xmark").font(RL.text(12, .medium)).foregroundStyle(RL.muted).frame(width: 24, height: 24).contentShape(.rect)
                }
                .buttonStyle(.plain).accessibilityLabel("Close").keyboardShortcut(.cancelAction)
            }
            .padding(.horizontal, 18).padding(.vertical, 13)
            .background(RGB(0x1B1D1E).color)
            .overlay(alignment: .bottom) { Rectangle().fill(RGB(0x242424).color).frame(height: 1) }
            PictureView(id: target.id, maxHeight: 520, radius: 10, label: target.title)
                .padding(18)
        }
        #if os(macOS)
        .frame(width: 680)
        #endif
        .background(RL.window)
        .preferredColorScheme(.dark)
    }
}

// MARK: Opening a result

/// "Result" and "Ship" on a task: on the Mac the result opens as a sheet over the window (nothing else moves); on
/// iPhone it is pushed.
struct ResultLink: View {
    @Environment(HubStore.self) private var store
    let taskId: String
    let title: String
    var hint = "Opens the task's result"

    var body: some View {
        #if os(macOS)
            Button(title) { store.openResult = ResultTarget(taskId) }.accessibilityHint(hint)
        #else
            NavigationLink(title) { TaskResultPage(taskId: taskId, compact: true) }.accessibilityHint(hint)
        #endif
    }
}

#if os(macOS)
    /// The result page over the window.
    struct ResultSheetA: View {
        let taskId: String

        var body: some View {
            TaskResultPage(taskId: taskId)
                .frame(width: 900, height: 760)
        }
    }
#endif
