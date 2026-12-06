import SharedUI
import SwiftUI

/// His conversation with the orchestrator: the one agent he talks to. It starts and watches project tasks and reports
/// back here; their questions and approvals still come to the inbox. It can't answer approvals or change caps.
public struct OrchestratorView: View {
    @Environment(HubStore.self) private var store

    public init() {}

    public var body: some View {
        OrchestratorChat()
            .screenSurface()
            .navigationTitle("Orchestrator")
    }
}

/// The transcript and the message box, shared by the Mac pane and the iPhone tab.
struct OrchestratorChat: View {
    @Environment(HubStore.self) private var store
    @State private var draft = ""
    @FocusState private var typing: Bool
    #if os(macOS)
        @State private var dictation = Dictation()
    #endif

    /// He wrote last and it hasn't answered yet.
    private var thinking: Bool { store.chat.awaitsReply }
    /// The conversation without the orchestrator's steps, which only the Mac shows.
    private var messages: [ChatMessage] { store.chat.filter { !$0.isStep } }

    var body: some View {
        VStack(spacing: 0) {
            ScrollViewReader { proxy in
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: Space.l) {
                        ForEach(messages) { ChatRow(message: $0) }
                        if thinking {
                            Label(store.board?.runner.online == false ? "The runner is off: it will answer once it's back" : "Thinking…",
                                  systemImage: store.board?.runner.online == false ? "pause.circle" : "ellipsis.circle")
                                .textRole(.fine).foregroundStyle(ThemeColor.dim)
                        }
                        Color.clear.frame(height: 0).id(Self.end)
                    }
                    .padding(.horizontal, Space.xl)
                    .padding(.vertical, Space.xl)
                }
                .overlay {
                    if messages.isEmpty {
                        EmptyState("Ask for anything", systemImage: "sparkles",
                                   message: "Say what you want done. The orchestrator picks the projects, writes the briefs, starts the agents and tells you how it went.") {}
                    }
                }
                .onChange(of: messages.count) { proxy.scrollTo(Self.end, anchor: .bottom) }
                .onAppear { proxy.scrollTo(Self.end, anchor: .bottom) }
            }
            Divider().overlay(ThemeColor.line)
            composer
        }
        .onAppear { typing = true }
    }

    private static let end = "end"

    private var composer: some View {
        let busy = store.sending.contains("chat")
        return VStack(alignment: .leading, spacing: Space.xs) {
            HStack(alignment: .bottom, spacing: Space.s) {
                TextField("Message to the orchestrator", text: $draft, prompt: Text("Ask the orchestrator…"), axis: .vertical)
                    .textFieldStyle(.plain)
                    .textRole(.callout)
                    .lineLimit(1...8)
                    .focused($typing)
                    .onKeyPress(.return, phases: .down) { press in
                        if press.modifiers.contains(.shift) { return .ignored }
                        send()
                        return .handled
                    }
                #if os(macOS)
                    DictationButton(dictation: dictation, draft: $draft)
                #endif
                Button(action: send) {
                    Image(systemName: "arrow.up").textRole(.callout, weight: .bold)
                        .frame(width: Space.xl, height: Space.xl)
                        .foregroundStyle(ThemeColor.onAccent)
                        .background(ThemeColor.accent, in: RoundedRectangle(cornerRadius: Radius.small, style: .continuous))
                }
                .buttonStyle(.pressable)
                .disabled(draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || busy)
                .accessibilityLabel("Send")
            }
            .padding(.leading, Space.m)
            .padding(.trailing, Space.s)
            .padding(.vertical, Space.s)
            .background(ThemeColor.field, in: RoundedRectangle(cornerRadius: Radius.control, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: Radius.control, style: .continuous).strokeBorder(ThemeColor.line))
            #if os(macOS)
                DictationStatus(dictation: dictation).padding(.leading, Space.xs)
                Text("↩ to send · ⇧↩ new line · hold right ⌥ to talk").textRole(.fine).foregroundStyle(ThemeColor.dim).padding(.leading, Space.xs)
            #endif
        }
        .padding(.horizontal, Space.xl)
        .padding(.vertical, Space.m)
        #if os(macOS)
            .pushToTalk(dictation, draft: $draft)
        #endif
    }

    private func send() {
        let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return }
        draft = ""
        Task {
            // Refused (the hub is down, or the text is too long): give the text back so nothing is lost.
            if await !store.say(text) { draft = text }
        }
    }
}

/// One message: his on the right in a card, the orchestrator's as plain text on the left.
private struct ChatRow: View {
    let message: ChatMessage

    var body: some View {
        if message.isOwner {
            HStack {
                Spacer(minLength: Space.xxl * 2)
                Text(message.text).textRole(.callout).foregroundStyle(ThemeColor.text).textSelection(.enabled)
                    .padding(.horizontal, Space.m + Space.xxs)
                    .padding(.vertical, Space.s + Space.xxs)
                    .background(ThemeColor.card, in: RoundedRectangle(cornerRadius: Radius.card, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: Radius.card, style: .continuous).strokeBorder(ThemeColor.line))
            }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("You: \(message.text)")
        } else {
            Text(Transcript.styled(message.text)).textRole(.callout).foregroundStyle(ThemeColor.text).textSelection(.enabled)
                .frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityLabel("Orchestrator: \(message.text)")
        }
    }
}

/// How Hecate works, from the hub's own settings: the loop every task goes through, and the harness around it, each
/// rule marked as enforced by code or guidance only.
public struct HowItWorksView: View {
    @Environment(HubStore.self) private var store

    public init() {}

    public var body: some View {
        ScrollView { HowItWorksContent().lookScreen() }
            .screenSurface()
            .navigationTitle("How it works")
            .task { await store.loadSetup() }
    }
}

struct HowItWorksContent: View {
    @Environment(HubStore.self) private var store

    var body: some View {
        if let setup = store.setup {
            VStack(alignment: .leading, spacing: Look.sectionGap) {
                VStack(alignment: .leading, spacing: Space.s) {
                    SectionLabel("The loop")
                    Text("Every task goes round this loop. The numbers are your current settings.")
                        .textRole(.fine).foregroundStyle(ThemeColor.dim)
                    VStack(alignment: .leading, spacing: 0) {
                        ForEach(Array(setup.loop.enumerated()), id: \.offset) { i, step in
                            LoopRow(number: i + 1, step: step, last: i == setup.loop.count - 1)
                        }
                    }
                    .cardSurface(.compact)
                }
                if let rules = setup.automatic, !rules.isEmpty {
                    VStack(alignment: .leading, spacing: Space.s) {
                        SectionLabel("Models")
                        Text("Automatic is the default for the orchestrator and every task. It picks like this:")
                            .textRole(.fine).foregroundStyle(ThemeColor.dim)
                        VStack(alignment: .leading, spacing: Space.s) {
                            ForEach(rules, id: \.self) { rule in
                                Label { Text(rule).fixedSize(horizontal: false, vertical: true) } icon: { Image(systemName: "cpu") }
                                    .textRole(.callout).foregroundStyle(ThemeColor.text)
                            }
                        }
                        .cardSurface(.compact)
                    }
                }
                VStack(alignment: .leading, spacing: Space.s) {
                    SectionLabel("The harness")
                    Text("The rules around every agent. Enforced ones are held by code the agent can't get round; guidance is what agents are told and asked to follow.")
                        .textRole(.fine).foregroundStyle(ThemeColor.dim)
                    VStack(alignment: .leading, spacing: Space.m) {
                        ForEach(setup.harness, id: \.rule) { RuleRow(rule: $0) }
                    }
                    .cardSurface(.compact)
                }
            }
        } else {
            LoadingOrError().task { await store.loadSetup() }
        }
    }
}

private struct LoopRow: View {
    let number: Int
    let step: Setup.LoopStep
    let last: Bool

    var body: some View {
        HStack(alignment: .top, spacing: Space.m) {
            VStack(spacing: 0) {
                Text("\(number)").textRole(.fine, weight: .bold).monospacedDigit().foregroundStyle(ThemeColor.onAccent)
                    .frame(width: Space.xl, height: Space.xl)
                    .background(ThemeColor.accent, in: Circle())
                if !last { Rectangle().fill(ThemeColor.line).frame(width: 1).frame(maxHeight: .infinity) }
            }
            .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: Space.xxs) {
                HStack(alignment: .firstTextBaseline, spacing: Space.s) {
                    Text(step.title).textRole(.callout, weight: .semibold).foregroundStyle(ThemeColor.text)
                    Spacer(minLength: Space.s)
                    if let value = step.value { Text(value.hasPrefix("claude-") ? ModelName.display(value) : value).textRole(.fine).monospacedDigit().foregroundStyle(ThemeColor.dim) }
                }
                Text(step.what).textRole(.fine).foregroundStyle(ThemeColor.dim).fixedSize(horizontal: false, vertical: true)
            }
            .padding(.bottom, last ? 0 : Space.m)
        }
        .accessibilityElement(children: .combine)
    }
}

private struct RuleRow: View {
    let rule: Setup.HarnessRule

    var body: some View {
        VStack(alignment: .leading, spacing: Space.xxs) {
            HStack(alignment: .firstTextBaseline, spacing: Space.s) {
                Text(rule.rule).textRole(.callout, weight: .medium).foregroundStyle(ThemeColor.text).fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: Space.s)
                Chip(rule.enforced ? "Enforced" : "Guidance", tone: rule.enforced ? .done : .warning)
            }
            Text(rule.how).textRole(.fine).foregroundStyle(ThemeColor.dim).fixedSize(horizontal: false, vertical: true)
        }
        .accessibilityElement(children: .combine)
    }
}
