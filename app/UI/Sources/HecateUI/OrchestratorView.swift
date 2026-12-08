import SharedUI
import SwiftUI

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

    private var cards: [LoopCardA.Card] { LoopCardA.cards(from: setup.loop) }

    private var models: [(String, String)] {
        let m = setup.models
        let display = { (id: String?) in id.map { ModelName.display($0) } }
        let rows: [(String, String?)]
        if compact, m?.orchestrator == m?.worker {
            rows = [("Orchestrator & agents", display(m?.orchestrator)), ("Verdict & review", display(m?.verifier)), ("Summaries", Self.summaries)]
        } else if compact {
            rows = [("Orchestrator", display(m?.orchestrator)), ("Project agents", display(m?.worker)), ("Verdict & review", display(m?.verifier)), ("Summaries", Self.summaries)]
        } else {
            rows = [("Orchestrator", display(m?.orchestrator)), ("Project agents", display(m?.worker)), ("Verdict & review", display(m?.verifier)), ("Summaries & titles", Self.summaries)]
        }
        return rows.compactMap { name, value in value.map { (name, $0) } }
    }

    /// The hub doesn't name a model for summaries and titles (/v1/setup has none): the orchestrator's summaries are
    /// Claude Code's /compact on the orchestrator's own model, and chat titles are the ones Claude Code writes.
    static let summaries = "Not set by Hecate"

    var body: some View {
        PageBodyA(compact: compact) {
            VStack(alignment: .leading, spacing: 10) {
                SectionHeadA(title: "The task loop", sub: compact ? nil : "Your current settings")
                if compact {
                    VStack(spacing: 0) {
                        ForEach(Array(cards.enumerated()), id: \.offset) { i, card in
                            if i > 0 { Rectangle().fill(PageA.rowRule).frame(height: 1) }
                            LoopRowA(card: card)
                        }
                    }
                    .pageCard(border: LookA.Fixed.cardBorder)
                } else {
                    WeightedRow(weights: [1, 1, 1, 1], spacing: 10) {
                        ForEach(cards) { LoopCardA(card: $0) }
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

    private var modelsSection: some View {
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
            }
            .pageCard(border: LookA.Fixed.cardBorder)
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

/// One card of the loop (Mac): its number, name, what it does, and your settings for it at the foot.
struct LoopCardA: View {
    let card: Card

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(String(format: "%02d", card.number)).font(LookA.mono(11)).foregroundStyle(LookA.muted)
            Text(card.title).font(LookA.text(14, .semibold)).foregroundStyle(LookA.ink)
            Text(card.what).font(LookA.text(12)).lineSpacing(3).foregroundStyle(LookA.secondary).fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
            if !card.footers.isEmpty {
                Rectangle().fill(PageA.rowRule).frame(height: 1).padding(.top, 2)
                VStack(alignment: .leading, spacing: 2) {
                    ForEach(Array(card.footers.enumerated()), id: \.offset) { _, f in
                        Self.setting(f).font(LookA.text(11.5)).foregroundStyle(LookA.row).fixedSize(horizontal: false, vertical: true)
                    }
                }
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .pageCard(border: LookA.Fixed.cardBorder)
        .accessibilityElement(children: .combine)
    }

    static func setting(_ f: Footer) -> Text {
        guard let label = f.label else { return Text(f.value) }
        return Text("\(label): ") + Text(f.value).fontWeight(.semibold)
    }
}

extension LoopCardA {
    struct Footer: Equatable {
        let label: String?
        let value: String
    }

    /// One of the design's four cards: its words are the design's, its footers the hub's own values.
    struct Card: Identifiable, Equatable {
        let number: Int
        let title: String
        let what: String
        let footers: [Footer]
        var id: Int { number }
    }

    /// The design's four cards and the hub's steps (src/hub/setup.ts) each one stands for, by title.
    static let stages: [(title: String, what: String, steps: [String])] = [
        ("Brief", "Scopes the files, reads project rules, and plans the steps before editing.", ["You ask", "Brief"]),
        ("Work", "Edits code and runs commands in the project's working tree.", ["Work"]),
        ("Check", "Runs tests, captures screenshots, flags out-of-scope edits, writes a verdict.", ["Independent check", "Check at the finish"]),
        ("Done", "Waits for you to inspect the result and ship, or send it back with notes.", ["Send back", "Commit and report"]),
    ]

    /// The footer's label by the hub's step title. Brief and Commit and report have no value, so no footer.
    static let labels = [
        "You ask": "Open", "Work": "Limit", "Check at the finish": "Retries", "Independent check": "Reviewer", "Send back": "Rounds",
    ]

    /// The footer: the setting under its label ("Limit: 20 min of work, 5 min silent at most", the value in bold); nil with no value.
    static func footer(title: String, value: String?) -> Footer? {
        guard let value else { return nil }
        return Footer(label: labels[title], value: value.hasPrefix("claude-") ? ModelName.display(value) : value)
    }

    /// The four cards from the hub's steps, each with the footers of the steps it holds (Check: the reviewer, then retries).
    static func cards(from loop: [Setup.LoopStep]) -> [Card] {
        stages.enumerated().map { i, stage in
            let footers = stage.steps.compactMap { name in loop.first { $0.title == name }.flatMap { footer(title: $0.title, value: $0.value) } }
            return Card(number: i + 1, title: stage.title, what: stage.what, footers: footers)
        }
    }
}

/// One card of the loop as a row (iPhone): "1. Brief" and its first setting, as the drawing's list.
private struct LoopRowA: View {
    let card: LoopCardA.Card

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            Text("\(card.number). \(card.title)").font(LookA.text(12.5, .semibold)).foregroundStyle(LookA.row)
            Spacer(minLength: 10)
            if let value = card.footers.first?.value {
                Text(value).font(LookA.text(12)).monospacedDigit().foregroundStyle(LookA.muted).multilineTextAlignment(.trailing).fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(.horizontal, 12).padding(.vertical, 9)
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
    }
}

/// A harness rule: its words and an Enforced or Guidance pill.
private struct RuleRowA: View {
    let rule: Setup.HarnessRule
    var compact: Bool

    var body: some View {
        HStack(alignment: .center, spacing: 12) {
            Text(rule.rule).font(LookA.text(compact ? 12 : 13)).lineSpacing(compact ? 2 : 3).foregroundStyle(LookA.row).fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
            PillA(text: rule.enforced ? "Enforced" : "Guidance", tone: rule.enforced ? .done : .neutral, quiet: !rule.enforced)
        }
        .padding(.horizontal, compact ? 12 : 14).padding(.vertical, compact ? 9 : 10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
    }
}
