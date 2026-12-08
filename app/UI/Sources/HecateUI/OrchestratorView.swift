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

/// How Hecate works, from the hub's own settings: the loop every task goes through, the models in use, and the harness
/// around it, each rule marked as enforced by code or guidance only. Look A on iPhone (design/juice/work-board-costs.html,
/// 10); the Mac draws the same in its window (04).
public struct HowItWorksView: View {
    @Environment(HubStore.self) private var store

    public init() {}

    public var body: some View {
        ScrollView { HowItWorksContent(compact: true) }
            .scrollContentBackground(.hidden)
            .pageChromeA(title: "How it works", fact: "Loop & rules")
            .task { await store.loadSetup() }
    }
}

struct HowItWorksContent: View {
    @Environment(HubStore.self) private var store
    var compact = PagePlatform.compact

    var body: some View {
        if let setup = store.setup {
            HowItWorksBody(setup: setup, compact: compact)
        } else {
            LoadingOrError().frame(maxWidth: .infinity).padding(.top, Space.xxl).task { await store.loadSetup() }
        }
    }
}

/// The loop as four cards (a list on the phone), the models, and the harness rules with Enforced or Guidance pills.
struct HowItWorksBody: View {
    let setup: Setup
    var compact = false

    private var models: [(String, String)] {
        guard let m = setup.models else { return [] }
        return [("Orchestrator", m.orchestrator), ("Project agents", m.worker), ("Verdict & review", m.verifier)]
            .compactMap { name, id in id.map { (name, ModelName.display($0)) } }
    }

    var body: some View {
        PageBodyA(compact: compact) {
            VStack(alignment: .leading, spacing: 10) {
                SectionHeadA(title: "The task loop", sub: compact ? nil : "Your current settings")
                if compact {
                    VStack(spacing: 0) {
                        ForEach(Array(setup.loop.enumerated()), id: \.offset) { i, step in
                            if i > 0 { Rectangle().fill(PageA.rowRule).frame(height: 1) }
                            LoopRowA(number: i + 1, step: step)
                        }
                    }
                    .pageCard(border: LookA.Fixed.cardBorder)
                } else {
                    // Four cards to a row, as the drawing's grid (the hub reports seven steps).
                    VStack(spacing: 10) {
                        ForEach(Array(stride(from: 0, to: setup.loop.count, by: 4)), id: \.self) { start in
                            WeightedRow(weights: [1, 1, 1, 1], spacing: 10) {
                                ForEach(start..<min(start + 4, setup.loop.count), id: \.self) { i in LoopCardA(number: i + 1, step: setup.loop[i]) }
                            }
                        }
                    }
                }
            }
            if compact {
                modelsSection
                rulesSection
            } else {
                WeightedRow(weights: [0.85, 1.35], spacing: 16, stretch: false) {
                    modelsSection
                    rulesSection
                }
            }
        }
    }

    @ViewBuilder private var modelsSection: some View {
        let picks = setup.automatic ?? []
        if !models.isEmpty || !picks.isEmpty {
            VStack(alignment: .leading, spacing: 10) {
                SectionHeadA(title: "Models in use")
                VStack(alignment: .leading, spacing: 0) {
                    ForEach(Array(models.enumerated()), id: \.offset) { i, row in
                        if i > 0 { Rectangle().fill(PageA.rowRule).frame(height: 1) }
                        HStack(spacing: 10) {
                            Text(row.0).font(LookA.text(compact ? 12.5 : 13)).foregroundStyle(LookA.row)
                            Spacer(minLength: 10)
                            Text(row.1).font(LookA.mono(12)).foregroundStyle(LookA.ink)
                        }
                        .padding(.horizontal, compact ? 12 : 14).padding(.vertical, compact ? 8 : 9)
                        .accessibilityElement(children: .combine)
                    }
                    if !picks.isEmpty {
                        if !models.isEmpty { Rectangle().fill(PageA.rowRule).frame(height: 1) }
                        VStack(alignment: .leading, spacing: 6) {
                            Text("Automatic is the default for the orchestrator and every task. It picks like this:")
                                .font(LookA.text(11.5)).foregroundStyle(LookA.muted).fixedSize(horizontal: false, vertical: true)
                            ForEach(picks, id: \.self) { rule in
                                Text(rule).font(LookA.text(12)).lineSpacing(3).foregroundStyle(LookA.row).fixedSize(horizontal: false, vertical: true)
                            }
                        }
                        .padding(.horizontal, compact ? 12 : 14).padding(.vertical, 10)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    }
                }
                .pageCard(border: LookA.Fixed.cardBorder)
            }
        }
    }

    private var rulesSection: some View {
        VStack(alignment: .leading, spacing: 10) {
            SectionHeadA(title: "Harness rules", sub: compact ? nil : "Enforced vs. guidance")
            VStack(spacing: 0) {
                ForEach(Array(setup.harness.enumerated()), id: \.offset) { i, rule in
                    if i > 0 { Rectangle().fill(PageA.rowRule).frame(height: 1) }
                    RuleRowA(rule: rule, compact: compact)
                }
            }
            .pageCard(border: LookA.Fixed.cardBorder)
        }
    }
}

/// One step of the loop as a card (Mac): its number, name, what it does, and your setting for it at the foot.
struct LoopCardA: View {
    let number: Int
    let step: Setup.LoopStep

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(String(format: "%02d", number)).font(LookA.mono(11)).foregroundStyle(LookA.muted)
            Text(step.title).font(LookA.text(14, .semibold)).foregroundStyle(LookA.ink)
            Text(step.what).font(LookA.text(12)).lineSpacing(3).foregroundStyle(LookA.secondary).fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
            if let value = step.value {
                Rectangle().fill(PageA.rowRule).frame(height: 1).padding(.top, 2)
                setting(value).font(LookA.text(11.5)).foregroundStyle(LookA.row).fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .pageCard(border: LookA.Fixed.cardBorder)
        .accessibilityElement(children: .combine)
    }
}

extension LoopCardA {
    /// The footer's label by the step titles the hub sends (src/hub/setup.ts). Brief and Commit and report have no value, so
    /// no footer; You ask's value says what it is on its own.
    static let labels = [
        "Work": "Limit", "Check at the finish": "Retries", "Independent check": "Reviewer", "Send back": "Rounds",
    ]

    /// The footer: the setting under its label ("Limit: 20 min of work, 5 min silent at most", the value in bold), or the
    /// value alone for a step with no label; nil with no value.
    static func footer(title: String, value: String?) -> (label: String?, value: String)? {
        guard let value else { return nil }
        return (labels[title], value.hasPrefix("claude-") ? ModelName.display(value) : value)
    }

    func setting(_ value: String) -> Text {
        guard let f = Self.footer(title: step.title, value: value) else { return Text(value) }
        guard let label = f.label else { return Text(f.value) }
        return Text("\(label): ") + Text(f.value).fontWeight(.semibold)
    }
}

/// One step of the loop as a row (iPhone): "1. Brief" and your setting, with what it does under.
private struct LoopRowA: View {
    let number: Int
    let step: Setup.LoopStep

    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            HStack(spacing: 10) {
                Text("\(number). \(step.title)").font(LookA.text(12.5, .semibold)).foregroundStyle(LookA.row)
                Spacer(minLength: 10)
                if let value = step.value {
                    Text(value.hasPrefix("claude-") ? ModelName.display(value) : value).font(LookA.text(12)).monospacedDigit().foregroundStyle(LookA.muted)
                }
            }
            Text(step.what).font(LookA.text(11.5)).foregroundStyle(LookA.muted).fixedSize(horizontal: false, vertical: true)
        }
        .padding(.horizontal, 12).padding(.vertical, 9)
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
    }
}

/// A harness rule: its words, how it is held (under, in grey), and an Enforced or Guidance pill.
private struct RuleRowA: View {
    let rule: Setup.HarnessRule
    var compact: Bool

    var body: some View {
        HStack(alignment: .center, spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                Text(rule.rule).font(LookA.text(compact ? 12 : 13)).lineSpacing(compact ? 2 : 3).foregroundStyle(LookA.row).fixedSize(horizontal: false, vertical: true)
                if !rule.how.isEmpty { Text(rule.how).font(LookA.text(11.5)).foregroundStyle(LookA.muted).fixedSize(horizontal: false, vertical: true) }
            }
            Spacer(minLength: 0)
            PillA(text: rule.enforced ? "Enforced" : "Guidance", tone: rule.enforced ? .done : .neutral, quiet: !rule.enforced)
        }
        .padding(.horizontal, compact ? 12 : 14).padding(.vertical, compact ? 9 : 10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
    }
}
