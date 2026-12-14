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
///
/// The message and the message box are a later pick (13 Dec 2026): design/juice/chat-a.html, direction A. Its bubble,
/// file chip, tool rows, thinking line and box are drawn here from that file's CSS, on the theme's roles and look A's
/// extras. What differs from the drawing is listed in design/README.md.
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
        /// Stuck: orange, apart from the waiting yellow and the failed red (StatusTable).
        static let stuck = RGB(0xE8833A).color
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

    /// A project's status colour, from the one table (StatusTable).
    static func color(_ state: ProjectState) -> Color { StatusTable.mark(state).color }
}

/// A's status dot: 8 pt, pulsing (opacity 1 → 0.45 over 2.2 s) while live.
struct DotA<Style: ShapeStyle>: View {
    let color: Style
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

/// A file's name as chat-a.html draws it (`.file-chip`): a capsule on the field colour with a hairline, a file icon
/// and the name at 12 pt; in the message box it carries a remove button.
struct FileChipA: View {
    let name: String
    var remove: (() -> Void)?

    var body: some View {
        HStack(spacing: Space.xs) {
            FeatherIcon(name: .file, size: 13).foregroundStyle(LookA.secondary)
            Text(name).lookAText(12, line: LookA.line(12)).foregroundStyle(LookA.ink).lineLimit(1).truncationMode(.middle)
            if let remove {
                Button(action: remove) {
                    FeatherIcon(name: .x, size: 12, stroke: 2).foregroundStyle(LookA.secondary)
                        .frame(width: Space.l, height: Space.l).contentShape(.rect)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Remove \(name)")
            }
        }
        .padding(.leading, Space.m).padding(.trailing, remove == nil ? Space.m : Space.s).padding(.vertical, Space.xs)
        .background(ThemeColor.field, in: Capsule(style: .circular))
        .overlay(Capsule(style: .circular).strokeBorder(ThemeColor.line))
    }
}

/// His message (chat-a.html `.msg-user-bubble`): an outlined bubble on the right, 12 pt corners, at most 520 wide, any
/// files as chips over the text, and the time under it.
struct UserBubbleA: View {
    let text: String
    var time: Date?
    var files: [String] = []

    var body: some View {
        VStack(alignment: .trailing, spacing: Space.xs) {
            VStack(alignment: .leading, spacing: Space.s) {
                ForEach(Array(files.enumerated()), id: \.offset) { _, name in FileChipA(name: name) }
                Text(text).lookAText(15, line: 22).foregroundStyle(LookA.ink).textSelection(.enabled)
            }
            .padding(.horizontal, Space.l).padding(.vertical, Space.m)
            .background(LookA.bubble, in: RoundedRectangle(cornerRadius: Radius.card, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: Radius.card, style: .continuous).strokeBorder(LookA.inputBorder))
            .frame(maxWidth: LookA.bubbleWidth, alignment: .trailing)
            if let time {
                Text(time.formatted(date: .omitted, time: .shortened)).lookAText(11, line: LookA.line(11)).monospacedDigit()
                    .foregroundStyle(LookA.secondary).padding(.trailing, Space.xs)
            }
        }
        .frame(maxWidth: .infinity, alignment: .trailing)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("You: \(text)" + (files.isEmpty ? "" : ". Attached: " + files.joined(separator: ", ")))
    }
}

/// "Thinking…" with three dots that take turns lighting (chat-a.html `.thinking-row`); still under Reduce Motion.
struct ThinkingRowA: View {
    var phone = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        HStack(spacing: Space.s) {
            Text("Thinking…").lookAText(13, line: LookA.line(13))
            TimelineView(.periodic(from: .now, by: 0.35)) { context in
                let lit = reduceMotion ? -1 : Int(context.date.timeIntervalSinceReferenceDate / 0.35) % 4
                HStack(spacing: 3) {
                    ForEach(0..<3, id: \.self) { i in
                        Circle().frame(width: Space.xs, height: Space.xs).opacity(i == lit ? 1 : 0.3)
                    }
                }
                .animate(Motion.standard, value: lit)
            }
            .accessibilityHidden(true)
        }
        .foregroundStyle(LookA.secondary)
        .accessibilityElement(children: .combine)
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

/// A's collapsible tool row (chat-a.html `.tool-row`): an outlined row at least 44 pt high with an icon and what
/// happened, a chevron that turns when opened, and the detail in mono under a hairline.
struct ToolRowA: View {
    let symbol: String
    let title: String
    let detail: String?
    /// The design's own line icon (a prompt and a tick), used in place of the SF symbol when given.
    var feather: FeatherIcon.Name?
    @State private var open: Bool

    /// `startOpen`: the detail shows from the start.
    init(symbol: String, title: String, detail: String?, feather: FeatherIcon.Name? = nil, startOpen: Bool = false) {
        self.symbol = symbol
        self.title = title
        self.detail = detail
        self.feather = feather
        _open = State(initialValue: startOpen && detail != nil)
    }

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: Radius.control, style: .continuous)
        VStack(alignment: .leading, spacing: 0) {
            Button { if detail != nil { open.toggle() } } label: {
                HStack(spacing: Space.s) {
                    Group {
                        if let feather { FeatherIcon(name: feather, size: 15) } else { Image(systemName: symbol).font(LookA.icon(12)) }
                    }
                    .foregroundStyle(LookA.secondary).frame(width: Space.l)
                    Text(title).lookAText(13, line: LookA.line(13)).foregroundStyle(LookA.ink).lineLimit(open ? nil : 1)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    if detail != nil {
                        FeatherIcon(name: .chevron, size: 14).foregroundStyle(ThemeColor.faint)
                            .rotationEffect(.degrees(open ? 90 : 0))
                    }
                }
                .padding(.horizontal, Space.m).padding(.vertical, Space.s)
                .frame(minHeight: Target.minimum)
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityHint(detail == nil ? "" : open ? "Hides the detail" : "Shows the detail")
            if open, let detail {
                Rectangle().fill(LookA.headerRule).frame(height: 1)
                Text(detail).lookAMono(12, line: 18).foregroundStyle(LookA.secondary).textSelection(.enabled)
                    .padding(.leading, 36).padding(.trailing, Space.m).padding(.top, Space.s).padding(.bottom, Space.m)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        .background(LookA.bubble, in: shape)
        .overlay(shape.strokeBorder(LookA.inputBorder))
        .animate(Motion.standard, value: open)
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
        .overlay(shape.strokeBorder(marked ? AnyShapeStyle(ThemeColor.accent) : AnyShapeStyle(LookA.inputBorder), lineWidth: marked ? 1.5 : 1))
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

/// A's answer buttons in an approval: the suggested one is the one primary (the accent fill), the other outlined.
struct ApprovalButtonA: ButtonStyle {
    var suggested: Bool
    @Environment(\.isEnabled) private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        let shape = RoundedRectangle(cornerRadius: LookA.smallRadius, style: .continuous)
        configuration.label
            .font(LookA.text(13, suggested ? .semibold : .medium))
            .foregroundStyle(suggested ? AnyShapeStyle(ThemeColor.onAccent) : AnyShapeStyle(configuration.isPressed ? LookA.ink : LookA.secondary))
            .padding(.horizontal, 14).padding(.vertical, 6)
            .background(suggested ? AnyShapeStyle(configuration.isPressed ? ThemeColor.accentBright : ThemeColor.accent) : LookA.none, in: shape)
            .overlay(shape.strokeBorder(suggested ? AnyShapeStyle(Color.clear) : AnyShapeStyle(LookA.inputBorder)))
            .opacity(isEnabled ? 1 : 0.5)
            .contentShape(shape)
            .pressScaleA(configuration.isPressed)
    }
}

/// The message box's Send and Stop (chat-a.html `.btn-send`, `.btn-stop`): Send is a 36 pt accent circle with an
/// arrow (on the field colour with a faint arrow when there is nothing to send); Stop is 36 pt high on the raised colour.
struct ActionButtonA: ButtonStyle {
    enum Kind { case send, stop }
    var kind: Kind
    /// Stop as a circle the size of Send, for the iPhone's one-line box.
    var round = false
    @Environment(\.isEnabled) private var isEnabled
    /// While the hub can't be reached Send looks off and takes no taps, wherever the box is drawn.
    @Environment(\.hubOffline) private var offline

    static let size: CGFloat = 36

    func makeBody(configuration: Configuration) -> some View {
        switch kind {
        case .send:
            let on = isEnabled && !offline
            configuration.label
                .foregroundStyle(on ? AnyShapeStyle(ThemeColor.onAccent) : AnyShapeStyle(ThemeColor.faint))
                .frame(width: Self.size, height: Self.size)
                .background(on ? AnyShapeStyle(configuration.isPressed ? ThemeColor.accentBright : ThemeColor.accent) : AnyShapeStyle(ThemeColor.field), in: Circle())
                .contentShape(Circle())
                .allowsHitTesting(!offline)
                .pressScaleA(configuration.isPressed)
        case .stop:
            let shape = RoundedRectangle(cornerRadius: round ? Self.size / 2 : Radius.control, style: .continuous)
            configuration.label
                .font(LookA.text(13, .medium))
                .foregroundStyle(LookA.ink)
                .padding(.horizontal, round ? 0 : Space.m)
                .frame(width: round ? Self.size : nil, height: Self.size)
                .background(configuration.isPressed ? AnyShapeStyle(LookA.stopPressed) : AnyShapeStyle(ThemeColor.raised), in: shape)
                .overlay(shape.strokeBorder(LookA.stopBorder))
                // Clipped to its own shape: the round Stop shows no square corners outside its circle.
                .clipShape(shape)
                .contentShape(shape)
                .pressScaleA(configuration.isPressed)
        }
    }
}

/// Stop's square, as the drawing has it: 10 pt.
struct StopSquareA: View {
    var body: some View {
        RoundedRectangle(cornerRadius: Radius.xxs / 2, style: .continuous).frame(width: 10, height: 10)
    }
}

#if os(macOS)
/// The message box (chat-a.html `.composer`): one 12-pt-rounded box holding any file chips, the text field, and a bar
/// with attach, the microphone and the model on the left and Stop and the round Send on the right; hints under it.
/// The box's outline is the accent while he types or talks.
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
    /// Why the last Enter didn't send, until it can.
    @State private var notSent: String?
    @State private var dictation = Dictation()
    /// This box's hold on an automatic reload while it has words in it or is listening.
    @State private var holdKey = "box-\(UUID().uuidString)"

    @Environment(\.hubOffline) private var offline

    private var empty: Bool { draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

    /// What Esc does in the box: it only leaves the box, unless a screen gives it a job that undoes nothing (the
    /// orchestrator's stops its reader). A task is never stopped by Esc: Stop and ⌘. do that.
    static func escapeLeavesBox(hasHandler: Bool) -> Bool { !hasHandler }

    /// Whether Send works: something is written, nothing is being sent, and the hub can be reached.
    static func canSend(empty: Bool, busy: Bool, offline: Bool) -> Bool { MessageBox.canSend(empty: empty, busy: busy, offline: offline) }

    /// What the field says while it is empty: the caller's words, or that nothing can be sent while the hub is out of reach.
    static func prompt(_ placeholder: String, offline: Bool) -> String { MessageBox.prompt(placeholder, offline: offline) }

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
        let shape = RoundedRectangle(cornerRadius: Radius.card, style: .continuous)
        return VStack(alignment: .leading, spacing: Space.s) {
            VStack(alignment: .leading, spacing: Space.m) {
                if case let .files(files) = attach, !files.wrappedValue.isEmpty { AttachmentStripA(files: files) }
                TextField(fieldName, text: $draft, prompt: Text(Self.prompt(placeholder, offline: offline)).foregroundStyle(LookA.placeholder), axis: .vertical)
                    .textFieldStyle(.plain)
                    .font(LookA.text(15))
                    .foregroundStyle(LookA.ink)
                    .lineLimit(2...7)
                    .frame(minHeight: Target.minimum, alignment: .topLeading)
                    .padding(.horizontal, Space.xs)
                    .focused($focused)
                    .onKeyPress(.return, phases: .down) { press in
                        if press.modifiers.contains(.shift) { return .ignored }
                        // Handled either way (a Return let through would add a line), so when it can't send it says why.
                        if Self.canSend(empty: empty, busy: busy, offline: offline) { send() } else { notSent = MessageBox.notSent(empty: empty, busy: busy, offline: offline) }
                        return .handled
                    }
                    .onExitCommand {
                        if Self.escapeLeavesBox(hasHandler: onEscape != nil) { focused = false } else { onEscape?() }
                    }
                HStack(spacing: Space.xs) {
                    if case .hidden = attach {} else { AttachButtonA(attach: attach, pick: pickFiles) }
                    DictationButton(dictation: dictation, draft: $draft)
                    if let model { model }
                    Spacer(minLength: Space.s)
                    HStack(spacing: Space.s) {
                        if let stop {
                            Button(action: stop) {
                                HStack(spacing: Space.s) {
                                    StopSquareA()
                                    Text("Stop")
                                }
                            }
                            .buttonStyle(ActionButtonA(kind: .stop))
                            .accessibilityLabel(stopLabel)
                        }
                        if stop == nil || !empty {
                            Button(action: send) { FeatherIcon(name: .sendArrow, size: 16, stroke: 2) }
                                .buttonStyle(ActionButtonA(kind: .send))
                                .disabled(!Self.canSend(empty: empty, busy: busy, offline: offline))
                                .help("Send")
                                .accessibilityLabel("Send")
                        }
                    }
                }
            }
            .padding(Space.m)
            .background(LookA.input, in: shape)
            .overlay(shape.strokeBorder(focused || dictation.isActive ? AnyShapeStyle(ThemeColor.accent) : AnyShapeStyle(LookA.inputBorder)))
            .animate(Motion.press, value: focused)
            if let warning {
                Label(warning, systemImage: "arrow.uturn.backward.circle").font(LookA.text(12)).foregroundStyle(LookA.waiting).padding(.horizontal, Space.xs)
            }
            if let problem {
                Label(problem, systemImage: "exclamationmark.circle").font(LookA.text(12)).foregroundStyle(LookA.waiting).padding(.horizontal, Space.xs)
            }
            if let notSent {
                Label(notSent, systemImage: "exclamationmark.circle").font(LookA.text(12)).foregroundStyle(LookA.waiting).padding(.horizontal, Space.xs)
            }
            DictationStatus(dictation: dictation).padding(.horizontal, Space.xs)
            HStack {
                Text(hints)
                Spacer(minLength: Space.l)
                Text("Enter to send")
            }
            .font(LookA.text(11)).foregroundStyle(LookA.secondary).padding(.horizontal, Space.xs)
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
        // The note goes once Enter would send (the hub is back, the last message went) or the box is emptied.
        .onChange(of: Self.canSend(empty: empty, busy: busy, offline: offline) || empty) { if $1 { notSent = nil } }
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
