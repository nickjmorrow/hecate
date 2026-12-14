#if os(macOS)
    import SharedUI
    import SwiftUI

    /// The update notes and the Updates setting, as Juice drew them (design/juice/updates.html): a card at the top of
    /// the Inbox for each note he hasn't said "Got it" to, and a Settings window (⌘,) with the switch for automatic
    /// reload and the last few notes.
    enum UpdatesLook {
        static let card = LookA.card
        static let ink = LookA.ink
        static let secondary = LookA.secondary
        static let cardBorder = LookA.inputBorder
        static let subtleBorder = LookA.cardBorder
        static let amber = LookA.waiting
        static let line = LookA.row
        static let time = LookA.time
        static let label = LookA.label
        static let button = LookA.input
        static let buttonBorder = LookA.denyBorder
        static let shaBack = ThemeExtra.well
        static let kbd = ThemeExtra.well
        static let divider = ThemeExtra.rule
        static let rowRule = ThemeExtra.rule
        static let switchOff = ThemeColor.raised
        static let switchOffBorder = ThemeExtra.lineStrong
        static let switchOn = ThemeColor.accent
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
        static func styled(_ line: String, sha: String, in environment: EnvironmentValues) -> Text {
            guard let r = line.range(of: sha) else { return Text(line) }
            var mono = AttributedString(sha)
            mono.font = LookA.mono(.callout)
            mono.foregroundColor = ink.resolve(in: environment)
            mono.backgroundColor = shaBack.resolve(in: environment)
            return Text(String(line[..<r.lowerBound])) + Text(mono) + Text(String(line[r.upperBound...]))
        }
    }

    /// One note at the top of the Inbox: what is new (three lines, the rest folded), or that a version went back.
    struct UpdateNoticeA: View {
        @Environment(HubStore.self) private var store
        let note: UpdateNote
        @State private var expanded = false
        @Environment(\.self) private var environment
        private static let shown = 3
        private static let indent: CGFloat = 33

        var body: some View {
            VStack(alignment: .leading, spacing: 10) {
                HStack(spacing: 12) {
                    HStack(spacing: 9) {
                        Image(systemName: note.isWarning ? "arrow.counterclockwise" : "arrow.up")
                            .textRole(.callout, weight: .semibold)
                            .foregroundStyle(note.isWarning ? AnyShapeStyle(UpdatesLook.amber) : AnyShapeStyle(UpdatesLook.ink))
                            .frame(width: 24, height: 24)
                            .background(note.isWarning ? AnyShapeStyle(UpdatesLook.amber.soft()) : AnyShapeStyle(ThemeExtra.hover),
                                        in: RoundedRectangle(cornerRadius: UpdatesLook.r6, style: .continuous))
                        Text(note.title).textRole(.body, weight: .medium).foregroundStyle(UpdatesLook.ink)
                    }
                    Spacer(minLength: 0)
                    Text(UpdatesLook.ago(note.at)).textRole(.callout).foregroundStyle(UpdatesLook.time)
                }
                if note.isWarning {
                    UpdatesLook.styled(note.items.joined(separator: " "), sha: note.shortTo, in: environment)
                        .textRole(.body).foregroundStyle(UpdatesLook.line).padding(.leading, Self.indent)
                        .fixedSize(horizontal: false, vertical: true)
                } else {
                    VStack(alignment: .leading, spacing: 4) {
                        ForEach(Array((expanded ? note.items : Array(note.items.prefix(Self.shown))).enumerated()), id: \.offset) { _, line in
                            Text(line).textRole(.body).foregroundStyle(UpdatesLook.line).fixedSize(horizontal: false, vertical: true)
                        }
                    }
                    .padding(.leading, Self.indent)
                    let folded = note.items.count - Self.shown + note.more
                    if folded > 0, !expanded {
                        Button("+\(folded) more") { expanded = true }
                            .buttonStyle(.plain).textRole(.callout).foregroundStyle(LookA.muted)
                            .padding(.leading, Self.indent).padding(.top, -4)
                    }
                }
                Button("Got it") { Task { await store.gotIt(note) } }
                    .buttonStyle(.plain)
                    .textRole(.body, weight: .medium).foregroundStyle(LookA.ink)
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
                            Text("Questions").textRole(.callout).foregroundStyle(UpdatesLook.label)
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
                    Text("⌘,").textRole(.secondary).foregroundStyle(LookA.secondary)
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

        /// The window's size: a Form scrolls, so the window is fixed (Settings windows on the Mac don't resize).
        public static let size = CGSize(width: 520, height: 640)

        public var body: some View {
            NavigationStack {
                Form {
                    Section("Updates") {
                        ToggleRow("Reload on its own when nothing is running",
                                  subtitle: "Hecate moves to a new version when no task is running and you're not typing. Off: it waits until you restart it.",
                                  isOn: Binding(get: { store.autoReload }, set: { on in Task { await store.setAutoReload(on) } }))
                            .listRowBackground(ThemeColor.card.view)
                    }
                    Section("Landing") {
                        ToggleRow(RiskyLandingText.title,
                                  subtitle: store.riskyLandAuto.map { $0 ? RiskyLandingText.on : RiskyLandingText.off } ?? RiskyLandingText.loading,
                                  isOn: Binding(get: { store.riskyLandAuto ?? false }, set: { on in Task { await store.setRiskyLanding(auto: on) } }))
                            .disabled(store.riskyLandAuto == nil)
                            .accessibilityLabel(RiskyLandingText.label)
                            .listRowBackground(ThemeColor.card.view)
                        if store.riskyLandAuto == true {
                            Notice("Only the verifier checks these files", message: RiskyLandingText.help, tone: .warning)
                                .listRowInsets(EdgeInsets())
                                .listRowBackground(Color.clear)
                        }
                        let waits = RiskyLandingText.alwaysWaits(store.riskyAlwaysWaits)
                        if !waits.isEmpty {
                            Text(waits).textRole(.callout).foregroundStyle(ThemeColor.dim)
                                .fixedSize(horizontal: false, vertical: true)
                                .listRowBackground(ThemeColor.card.view)
                        }
                    }
                    Section {
                        ToggleRow(ToolsText.rulesTitle, subtitle: ToolsText.rulesHelp(store.ownerSetupPreview),
                                  isOn: Binding(get: { store.ownerSetupOn }, set: { on in Task { await store.setOwnerSetup(on) } }))
                            .listRowBackground(ThemeColor.card.view)
                        NavigationLink {
                            OwnerSetupFilesA()
                        } label: {
                            LabeledContent("What is copied") {
                                Text(store.ownerSetupPreview.map { "\($0.files.count) \($0.files.count == 1 ? "file" : "files")" } ?? "")
                                    .foregroundStyle(ThemeColor.dim)
                            }
                            .textRole(.body)
                        }
                        .listRowBackground(ThemeColor.card.view)
                    } header: {
                        Text("Your rules and skills")
                    } footer: {
                        Text("From ~/.claude")
                    }
                    Section("Recent updates") {
                        if store.updates.isEmpty {
                            Text("No updates yet.").textRole(.callout).foregroundStyle(ThemeColor.dim)
                                .listRowBackground(ThemeColor.card.view)
                        }
                        ForEach(store.updates.prefix(5)) { note in
                            RecentUpdateRow(note: note).listRowBackground(ThemeColor.card.view)
                        }
                    }
                }
                .formStyle(.grouped)
                .scrollContentBackground(.hidden)
                .listSurface()
                .rowsInList()
                .navigationTitle("Settings")
            }
            .frame(width: Self.size.width, height: Self.size.height)
            .task {
                await store.refresh()
                await store.loadOwnerSetup()
                await store.loadRiskyLanding()
            }
        }
    }

    /// One recent note, tight: its title, when, and the first line of what changed.
    private struct RecentUpdateRow: View {
        let note: UpdateNote

        var body: some View {
            VStack(alignment: .leading, spacing: 2) {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    if note.isWarning {
                        Image(systemName: "arrow.counterclockwise").textRole(.callout).foregroundStyle(ThemeColor.warning)
                            .accessibilityLabel("Went back")
                    }
                    Text(note.title).textRole(.body, weight: .medium).foregroundStyle(ThemeColor.text).lineLimit(1)
                    Spacer(minLength: 0)
                    Text(UpdatesLook.ago(note.at)).textRole(.secondary).foregroundStyle(ThemeColor.dim)
                }
                if let first = note.items.first {
                    let folded = note.items.count - 1 + note.more
                    Text(folded > 0 ? "\(first) (+\(folded) more)" : first)
                        .textRole(.callout).foregroundStyle(ThemeColor.dim).lineLimit(2)
                }
            }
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
                    Capsule().strokeBorder(on ? AnyShapeStyle(UpdatesLook.switchOn) : AnyShapeStyle(UpdatesLook.switchOffBorder))
                    Circle().fill(.white).frame(width: 14, height: 14).shadow(color: ThemeOverlay.shadowColor, radius: 1, y: 1).padding(2)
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
