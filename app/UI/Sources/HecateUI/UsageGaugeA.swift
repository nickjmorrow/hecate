import SharedUI
import SwiftUI

/// Usage, always in view, as Claude Code keeps it beside its box: a small ring filled to the share used (the API key's
/// cap while it has paid, else the plan's 5-hour window) and its figure ("5h 23%", "$1.20 of $25"). The ring turns the
/// waiting colour from 80% and the failed colour when full. With no board yet or nothing measured it says "Usage
/// unknown" beside an empty ring, rather than vanishing. On the Mac it sits in the sidebar's foot (every page), or in
/// the toolbar while the sidebar is folded, and opens Costs; on the iPhone in the message box's row, beside the model.
/// It follows the board, which the app reads again when the hub says a cost landed.
struct UsageGaugeA: View {
    let spend: Board.Spend?
    var open: (() -> Void)?

    static let ring: CGFloat = 11

    private var fill: Double? { spend.flatMap(UsageFooter.fill) }
    private var tint: AnyShapeStyle {
        let f = fill ?? 0
        if f >= 1 { return AnyShapeStyle(LookA.failed) }
        return f >= 0.8 ? AnyShapeStyle(LookA.waiting) : AnyShapeStyle(LookA.secondary)
    }

    var body: some View {
        let label = HStack(spacing: Space.xs) {
            ZStack {
                Circle().stroke(LookA.cardBorder, lineWidth: 2)
                if let fill {
                    Circle().trim(from: 0, to: fill).stroke(tint, style: StrokeStyle(lineWidth: 2, lineCap: .round)).rotationEffect(.degrees(-90))
                }
            }
            .frame(width: Self.ring, height: Self.ring)
            Text(UsageFooter.figure(spend)).textRole(.figureSmall).foregroundStyle((fill ?? 0) >= 0.8 ? tint : AnyShapeStyle(LookA.muted)).lineLimit(1)
        }
        .contentShape(.rect)
        Group {
            if let open {
                Button(action: open) { label }.buttonStyle(.plain)
            } else {
                label
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(spend.flatMap(UsageFooter.headline).map { "Usage: \($0)" } ?? UsageFooter.unknown)
        .accessibilityAddTraits(open == nil ? [] : .isButton)
    }
}
