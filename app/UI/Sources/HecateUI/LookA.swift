import SharedUI
import SwiftUI

/// Look A, the owner's pick (6 Dec 2026): design/juice/orch-a.html, "closest to Claude Code: flat, quiet". Its
/// values are copied here 1:1 from that file's CSS, so it draws exactly as Juice did. Tokens and parts (all but
/// the message box, which needs the Mac's keyboard and dictation) compile on both platforms; the Mac draws the
/// design's fixed sizes and the iPhone maps them to Dynamic Type (LookAType.swift). The one palette: RL,
/// UpdatesLook, SchedLook and PhoneLook alias it.
///
/// Deliberate differences, each because the drawn control has nothing behind it in Hecate:
/// - Inter and JetBrains Mono ship with the app (LookAFonts.swift); SF is only the fallback if they fail to register.
/// - The microphone beside the attach button is voice input (his ask). The attach button works in a project's message box; in the
///   orchestrator's it holds files but sending them waits on chat attachments in the hub (TODO in OrchestratorA.send).
/// - The model is shown without a picker (the model is set in the hub's config, not per message), and there is no
///   "Ask before edits" mode picker (Hecate's approvals are fixed rules). The "/ commands" and "@ file mentions"
///   hints are Hecate's own hints.
/// - The sidebar adds Work, Board and How it works under Inbox, and the costs line opens Costs.
enum LookA {
    static let window = ThemeExtra("aWindow")
    static let sidebar = ThemeExtra("aSidebar")
    static let newButton = ThemeExtra("aNewButton")
    static let bubble = ThemeExtra("aBubble")
    static let input = ThemeExtra("aInput")
    static let tool = ThemeExtra("aSidebar")
    static let activeRow = ThemeExtra("aActiveRow")
    static let hoverRow = ThemeExtra("aHoverRow")
    static let toolbarRule = ThemeExtra("aHoverRow")
    static let card = ThemeExtra("aTaskCard")
    static let cardBorder = ThemeExtra("aTaskCardBorder")
    static let headerRule = ThemeExtra("aHeaderRule")

    static let rule = ThemeExtra("aRule")
    static let inputBorder = ThemeExtra("aInputBorder")
    static let inputFocus = ThemeExtra("aInputFocus")
    static let denyBorder = ThemeExtra("aDenyBorder")
    static let stopBorder = ThemeExtra("aStopBorder")
    static let pressed = ThemeExtra("aPressed")
    static let stopPressed = ThemeExtra("aStopPressed")
    /// Nothing drawn: a row that isn't picked or hovered.
    static let none = AnyShapeStyle(Color.clear)

    static let ink = ThemeExtra("aInk")
    static let white = ThemeExtra("aWhite")
    static let row = ThemeExtra("aRowText")
    static let secondary = ThemeExtra("aSecondary")
    static let label = ThemeExtra("aLabel")
    static let header = ThemeExtra("aHeader")
    static let costs = ThemeExtra("aCosts")
    static let placeholder = ThemeExtra("aPlaceholder")
    static let time = ThemeExtra("aTime")
    static let muted = ThemeExtra("aMuted")

    static let working = ThemeExtra("aWorking")
    static let waiting = ThemeExtra("aWaiting")
    static let done = ThemeExtra("aDone")
    static let failed = ThemeExtra("aFailed")
    static let stopped = ThemeExtra("aMuted")

    /// The same dark values as plain colors, for the pages that draw dark whatever the theme says (the result page, the
    /// update notes). These are the .hecate theme's look A extras (SharedUI's Themes.swift) as their dark RGB.
    enum Fixed {
        static let window = RGB(0x0B0E0D).color
        static let card = RGB(0x111312).color
        static let cardBorder = RGB(0x1E201F).color
        static let headerRule = RGB(0x161817).color
        static let input = RGB(0x1C1E1D).color
        static let inputBorder = RGB(0x242625).color
        static let denyBorder = RGB(0x3A3D3C).color
        static let ink = RGB(0xEEEEEE).color
        static let row = RGB(0xC4C4C4).color
        static let secondary = RGB(0x999999).color
        static let label = RGB(0x929292).color
        static let header = RGB(0x8E8E8E).color
        static let time = RGB(0x7B7B7B).color
        static let muted = RGB(0x777777).color
        static let working = RGB(0x0098D6).color
        static let waiting = RGB(0xD4A72C).color
        static let done = RGB(0x00875A).color
        static let failed = RGB(0xD63039).color
    }

    static let sidebarWidth: CGFloat = 260
    static let headerHeight: CGFloat = 52
    static let column: CGFloat = 680
    static let bubbleWidth: CGFloat = 520
    static let rowRadius: CGFloat = 5
    static let buttonRadius: CGFloat = 8
    static let inputRadius: CGFloat = 10
    static let bubbleRadius: CGFloat = 14
    static let toolRadius: CGFloat = 4
    static let smallRadius: CGFloat = 6
    static let dot: CGFloat = 8

    /// A project's dot colour (A's status palette: working blue, waiting amber, done green, failed red, else grey).
    static func color(_ state: ProjectState) -> ThemeExtra {
        switch state {
        case .working, .checking: working
        case .waiting, .stuck, .capped: waiting
        case .done: done
        case .failed: failed
        case .idle, .queued, .paused, .stopped: stopped
        }
    }
}

/// A's status dot: 8 pt, pulsing (opacity 1 → 0.45 over 2.2 s) while live.
struct DotA: View {
    let color: ThemeExtra
    var live = false
    @State private var dim = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        Circle().fill(color).frame(width: LookA.dot, height: LookA.dot)
            .opacity(live && dim ? 0.45 : 1)
            .onAppear {
                guard live, !reduceMotion else { return }
                withAnimation(.easeInOut(duration: 1.1).repeatForever(autoreverses: true)) { dim = true }
            }
            .accessibilityHidden(true)
    }
}

/// A's chat header: 52 pt high, 28 pt in, a dot, the title, a grey subtitle, and a fact on the right.
struct HeaderA<Trailing: View>: View {
    let title: String
    var subtitle: String?
    var dot: ThemeExtra?
    var live = false
    /// Beside the title: a project's status pill (status.html).
    var pill: AnyView?
    /// Before the title: a project's icon, the sidebar's at a title bar's size.
    var icon: AnyView?
    @ViewBuilder var trailing: Trailing

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 9) {
                if let dot { DotA(color: dot, live: live) }
                if let icon { icon }
                Text(title).lookAText(14, .medium, line: LookA.line(14)).foregroundStyle(LookA.ink).accessibilityAddTraits(.isHeader)
                if let pill { pill }
                if let subtitle { Text(subtitle).lookAText(12, line: LookA.line(12)).foregroundStyle(LookA.header) }
                Spacer(minLength: 14)
                trailing.font(LookA.text(12)).foregroundStyle(LookA.muted)
            }
            .padding(.horizontal, 28)
            .frame(height: LookA.headerHeight)
            Rectangle().fill(LookA.headerRule).frame(height: 1)
        }
    }
}

/// His message: a 14-pt-rounded bubble on the right, at most 520 wide, with the time under it.
struct UserBubbleA: View {
    let text: String
    var time: Date?

    var body: some View {
        VStack(alignment: .trailing, spacing: 6) {
            Text(text).lookAText(15, line: 24).foregroundStyle(LookA.ink).textSelection(.enabled)
                .padding(.horizontal, 16).padding(.vertical, 13)
                .background(LookA.bubble, in: RoundedRectangle(cornerRadius: LookA.bubbleRadius, style: .continuous))
                .frame(maxWidth: LookA.bubbleWidth, alignment: .trailing)
            if let time { Text(time.formatted(date: .omitted, time: .shortened)).lookAText(12, line: LookA.line(12)).foregroundStyle(LookA.time) }
        }
        .frame(maxWidth: .infinity, alignment: .trailing)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("You: \(text)")
    }
}

/// An agent's words: flat text, no bubble, 15 on 24.
struct AgentTextA: View {
    let text: AttributedString

    var body: some View {
        Text(text).lookAText(15, line: 24).foregroundStyle(LookA.ink).textSelection(.enabled)
            .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// A's task list: a dark card of rows (dot, project, dash, what, and meta on the right).
struct TaskListA: View {
    struct Row: Identifiable {
        let id: String
        let dot: ThemeExtra
        let live: Bool
        let project: String
        let what: String
        let meta: String
        let quiet: Bool
    }

    let rows: [Row]
    /// Opens a row's project, when the rows can be opened.
    var open: ((String) -> Void)?

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            ForEach(rows) { r in
                Button { open?(r.id) } label: { line(r) }
                    .buttonStyle(.plain)
                    .disabled(open == nil)
                    .accessibilityHint(open == nil ? "" : "Opens the project")
            }
        }
        .padding(.horizontal, 14).padding(.vertical, 12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(LookA.card, in: RoundedRectangle(cornerRadius: LookA.buttonRadius, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: LookA.buttonRadius, style: .continuous).strokeBorder(LookA.cardBorder))
    }

    private func line(_ r: Row) -> some View {
                HStack(spacing: 12) {
                    HStack(spacing: 9) {
                        DotA(color: r.dot, live: r.live)
                        Text(r.project).lookAText(14, .medium, line: LookA.line(14)).foregroundStyle(r.quiet ? LookA.secondary : LookA.ink)
                        Text("—").lookAText(14, line: LookA.line(14)).foregroundStyle(LookA.muted)
                        Text(r.what).lookAText(14, line: LookA.line(14)).foregroundStyle(r.quiet ? LookA.muted : LookA.row).lineLimit(1).truncationMode(.tail)
                    }
                    Spacer(minLength: 12)
                    Text(r.meta).lookAText(12, line: LookA.line(12)).monospacedDigit().foregroundStyle(LookA.time).lineLimit(1).fixedSize()
                }
                .contentShape(.rect)
                .accessibilityElement(children: .combine)
    }
}

/// A's collapsible tool row: an icon and what happened, a chevron that turns when opened, and the detail in mono.
struct ToolRowA: View {
    let symbol: String
    let title: String
    let detail: String?
    /// The design's own line icon (orch-a.html draws a prompt and a tick), used in place of the SF symbol when given.
    var feather: FeatherIcon.Name?
    @State private var open: Bool

    /// `startOpen`: the detail shows from the start (orch-a.html's Kiln view draws its tool call open).
    init(symbol: String, title: String, detail: String?, feather: FeatherIcon.Name? = nil, startOpen: Bool = false) {
        self.symbol = symbol
        self.title = title
        self.detail = detail
        self.feather = feather
        _open = State(initialValue: startOpen && detail != nil)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Button { if detail != nil { open.toggle() } } label: {
                HStack(spacing: 10) {
                    HStack(spacing: 8) {
                        Group {
                            if let feather { FeatherIcon(name: feather, size: 14) } else { Image(systemName: symbol).font(LookA.icon(11)) }
                        }
                        .foregroundStyle(LookA.muted).frame(width: 14)
                        Text(title).lookAText(14, line: LookA.line(14)).foregroundStyle(LookA.row).lineLimit(open ? nil : 1)
                    }
                    Spacer(minLength: 10)
                    if detail != nil {
                        FeatherIcon(name: .chevron, size: 14).foregroundStyle(LookA.muted)
                            .rotationEffect(.degrees(open ? 90 : 0))
                    }
                }
                .padding(.horizontal, 12).padding(.vertical, 8)
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityHint(detail == nil ? "" : open ? "Hides the detail" : "Shows the detail")
            if open, let detail {
                Rectangle().fill(LookA.inputBorder).frame(height: 1)
                Text(detail).lookAMono(12, line: 18).foregroundStyle(LookA.muted).textSelection(.enabled)
                    .padding(.leading, 34).padding(.trailing, 12).padding(.top, 8).padding(.bottom, 10)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        .background(LookA.tool, in: RoundedRectangle(cornerRadius: LookA.toolRadius, style: .continuous))
        .animation(.easeOut(duration: 0.16), value: open)
    }
}

/// A's approval card: a dark card with an amber left edge, the question and its project, the command in mono, and
/// the answers as small buttons (the suggested one filled). The Inbox draws it with its own first line (`header`),
/// title size, padding and radius, and a lighter border on the item the Mac's Inbox keys act on.
struct ApprovalCardA<Media: View, Actions: View>: View {
    let title: String
    let source: String?
    let command: String?
    var resolved = false
    /// The Inbox's first line (dot, project, kind and time); the title then has no source beside it.
    var header: AnyView?
    var titleSize: CGFloat = 14
    var titleWeight: Font.Weight = .medium
    var titleLine: CGFloat = 20
    var inset = EdgeInsets(top: 14, leading: 16, bottom: 14, trailing: 16)
    var radius = LookA.buttonRadius
    var marked = false
    /// A short command is set in the title as a mono chip (the phone drawing), not in a box under it.
    var inlineCommand = false
    /// Pictures under the title (a question's picture, its answers' pictures).
    @ViewBuilder var media: Media
    @ViewBuilder var actions: Actions

    /// The title, with an inline command after it as a mono chip (11.5 on a dark fill).
    private var titleText: Text {
        guard inlineCommand, let command else { return Text(title) }
        var chip = AttributedString(" \(command) ")
        chip.font = LookA.mono(11.5)
        chip.backgroundColor = RGB(0x171918).color
        return Text(title + " ") + Text(chip)
    }

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: radius, style: .continuous)
        VStack(alignment: .leading, spacing: 10) {
            if let header { header }
            HStack(spacing: 8) {
                titleText.lookAText(titleSize, titleWeight, line: titleLine).foregroundStyle(LookA.ink)
                    .fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 8)
                if header == nil, let source { Text(source).lookAText(12, line: LookA.line(12)).foregroundStyle(LookA.waiting) }
            }
            media
            if let command, !inlineCommand {
                Text(command).font(LookA.mono(13)).foregroundStyle(LookA.ink).textSelection(.enabled)
                    .padding(.horizontal, 12).padding(.vertical, 9)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(LookA.window, in: RoundedRectangle(cornerRadius: LookA.smallRadius, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: LookA.smallRadius, style: .continuous).strokeBorder(LookA.inputBorder))
            }
            HStack(spacing: 10) { actions }.padding(.top, 2)
        }
        .padding(inset)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(LookA.card, in: shape)
        .overlay(shape.strokeBorder(marked ? LookA.secondary : LookA.inputBorder))
        .overlay(alignment: .leading) {
            UnevenRoundedRectangle(topLeadingRadius: radius, bottomLeadingRadius: radius)
                .fill(resolved ? LookA.rule : LookA.waiting).frame(width: 2)
        }
        .opacity(resolved ? 0.78 : 1)
    }
}

extension ApprovalCardA where Media == EmptyView {
    init(title: String, source: String?, command: String?, resolved: Bool = false, @ViewBuilder actions: () -> Actions) {
        self.init(title: title, source: source, command: command, resolved: resolved, media: { EmptyView() }, actions: actions)
    }
}

/// A's answer buttons in an approval: the suggested one on a dark fill with a lighter edge, the other outlined.
struct ApprovalButtonA: ButtonStyle {
    var suggested: Bool
    @Environment(\.isEnabled) private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        let shape = RoundedRectangle(cornerRadius: LookA.smallRadius, style: .continuous)
        configuration.label
            .font(LookA.text(13, .medium))
            .foregroundStyle(suggested || configuration.isPressed ? LookA.ink : LookA.secondary)
            .padding(.horizontal, 14).padding(.vertical, 6)
            .background(suggested ? AnyShapeStyle(configuration.isPressed ? LookA.pressed : LookA.input) : LookA.none, in: shape)
            .overlay(shape.strokeBorder(suggested ? LookA.denyBorder : LookA.inputBorder))
            .opacity(isEnabled ? 1 : 0.5)
            .contentShape(shape)
    }
}

/// A's Send (light, filled) and Stop (black, outlined) in the message box: 28 pt high, 12 pt semibold.
struct ActionButtonA: ButtonStyle {
    enum Kind { case send, stop }
    var kind: Kind
    @Environment(\.isEnabled) private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        let shape = RoundedRectangle(cornerRadius: LookA.smallRadius, style: .continuous)
        configuration.label
            .font(LookA.text(12, .semibold))
            .foregroundStyle(kind == .send ? LookA.window : LookA.ink)
            .padding(.horizontal, 12)
            .frame(height: 28)
            .background(kind == .send ? (configuration.isPressed ? LookA.white : LookA.ink) : LookA.activeRow, in: shape)
            .overlay(shape.strokeBorder(kind == .send ? LookA.ink : (configuration.isPressed ? LookA.stopPressed : LookA.stopBorder)))
            .opacity(isEnabled ? 1 : 0.4)
            .contentShape(shape)
    }
}

#if os(macOS)
/// A's message box: a text field over a hairline, then the microphone and the model on the left and Send or Stop
/// on the right; hints under the box.
struct ComposerA: View {
    @Binding var draft: String
    let placeholder: String
    let fieldName: String
    /// The model picker in the toolbar.
    let model: ModelPickerA?
    /// Shown in place of Send while the box is empty and there is something running to stop, and beside it while
    /// he types, so stopping is always one click.
    var stop: (() -> Void)?
    var busy = false
    let hints: String
    let send: () -> Void
    var onEscape: (() -> Void)?
    var warning: String?
    /// The paperclip: files for the next message (orch-a.html's attach button), dimmed where the hub can't take them,
    /// or none.
    var attach: ComposerAttach = .hidden
    /// What Stop is called for a screen reader (the box can stop one task, or every running agent).
    var stopLabel = "Stop the task"
    @FocusState private var focused: Bool
    @State private var problem: String?
    @State private var dictation = Dictation()
    /// This box's hold on an automatic reload while it has words in it or is listening.
    @State private var holdKey = "box-\(UUID().uuidString)"

    private var empty: Bool { draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

    private func pickFiles() {
        guard case let .files(files) = attach else { return }
        add(AttachPanel.choose(), to: files)
    }

    private func add(_ urls: [URL], to files: Binding<[PendingFile]>) {
        let read = PendingFile.read(urls, into: files.wrappedValue)
        files.wrappedValue = read.files
        problem = read.problems.first
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            VStack(alignment: .leading, spacing: 8) {
                if case let .files(files) = attach, !files.wrappedValue.isEmpty { AttachmentStripA(files: files) }
                TextField(fieldName, text: $draft, prompt: Text(placeholder).foregroundStyle(LookA.placeholder), axis: .vertical)
                    .textFieldStyle(.plain)
                    .font(LookA.text(14))
                    .foregroundStyle(LookA.ink)
                    .lineLimit(2...7)
                    .frame(minHeight: 40, alignment: .topLeading)
                    .focused($focused)
                    .onKeyPress(.return, phases: .down) { press in
                        if press.modifiers.contains(.shift) { return .ignored }
                        if !empty, !busy { send() }
                        return .handled
                    }
                    .onExitCommand { onEscape?() }
                Rectangle().fill(LookA.toolbarRule).frame(height: 1)
                HStack(spacing: 6) {
                    if case .hidden = attach {} else { AttachButtonA(attach: attach, pick: pickFiles) }
                    DictationButton(dictation: dictation, draft: $draft)
                    if let model { model }
                    Spacer(minLength: 10)
                    if let stop {
                        Button(action: stop) {
                            HStack(spacing: 6) {
                                // orch-a.html: the 12 pt square icon, drawn as the 6 pt square inside it.
                                RoundedRectangle(cornerRadius: Radius.xxs / 2).frame(width: 6, height: 6).frame(width: 12, height: 12)
                                Text("Stop")
                            }
                        }
                        .buttonStyle(ActionButtonA(kind: .stop))
                        .accessibilityLabel(stopLabel)
                    }
                    if stop == nil || !empty {
                        Button(action: send) {
                            HStack(spacing: 6) {
                                Image(systemName: "arrow.up").font(LookA.icon(10, .bold))
                                Text("Send")
                            }
                        }
                        .buttonStyle(ActionButtonA(kind: .send))
                        .disabled(empty || busy)
                    }
                }
            }
            .padding(.horizontal, 14).padding(.top, 12).padding(.bottom, 10)
            .background(LookA.input, in: RoundedRectangle(cornerRadius: LookA.inputRadius, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: LookA.inputRadius, style: .continuous).strokeBorder(focused ? LookA.inputFocus : LookA.inputBorder))
            .animation(.easeOut(duration: 0.15), value: focused)
            if let warning {
                Label(warning, systemImage: "arrow.uturn.backward.circle").font(LookA.text(12)).foregroundStyle(LookA.waiting).padding(.horizontal, 2)
            }
            if let problem {
                Label(problem, systemImage: "exclamationmark.circle").font(LookA.text(12)).foregroundStyle(LookA.waiting).padding(.horizontal, 2)
            }
            DictationStatus(dictation: dictation).padding(.horizontal, 2)
            HStack {
                Text(hints)
                Spacer(minLength: 14)
                Text("Enter to send")
            }
            .font(LookA.text(12)).foregroundStyle(LookA.muted).padding(.horizontal, 2)
        }
        .frame(maxWidth: LookA.column)
        .padding(.horizontal, 28).padding(.bottom, 22)
        .frame(maxWidth: .infinity)
        .background(GeometryReader { Color.clear.preference(key: ComposerHeightKey.self, value: $0.size.height) })
        .pushToTalk(dictation, draft: $draft)
        .dropDestination(for: URL.self) { urls, _ in
            guard case let .files(files) = attach else { return false }
            add(urls, to: files)
            return true
        }
        .onChange(of: !empty || dictation.isActive, initial: true) { AppActivity.shared.mark(holdKey, $1) }
        .onDisappear { AppActivity.shared.mark(holdKey, false) }
        .onAppear { focused = true }
        .onChange(of: BoxFocus.shared.asks) { focused = true }
        .onChange(of: TalkRequest.shared.asks) {
            if dictation.isActive { dictation.stop() } else {
                Task { await dictation.start(read: { draft }, write: { draft = $0 }) }
            }
        }
    }
}
#endif
