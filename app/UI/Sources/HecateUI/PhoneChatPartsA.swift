import Foundation
import SharedUI
import SwiftUI

#if !os(macOS)

    // MARK: The chat screens' header and the orchestrator's pieces

    extension View {
        /// The chat's header, drawn as the design's (padding 8, 16, 12 and a hairline): a back chevron (the design's chat
        /// sits at the top of its tabs; here it is pushed), a dot, the title and a grey subtitle on the left, a fact at
        /// the right. Drawn in the screen, not in the navigation bar: the bar gave the right-hand text a glass button
        /// that recoloured it, and let the transcript pass under the title. The edge swipe still goes back.
        func phoneChatTitle(title: String, subtitle: String?, dot: ThemeExtra, live: Bool, @ViewBuilder trailing: () -> some View) -> some View {
            let trailing = trailing()
            return toolbar(.hidden, for: .navigationBar)
                .background(PhoneEdgeSwipeBack())
                .safeAreaInset(edge: .top, spacing: 0) {
                    PhoneChatHeader(title: title, subtitle: subtitle, dot: dot, live: live) { trailing }
                }
        }
    }

    struct PhoneChatHeader<Trailing: View>: View {
        let title: String
        let subtitle: String?
        let dot: ThemeExtra
        let live: Bool
        @ViewBuilder var trailing: Trailing
        @Environment(\.dismiss) private var dismiss

        var body: some View {
            VStack(spacing: 0) {
                HStack(spacing: 10) {
                    Button { dismiss() } label: {
                        FeatherIcon(name: .chevron, size: 16, stroke: 1.8).rotationEffect(.degrees(180)).foregroundStyle(PhoneLook.secondary)
                            .frame(width: TapTargets.minimum, height: TapTargets.minimum).contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                    .padding(.leading, -14).padding(.trailing, -14) // the 44 pt frame, without moving the dot
                    .accessibilityLabel("Back")
                    HStack(spacing: 8) {
                        PhoneDot(color: dot, live: live)
                        VStack(alignment: .leading, spacing: 0) {
                            Text(title).lookAText(15, .semibold, line: 20).foregroundStyle(PhoneLook.ink).lineLimit(1)
                            if let subtitle { Text(subtitle).lookAText(12, line: LookA.line(12)).foregroundStyle(PhoneLook.header).lineLimit(1) }
                        }
                    }
                    .accessibilityElement(children: .combine)
                    .accessibilityAddTraits(.isHeader)
                    Spacer(minLength: 10)
                    trailing
                }
                .padding(.horizontal, 16).padding(.vertical, 2)
                .padding(.bottom, 8)
                Rectangle().fill(PhoneLook.headerRule).frame(height: 1)
            }
            .background(PhoneLook.window)
        }
    }

    /// With the navigation bar hidden UIKit turns the edge swipe off; this turns it back on for the screen it sits behind.
    struct PhoneEdgeSwipeBack: UIViewControllerRepresentable {
        final class Controller: UIViewController {
            override func viewDidAppear(_ animated: Bool) {
                super.viewDidAppear(animated)
                navigationController?.interactivePopGestureRecognizer?.delegate = nil
                navigationController?.interactivePopGestureRecognizer?.isEnabled = true
            }
        }

        func makeUIViewController(context _: Context) -> Controller { Controller() }
        func updateUIViewController(_: Controller, context _: Context) {}
    }

    /// The model, as the drawing's grey name at the header's right, with a menu to pick another: Automatic first, then
    /// each model Claude Code offers with what it is for (the Mac's list, as a menu).
    struct PhoneModelMenu: View {
        @Environment(HubStore.self) private var store
        let label: String
        let title: String
        /// "auto" or a model id.
        let choice: String
        var note: String?
        let pick: (String) -> Void

        var body: some View {
            Menu {
                Section(title) {
                    row("auto", "Automatic", "Hecate picks per task from the kind and size of the work")
                    ForEach(store.models?.models ?? []) { m in row(m.value, m.displayName, m.description) }
                    if let note { Text(note) }
                }
            } label: {
                HStack(spacing: 4) {
                    Text(label).lookARole(.caption)
                    Image(systemName: "chevron.down").font(LookA.icon(8, .bold))
                }
                .foregroundStyle(PhoneLook.header)
                .lineLimit(1)
                .padding(.horizontal, 8).frame(minHeight: TapTargets.minimum)
                .contentShape(.rect)
            }
            .buttonStyle(.plain) // the system's own button look would recolour the label
            .accessibilityLabel("\(title): \(label)")
            .task { await store.loadModels() }
        }

        private func row(_ value: String, _ name: String, _ about: String) -> some View {
            let on = value == choice || store.models?.models.first(where: { $0.value == value })?.resolvedModel == choice
            return Button { if !on { pick(value) } } label: {
                Text(name)
                Text(about)
                if on { Image(systemName: "checkmark") }
            }
        }
    }

    /// The tasks the orchestrator started, as the drawing's one card: a row each (dot, project, what it was asked, and
    /// where it stands at the right). A tap opens the project's chat.
    struct PhoneTaskList: View {
        let tasks: [GraphTask]
        let open: (String) -> Void

        var body: some View {
            VStack(alignment: .leading, spacing: 8) {
                ForEach(tasks) { t in
                    let action = { open(t.projectId) }
                    Button(action: action) { row(t) }
                        .buttonStyle(.plain)
                        .tapTarget(shareGap: true, action: action)
                        .accessibilityElement(children: .combine)
                        .accessibilityHint("Opens the project's chat")
                }
            }
            .padding(.horizontal, 14).padding(.vertical, 12)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(PhoneLook.card, in: .rect(cornerRadius: Radius.small, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: Radius.small, style: .continuous).strokeBorder(PhoneLook.cardBorder))
        }

        private func row(_ task: GraphTask) -> some View {
            let stage = task.current
            let (word, color, live): (String, ThemeExtra, Bool) = switch (stage?.key, stage?.status) {
            case (_, .waiting?): ("waiting on you", PhoneLook.waiting, false)
            case (.done?, .done?): ("done", PhoneLook.done, false)
            case (_, .failed?): ("failed", PhoneLook.failed, false)
            case (_, .halted?): ("stopped", PhoneLook.muted, false)
            case (.check?, _): ("checking", PhoneLook.working, true)
            case (.work?, .active?): ("working", PhoneLook.working, true)
            default: ("queued", PhoneLook.muted, false)
            }
            let queued = word == "queued"
            return HStack(spacing: 12) {
                HStack(spacing: 9) {
                    PhoneDot(color: color, live: live)
                    Text(task.project).lookAText(14, .medium, line: 20).foregroundStyle(queued ? PhoneLook.secondary : PhoneLook.ink).lineLimit(1)
                        .layoutPriority(1)
                    Text("—").lookAText(14, line: 20).foregroundStyle(PhoneLook.muted)
                    Text(task.objective).lookAText(14, line: 20).foregroundStyle(queued ? PhoneLook.muted : PhoneLook.row).lineLimit(1).truncationMode(.tail)
                }
                Spacer(minLength: 0)
                Text(word).lookAText(12, line: 16).monospacedDigit().foregroundStyle(PhoneLook.time).lineLimit(1).fixedSize()
            }
            .contentShape(.rect)
        }
    }

    /// His message: a bubble on the right, at most 88% wide, with the time under it.
    struct PhoneBubble: View {
        let text: String
        let time: Date?
        var files: [ChatAttachment] = []

        var body: some View {
            VStack(alignment: .trailing, spacing: 4) {
                Text(text).lookAText(13.5, line: 20).foregroundStyle(PhoneLook.ink).textSelection(.enabled)
                    .padding(.horizontal, 13).padding(.vertical, 10)
                    .background(PhoneLook.bubble, in: .rect(cornerRadius: Radius.card, style: .continuous))
                    .containerRelativeFrame(.horizontal, alignment: .trailing) { w, _ in w * 0.88 }
                ForEach(files) { f in
                    HStack(spacing: 5) {
                        FeatherIcon(name: .paperclip, size: 11)
                        Text(f.name).lookARole(.caption).lineLimit(1)
                    }
                    .foregroundStyle(PhoneLook.secondary)
                }
                if let time { Text(time.formatted(date: .omitted, time: .shortened)).lookARole(.fine).foregroundStyle(PhoneLook.time) }
            }
            .frame(maxWidth: .infinity, alignment: .trailing)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("You: \(text)" + (files.isEmpty ? "" : ". Attached: " + files.map(\.name).joined(separator: ", ")))
        }
    }

    /// Its words: flat text on the window, no bubble.
    struct PhoneAgentText: View {
        let text: AttributedString

        var body: some View {
            Text(text).lookAText(13.5, line: 21).foregroundStyle(PhoneLook.ink).textSelection(.enabled)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    /// A tool call or step: an icon and a line, a chevron when there is more, which opens in mono underneath.
    struct PhoneToolRow: View {
        let symbol: String
        let title: String
        var detail: String?
        @State private var expanded = false

        var body: some View {
            VStack(alignment: .leading, spacing: 0) {
                let toggle = { if detail?.isEmpty == false { withAnimation(.easeOut(duration: 0.15)) { expanded.toggle() } } }
                Button(action: toggle) {
                    HStack(spacing: 8) {
                        HStack(spacing: 7) {
                            Image(systemName: symbol).font(LookA.icon(11)).foregroundStyle(PhoneLook.muted).frame(width: 14)
                            Text(title).lookAText(12.5, line: 17).foregroundStyle(PhoneLook.row).multilineTextAlignment(.leading)
                        }
                        Spacer(minLength: 8)
                        if detail?.isEmpty == false {
                            Image(systemName: "chevron.right").font(LookA.icon(11)).foregroundStyle(PhoneLook.muted)
                                .rotationEffect(.degrees(expanded ? 90 : 0))
                        }
                    }
                    .padding(.horizontal, 10).padding(.vertical, 8)
                    .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .tapTarget(shareGap: true, enabled: detail?.isEmpty == false, action: toggle)
                if expanded, let detail {
                    Text(detail).lookAMono(12, line: 18).foregroundStyle(PhoneLook.muted).textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.leading, 31).padding(.trailing, 10).padding(.top, 7).padding(.bottom, 9)
                        .overlay(alignment: .top) { Rectangle().fill(PhoneLook.cardBorder).frame(height: 1) }
                }
            }
            .background(PhoneLook.tool, in: .rect(cornerRadius: Radius.small, style: .continuous))
            .accessibilityElement(children: .contain)
            .accessibilityValue(detail?.isEmpty == false ? (expanded ? "Expanded" : "Collapsed") : "")
        }

        static func symbol(forStep step: String) -> String {
            if step.hasPrefix("Started") { return "chevron.forward" }
            if step.hasPrefix("Read") || step.hasPrefix("Looked") { return "checkmark" }
            if step.hasPrefix("Stopped") { return "stop" }
            if step.hasPrefix("Asked") { return "questionmark" }
            return "text.bubble"
        }

        static func symbol(forTool title: String) -> String {
            title.hasPrefix("Edit") || title.hasPrefix("Write") ? "pencil" : title.hasPrefix("Ran") || title.hasPrefix("Bash") ? "apple.terminal" : "checkmark"
        }
    }
#endif
