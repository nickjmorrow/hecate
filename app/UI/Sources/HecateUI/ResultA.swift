import SharedUI
import SwiftUI

/// The task result page, as Juice drew it (design/juice/result-ship.html): on the Mac a sheet over the window (header
/// with the brief, project, time and commit and the Send back and Ship buttons; then Verdict, Checks that ran,
/// Screenshots, Files changed, Diff and Ship); on iPhone the same page stacked, pushed from Work, with Send back and
/// Ship in a bar at the foot and the diff scrolling sideways. Values are copied 1:1 from that file's CSS. The Mac draws
/// the design's fixed sizes (LookA's type); the iPhone keeps them as text styles so they follow Dynamic Type.
/// Left out for a later batch: the comment on a screenshot or a diff line.
enum RL {
    static let window = LookA.window
    static let card = LookA.card
    static let border = LookA.cardBorder
    static let inputBorder = LookA.inputBorder
    static let ink = LookA.ink
    static let row = LookA.row
    static let secondary = LookA.secondary
    static let label = LookA.label
    static let header = LookA.header
    static let time = LookA.time
    static let muted = LookA.muted
    static let sep = ThemeColor.faint
    static let done = LookA.done
    static let failed = LookA.failed
    static let waiting = LookA.waiting
    static let working = LookA.working
    static let okInk = ThemeColor.done
    static let badInk = ThemeColor.danger
    static let addInk = ThemeColor.done
    static let delInk = ThemeColor.danger
    static let refusedInk = ThemeColor.danger
    static let chip = ThemeExtra.well
    static let headRule = LookA.headerRule
    static let rowRule = ThemeExtra.rule
    static let fileBar = ThemeExtra.well
    static let hunk = ThemeColor.card
    static let output = ThemeColor.background
    static let buttonFill = LookA.input
    static let buttonBorder = ThemeExtra.lineStrong
    /// The "Sent back" button after sending: dimmer than a secondary one, as the design draws it.
    static let lockedFill = ThemeColor.card
    static let lockedBorder = ThemeColor.line
    static let sentEdge = ThemeExtra.lineStrong
    static let subtleRule = ThemeColor.line
    static let sendBox = ThemeColor.card
    static let linkRule = ThemeExtra.lineStrong
    /// Under the file list: Hecate does not tell the owner's edits during a task from the agent's.
    static let editsNote = "Edits you make in this project while a task runs are included here and aren't marked."
    static let r4: CGFloat = 4
    static let r6: CGFloat = 6
    static let r7: CGFloat = 7
    static let r8: CGFloat = 8
    static let r9: CGFloat = 9
    static let r10: CGFloat = 10
    static let r12: CGFloat = 12

    static func stateColor(_ state: String) -> AnyShapeStyle {
        switch state {
        case "passed": AnyShapeStyle(done)
        case "failed": AnyShapeStyle(failed)
        case "running": AnyShapeStyle(working)
        case "waiting", "stuck", "capped": AnyShapeStyle(waiting)
        default: AnyShapeStyle(muted)
        }
    }
}

/// Ages on the result page: AgoA's Juice wording ("Just now", "12 min ago", "Yesterday", "3 days ago"), except that hours
/// read "3 h ago" because that is how design/juice/sent-back.html (the only result design with an hours age) writes
/// them, on Mac and iPhone; and on iPhone minutes read "12m ago", as result-ship.html's phone header does.
enum ResultAgo {
    static func text(_ date: Date, now: Date = .now, compact: Bool = false) -> String {
        let s = max(0, now.timeIntervalSince(date))
        switch s {
        case 60..<3600 where compact: return "\(Int(s / 60))m ago"
        case 3600..<86400: return "\(Int(s / 3600)) h ago"
        default: return AgoA.text(date, now: now)
        }
    }
}

/// What Esc does on the Mac's result sheet: with the Send back box open it closes the box (the note and the unsent
/// comments stay); only with no box open does it dismiss the sheet.
enum ResultEsc {
    enum Action { case closeBox, dismissSheet }
    static func action(boxOpen: Bool) -> Action { boxOpen ? .closeBox : .dismissSheet }
}

/// A flat 8-pt dot, as the design's status dot.
struct ResultDot<Tint: ShapeStyle>: View {
    let color: Tint
    var body: some View { Circle().fill(color).frame(width: 8, height: 8).accessibilityHidden(true) }
}

/// The design's three buttons: primary (light), secondary (dark with a border) and ghost.
struct ResultButtonStyle: ButtonStyle {
    enum Kind { case primary, secondary, ghost, locked }
    var kind: Kind
    var wide = false
    /// The inline comment form's Add: 12 pt, 5 by 10.
    var small = false
    @Environment(\.isEnabled) private var isEnabled
    @Environment(\.tapTargetForwardedPress) private var forwardedPress

    func makeBody(configuration: Configuration) -> some View {
        let pressed = configuration.isPressed || forwardedPress
        let shape = RoundedRectangle(cornerRadius: RL.r7, style: .continuous)
        let fill = switch kind {
        case .primary: AnyShapeStyle(pressed ? ThemeColor.accentBright : ThemeColor.accent)
        case .secondary: AnyShapeStyle(pressed ? LookA.pressed : RL.buttonFill)
        case .ghost: AnyShapeStyle(Color.clear)
        case .locked: AnyShapeStyle(RL.lockedFill)
        }
        let line = switch kind {
        case .primary: LookA.none
        case .secondary: AnyShapeStyle(RL.buttonBorder)
        case .ghost: AnyShapeStyle(RL.inputBorder)
        case .locked: AnyShapeStyle(RL.lockedBorder)
        }
        configuration.label
            .textRole(small ? .callout : .body, weight: kind == .primary ? .semibold : .medium)
            .foregroundStyle(kind == .primary ? AnyShapeStyle(ThemeColor.onAccent) : AnyShapeStyle(kind == .secondary ? RL.ink : RL.secondary))
            .padding(.horizontal, small ? 10 : wide ? 12 : 14).padding(.vertical, small ? 5 : wide ? 9 : 7)
            .frame(maxWidth: wide ? .infinity : nil)
            .background(fill, in: shape)
            .overlay(shape.strokeBorder(line))
            .opacity(isEnabled ? 1 : 0.52)
            .contentShape(shape)
            .pressScaleA(pressed)
    }
}

/// A section: a 12-pt title in the label grey, a quiet line on the right, then its content.
struct ResultSection<Content: View>: View {
    let title: String
    var sub: String?
    /// A right-hand label that is a view (one that ticks), used when `sub` as text is not enough.
    var subView: AnyView?
    @ViewBuilder var content: Content

    init(title: String, sub: String? = nil, @ViewBuilder content: () -> Content) {
        self.title = title
        self.sub = sub
        self.content = content()
    }

    init(title: String, subView: (some View)?, @ViewBuilder content: () -> Content) {
        self.title = title
        self.subView = subView.map { AnyView($0) }
        self.content = content()
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 12) {
                Text(title).textRole(.callout, weight: .medium).foregroundStyle(RL.label).accessibilityAddTraits(.isHeader)
                Spacer(minLength: 0)
                if let sub { Text(sub).textRole(.callout).monospacedDigit().foregroundStyle(RL.muted) }
                if let subView { subView.textRole(.callout).monospacedDigit().foregroundStyle(RL.muted) }
            }
            content
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// A card with the design's hairline edge.
extension View {
    func resultCard(radius: CGFloat = RL.r8, fill: some ShapeStyle = RL.card) -> some View {
        background(fill, in: RoundedRectangle(cornerRadius: radius, style: .continuous))
            .clipShape(RoundedRectangle(cornerRadius: radius, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: radius, style: .continuous).strokeBorder(RL.border))
    }
}

/// The short sha in a small mono chip.
struct ShaChip: View {
    let text: String
    var body: some View {
        Text(text).font(LookA.mono(.secondary)).foregroundStyle(RL.ink)
            .padding(.horizontal, 6).padding(.vertical, 1)
            .background(RL.chip, in: RoundedRectangle(cornerRadius: RL.r4, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: RL.r4, style: .continuous).strokeBorder(RL.inputBorder))
    }
}

/// A folded row: a dot and a title, a pill and a time on the right, and the output (mono) when opened.
struct FoldRow: View {
    var dot: AnyShapeStyle?
    let title: String
    var mono = false
    let pill: String
    let pillColor: AnyShapeStyle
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
                        if mono {
                            Text(title).font(LookA.mono(.callout)).foregroundStyle(RL.ink).lineLimit(2)
                        } else {
                            Text(title).textRole(compact ? .callout : .body).foregroundStyle(RL.ink).lineLimit(2)
                        }
                    }
                    Spacer(minLength: 12)
                    HStack(spacing: 10) {
                        Text(pill).textRole(.secondary, weight: .medium).foregroundStyle(pillColor)
                        if let time, !compact { Text(time).textRole(.callout).monospacedDigit().foregroundStyle(RL.time) }
                        if !compact {
                            Image(systemName: "chevron.right").textRole(.secondary).foregroundStyle(RL.muted)
                                .rotationEffect(.degrees(open ? 90 : 0)).opacity(canOpen ? 1 : 0)
                        }
                    }
                }
                .padding(.horizontal, compact ? 11 : 14).padding(.vertical, compact ? 8 : 10)
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .tapTarget(shareGap: true, enabled: canOpen) { open.toggle() }
            .accessibilityHint(canOpen ? (open ? "Hides the output" : "Shows the output") : "")
            if open {
                Rectangle().fill(RL.border).frame(height: 1)
                Text(output).font(LookA.mono(.secondary)).lineSpacing(3).foregroundStyle(RL.secondary).textSelection(.enabled)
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
    @Environment(\.tabIsVisible) private var tabIsVisible
    @Environment(\.dismiss) private var dismiss
    let taskId: String
    var compact = false
    @State private var model: ResultModel
    @State private var shot: ShotTarget?
    /// The note box under Send back.
    @State private var sendBackOpen = false
    @State private var shipConfirm = false

    /// Off only to render the whole page to an image (an image renderer draws nothing inside a scroll view).
    var scrolls = true

    init(taskId: String, compact: Bool = false, model: ResultModel? = nil, scrolls: Bool = true, sendBackOpen: Bool = false) {
        _sendBackOpen = State(initialValue: sendBackOpen)
        self.taskId = taskId
        self.scrolls = scrolls
        self.compact = compact
        _model = State(initialValue: model ?? ResultModel(holdKey: "result-\(taskId)"))
    }

    var body: some View {
        VStack(spacing: 0) {
            // The iPhone's header is its navigation bar (below), with the brief as the page's first line; the drawn
            // header is the Mac's, and the phone layout's only where it is drawn on the Mac.
            if !compact || PhoneChrome.drawsOwnHeader { header }
            if let r = model.result {
                let page = content(r).padding(.horizontal, compact ? 14 : 28).padding(.top, compact ? 14 : 24).padding(.bottom, compact ? 20 : 32).tapTargets()
                if scrolls { ScrollView { page } } else { page.frame(maxHeight: .infinity, alignment: .top) }
            } else {
                Spacer()
                if let error = model.loadError {
                    Text(error).textRole(.body).foregroundStyle(RL.badInk).padding(28)
                } else {
                    ProgressView().controlSize(.small)
                }
                Spacer()
            }
            if compact { bottomBar }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(RL.window)
        #if os(macOS)
            // The design draws this page as a pane with no Close button. It is a sheet here, so Esc (and a sheet's own
            // Esc) dismisses it; there is nothing to draw for that.
            // Esc closes the Send back box first (its note and the unsent comments stay); only with no box open does it dismiss.
            .interactiveDismissDisabled(sendBackOpen)
            .background {
                Button("") { if ResultEsc.action(boxOpen: sendBackOpen) == .closeBox { sendBackOpen = false } else { dismiss() } }
                    .keyboardShortcut(.cancelAction).opacity(0).frame(width: 0, height: 0).accessibilityHidden(true)
            }
            .sharedTheme(.hecate) // a Mac sheet's root takes the theme itself
        #endif
        .task(id: "\(taskId)#\(model.kick)#\(tabIsVisible)") {
            guard tabIsVisible else { return }
            await model.load(store.client, task: taskId)
            await model.watch(store.client, task: taskId)
        }
        .sheet(item: $shot) { ShotSheet(target: $0, model: model) }
        .onDisappear { model.releaseHold() }
        #if !os(macOS)
            // The project with its state's dot, and when it finished and its commit, in the navigation bar. Its Send
            // back and Ship bar is at the bottom, so the tab bar steps aside.
            .phoneBarA(title: info?.projectName ?? "Result", subtitle: barSubtitle) { ResultDot(color: RL.stateColor(info?.state ?? "idle")) }
            .hidesTabBarA()
        #endif
    }

    /// The iPhone bar's subtitle: "2h · 3f9c2ab", either part alone, or nothing.
    private var barSubtitle: String? {
        let parts = [finished, info?.shortCommit].compactMap { $0 }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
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
                            Text(info?.projectName ?? "").textRole(.callout, weight: .medium).foregroundStyle(RL.row)
                        }
                        Spacer(minLength: 8)
                        HStack(spacing: 4) {
                            if let when = finished { Text(when) }
                            if let sha = info?.shortCommit { ShaChip(text: sha) }
                        }
                        .textRole(.callout).foregroundStyle(RL.header)
                    }
                    Text(info?.brief ?? "Result").textRole(.titleSmall).foregroundStyle(RL.ink).fixedSize(horizontal: false, vertical: true)
                }
                .padding(.horizontal, 16).padding(.top, 8).padding(.bottom, 12)
                .frame(maxWidth: .infinity, alignment: .leading)
            } else {
                HStack(alignment: .center, spacing: 20) {
                    VStack(alignment: .leading, spacing: 5) {
                        Text(info?.brief ?? "Result").textRole(.titleSmall).foregroundStyle(RL.ink).fixedSize(horizontal: false, vertical: true)
                        HStack(spacing: 8) {
                            HStack(spacing: 6) {
                                ResultDot(color: RL.stateColor(state))
                                Text(info?.projectName ?? "").textRole(.callout, weight: .medium).foregroundStyle(RL.row)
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
                        .textRole(.callout).foregroundStyle(RL.header)
                    }
                    Spacer(minLength: 0)
                    VStack(alignment: .trailing, spacing: 6) {
                        HStack(spacing: 8) { buttons }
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
        if let at = info.finishedAt { return compact ? ResultAgo.text(at, compact: true) : "Finished \(ResultAgo.text(at))" }
        return compact ? nil : "Not finished yet"
    }

    // MARK: Actions

    private var project: ProjectRow? { info.flatMap { store.project($0.projectId) } }

    /// Send back needs a loaded result and nothing sent yet from this page.
    private var canSendBack: Bool { model.result != nil && !model.wasSentBack && !model.sending }

    private var shipBlocked: String? { ShipText.blocked(state: info?.state ?? "idle", active: model.active || model.starting) }

    @ViewBuilder private var buttons: some View {
        Button(model.wasSentBack ? "Sent back" : "Send back") { sendBackOpen.toggle() }
            .buttonStyle(ResultButtonStyle(kind: model.wasSentBack ? .locked : .secondary, wide: compact))
            .disabled(!canSendBack)
            .tapTarget(enabled: canSendBack) { sendBackOpen.toggle() }
            .help(model.drafts.isEmpty ? "Send this task back with a note" : "Send this task back with your \(model.drafts.count) \(model.drafts.count == 1 ? "comment" : "comments")")
        let ship = { Task { if await model.ship(store.client, task: taskId) { shipConfirm = true } } }
        Button("Ship") { ship() }
            .buttonStyle(ResultButtonStyle(kind: .primary, wide: compact))
            .disabled(shipBlocked != nil || model.result == nil)
            .tapTarget(enabled: shipBlocked == nil && model.result != nil) { ship() }
            .help(shipBlocked ?? "Run the project's ship recipe on this task's code")
            .shipWarning(isPresented: $shipConfirm, files: model.shipWarning) {
                Task { await model.ship(store.client, task: taskId, confirmed: model.shipWarning) }
            }
    }

    /// Why Ship is off, or what the hub said when it refused (plain words, near the button); after Send back, where it went.
    @ViewBuilder private var notes: some View {
        if let error = model.shipError {
            SendErrorNote(text: error, centered: compact)
        } else if let error = model.sendError {
            SendErrorNote(text: error, centered: compact)
        } else if model.wasSentBack {
            HStack(spacing: 6) {
                Text("Sent back as a new task")
                if let again = model.sentTaskId {
                    Text("·").foregroundStyle(RL.sep)
                    ResultLink(taskId: again, title: "Open it").buttonStyle(.plain).foregroundStyle(RL.ink)
                        .overlay(alignment: .bottom) { Rectangle().fill(RL.linkRule).frame(height: 1).offset(y: 1) }
                }
            }
            .textRole(compact ? .secondary : .callout).foregroundStyle(RL.secondary)
        } else if let why = shipBlocked, model.result != nil {
            Text(why).textRole(.callout).foregroundStyle(RL.muted).multilineTextAlignment(compact ? .center : .trailing)
        }
    }

    private var bottomBar: some View {
        VStack(spacing: 8) {
            notes
            HStack(spacing: 8) { buttons }
        }
        .frame(maxWidth: .infinity)
        .padding(.horizontal, 14).padding(.top, 8).padding(.bottom, 18)
        .tapTargets()
        .background(ThemeColor.bar)
        .overlay(alignment: .top) { Rectangle().fill(ThemeExtra.rule).frame(height: 1) }
    }

    // MARK: Sections

    private func content(_ r: TaskResult) -> some View {
        VStack(alignment: .leading, spacing: compact ? 16 : 24) {
            // On iPhone the brief heads the page itself (the bar holds the project), and scrolls with it.
            if compact, !PhoneChrome.drawsOwnHeader {
                Text(r.task.brief).textRole(.titleSmall).foregroundStyle(RL.ink).fixedSize(horizontal: false, vertical: true)
                    .accessibilityAddTraits(.isHeader)
            }
            // The design's Send back dialog sits inline under the header, the column's width.
            // Open until the send has gone (it stays while sending, with Send disabled inside).
            if sendBackOpen, !model.wasSentBack { SendBackNote(model: model, taskId: taskId, project: info?.projectName ?? "", close: { sendBackOpen = false }) }
            if !r.comments.isEmpty { SentBackSection(comments: r.comments, compact: compact) }
            verdict(r.verdict)
            if !r.checks.isEmpty { checks(r.checks) }
            if !r.screenshots.isEmpty { screenshots(r.screenshots, note: r.screenshotNote) }
            if !r.files.isEmpty { files(r) }
            if r.diff.map({ !$0.text.isEmpty }) ?? false { diff(r.diff) }
            ShipSection(ships: model.ships, project: r.task.projectName, compact: compact)
        }
    }

    /// The iPhone design shows the verdict card with no section title above it.
    @ViewBuilder private func verdict(_ v: TaskResult.Verdict?) -> some View {
        if compact {
            VerdictCard(verdict: v, compact: true)
        } else {
            ResultSection(title: "Verdict", sub: "Reviewed by Hecate") { VerdictCard(verdict: v, compact: false) }
        }
    }

    private func checks(_ list: [TaskResult.Check]) -> some View {
        let passed = list.filter(\.passed).count
        let sub = passed == list.count ? "\(passed) passed" : "\(passed) passed · \(list.count - passed) failed"
        return ResultSection(title: compact ? "Checks" : "Checks that ran", sub: compact ? nil : sub) {
            VStack(spacing: 6) {
                ForEach(list) { c in
                    FoldRow(dot: AnyShapeStyle(c.passed ? RL.done : RL.failed), title: compact && c.name == "acceptance" ? c.command : c.label, mono: c.isCommand,
                            pill: c.passed ? "passed" : "failed", pillColor: AnyShapeStyle(c.passed ? RL.okInk : RL.badInk), time: c.ms.map(ShipText.duration), output: c.tail, compact: compact)
                }
            }
        }
    }

    private func screenshots(_ list: [TaskResult.Screenshot], note: String?) -> some View {
        ResultSection(title: "Screenshots", sub: compact ? nil : "Click any screen to inspect or comment") {
            if compact {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) { ForEach(Array(list.enumerated()), id: \.offset) { shotCard($0.offset, $0.element) } }
                }
            } else {
                LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 12), count: 3), spacing: 12) {
                    ForEach(Array(list.enumerated()), id: \.offset) { shotCard($0.offset, $0.element) }
                }
            }
            if let note, !note.isEmpty {
                Text(note).textRole(.callout).foregroundStyle(RL.muted).fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    private func shotName(_ index: Int, _ s: TaskResult.Screenshot) -> String { s.name.isEmpty ? "Screenshot \(index + 1)" : s.name }

    private func shotCard(_ index: Int, _ s: TaskResult.Screenshot) -> some View {
        let name = shotName(index, s)
        return Button { shot = ShotTarget(id: s.picture, title: name) } label: {
            VStack(spacing: compact ? 6 : 8) {
                Color.clear.aspectRatio(16 / 10, contentMode: .fit)
                    .overlay { ShotImage(id: s.picture) }
                    .clipShape(RoundedRectangle(cornerRadius: RL.r6, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: RL.r6, style: .continuous).strokeBorder(ThemeExtra.rule))
                HStack {
                    Text(name).textRole(compact ? .secondary : .callout).foregroundStyle(RL.row).lineLimit(1)
                    Spacer(minLength: 0)
                    if !compact { Text("Inspect").textRole(.secondary).foregroundStyle(RL.muted) }
                }
                .padding(.horizontal, 2)
            }
            .padding(compact ? 6 : 8)
            .frame(width: compact ? 156 : nil)
            .resultCard(radius: RL.r9)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(name)
        .accessibilityHint("Opens it large, where you can comment on it")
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
            Text(RL.editsNote).textRole(.callout).foregroundStyle(RL.muted)
        }
    }

    private func diff(_ d: TaskResult.Diff?) -> some View {
        ResultSection(title: !compact && !model.drafts.isEmpty ? "Diff · Unsent comments" : "Diff",
                      sub: compact ? "Swipe sideways" : model.drafts.isEmpty ? "Hover a line to comment" : "\(model.drafts.count) not sent yet") {
            VStack(alignment: .leading, spacing: 8) {
                if model.diffFiles.isEmpty, let text = d?.text {
                    Text(text).font(LookA.mono(.callout)).foregroundStyle(RL.row).textSelection(.enabled).padding(12)
                        .frame(maxWidth: .infinity, alignment: .leading).resultCard()
                }
                // Lazy when the page scrolls, so only the files on screen are built; the image renders keep the plain stack.
                if scrolls {
                    LazyVStack(alignment: .leading, spacing: 8) {
                        ForEach(model.diffFiles) { DiffFileCard(file: $0, compact: compact, model: model, scrolls: true) }
                    }
                } else {
                    ForEach(model.diffFiles) { DiffFileCard(file: $0, compact: compact, model: model) }
                }
                if d?.truncated == true {
                    Text("This diff was cut short; the rest of the changes are not shown.").textRole(.callout).foregroundStyle(RL.muted)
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
                // One paragraph, as the design sets it.
                if !verdict.reasons.isEmpty {
                    Text(verdict.summary).textRole(compact ? .callout : .body).foregroundStyle(RL.ink)
                        .fixedSize(horizontal: false, vertical: true)
                }
                if !verdict.checked.isEmpty { checked(verdict.checked) }
            } else {
                Text("No verdict was recorded for this task.").textRole(.body).foregroundStyle(RL.secondary)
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
            Image(systemName: pass ? "checkmark" : "xmark").textRole(.secondary, weight: .bold)
            Text(pass ? "Passed" : "Failed").textRole(.caption, weight: .semibold)
        }
        .foregroundStyle(pass ? RL.okInk : RL.badInk)
        .padding(.horizontal, 9).padding(.vertical, 2)
        .background((pass ? RL.done : RL.failed).soft(.chip), in: Capsule(style: .circular))
        .overlay(Capsule(style: .circular).strokeBorder((pass ? RL.done : RL.failed).soft(.edge)))
        .accessibilityElement(children: .combine)
    }

    private func checked(_ items: [String]) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Rectangle().fill(RL.border).frame(height: 1)
            if !compact { Text("What was checked").textRole(.callout).foregroundStyle(RL.label).padding(.top, 4) }
            LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 16, alignment: .topLeading), count: compact ? 1 : 2), alignment: .leading, spacing: compact ? 5 : 7) {
                ForEach(Array(items.enumerated()), id: \.offset) { _, item in
                    HStack(alignment: .top, spacing: 8) {
                        Image(systemName: "checkmark").textRole(.secondary, weight: .semibold).foregroundStyle(RL.done).frame(width: 15, height: 19)
                        Text(item).textRole(compact ? .callout : .body).foregroundStyle(RL.row).fixedSize(horizontal: false, vertical: true)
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
                Text(file.path).font(LookA.mono(compact ? .secondary : .callout)).foregroundStyle(RL.ink).lineLimit(1).truncationMode(.middle)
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
            .textRole(compact ? .secondary : .callout).monospacedDigit().fixedSize()
        }
        .padding(.horizontal, compact ? 10 : 14).padding(.vertical, compact ? 7 : 9)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(flagged ? AnyShapeStyle(RL.waiting.soft()) : LookA.none)
        .overlay(alignment: .leading) { if flagged { Rectangle().fill(RL.waiting).frame(width: 2) } }
        .accessibilityElement(children: .combine)
    }

    private func flag(_ text: String) -> some View {
        Text(text).textRole(.secondary, weight: .medium).foregroundStyle(RL.waiting)
            .padding(.horizontal, 7)
            .background(RL.waiting.soft(), in: Capsule(style: .circular))
            .overlay(Capsule(style: .circular).strokeBorder(RL.waiting.soft(.edge)))
            .fixedSize()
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
                .tapTarget { region in
                    AnyView(NavigationLink { TaskResultPage(taskId: taskId, compact: true) } label: { region }.buttonStyle(.plain))
                }
        #endif
    }
}

#if os(macOS)
    /// The result page over the window.
    struct ResultSheetA: View {
        let taskId: String

        var body: some View {
            TaskResultPage(taskId: taskId).id(taskId)
                .frame(width: 900, height: 760)
        }
    }
#endif
