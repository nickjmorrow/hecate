#if os(macOS)
    import SharedUI
    import SwiftUI

    /// The update notes and the Updates setting, as Juice drew them (design/juice/updates.html): a card at the top of
    /// the Inbox for each note he hasn't said "Got it" to, and a Settings window (⌘,) with the switch for automatic
    /// reload and the last few notes.
    enum UpdatesLook {
        static let card = LookA.Fixed.card
        static let ink = LookA.Fixed.ink
        static let secondary = LookA.Fixed.secondary
        static let cardBorder = LookA.Fixed.inputBorder
        static let subtleBorder = LookA.Fixed.cardBorder
        static let amber = LookA.Fixed.waiting
        static let amberTitle = RGB(0xF3DFB0).color
        static let amberListTitle = RGB(0xF0D797).color
        static let amberLine = RGB(0xB8AA86).color
        static let line = LookA.Fixed.row
        static let time = LookA.Fixed.time
        static let label = LookA.Fixed.label
        static let button = LookA.Fixed.input
        static let buttonBorder = LookA.Fixed.denyBorder
        static let shaBack = RGB(0x181A19).color
        static let kbd = RGB(0x171918).color
        static let divider = RGB(0x191B1A).color
        static let rowRule = RGB(0x1A1C1B).color
        static let switchOff = RGB(0x2B2E2D).color
        static let switchOffBorder = RGB(0x383B3A).color
        static let switchOn = LookA.Fixed.working
        static let r4: CGFloat = 4
        static let r6: CGFloat = 6
        static let r10: CGFloat = 10
        static let r12: CGFloat = 12

        /// "2 min ago", "Yesterday", "4 days ago".
        static func ago(_ date: Date, now: Date = .now) -> String {
            let s = max(0, now.timeIntervalSince(date))
            switch s {
            case ..<60: return "Just now"
            case ..<3600: return "\(Int(s / 60)) min ago"
            case ..<86400: return "\(Int(s / 3600)) h ago"
            case ..<172_800: return "Yesterday"
            case ..<1_209_600: return "\(Int(s / 86400)) days ago"
            default: return "\(Int(s / 604_800)) weeks ago"
            }
        }

        /// A line with the failed version's short sha set in mono, as the design shows it.
        static func styled(_ line: String, sha: String) -> Text {
            guard let r = line.range(of: sha) else { return Text(line) }
            var mono = AttributedString(sha)
            mono.font = LookA.mono(12)
            mono.foregroundColor = ink
            mono.backgroundColor = shaBack
            return Text(String(line[..<r.lowerBound])) + Text(mono) + Text(String(line[r.upperBound...]))
        }
    }

    /// One note at the top of the Inbox: what is new (three lines, the rest folded), or that a version went back.
    struct UpdateNoticeA: View {
        @Environment(HubStore.self) private var store
        let note: UpdateNote
        @State private var expanded = false
        private static let shown = 3
        private static let indent: CGFloat = 33

        var body: some View {
            VStack(alignment: .leading, spacing: 10) {
                HStack(spacing: 12) {
                    HStack(spacing: 9) {
                        Image(systemName: note.isWarning ? "arrow.counterclockwise" : "arrow.up")
                            .font(LookA.icon(12, .semibold))
                            .foregroundStyle(note.isWarning ? UpdatesLook.amber : UpdatesLook.ink)
                            .frame(width: 24, height: 24)
                            .background(note.isWarning ? UpdatesLook.amber.opacity(0.12) : Color.white.opacity(0.05),
                                        in: RoundedRectangle(cornerRadius: UpdatesLook.r6, style: .continuous))
                        Text(note.title).font(LookA.text(14, .medium)).foregroundStyle(note.isWarning ? UpdatesLook.amberTitle : UpdatesLook.ink)
                    }
                    Spacer(minLength: 0)
                    Text(UpdatesLook.ago(note.at)).font(LookA.text(12)).foregroundStyle(UpdatesLook.time)
                }
                if note.isWarning {
                    UpdatesLook.styled(note.items.joined(separator: " "), sha: note.shortTo)
                        .font(LookA.text(13)).foregroundStyle(UpdatesLook.line).padding(.leading, Self.indent)
                        .fixedSize(horizontal: false, vertical: true)
                } else {
                    VStack(alignment: .leading, spacing: 4) {
                        ForEach(Array((expanded ? note.items : Array(note.items.prefix(Self.shown))).enumerated()), id: \.offset) { _, line in
                            Text(line).font(LookA.text(13)).foregroundStyle(UpdatesLook.line).fixedSize(horizontal: false, vertical: true)
                        }
                    }
                    .padding(.leading, Self.indent)
                    let folded = note.items.count - Self.shown + note.more
                    if folded > 0, !expanded {
                        Button("+\(folded) more") { expanded = true }
                            .buttonStyle(.plain).font(LookA.text(12)).foregroundStyle(LookA.muted)
                            .padding(.leading, Self.indent).padding(.top, -4)
                    }
                }
                Button("Got it") { Task { await store.gotIt(note) } }
                    .buttonStyle(.plain)
                    .font(LookA.text(13, .medium)).foregroundStyle(LookA.ink)
                    .padding(.horizontal, 13).padding(.vertical, 5)
                    .background(UpdatesLook.button, in: RoundedRectangle(cornerRadius: UpdatesLook.r6, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: UpdatesLook.r6, style: .continuous).strokeBorder(UpdatesLook.buttonBorder))
                    .disabled(store.sending.contains("update-\(note.id)"))
                    .padding(.leading, Self.indent).padding(.top, 2)
            }
            .padding(.horizontal, 16).padding(.vertical, 14)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(UpdatesLook.card, in: RoundedRectangle(cornerRadius: UpdatesLook.r10, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: UpdatesLook.r10, style: .continuous).strokeBorder(UpdatesLook.cardBorder))
            .overlay(alignment: .leading) {
                if note.isWarning { UnevenRoundedRectangle(topLeadingRadius: UpdatesLook.r10, bottomLeadingRadius: UpdatesLook.r10).fill(UpdatesLook.amber).frame(width: 2) }
            }
        }
    }

    /// The notes he hasn't seen, then "Questions" over the usual items when there are any.
    struct UpdateNoticesA: View {
        @Environment(HubStore.self) private var store

        var body: some View {
            let notes = store.unseenUpdates
            if !notes.isEmpty {
                VStack(spacing: 14) {
                    ForEach(notes) { UpdateNoticeA(note: $0) }
                    if !store.inbox.isEmpty {
                        HStack(spacing: 10) {
                            Text("Questions").font(LookA.text(12)).foregroundStyle(UpdatesLook.label)
                            Rectangle().fill(UpdatesLook.divider).frame(height: 1)
                        }
                        .padding(.top, 6).padding(.bottom, 2)
                    }
                }
            }
        }
    }

    /// "Settings ⌘," in the Inbox's header.
    struct SettingsButtonA: View {
        @Environment(\.openSettings) private var openSettings

        var body: some View {
            Button { openSettings() } label: {
                HStack(spacing: 6) {
                    Text("Settings")
                    Text("⌘,").font(LookA.mono(11)).foregroundStyle(LookA.secondary)
                        .padding(.horizontal, 5).padding(.vertical, 1)
                        .background(UpdatesLook.kbd, in: RoundedRectangle(cornerRadius: UpdatesLook.r4))
                        .overlay(RoundedRectangle(cornerRadius: UpdatesLook.r4).strokeBorder(UpdatesLook.cardBorder))
                }
                .padding(.horizontal, 8).padding(.vertical, 4)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .help("Open Settings (⌘,)")
        }
    }

    /// The Settings window: Updates (automatic reload) and the recent notes.
    public struct UpdatesSettingsA: View {
        @Environment(HubStore.self) private var store

        public init() {}

        public var body: some View {
            VStack(alignment: .leading, spacing: 22) {
                section("Updates") {
                    HStack(alignment: .top, spacing: 16) {
                        VStack(alignment: .leading, spacing: 4) {
                            Text("Reload on its own when nothing is running").font(LookA.text(14, .medium)).foregroundStyle(LookA.ink)
                            Text("Hecate moves to a new version when no task is running and you're not typing. Off: it waits until you restart it.")
                                .lookAText(12, line: 17).foregroundStyle(LookA.secondary)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                        Spacer(minLength: 0)
                        SwitchA(on: store.autoReload, label: "Reload on its own when nothing is running") {
                            Task { await store.setAutoReload(!store.autoReload) }
                        }
                        .padding(.top, 2)
                    }
                    .padding(.horizontal, 15).padding(.vertical, 14)
                    .background(UpdatesLook.card, in: RoundedRectangle(cornerRadius: UpdatesLook.r10, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: UpdatesLook.r10, style: .continuous).strokeBorder(UpdatesLook.subtleBorder))
                }
                section("Landing") {
                    HStack(alignment: .top, spacing: 16) {
                        VStack(alignment: .leading, spacing: 4) {
                            Text(RiskyLandingText.title).font(LookA.text(14, .medium)).foregroundStyle(LookA.ink)
                            Text(store.riskyLandAuto.map { $0 ? RiskyLandingText.on : RiskyLandingText.off } ?? RiskyLandingText.loading)
                                .lookAText(12, line: 17).foregroundStyle(LookA.secondary)
                                .fixedSize(horizontal: false, vertical: true)
                            if store.riskyLandAuto == true {
                                Text(RiskyLandingText.help)
                                    .lookAText(12, line: 17).foregroundStyle(LookA.muted)
                                    .fixedSize(horizontal: false, vertical: true)
                            }
                            let waits = RiskyLandingText.alwaysWaits(store.riskyAlwaysWaits)
                            if !waits.isEmpty {
                                Text(waits).lookAText(12, line: 17).foregroundStyle(LookA.muted)
                                    .fixedSize(horizontal: false, vertical: true)
                            }
                        }
                        Spacer(minLength: 0)
                        SwitchA(on: store.riskyLandAuto ?? false, label: RiskyLandingText.label, enabled: store.riskyLandAuto != nil) {
                            Task { await store.setRiskyLanding(auto: !(store.riskyLandAuto ?? false)) }
                        }
                        .padding(.top, 2)
                    }
                    .padding(.horizontal, 15).padding(.vertical, 14)
                    .background(UpdatesLook.card, in: RoundedRectangle(cornerRadius: UpdatesLook.r10, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: UpdatesLook.r10, style: .continuous).strokeBorder(UpdatesLook.subtleBorder))
                }
                section("Your rules and skills", sub: "~/.claude") { OwnerSetupCardA() }
                section("Recent updates") {
                    VStack(spacing: 0) {
                        if store.updates.isEmpty {
                            Text("No updates yet.").font(LookA.text(12)).foregroundStyle(LookA.secondary)
                                .frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 14).padding(.vertical, 12)
                        }
                        ForEach(Array(store.updates.prefix(5).enumerated()), id: \.element.id) { i, note in
                            if i > 0 { Rectangle().fill(UpdatesLook.rowRule).frame(height: 1) }
                            RecentUpdateRow(note: note)
                        }
                    }
                    .background(UpdatesLook.card)
                    .clipShape(RoundedRectangle(cornerRadius: UpdatesLook.r10, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: UpdatesLook.r10, style: .continuous).strokeBorder(UpdatesLook.subtleBorder))
                }
            }
            .padding(.horizontal, 20).padding(.top, 20).padding(.bottom, 22)
            .frame(width: 440, alignment: .topLeading)
            .background(LookA.window)
            .preferredColorScheme(.dark)
            .task {
                await store.refresh()
                await store.loadOwnerSetup()
                await store.loadRiskyLanding()
            }
        }

        private func section(_ title: String, sub: String? = nil, @ViewBuilder _ content: () -> some View) -> some View {
            VStack(alignment: .leading, spacing: 10) {
                HStack(spacing: 12) {
                    Text(title).font(LookA.text(12, .medium)).foregroundStyle(UpdatesLook.label).accessibilityAddTraits(.isHeader)
                    Spacer(minLength: 0)
                    if let sub { Text(sub).font(LookA.text(12)).foregroundStyle(LookA.muted) }
                }
                .padding(.horizontal, 2)
                content()
            }
        }
    }

    private struct RecentUpdateRow: View {
        let note: UpdateNote
        private static let shown = 3

        var body: some View {
            VStack(alignment: .leading, spacing: 5) {
                HStack(alignment: .firstTextBaseline, spacing: 10) {
                    Text(note.title).font(LookA.text(13, .medium)).foregroundStyle(note.isWarning ? UpdatesLook.amberListTitle : UpdatesLook.ink)
                    Spacer(minLength: 0)
                    Text(UpdatesLook.ago(note.at)).font(LookA.text(11)).foregroundStyle(UpdatesLook.time)
                }
                VStack(alignment: .leading, spacing: 2) {
                    ForEach(Array(note.items.prefix(Self.shown).enumerated()), id: \.offset) { _, line in
                        Text(line).font(LookA.text(12)).foregroundStyle(note.isWarning ? UpdatesLook.amberLine : UpdatesLook.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                let folded = note.items.count - Self.shown + note.more
                if folded > 0 { Text("+\(folded) more").font(LookA.text(11)).foregroundStyle(LookA.muted) }
            }
            .padding(.leading, note.isWarning ? 12 : 14).padding(.trailing, 14).padding(.vertical, 12)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(note.isWarning ? UpdatesLook.amber.opacity(0.035) : .clear)
            .overlay(alignment: .leading) { if note.isWarning { Rectangle().fill(UpdatesLook.amber).frame(width: 2) } }
        }
    }

    /// The design's small switch: 36 by 20, blue when on.
    struct SwitchA: View {
        let on: Bool
        let label: String
        /// False while the setting is unknown (not read from the hub yet): the switch is dimmed and does nothing.
        var enabled = true
        let toggle: () -> Void

        var body: some View {
            Button(action: toggle) {
                ZStack(alignment: on ? .trailing : .leading) {
                    Capsule().fill(on ? UpdatesLook.switchOn : UpdatesLook.switchOff)
                    Capsule().strokeBorder(on ? UpdatesLook.switchOn : UpdatesLook.switchOffBorder)
                    Circle().fill(.white).frame(width: 14, height: 14).shadow(color: .black.opacity(0.45), radius: 1, y: 1).padding(2)
                }
                .frame(width: 36, height: 20)
                .animation(.timingCurve(0.22, 1, 0.36, 1, duration: 0.16), value: on)
                .contentShape(Capsule())
            }
            .buttonStyle(.plain)
            .disabled(!enabled)
            .opacity(enabled ? 1 : 0.4)
            .accessibilityLabel(label)
            .accessibilityValue(enabled ? (on ? "On" : "Off") : "Not loaded")
            .accessibilityAddTraits(.isToggle)
        }
    }
#endif
