import Foundation

/// Which answer to a question or approval comes first and which one (if any) is the usual one.
///
/// The usual answer is what he mostly says: Allow for an approval, the default (recommended) option for a question.
/// It comes first and is the primary button (and the Return key's). Deny is never loud: it is a plain button like any
/// other. When the hub marks an item risky no answer is the usual one: nothing is prominent and Return answers nothing;
/// the order stays the same, so the buttons do not move between the two cases.
public enum AnswerOrder {
    /// The labels with `lead` first and the rest in their own order. A lead that is not among them changes nothing.
    public static func order(_ labels: [String], lead: String?) -> [String] {
        guard let lead, labels.contains(lead) else { return labels }
        return [lead] + labels.filter { $0 != lead }
    }

    /// What an item without a `risky` field counts as (an older hub): an approval is risky, a question is not.
    public static func riskyWhenUnsaid(_ kind: InboxItem.Kind) -> Bool { kind != .question }
}

public extension InboxItem {
    /// No answer is the usual one: the hub decides (src/shared/risky.ts) and the app only shows it.
    var isRisky: Bool { risky ?? AnswerOrder.riskyWhenUnsaid(kind) }

    /// The label that goes first: Allow for an approval, the default option for a question.
    var leadLabel: String? {
        if kind == .approval, options.contains(where: { $0.label == "Allow" }) { return "Allow" }
        return options.contains { $0.label == defaultLabel } ? defaultLabel : nil
    }

    /// The answers in the order they are shown, risky or not.
    var answersInOrder: [Option] {
        let labels = AnswerOrder.order(options.map(\.label), lead: leadLabel)
        return labels.compactMap { label in options.first { $0.label == label } }
    }

    /// The answer he usually gives; nil for a risky item, which has none.
    var usualAnswer: Option? {
        guard !isRisky, let lead = leadLabel else { return nil }
        return options.first { $0.label == lead }
    }

    /// Whether ⌘⇧A may allow it: an approval that is not risky. A risky one is allowed only by its own button, read
    /// first, as a notification offers it no Allow either (Notifier.plan).
    var allowsByShortcut: Bool { kind == .approval && !isRisky }

    /// Whether this answer is the one shown as primary (and on Return).
    func isUsual(_ option: Option) -> Bool { usualAnswer?.label == option.label }

    /// How an answer's button looks: the usual one filled (and on Return); on a risky approval, Allow (what lets it run)
    /// outlined in the waiting colour, so no default reads as a choice made on purpose, not two buttons alike.
    internal func tone(for option: Option) -> ChoiceTone {
        if isUsual(option) { return .suggested }
        return isRisky && kind == .approval && option.label == "Allow" ? .careful : .plain
    }

    /// The line over a risky item's answers, saying why none is picked for him; nil when one is.
    var riskNote: String? {
        guard isRisky else { return nil }
        return kind == .approval ? "Your call: no default. Hecate can't check what this runs, so read it first." : "Your call: no default."
    }
}

public extension BoardQuestion {
    /// The answers in order, the default first.
    var answersInOrder: [String] { AnswerOrder.order(options, lead: defaultLabel) }

    /// The usual answer's label; nil when risky.
    func usualAnswer(risky: Bool) -> String? { risky || !options.contains(defaultLabel) ? nil : defaultLabel }
}
