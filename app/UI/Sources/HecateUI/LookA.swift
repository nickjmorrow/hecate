import SharedUI
import SwiftUI

/// Look A, the owner's pick (6 Dec 2026): design/juice/orch-a.html, "closest to Claude Code: flat, quiet". Its
/// values are copied here 1:1 from that file's CSS, so it draws exactly as Juice did. Tokens and parts (all but
/// the message box, which needs the Mac's keyboard and dictation) compile on both platforms; the Mac draws the
/// design's fixed sizes and the iPhone maps them to Dynamic Type (LookAType.swift). The one palette: RL,
/// UpdatesLook, SchedLook and PhoneLook alias it.
///
/// Deliberate differences, each because the drawn control has nothing behind it in Hecate:
/// - Text is the system font (SF Pro) instead of the drawing's Inter; JetBrains Mono ships with the app (LookAFonts.swift)
///   for code, paths and hashes only, with SF Mono as the fallback if it fails to register.
/// - The microphone beside the attach button is voice input (his ask). The attach button works in a project's message box; in the
///   orchestrator's it holds files but sending them waits on chat attachments in the hub (TODO in OrchestratorA.send).
/// - The model is shown without a picker (the model is set in the hub's config, not per message), and there is no
///   "Ask before edits" mode picker (Hecate's approvals are fixed rules). The "/ commands" and "@ file mentions"
///   hints are Hecate's own hints.
/// - The sidebar adds Work, Board and How it works under Inbox, and the costs line opens Costs.
///
/// The message and the message box are a later pick (13 Dec 2026): design/juice/chat-a.html, direction A, then the
/// whole conversation again (14 Dec 2026): design/juice/conversation-1.html, direction A (ConversationA.swift has its
/// bubbles, steps and cards; the box, its controls and the single step row are here). Both are drawn on the theme's
/// roles and look A's extras. What differs from the drawings is listed in design/README.md.
enum LookA {
    // Grounds and fills: the .hecate theme's roles and extras (SharedUI's looks/standard.json). Hecate is dark only.
    static let window = ThemeColor.background
    static let sidebar = ThemeColor.bar
    static let newButton = ThemeExtra.well
    static let bubble = ThemeColor.field
    static let input = ThemeColor.field
    static let tool = ThemeColor.bar
    static let activeRow = ThemeOverlay.selection
    static let hoverRow = ThemeExtra.hover
    static let toolbarRule = ThemeExtra.rule
    static let card = ThemeColor.card
    static let cardBorder = ThemeColor.line
    static let headerRule = ThemeExtra.rule

    // Lines and edges.
    static let rule = ThemeColor.line
    static let inputBorder = ThemeColor.line
    static let inputFocus = ThemeExtra.lineStrong
    static let denyBorder = ThemeExtra.lineStrong
    static let stopBorder = ThemeColor.line
    static let pressed = ThemeColor.raised
    static let stopPressed = ThemeExtra.lineStrong
    /// Nothing drawn: a row that isn't picked or hovered.
    static let none = AnyShapeStyle(Color.clear)

    // Text: one readable grey (dim) for every supporting line, so each reads at 4.5:1 on a card.
    static let ink = ThemeColor.text
    static let white = ThemeColor.text
    static let row = ThemeExtra.rowText
    static let secondary = ThemeColor.dim
    static let label = ThemeColor.dim
    static let header = ThemeColor.dim
    static let costs = ThemeColor.dim
    static let placeholder = ThemeColor.dim
    static let time = ThemeColor.dim
    static let muted = ThemeColor.dim

    // Status (StatusTable): working blue, waiting yellow, stuck orange, failed red, the rest grey.
    static let working = ThemeExtra.working
    static let waiting = ThemeExtra.waiting
    static let stuck = ThemeColor.warning
    static let done = ThemeColor.done
    static let failed = ThemeColor.danger
    static let stopped = ThemeColor.faint

    /// The sidebar's width as it opens (the design's); he can drag it between the two below.
    static let sidebarWidth: CGFloat = 260
    static let sidebarMinWidth: CGFloat = 220
    static let sidebarMaxWidth: CGFloat = 360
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
    static func color(_ state: ProjectState) -> AnyShapeStyle { StatusTable.mark(state).color }
}

/// Hecate's own colours beyond the roles: the .hecate theme's extras (SharedUI's looks/standard.json).
extension ThemeExtra {
    /// Look A's working blue: a running task, a working project.
    static let working = ThemeExtra("working")
    /// Waiting on him: yellow, always with the raised hand.
    static let waiting = ThemeExtra("waiting")
    /// A row's resting text; it brightens to `ThemeColor.text` when picked.
    static let rowText = ThemeExtra("rowText")
    /// A hovered row: white at 4%.
    static let hover = ThemeExtra("hover")
    /// A chip, pill, key cap or step: a fill a step below the field.
    static let well = ThemeExtra("well")
    /// A hairline between rows and under headers, quieter than `ThemeColor.line`.
    static let rule = ThemeExtra("rule")
    /// A button's or focused field's edge, stronger than `ThemeColor.line`.
    static let lineStrong = ThemeExtra("lineStrong")
}

/// A's status dot: 8 pt, steady. `pulse` only for the orchestrator's while it works (`PulseA`).
struct DotA<Style: ShapeStyle>: View {
    let color: Style
    var pulse = false

    var body: some View {
        Circle().fill(color).frame(width: LookA.dot, height: LookA.dot)
            .pulseA(pulse)
            .accessibilityHidden(true)
    }
}

/// A's chat header: 52 pt high, 28 pt in, the title, a grey subtitle, and a fact on the right.
struct HeaderA<Trailing: View>: View {
    let title: String
    var subtitle: String?
    /// Beside the title: a project's status pill (status.html).
    var pill: AnyView?
    /// Before the title: a project's icon, the sidebar's at a title bar's size.
    var icon: AnyView?
    @ViewBuilder var trailing: Trailing

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 9) {
                if let icon { icon }
                Text(title).textRole(.body, weight: .medium).foregroundStyle(LookA.ink).accessibilityAddTraits(.isHeader)
                if let pill { pill }
                if let subtitle { Text(subtitle).textRole(.callout).foregroundStyle(LookA.header) }
                Spacer(minLength: 14)
                trailing.textRole(.callout).foregroundStyle(LookA.muted)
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
            Image(systemName: "doc.text").font(LookA.icon(11)).foregroundStyle(LookA.secondary).accessibilityHidden(true)
            Text(name).textRole(.callout).foregroundStyle(LookA.ink).lineLimit(1).truncationMode(.middle)
            if let remove {
                Button(action: remove) {
                    Image(systemName: "xmark").font(LookA.icon(9, .semibold)).foregroundStyle(LookA.secondary)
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

/// "Thinking…" with three dots that take turns lighting (chat-a.html `.thinking-row`); still under Reduce Motion.
struct ThinkingRowA: View {
    var phone = false

    var body: some View { WaitRowA(text: "Thinking…") }
}

/// Hecate's one mark for something on its way (sending, thinking, working, checking, loading): three dots that take turns
/// lighting. Every wait in the app draws it, so a wait always looks the same; still under Reduce Motion.
struct WaitDotsA: View {
    var size: CGFloat = Space.xs
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        TimelineView(.periodic(from: .now, by: 0.35)) { context in
            let lit = reduceMotion ? -1 : Int(context.date.timeIntervalSinceReferenceDate / 0.35) % 4
            HStack(spacing: size * 0.75) {
                ForEach(0..<3, id: \.self) { i in
                    Circle().frame(width: size, height: size).opacity(i == lit ? 1 : 0.3)
                }
            }
            .animate(Motion.standard, value: lit)
        }
        .accessibilityHidden(true)
    }
}

/// The one waiting row: what is happening, in a word or three, and the dots ("Sending…", "Thinking…", "Working…",
/// "Checking the work…", "Loading…").
struct WaitRowA: View {
    let text: String
    var role: TextRole = .body

    var body: some View {
        HStack(spacing: Space.s) {
            Text(text).textRole(role)
            WaitDotsA()
        }
        .foregroundStyle(LookA.secondary)
        .accessibilityElement(children: .combine)
    }
}

/// A's task list: a dark card of rows (dot, project, dash, what, and meta on the right).
struct TaskListA: View {
    struct Row: Identifiable {
        let id: String
        let dot: AnyShapeStyle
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
                        DotA(color: r.dot)
                        Text(r.project).textRole(.body, weight: .medium).foregroundStyle(r.quiet ? LookA.secondary : LookA.ink)
                        Text("—").textRole(.body).foregroundStyle(LookA.muted)
                        Text(r.what).textRole(.body).foregroundStyle(r.quiet ? AnyShapeStyle(LookA.muted) : AnyShapeStyle(LookA.row)).lineLimit(1).truncationMode(.tail)
                    }
                    Spacer(minLength: 12)
                    Text(r.meta).textRole(.figureCallout).foregroundStyle(LookA.time).lineLimit(1).fixedSize()
                }
                .contentShape(.rect)
                .accessibilityElement(children: .combine)
    }
}

/// A step on its own (a check's verdict, the task's end, an answered question, a tool's input being written): A's
/// slim step row (conversation-1.html `.step-row`) in the steps' card, an SF Symbol for what it was, a chevron that
/// turns when there is more, and the detail in mono under a hairline. On iPhone its tap target is 44 pt.
struct ToolRowA: View {
    let symbol: String
    let title: String
    let detail: String?
    @State private var open: Bool

    /// `startOpen`: the detail shows from the start.
    init(symbol: String, title: String, detail: String?, startOpen: Bool = false) {
        self.symbol = symbol
        self.title = title
        self.detail = detail
        _open = State(initialValue: startOpen && detail?.isEmpty == false)
    }

    private var hasDetail: Bool { detail?.isEmpty == false }

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: Radius.control, style: .continuous)
        VStack(alignment: .leading, spacing: 0) {
            let toggle = { if hasDetail { open.toggle() } }
            Button(action: toggle) {
                HStack(spacing: Space.s) {
                    Image(systemName: symbol).font(LookA.icon(10, .semibold)).foregroundStyle(LookA.secondary)
                        .frame(width: Space.m).accessibilityHidden(true)
                    Text(title).textRole(.callout).foregroundStyle(LookA.ink).lineLimit(open ? nil : 1)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    if hasDetail {
                        Image(systemName: "chevron.right").font(LookA.icon(8, .semibold)).foregroundStyle(LookA.secondary)
                            .rotationEffect(.degrees(open ? 90 : 0))
                    }
                }
                .padding(.horizontal, Space.m).padding(.vertical, Space.xs)
                .frame(minHeight: ConvA.stepRow)
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            #if !os(macOS)
                .tapTarget(shareGap: true, enabled: hasDetail, action: toggle)
            #endif
                .accessibilityHint(hasDetail ? (open ? "Hides the detail" : "Shows the detail") : "")
            if open, let detail {
                Text(detail).font(LookA.mono(.caption)).lineSpacing(3).foregroundStyle(LookA.secondary).textSelection(.enabled)
                    .padding(.leading, 32).padding(.trailing, Space.m).padding(.top, Space.s - 2).padding(.bottom, Space.s)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(LookA.window)
                    .overlay(alignment: .top) { Rectangle().fill(ConvA.rowRule).frame(height: 1) }
                    .transition(.opacity)
            }
        }
        .background(ConvA.groupFill, in: shape)
        .overlay(shape.strokeBorder(ConvA.edge))
        .clipShape(shape)
        .animate(Motion.standard, value: open)
    }
}

/// The SF Symbol for a step on its own row: what the orchestrator did, or what a tool call was.
enum StepSymbol {
    static func forStep(_ step: String) -> String {
        if step.hasPrefix("Started") { return "terminal" }
        if step.hasPrefix("Read") || step.hasPrefix("Looked") { return "checkmark" }
        if step.hasPrefix("Stopped") { return "stop" }
        if step.hasPrefix("Asked") { return "questionmark" }
        return "text.bubble"
    }

    static func forTool(_ title: String) -> String {
        title.hasPrefix("Edit") || title.hasPrefix("Write") ? "pencil" : title.hasPrefix("Ran") || title.hasPrefix("Bash") ? "terminal" : "checkmark"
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
    var titleRole: TextRole = .body
    var titleWeight: Font.Weight = .medium
    var inset = EdgeInsets(top: 14, leading: 16, bottom: 14, trailing: 16)
    var radius = LookA.buttonRadius
    var marked = false
    /// A short command is set in the title as a mono chip (the phone drawing), not in a box under it.
    var inlineCommand = false
    /// Pictures under the title (a question's picture, its answers' pictures).
    @ViewBuilder var media: Media
    @ViewBuilder var actions: Actions
    @Environment(\.self) private var environment

    /// The title, with an inline command after it as a mono chip (secondary size, on a dark fill).
    private var titleText: Text {
        guard inlineCommand, let command else { return Text(title) }
        var chip = AttributedString(" \(command) ")
        chip.font = LookA.mono(.secondary)
        chip.backgroundColor = ThemeExtra.well.resolve(in: environment)
        return Text(title + " ") + Text(chip)
    }

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: radius, style: .continuous)
        VStack(alignment: .leading, spacing: 10) {
            if let header { header }
            HStack(spacing: 8) {
                titleText.textRole(titleRole, weight: titleWeight).foregroundStyle(LookA.ink)
                    .fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 8)
                if header == nil, let source { Text(source).textRole(.callout).foregroundStyle(LookA.waiting) }
            }
            media
            if let command, !inlineCommand {
                Text(command).font(LookA.mono(.body)).foregroundStyle(LookA.ink).textSelection(.enabled)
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
                .fill(resolved ? AnyShapeStyle(LookA.rule) : AnyShapeStyle(LookA.waiting)).frame(width: 2)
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
    /// The go-ahead on a risky approval: outlined in the waiting colour (`ChoiceTone.careful`).
    var careful = false
    @Environment(\.isEnabled) private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        let shape = RoundedRectangle(cornerRadius: LookA.smallRadius, style: .continuous)
        let ink = careful ? AnyShapeStyle(LookA.waiting) : AnyShapeStyle(configuration.isPressed ? LookA.ink : LookA.secondary)
        configuration.label
            .textRole(.body, weight: suggested ? .semibold : .medium)
            .foregroundStyle(suggested ? AnswerPrimaryA.ink : ink)
            .padding(.horizontal, 14).padding(.vertical, 6)
            .background(suggested ? AnswerPrimaryA.fill(pressed: configuration.isPressed) : LookA.none, in: shape)
            .overlay(shape.strokeBorder(suggested ? AnyShapeStyle(Color.clear) : careful ? AnyShapeStyle(LookA.waiting) : AnyShapeStyle(LookA.inputBorder)))
            .opacity(isEnabled ? 1 : 0.5)
            .contentShape(shape)
            .pressScaleA(configuration.isPressed)
    }
}

/// The message box's measures (conversation-1.html, direction A and its states sheet), shared by the Mac's box and the
/// iPhone's: the text as far from the box's top as the controls' row from its bottom, the controls on one 32 pt row
/// (the round Send, Stop and the microphone at its height; attach and the model at 28, centred on it).
enum ComposerMetrics {
    /// The capsule's padding: even top and bottom (`.d1-capsule`: 12 by 14 on the Mac, 10 by 12 on iPhone).
    static let mac = EdgeInsets(top: Space.m, leading: 14, bottom: Space.m, trailing: 14)
    static let phone = EdgeInsets(top: 10, leading: Space.m, bottom: 10, trailing: Space.m)
    /// Between the text and the controls' row (10 on the Mac, 8 on iPhone).
    static let macGap: CGFloat = 10
    static let phoneGap: CGFloat = Space.s
    /// The controls' row and the round controls on it.
    static let control: CGFloat = 32
    /// Attach and the model menu: smaller, centred on the row.
    static let small: CGFloat = 28
    /// The capsule's corners (22 on the Mac, 20 on iPhone).
    static let macRadius = Radius.widget
    static let phoneRadius = Radius.sheet
    /// The most lines the field grows to before it scrolls (the states sheet's "grows smoothly up to 6 lines").
    static let lines = 6

    /// Whether the microphone shows: always, except while the hub can't be reached (the states sheet's offline box). It
    /// stays beside Stop and Send while a task runs (the sheet drops it there; he talks to running tasks too). A take
    /// still going when the hub drops keeps its microphone, so it can be seen and stopped (the box also stops it).
    static func showsMic(offline: Bool, listening: Bool) -> Bool { !offline || listening }

    /// Whether a box's padding is even: as much over the text as under the controls' row, and the same on both sides.
    static func evenPadding(_ insets: EdgeInsets) -> Bool { insets.top == insets.bottom && insets.leading == insets.trailing }
}

/// The message box's Send and Stop (conversation-1.html `.btn-send`, `.btn-stop`): Send is a 32 pt accent circle with
/// an arrow (the raised colour with a faint arrow when there is nothing to send); Stop is a 32 pt capsule on the raised
/// colour, or a circle that size on iPhone.
struct ActionButtonA: ButtonStyle {
    enum Kind { case send, stop }
    var kind: Kind
    /// Stop as a circle the size of Send, for the iPhone's row.
    var round = false
    @Environment(\.isEnabled) private var isEnabled
    /// While the hub can't be reached Send looks off and takes no taps, wherever the box is drawn.
    @Environment(\.hubOffline) private var offline
    @Environment(\.tapTargetForwardedPress) private var forwardedPress

    static let size = ComposerMetrics.control

    func makeBody(configuration: Configuration) -> some View {
        let pressed = configuration.isPressed || forwardedPress
        switch kind {
        case .send:
            let on = isEnabled && !offline
            configuration.label
                .foregroundStyle(on ? AnyShapeStyle(ThemeColor.onAccent) : AnyShapeStyle(ThemeColor.faint))
                .frame(width: Self.size, height: Self.size)
                .background(on ? AnyShapeStyle(pressed ? ThemeColor.accentBright : ThemeColor.accent) : AnyShapeStyle(ThemeColor.raised), in: Circle())
                .contentShape(Circle())
                .allowsHitTesting(!offline)
                .pressScaleA(pressed)
                .animate(Motion.press, value: on)
        case .stop:
            configuration.label
                .textRole(.callout, weight: .medium)
                .foregroundStyle(LookA.ink)
                .padding(.horizontal, round ? 0 : Space.m - 1)
                .frame(width: round ? Self.size : nil, height: Self.size)
                .background(pressed ? AnyShapeStyle(LookA.stopPressed) : AnyShapeStyle(ThemeColor.raised), in: Capsule(style: .circular))
                .overlay(Capsule(style: .circular).strokeBorder(LookA.stopBorder))
                .clipShape(Capsule(style: .circular))
                .contentShape(Capsule(style: .circular))
                .pressScaleA(pressed)
        }
    }
}

// The box's capsules are circular: a continuous capsule's stroke showed short flat marks at its ends.

/// Send's arrow, as an SF Symbol.
struct SendArrowA: View {
    var body: some View {
        Image(systemName: "arrow.up").font(LookA.icon(13, .bold)).accessibilityHidden(true)
    }
}

/// Stop's square, as the drawing has it.
struct StopSquareA: View {
    var body: some View {
        RoundedRectangle(cornerRadius: Radius.xxs / 2, style: .continuous).frame(width: 9, height: 9)
    }
}

/// The microphone, the box's main control (conversation-1.html `.btn-mic`): a soft violet pill (a circle on iPhone);
/// while he talks it fills with the accent, says "Listening" beside a moving waveform and rings in the accent's tint.
/// The waveform holds still under Reduce Motion.
struct MicButtonA: View {
    let dictation: Dictation
    @Binding var draft: String
    /// The iPhone's round button: the symbol alone.
    var iconOnly = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.tapTargetForwardedPress) private var forwardedPress

    private func toggle() {
        if dictation.state == .listening { dictation.stop() } else {
            Task { await dictation.start(read: { draft }, write: { draft = $0 }) }
        }
    }

    var body: some View {
        let on = dictation.isActive
        Button(action: toggle) {
            HStack(spacing: Space.s - 2) {
                Image(systemName: on ? "waveform" : "mic.fill").font(LookA.icon(12, .semibold))
                    .symbolEffect(.variableColor.iterative, isActive: dictation.state == .listening && !reduceMotion)
                if !iconOnly { Text(on ? "Listening" : "Talk") }
            }
            .textRole(.callout, weight: .medium)
            .foregroundStyle(on ? AnyShapeStyle(ThemeColor.onAccent) : AnyShapeStyle(ThemeColor.accentBright))
            .padding(.horizontal, iconOnly ? 0 : Space.m)
            .frame(width: iconOnly ? ComposerMetrics.control : nil, height: ComposerMetrics.control)
            .background(on ? AnyShapeStyle(ThemeColor.accent) : AnyShapeStyle(ThemeColor.accent.soft(.chip)), in: Capsule(style: .circular))
            .overlay(Capsule(style: .circular).strokeBorder(on ? AnyShapeStyle(ThemeColor.accent) : AnyShapeStyle(ThemeColor.accent.soft(.edge))))
            .overlay { if on { Capsule(style: .circular).strokeBorder(ThemeColor.accent.soft(.mark), lineWidth: 3).padding(-3).transition(.opacity) } }
            .contentShape(Capsule(style: .circular))
            .pressScaleA(forwardedPress)
            .animate(Motion.press, value: on)
        }
        .buttonStyle(.pressable)
        #if !os(macOS)
            .tapTarget(action: toggle)
        #endif
            .help(on ? "Stop talking" : "Talk (or hold the right ⌥ key)")
            .accessibilityLabel(on ? "Stop talking" : "Talk")
    }
}

/// The model menu in the box (conversation-1.html `.btn-model`): a 28 pt capsule, the model's name in the secondary
/// grey on a faint fill with a hairline, and a chevron.
struct ModelChipLabelA: View {
    let label: String

    var body: some View {
        HStack(spacing: Space.xs) {
            Text(label).lineLimit(1)
            Image(systemName: "chevron.down").font(LookA.icon(8, .semibold))
        }
        .textRole(.callout, weight: .medium).foregroundStyle(LookA.secondary)
        .padding(.horizontal, Space.s + 2).frame(height: ComposerMetrics.small)
        .background(LookA.hoverRow, in: Capsule(style: .circular))
        .overlay(Capsule(style: .circular).strokeBorder(ThemeColor.line))
        .contentShape(Capsule(style: .circular))
    }
}

/// The capsule's outline: the accent while he types or talks, a dashed hairline while the hub is out of reach, the
/// hairline otherwise.
/// The box's outline, as Claude Code draws its own: a quiet line that turns stronger while he types (`lit`), the accent
/// only while he talks (`listening`), dashed while the hub is out of reach.
struct ComposerEdgeA: View {
    let radius: CGFloat
    let lit: Bool
    var listening = false
    let offline: Bool

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: radius, style: .continuous)
        if offline {
            shape.strokeBorder(ThemeColor.line, style: StrokeStyle(lineWidth: 1, dash: [4, 3]))
        } else if listening {
            shape.strokeBorder(ThemeColor.accent)
        } else {
            shape.strokeBorder(lit ? AnyShapeStyle(ThemeExtra.lineStrong) : AnyShapeStyle(ThemeColor.line))
        }
    }
}

#if os(macOS)
/// The message box (conversation-1.html, direction A `.d1-capsule`): a 22-pt-rounded capsule with even padding holding
/// any file chips, the text field (one line, growing to six), and one 32 pt row with the small attach and the model
/// menu on the left and the microphone (the main control), Stop and the round Send on the right; hints under it. The
/// outline is the accent while he types or talks, dashed while the hub is out of reach (then the microphone goes and
/// Send is off).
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

    /// Send, ending any dictation first.
    private func submit() { MessageBox.submit(dictation, send) }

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
        let shape = RoundedRectangle(cornerRadius: ComposerMetrics.macRadius, style: .continuous)
        let canSend = Self.canSend(empty: empty, busy: busy, offline: offline)
        return VStack(alignment: .leading, spacing: Space.s - 2) {
            VStack(alignment: .leading, spacing: ComposerMetrics.macGap) {
                if case let .files(files) = attach, !files.wrappedValue.isEmpty { AttachmentStripA(files: files) }
                TextField(fieldName, text: $draft, prompt: Text(Self.prompt(placeholder, offline: offline)).foregroundStyle(LookA.placeholder), axis: .vertical)
                    .textFieldStyle(.plain)
                    .textRole(.body)
                    .lineSpacing(2)
                    .foregroundStyle(LookA.ink)
                    .lineLimit(1...ComposerMetrics.lines)
                    .padding(.horizontal, Space.xxs)
                    .focused($focused)
                    .onKeyPress(.return, phases: .down) { press in
                        if press.modifiers.contains(.shift) { return .ignored }
                        // Handled either way (a Return let through would add a line), so when it can't send it says why.
                        if Self.canSend(empty: empty, busy: busy, offline: offline) { submit() } else { notSent = MessageBox.notSent(empty: empty, busy: busy, offline: offline) }
                        return .handled
                    }
                    .onExitCommand {
                        if Self.escapeLeavesBox(hasHandler: onEscape != nil) { focused = false } else { onEscape?() }
                    }
                // One row, one baseline: attach and the model on the left; the microphone, Stop and Send on the right.
                HStack(spacing: Space.s) {
                    HStack(spacing: Space.s - 2) {
                        if case .hidden = attach {} else { AttachButtonA(attach: attach, pick: pickFiles).disabled(offline) }
                        if let model { model.disabled(offline) }
                    }
                    Spacer(minLength: Space.s)
                    HStack(spacing: Space.s - 2) {
                        // As Claude Code's box: the microphone and Stop are round symbols, Stop where Send was.
                        if ComposerMetrics.showsMic(offline: offline, listening: dictation.isActive) { MicButtonA(dictation: dictation, draft: $draft, iconOnly: true) }
                        if let stop {
                            Button(action: stop) { StopSquareA() }
                            .buttonStyle(ActionButtonA(kind: .stop, round: true))
                            .help("Stop (⌘.)")
                            .accessibilityLabel(stopLabel)
                            .transition(.opacity)
                        }
                        if stop == nil || !empty {
                            Button(action: submit) { SendArrowA() }
                                .buttonStyle(ActionButtonA(kind: .send))
                                .disabled(!canSend)
                                .help("Send (Enter)")
                                .accessibilityLabel("Send")
                                .transition(.opacity)
                        }
                    }
                }
                .frame(height: ComposerMetrics.control)
            }
            .padding(ComposerMetrics.mac)
            .background(LookA.input, in: shape)
            .overlay(ComposerEdgeA(radius: ComposerMetrics.macRadius, lit: focused, listening: dictation.isActive, offline: offline))
            .shadow(color: ThemeOverlay.shadowColor, radius: 15, y: 10)
            .opacity(offline ? 0.72 : 1)
            .animate(Motion.press, value: focused)
            .animate(Motion.standard, value: stop == nil)
            .animate(Motion.standard, value: offline)
            if let warning {
                Label(warning, systemImage: "arrow.uturn.backward.circle").textRole(.callout).foregroundStyle(LookA.waiting).padding(.horizontal, Space.xs)
            }
            if let problem {
                Label(problem, systemImage: "exclamationmark.circle").textRole(.callout).foregroundStyle(LookA.waiting).padding(.horizontal, Space.xs)
            }
            if let notSent {
                Label(notSent, systemImage: "exclamationmark.circle").textRole(.callout).foregroundStyle(LookA.waiting).padding(.horizontal, Space.xs)
            }
            DictationStatus(dictation: dictation).padding(.horizontal, Space.xs)
            // One quiet line of hints under the box, as Claude Code keeps its own (Send's tooltip says Enter).
            Text(hints).textRole(.caption).foregroundStyle(LookA.muted).padding(.horizontal, Space.xs)
        }
        .frame(maxWidth: LookA.column)
        .padding(.horizontal, 28).padding(.top, Space.xs).padding(.bottom, Space.m)
        .frame(maxWidth: .infinity)
        .background(GeometryReader { Color.clear.preference(key: ComposerHeightKey.self, value: $0.size.height) })
        .pushToTalk(dictation, draft: $draft)
        .dropDestination(for: URL.self) { urls, _ in
            guard case let .files(files) = attach else { return false }
            add(urls, to: files)
            return true
        }
        .onChange(of: !empty || dictation.isActive, initial: true) { AppActivity.shared.mark(holdKey, $1) }
        // The hub went out of reach: a take stops (keeping its last words), as nothing can be sent.
        .onChange(of: offline) { if $1 { dictation.stop() } }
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
