import SharedUI
import SwiftUI

/// One inbox for every question and approval from every project. Each has a suggested answer;
/// "Use all suggestions" answers the questions only, never an approval. Design B1 (see Look.swift).
public struct InboxView: View {
    @Environment(HubStore.self) private var store

    public init() {}

    private var openQuestions: Int { store.inbox.filter { $0.kind == .question }.count }

    public var body: some View {
        ScrollView { InboxList().lookScreen() }
        .screenSurface()
        .overlay {
            if store.inbox.isEmpty, store.answered.isEmpty, store.board != nil {
                EmptyState("Nothing waiting", systemImage: "tray", message: "Questions and approvals from your agents show up here.") {}
            }
        }
        .navigationTitle("Inbox")
        .toolbar {
            if openQuestions > 0 {
                ToolbarItem { UseAllSuggestions() }
            }
        }
        .refreshable { await store.refresh() }
    }
}

/// The open items, then the latest answered ones.
struct InboxList: View {
    @Environment(HubStore.self) private var store
    /// On the Mac, the item the Inbox keys act on, outlined.
    var marked: String?

    var body: some View {
        VStack(alignment: .leading, spacing: Look.sectionGap) {
            VStack(spacing: Look.cardGap) {
                ForEach(store.inbox) { InboxCard(item: $0, isMarked: $0.id == marked).id($0.id) }
            }
            if !store.answered.isEmpty {
                VStack(alignment: .leading, spacing: Space.s) {
                    SectionLabel("Answered")
                    VStack(spacing: 0) {
                        ForEach(Array(store.answered.prefix(8).enumerated()), id: \.element.id) { index, item in
                            if index > 0 { Divider().overlay(ThemeColor.line) }
                            AnsweredRow(item: item)
                        }
                    }
                    .cardSurface(.rows)
                }
            }
        }
    }
}

/// "Use all suggestions": answers the open questions only, never an approval.
struct UseAllSuggestions: View {
    @Environment(HubStore.self) private var store

    var body: some View {
        Button("Use all suggestions") { Task { await store.useAllDefaults() } }
            .buttonStyle(.secondary(fills: false))
            .controlSize(.small)
            .disabled(store.sending.contains("all"))
            .accessibilityHint("Answers every open question with its suggested answer. Approvals are left for you.")
    }
}

struct AnsweredRow: View {
    @Environment(HubStore.self) private var store
    let item: InboxItem

    var body: some View {
        VStack(alignment: .leading, spacing: Space.xxs) {
            Text(item.title).textRole(.callout).foregroundStyle(ThemeColor.text).lineLimit(2)
            Text("\(store.project(item.projectId)?.name ?? item.projectId) · \(item.usedDefault ? "suggestion" : "you"): \(item.answer ?? "")\(item.answeredAt.map { " · \(DisplayFormat.ago($0))" } ?? "")")
                .textRole(.fine).foregroundStyle(ThemeColor.dim)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, Space.l)
        .padding(.vertical, Space.m)
        .accessibilityElement(children: .combine)
    }
}

/// A question or approval, as in B1: project and kind, the title, the exact command for an approval, the options
/// with the suggested one picked, then Answer and Use suggestion side by side.
struct InboxCard: View {
    @Environment(HubStore.self) private var store
    let item: InboxItem
    var isMarked = false
    @State private var choice: String?
    #if os(macOS)
        /// An option picked but not sent yet holds an automatic reload.
        @State private var holdKey = "answer-\(UUID().uuidString)"
    #endif

    private var selected: String { choice ?? item.defaultLabel }
    private var busy: Bool { store.sending.contains(item.id) }
    private var isApproval: Bool { item.kind == .approval }
    #if os(macOS)
        private static let buttonWidth: CGFloat? = nil
    #else
        private static let buttonWidth: CGFloat? = .infinity
    #endif

    var body: some View {
        VStack(alignment: .leading, spacing: Space.s + Space.xxs) {
            HStack(spacing: Space.s) {
                Text(store.project(item.projectId)?.name ?? item.projectId).textRole(.fine, weight: .medium).foregroundStyle(ThemeColor.dim)
                Spacer(minLength: 0)
                Chip(isApproval ? "Approval" : "Question", tone: isApproval ? .danger : .info)
            }
            .accessibilityElement(children: .combine)

            Text(item.title).textRole(.headline, weight: .semibold).foregroundStyle(ThemeColor.text)
            if let image = item.image { PictureView(id: image, label: "Picture for: \(item.title)") }
            if let detail = item.detail, !detail.isEmpty {
                Text(detail).textRole(.secondary).foregroundStyle(ThemeColor.dim)
            }
            if let command = item.command {
                Text(command)
                    .mono(.caption)
                    .foregroundStyle(ThemeColor.text)
                    .textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .insetSurface(compact: true)
                    // Named on a plain container element, not on the selectable text itself (see ConversationPane).
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel("Exact command")
                    .accessibilityValue(command)
            }

            VStack(spacing: Space.xs + Space.xxs) {
                ForEach(item.options, id: \.label) { option in
                    OptionRow(option: option, isSelected: selected == option.label, isSuggested: option.label == item.defaultLabel,
                              isRefusal: isApproval && option.label == "Deny") {
                        choice = option.label
                    }
                }
            }

            // iPhone: the two buttons share the card's width. Mac (B1 Mac): compact, at the start of the line.
            HStack(spacing: Space.s) {
                Button { Task { await store.answer(item, with: selected) } } label: { Text("Answer").frame(maxWidth: Self.buttonWidth) }
                    .modifier(InboxButton(primary: true))
                    .disabled(busy)
                    .accessibilityHint("Sends \(selected)")
                Button { Task { await store.useDefault(item) } } label: { Text("Use suggestion").frame(maxWidth: Self.buttonWidth) }
                    .modifier(InboxButton(primary: false))
                    .disabled(busy)
                    .accessibilityHint("Sends \(item.defaultLabel)")
                #if os(macOS)
                    Spacer(minLength: 0)
                #endif
            }
        }
        .modifier(MarkedCard(isMarked: isMarked))
        .accessibilityAddTraits(isMarked ? .isSelected : [])
        #if os(macOS)
            .onChange(of: choice != nil, initial: true) { AppActivity.shared.mark(holdKey, $1) }
            .onDisappear { AppActivity.shared.mark(holdKey, false) }
        #endif
    }
}

/// A card, with an accent edge when it is the one the Mac's Inbox keys act on.
private struct MarkedCard: ViewModifier {
    let isMarked: Bool

    func body(content: Content) -> some View {
        if isMarked { content.cardSurface(.compact, edge: ThemeColor.accent) } else { content.cardSurface(.compact) }
    }
}

/// One answer as in B1: a radio mark and its label, "Suggested" in green on the default (in red when the default is
/// to refuse), and an outline in the accent on the picked one (red when it refuses).
struct OptionRow: View {
    let option: Option
    let isSelected: Bool
    let isSuggested: Bool
    var isRefusal = false
    let pick: () -> Void

    private var mark: ThemeColor { isRefusal ? ThemeColor.danger : ThemeColor.accent }

    var body: some View {
        Button(action: pick) {
            HStack(alignment: .top, spacing: Space.s) {
                Image(systemName: isSelected ? "largecircle.fill.circle" : "circle")
                    .foregroundStyle(isSelected ? mark : ThemeColor.faint)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: Space.xxs) {
                    Text(option.label).textRole(.callout).foregroundStyle(ThemeColor.text)
                    if !option.text.isEmpty { Text(option.text).textRole(.fine).foregroundStyle(ThemeColor.dim) }
                    if let image = option.image { PictureView(id: image, maxHeight: 180, label: "Picture of \(option.label)") }
                }
                Spacer(minLength: 0)
                if isSuggested {
                    Text("Suggested").textRole(.fine, weight: .medium).foregroundStyle(isRefusal ? ThemeColor.danger : ThemeColor.done)
                }
            }
            .frame(maxWidth: .infinity, minHeight: Target.minimum - Space.s, alignment: .leading)
            .padding(.horizontal, Space.s + Space.xxs)
            .padding(.vertical, Space.s)
            .background(isSelected ? AnyShapeStyle(ThemeColor.field) : AnyShapeStyle(Color.clear),
                        in: RoundedRectangle(cornerRadius: Radius.control, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: Radius.control, style: .continuous)
                .strokeBorder(isSelected ? mark : ThemeColor.line))
            .contentShape(.rect)
        }
        .buttonStyle(.pressable)
        .accessibilityAddTraits(isSelected ? .isSelected : [])
        .accessibilityHint(isSuggested ? "Suggested answer" : "")
    }
}

/// iPhone: SharedUI's buttons, a full touch target. Mac: B1 Mac's compact flat ones.
private struct InboxButton: ViewModifier {
    let primary: Bool

    func body(content: Content) -> some View {
        #if os(macOS)
            content.buttonStyle(CompactButtonStyle(primary: primary))
        #else
            if primary { content.buttonStyle(.primary(compact: true)) } else { content.buttonStyle(.secondary(fills: false)) }
        #endif
    }
}
