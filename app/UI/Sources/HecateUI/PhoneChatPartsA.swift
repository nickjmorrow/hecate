import Foundation
import SharedUI
import SwiftUI

#if !os(macOS)

    // MARK: The chat screens' header and the orchestrator's pieces

    extension View {
        /// The chat's header, drawn as the design's (padding 8, 16, 12 and a hairline): a dot, the title and a grey
        /// subtitle on the left, a fact at the right. The way back is the system's own back button in a clear navigation
        /// bar above it (the design's chat sits at the top of its tabs; here it is pushed). The title is drawn in the
        /// screen, not in the bar: the bar gave the right-hand text a glass button that recoloured it, and let the
        /// transcript pass under the title.
        /// `icon` is the project the title names: its icon shows beside the name.
        func phoneChatTitle(title: String, subtitle: String?, dot: ThemeExtra?, live: Bool, icon: ProjectRow? = nil, @ViewBuilder trailing: () -> some View) -> some View {
            let trailing = trailing()
            return navigationBarTitleDisplayMode(.inline)
                .toolbarBackground(.hidden, for: .navigationBar)
                .safeAreaInset(edge: .top, spacing: 0) {
                    PhoneChatHeader(title: title, subtitle: subtitle, dot: dot, live: live, icon: icon) { trailing }
                }
        }
    }

    struct PhoneChatHeader<Trailing: View>: View {
        let title: String
        let subtitle: String?
        let dot: ThemeExtra?
        let live: Bool
        var icon: ProjectRow?
        @ViewBuilder var trailing: Trailing
        var body: some View {
            VStack(spacing: 0) {
                HStack(spacing: 10) {
                    HStack(spacing: 8) {
                        if let dot { PhoneDot(color: dot, live: live) }
                        if let icon { ProjectIconA(project: icon, scale: ProjectIconA.titleScale) }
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

    /// His message: a bubble on the right, at most 88% wide, with the time under it.
    struct PhoneBubble: View {
        let text: String
        let time: Date?
        var files: [ChatAttachment] = []

        var body: some View {
            VStack(alignment: .trailing, spacing: 4) {
                Text(text).lookAText(13.5, line: 20).foregroundStyle(PhoneLook.ink).textSelection(.enabled)
                    .padding(.horizontal, 13).padding(.vertical, 10)
                    .background(PhoneLook.bubble, in: .rect(cornerRadius: LookA.bubbleRadius, style: .continuous))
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
                            icon.foregroundStyle(PhoneLook.muted).frame(width: 14)
                            Text(title).lookAText(12.5, line: 17).foregroundStyle(PhoneLook.row).multilineTextAlignment(.leading)
                        }
                        Spacer(minLength: 8)
                        if detail?.isEmpty == false {
                            FeatherIcon(name: .chevron, size: 13, stroke: 1.75).foregroundStyle(PhoneLook.muted)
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

        /// The design's icons where it draws one (a terminal for a started agent, a check for what it read); the rest are the system's.
        @ViewBuilder private var icon: some View {
            switch symbol {
            case "terminal": FeatherIcon(name: .terminal, size: 13, stroke: 1.75)
            case "check": FeatherIcon(name: .check, size: 13, stroke: 1.75)
            default: Image(systemName: symbol).font(LookA.icon(11))
            }
        }

        static func symbol(forStep step: String) -> String {
            if step.hasPrefix("Started") { return "terminal" }
            if step.hasPrefix("Read") || step.hasPrefix("Looked") { return "check" }
            if step.hasPrefix("Stopped") { return "stop" }
            if step.hasPrefix("Asked") { return "questionmark" }
            return "text.bubble"
        }

        static func symbol(forTool title: String) -> String {
            title.hasPrefix("Edit") || title.hasPrefix("Write") ? "pencil" : title.hasPrefix("Ran") || title.hasPrefix("Bash") ? "terminal" : "check"
        }
    }
#endif
