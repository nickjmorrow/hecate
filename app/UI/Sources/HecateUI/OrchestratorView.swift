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

    /// A row of Models in use: the hub's model, and a longer note shown on hover (Mac) or tap (iPhone).
    private struct ModelRowSpec { let name: String; let value: String; let detail: String? }

    private var models: [ModelRowSpec] {
        let m = setup.models
        let display = { (id: String?) in id.map { ModelName.display($0) } }
        let picks = (setup.automatic ?? []).joined(separator: "\n")
        let automatic = picks.isEmpty ? nil : "Automatic picks like this:\n" + picks
        // The hub names no model for summaries or titles: the orchestrator's summaries run on its own model, titles come from Claude Code.
        let summaries = display(m?.orchestrator).map { ModelRowSpec(name: compact ? "Summaries" : "Summaries & titles", value: $0, detail: "Summaries run on the orchestrator's model; titles come from Claude Code.") }
        var rows: [ModelRowSpec?]
        if compact, m?.orchestrator == m?.worker {
            rows = [display(m?.orchestrator).map { ModelRowSpec(name: "Orchestrator & agents", value: $0, detail: automatic) }]
        } else {
            rows = [display(m?.orchestrator).map { ModelRowSpec(name: "Orchestrator", value: $0, detail: nil) },
                    display(m?.worker).map { ModelRowSpec(name: "Project agents", value: $0, detail: automatic) }]
        }
        rows += [display(m?.verifier).map { ModelRowSpec(name: "Verdict & review", value: $0, detail: nil) }, summaries]
        return rows.compactMap { $0 }
    }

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
                    DetailRowA(compact: compact, detail: row.detail) {
                        HStack(spacing: 10) {
                            Text(row.name).lookAText(compact ? 12.5 : 13, line: LookA.line(compact ? 12.5 : 13)).foregroundStyle(LookA.row)
                            Spacer(minLength: 10)
                            Text(row.value).font(LookA.mono(12)).foregroundStyle(LookA.ink)
                        }
                        .padding(.vertical, compact ? 8 : 9)
                    }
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
            Text(card.title).lookAText(14, .semibold, line: LookA.line(14)).foregroundStyle(LookA.ink)
            Text(card.what).lookAText(12, line: 17).foregroundStyle(LookA.secondary).fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
            if !card.footers.isEmpty {
                Rectangle().fill(PageA.rowRule).frame(height: 1).padding(.top, 2)
                VStack(alignment: .leading, spacing: 2) {
                    ForEach(Array(card.footers.enumerated()), id: \.offset) { _, f in
                        Self.setting(f, size: 11.5).font(LookA.text(11.5)).foregroundStyle(LookA.row).fixedSize(horizontal: false, vertical: true)
                    }
                }
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .pageCard(border: LookA.Fixed.cardBorder)
        .accessibilityElement(children: .combine)
    }

    static func setting(_ f: Footer, size: CGFloat) -> Text {
        guard let label = f.label else { return Text(f.value) }
        return Text("\(label): ") + Text(f.value).font(LookA.text(size, .semibold))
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
        ("Brief", "Says what to do, the command that proves it, and the files the agent may change; the agent also reads the project's rules.", ["You ask", "Brief"]),
        ("Work", "Edits code and runs commands in the project's working tree.", ["Work"]),
        ("Check", "Runs the checks, flags edits outside the brief, takes screenshots if the project has a command, writes a verdict.", ["Independent check", "Check at the finish", "Send back"]),
        ("Done", "Waits for you to inspect the result and ship, or send it back with notes.", ["Commit and report"]),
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

    /// The footer the iPhone row shows, with its label: Check's rounds (the whole loop's limit), else the card's first.
    static func phoneFooter(_ card: Card) -> Footer? {
        card.footers.first { $0.label == "Rounds" } ?? card.footers.first
    }

    /// The four cards from the hub's steps, each with the footers of the steps it holds (Check: the reviewer, retries, then rounds).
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
            Text("\(card.number). \(card.title)").lookAText(12.5, .semibold, line: LookA.line(12.5)).foregroundStyle(LookA.row)
            Spacer(minLength: 10)
            if let f = LoopCardA.phoneFooter(card) {
                LoopCardA.setting(f, size: 12).font(LookA.text(12)).monospacedDigit().foregroundStyle(LookA.muted).multilineTextAlignment(.trailing).fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(.horizontal, 12).padding(.vertical, 9)
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
    }
}

/// A harness rule: its words and an Enforced or Guidance pill; how it is held shows on hover (Mac) or by tapping the row (iPhone).
private struct RuleRowA: View {
    let rule: Setup.HarnessRule
    var compact: Bool

    var body: some View {
        DetailRowA(compact: compact, detail: rule.how.isEmpty ? nil : rule.how) {
            HStack(alignment: .center, spacing: 12) {
                Text(rule.rule).lookAText(compact ? 12 : 13, line: compact ? 17 : 19).foregroundStyle(LookA.row).fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 0)
                PillA(text: rule.enforced ? "Enforced" : "Guidance", tone: rule.enforced ? .done : .neutral, quiet: !rule.enforced)
            }
            .padding(.vertical, compact ? 9 : 10)
        }
    }
}

/// A one-line row with a longer note behind it: hover help on the Mac, a tap that opens it under the row on the iPhone.
private struct DetailRowA<Content: View>: View {
    var compact: Bool
    var detail: String?
    @ViewBuilder var content: Content
    @State private var open = false

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            content
            if compact, open, let detail {
                Text(detail).lookAText(11.5, line: LookA.line(11.5)).foregroundStyle(LookA.muted).fixedSize(horizontal: false, vertical: true).padding(.bottom, 9)
            }
        }
        .padding(.horizontal, compact ? 12 : 14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(Rectangle())
        .onTapGesture { if compact, detail != nil { open.toggle() } }
        .help(compact ? "" : (detail ?? ""))
        .accessibilityElement(children: .combine)
        .accessibilityHint(detail ?? "")
        .accessibilityAddTraits(compact && detail != nil ? .isButton : [])
    }
}
