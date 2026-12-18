import SharedUI
import SwiftUI

// The ship record on a result page and the ship recipe's settings, as Juice drew them (design/juice/result-ship.html):
// each try at shipping this task with its steps (command, passed or failed, time, the output folded), a refused one as a
// red card; and the recipe itself: the commands in order, the privacy check, and the switch to ship on its own.

/// "Ship, History for Kiln": this task's ships, newest first.
struct ShipSection: View {
    let ships: [Ship]
    let project: String
    var compact = false

    var body: some View {
        ResultSection(title: "Ship", sub: "History for \(project)") {
            if ships.isEmpty {
                Text("Not shipped yet.").textRole(.body).foregroundStyle(RL.muted)
            }
            VStack(alignment: .leading, spacing: 8) {
                ForEach(ships) { ship in
                    if ship.state == "refused" { RefusedCard(ship: ship) } else { ShipCard(ship: ship, compact: compact) }
                }
            }
        }
    }
}

private func shipColor(_ state: String) -> AnyShapeStyle {
    switch state {
    case "passed": AnyShapeStyle(RL.done)
    case "failed", "refused": AnyShapeStyle(RL.failed)
    case "running": AnyShapeStyle(RL.working)
    default: AnyShapeStyle(RL.muted)
    }
}

private struct ShipCard: View {
    let ship: Ship
    let compact: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 10) {
                HStack(spacing: 8) {
                    ResultDot(color: shipColor(ship.state))
                    Text(ShipText.summary(ship)).textRole(.body, weight: .medium).foregroundStyle(RL.ink).fixedSize(horizontal: false, vertical: true)
                }
                Spacer(minLength: 10)
                Text(ResultAgo.text(ship.finishedAt ?? ship.createdAt)).textRole(.callout).monospacedDigit().foregroundStyle(RL.time)
            }
            .padding(.horizontal, 14).padding(.vertical, 11)
            .overlay(alignment: .bottom) { Rectangle().fill(RL.border).frame(height: 1) }
            VStack(spacing: 0) {
                ForEach(Array(rows.enumerated()), id: \.offset) { i, row in
                    if i > 0 { Rectangle().fill(RL.rowRule).frame(height: 1) }
                    row
                }
            }
            if let note = ship.note, !note.isEmpty {
                Text(note).textRole(.callout).foregroundStyle(RL.refusedInk).fixedSize(horizontal: false, vertical: true)
                    .padding(.horizontal, 14).padding(.vertical, 10)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .overlay(alignment: .top) { Rectangle().fill(RL.rowRule).frame(height: 1) }
            }
        }
        .resultCard()
    }

    /// The steps that ran, then the plan's later commands that have not: waiting while the ship goes on, not run after.
    private var rows: [FoldRow] {
        var out = ship.steps.map { step in
            let (word, color): (String, AnyShapeStyle) = switch step.passed {
            case true: ("passed", AnyShapeStyle(RL.okInk))
            case false: ("failed", AnyShapeStyle(RL.badInk))
            default: ("not run", AnyShapeStyle(RL.muted))
            }
            return FoldRow(title: step.run, mono: true, pill: word, pillColor: color, time: ShipText.duration(ms: step.ms), output: step.tail, compact: compact, bare: true)
        }
        for command in ship.plan.dropFirst(ship.steps.count) {
            out.append(FoldRow(title: command, mono: true, pill: ship.isActive ? "waiting" : "not run", pillColor: AnyShapeStyle(RL.muted), output: "", compact: compact, bare: true))
        }
        return out
    }
}

/// The refusal's reason split into plain words and file paths (docs/setup.md:14, ShipA.swift), which the design sets in a
/// mono chip (its `.mono-sha`: ShaChip).
enum RefusedText {
    enum Part: Equatable {
        case word(String)
        case chip(String)
    }

    static func parts(_ reason: String) -> [Part] {
        let pattern = #"[\w.\-]+(?:/[\w.\-]+)+(?::\d+)?|[\w\-]+\.[A-Za-z]{1,6}(?::\d+)?"#
        func words(_ s: Substring) -> [Part] { s.split(whereSeparator: \.isWhitespace).map { .word(String($0)) } }
        guard let re = try? NSRegularExpression(pattern: pattern) else { return words(Substring(reason)) }
        var out: [Part] = []
        var cursor = reason.startIndex
        for m in re.matches(in: reason, range: NSRange(reason.startIndex..., in: reason)) {
            guard let r = Range(m.range, in: reason), r.lowerBound >= cursor else { continue }
            out += words(reason[cursor..<r.lowerBound])
            out.append(.chip(String(reason[r])))
            cursor = r.upperBound
        }
        return out + words(reason[cursor...])
    }
}

/// Lays its subviews out left to right, wrapping onto a new line when one does not fit (inline words and chips).
private struct WrapLayout: Layout {
    var spacing: CGFloat = 4
    var lineSpacing: CGFloat = 2

    private func rows(_ subviews: Subviews, width: CGFloat) -> [[(index: Int, size: CGSize)]] {
        var rows: [[(Int, CGSize)]] = [[]]
        var x: CGFloat = 0
        for (i, v) in subviews.enumerated() {
            let size = v.sizeThatFits(.unspecified)
            if x > 0, x + size.width > width { rows.append([]); x = 0 }
            rows[rows.count - 1].append((i, size))
            x += size.width + spacing
        }
        return rows
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache _: inout ()) -> CGSize {
        let width = proposal.width ?? .infinity
        let rs = rows(subviews, width: width)
        // Typed parts: as single expressions, a slower compiler gives up type-checking the row widths.
        let heights: [CGFloat] = rs.map { row -> CGFloat in row.map(\.size.height).max() ?? 0 }
        let widths: [CGFloat] = rs.map { row -> CGFloat in
            let items: CGFloat = row.reduce(CGFloat(0)) { $0 + $1.size.width }
            let gaps: CGFloat = spacing * CGFloat(max(0, row.count - 1))
            return items + gaps
        }
        let widest: CGFloat = widths.max() ?? 0
        let lineGaps: CGFloat = lineSpacing * CGFloat(max(0, rs.count - 1))
        let height: CGFloat = heights.reduce(0, +) + lineGaps
        return CGSize(width: widest, height: height)
    }

    func placeSubviews(in bounds: CGRect, proposal _: ProposedViewSize, subviews: Subviews, cache _: inout ()) {
        var y = bounds.minY
        for row in rows(subviews, width: bounds.width) {
            let h = row.map(\.size.height).max() ?? 0
            var x = bounds.minX
            for item in row {
                subviews[item.index].place(at: CGPoint(x: x, y: y + (h - item.size.height) / 2), proposal: ProposedViewSize(item.size))
                x += item.size.width + spacing
            }
            y += h + lineSpacing
        }
    }
}

/// A push the privacy check turned down: a red card with the reason.
private struct RefusedCard: View {
    let ship: Ship

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: RL.r8, style: .continuous)
        let reason = ship.note.flatMap { $0.isEmpty ? nil : $0 } ?? "the privacy check turned the push down."
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            WrapLayout {
                Text("Refused:").textRole(.body, weight: .semibold).foregroundStyle(RL.badInk)
                ForEach(Array(RefusedText.parts(reason).enumerated()), id: \.offset) { _, part in
                    switch part {
                    case let .word(w): Text(w).textRole(.body).foregroundStyle(RL.refusedInk)
                    case let .chip(c): ShaChip(text: c)
                    }
                }
            }
            Spacer(minLength: 0)
            Text(ResultAgo.text(ship.finishedAt ?? ship.createdAt)).textRole(.callout).foregroundStyle(RL.time)
        }
        .padding(.horizontal, 14).padding(.vertical, 11)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(RL.failed.soft(), in: shape)
        .overlay(shape.strokeBorder(RL.failed.soft(.edge)))
        .overlay(alignment: .leading) { UnevenRoundedRectangle(topLeadingRadius: RL.r8, bottomLeadingRadius: RL.r8).fill(RL.failed).frame(width: 2) }
        .accessibilityElement(children: .combine)
    }
}

// MARK: Recipe settings

/// A project's ship recipe, editable: commands (edit, add, move, remove), the privacy check and the auto-ship switch.
struct ShipRecipeView: View {
    @Environment(HubStore.self) private var store
    let projectId: String
    /// A recipe and screenshot command to show without asking the hub (the render tests').
    var preset: (recipe: ShipRecipe, proof: String)?

    private struct Step: Identifiable, Equatable {
        let id = UUID()
        var text: String
    }

    @State private var steps: [Step] = []
    @State private var privacy = ""
    /// Variable names to pass to steps, and emails the scan lets through: typed separated by spaces or commas.
    @State private var passEnv = ""
    @State private var allowEmails = ""
    @State private var auto = false
    @State private var newCommand = ""
    @State private var loaded = false
    @State private var saving = false
    @State private var saved = false
    @State private var problem: String?
    /// The screenshot command, and whether the hub could be asked for it (an older hub can't: nothing is sent then).
    @State private var proof = ""
    @State private var proofKnown = false
    /// Whether the hub knows passEnv and allowEmails (an older one doesn't: they aren't sent then).
    @State private var lists = false

    var body: some View {
        VStack(alignment: .leading, spacing: 18) {
            ResultSection(title: "Ship recipe", sub: "Runs in order") {
                VStack(alignment: .leading, spacing: 8) {
                    list
                    HStack(spacing: 8) {
                        field("Add command (e.g. npm run lint)…", text: $newCommand, label: "New ship command").onSubmit(add)
                        Button("Add", action: add).buttonStyle(ResultButtonStyle(kind: .secondary))
                            .disabled(newCommand.trimmingCharacters(in: .whitespaces).isEmpty)
                            .tapTarget(enabled: !newCommand.trimmingCharacters(in: .whitespaces).isEmpty, action: add)
                    }
                }
            }
            VStack(alignment: .leading, spacing: 10) {
                Text("Privacy check command").textRole(.callout, weight: .medium).foregroundStyle(RL.label)
                field("None", text: $privacy, label: "Privacy check command")
            }
            VStack(alignment: .leading, spacing: 10) {
                Text("Pass these variables to steps").textRole(.callout, weight: .medium).foregroundStyle(RL.label)
                field("None (e.g. NPM_TOKEN)", text: $passEnv, label: "Variables passed to steps")
                Text(ShipText.passEnvNote)
                    .textRole(.callout).foregroundStyle(RL.secondary).fixedSize(horizontal: false, vertical: true)
            }
            VStack(alignment: .leading, spacing: 10) {
                Text("Emails allowed in public commits").textRole(.callout, weight: .medium).foregroundStyle(RL.label)
                field("None (e.g. @acme.org)", text: $allowEmails, label: "Emails allowed in public commits")
            }
            VStack(alignment: .leading, spacing: 10) {
                Text("Screenshots").textRole(.callout, weight: .medium).foregroundStyle(RL.label)
                field("None", text: $proof, label: "Screenshot command")
                Text("Runs after the checks pass, inside the sandbox; write PNGs to $HECATE_SHOTS (up to 6).")
                    .textRole(.callout).foregroundStyle(RL.secondary).fixedSize(horizontal: false, vertical: true)
            }
            autoShip
            HStack(alignment: .top, spacing: 9) {
                Image(systemName: "shield").textRole(.callout).foregroundStyle(RL.waiting).frame(width: 15).padding(.top, 1)
                Text(ShipText.gateCovers)
                    .textRole(.callout).foregroundStyle(RL.row).fixedSize(horizontal: false, vertical: true)
            }
            .padding(.horizontal, 12).padding(.vertical, 10)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(RL.waiting.soft(), in: RoundedRectangle(cornerRadius: RL.r8, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: RL.r8, style: .continuous).strokeBorder(RL.waiting.soft(.edge)))
            HStack(spacing: 12) {
                if let problem {
                    Text(problem).textRole(.callout).foregroundStyle(RL.badInk).fixedSize(horizontal: false, vertical: true)
                } else if saved {
                    Text("Saved.").textRole(.callout).foregroundStyle(RL.secondary)
                }
                Spacer(minLength: 0)
                Button("Save", action: save).buttonStyle(ResultButtonStyle(kind: .primary)).disabled(saving || !loaded)
                    .tapTarget(enabled: !(saving || !loaded), action: save)
            }
        }
        .task(id: projectId) {
            if let preset { show(preset.recipe, proof: preset.proof) } else { await load() }
        }
        .onChange(of: steps) { saved = false }
        .onChange(of: privacy) { saved = false }
        .onChange(of: passEnv) { saved = false }
        .onChange(of: allowEmails) { saved = false }
        .onChange(of: auto) { saved = false }
        .onChange(of: proof) { saved = false }
    }

    // MARK: Pieces

    private var list: some View {
        VStack(spacing: 0) {
            if steps.isEmpty {
                Group {
                    if loaded {
                        Text("No commands yet.").foregroundStyle(RL.muted)
                    } else {
                        WaitRowA(text: "Loading…", role: .callout)
                    }
                }
                .textRole(.callout)
                .frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 14).padding(.vertical, 12)
            }
            ForEach(Array(steps.enumerated()), id: \.element.id) { i, _ in
                if i > 0 { Rectangle().fill(ThemeExtra.rule).frame(height: 1) }
                HStack(spacing: 8) {
                    Text("\(i + 1)").font(LookA.mono(.secondary)).foregroundStyle(RL.muted).frame(width: 18)
                    TextField("Command", text: $steps[i].text)
                        .textFieldStyle(.plain).font(LookA.mono(.callout)).foregroundStyle(RL.ink).noAutocorrect()
                        .padding(.horizontal, 8).padding(.vertical, 5)
                        .accessibilityLabel("Step \(i + 1)")
                    HStack(spacing: 2) {
                        control("chevron.up", "Move step \(i + 1) up", enabled: i != 0, leading: 8) { steps.swapAt(i, i - 1) }.disabled(i == 0)
                        control("chevron.down", "Move step \(i + 1) down", enabled: i != steps.count - 1) { steps.swapAt(i, i + 1) }.disabled(i == steps.count - 1)
                        control("xmark", "Remove step \(i + 1)", trailing: 10) { steps.remove(at: i) }
                    }
                }
                .padding(.horizontal, 10).padding(.vertical, 8)
            }
        }
        .frame(maxWidth: .infinity)
        .resultCard(radius: RL.r10)
    }

    private func control(_ symbol: String, _ label: String, enabled: Bool = true, leading: CGFloat = 1, trailing: CGFloat = 1,
                         _ action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: symbol).textRole(.secondary, weight: .semibold).foregroundStyle(RL.muted).frame(width: 24, height: 24).contentShape(.rect)
        }
        .buttonStyle(.plain).accessibilityLabel(label)
        // Three 24 pt controls 2 pt apart can't each have 44 pt across: the up control takes the 8 pt gap to the field,
        // the down control (in the middle) stays about 26 pt wide, the remove control takes the row's 10 pt of padding.
        .tapTarget(grow: .horizontal(leading: leading, trailing: trailing), enabled: enabled, action: action)
    }

    private func field(_ prompt: String, text: Binding<String>, label: String) -> some View {
        TextField(prompt, text: text)
            .textFieldStyle(.plain).font(LookA.mono(.callout)).foregroundStyle(RL.ink).noAutocorrect()
            .padding(.horizontal, 11).padding(.vertical, 8)
            .frame(maxWidth: .infinity)
            .background(RL.card, in: RoundedRectangle(cornerRadius: RL.r8, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: RL.r8, style: .continuous).strokeBorder(RL.inputBorder))
            .accessibilityLabel(label)
    }

    private var autoShip: some View {
        HStack(alignment: .top, spacing: 16) {
            VStack(alignment: .leading, spacing: 3) {
                Text("Ship on its own after a task passes").textRole(.body, weight: .medium).foregroundStyle(RL.ink)
                Text("Runs the ship recipe automatically when the verdict passes. Off: waits for you to click Ship.")
                    .textRole(.callout).foregroundStyle(RL.secondary).fixedSize(horizontal: false, vertical: true)
                Text("Runs with your permissions, using the code the task wrote.")
                    .textRole(.callout).foregroundStyle(RL.secondary).fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: 0)
            #if os(macOS)
                SwitchA(on: auto, label: "Ship on its own after a task passes") { auto.toggle() }.padding(.top, 2)
            #else
                Toggle("Ship on its own after a task passes", isOn: $auto).labelsHidden().tint(ThemeColor.accent)
            #endif
        }
        .padding(.horizontal, 15).padding(.vertical, 14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .resultCard(radius: RL.r10)
    }

    // MARK: Actions

    private func add() {
        let text = newCommand.trimmingCharacters(in: .whitespaces)
        guard !text.isEmpty else { return }
        steps.append(Step(text: text))
        newCommand = ""
    }

    private func show(_ r: ShipRecipe, proof command: String) {
        steps = r.steps.map { Step(text: $0) }
        privacy = r.privacyCheck ?? ""
        passEnv = (r.passEnv ?? []).joined(separator: " ")
        allowEmails = (r.allowEmails ?? []).joined(separator: " ")
        lists = r.passEnv != nil
        auto = r.autoShip
        proof = command
        proofKnown = true
        problem = nil
        loaded = true
        saved = false
    }

    private func load() async {
        guard let client = store.client else { return }
        do {
            let r = try await client.shipRecipe(project: projectId)
            show(r, proof: "")
            do {
                proof = try await client.proofCommand(project: projectId) ?? ""
                proofKnown = true
            } catch {
                proofKnown = false
            }
        } catch {
            problem = error.plainWords
        }
    }

    private func save() {
        guard let client = store.client else { return }
        let commands = steps.map { $0.text.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
        let check = privacy.trimmingCharacters(in: .whitespaces)
        Task {
            saving = true
            defer { saving = false }
            do {
                let r = try await client.setShipRecipe(
                    project: projectId, steps: commands, autoShip: auto, privacyCheck: check.isEmpty ? nil : check,
                    passEnv: lists ? ShipText.words(passEnv) : nil, allowEmails: lists ? ShipText.words(allowEmails) : nil)
                steps = r.steps.map { Step(text: $0) }
                privacy = r.privacyCheck ?? ""
                passEnv = (r.passEnv ?? []).joined(separator: " ")
                allowEmails = (r.allowEmails ?? []).joined(separator: " ")
                auto = r.autoShip
                problem = nil
                if proofKnown { try await client.setProofCommand(project: projectId, proof.trimmingCharacters(in: .whitespaces).isEmpty ? nil : proof.trimmingCharacters(in: .whitespaces)) }
                saved = true
            } catch {
                problem = error.plainWords
                saved = false
            }
        }
    }
}

extension ShipText {
    /// What the privacy gate covers and doesn't, in the words the recipe screen shows.
    static let gateCovers = "While any remote is public, before every step: your privacy check, then a scan of every commit any branch, tag, note or stash could push (added lines, messages, author and committer emails, tag messages) for keys, tokens, home paths, private hosts and addresses, emails and long random strings. A hit refuses the ship, and auto-ship never ships while a remote is public: only your Ship does. An ordinary git push from a step goes through only to a checked remote with scanned commits. Not covered: files' old contents that a commit didn't add, and secrets written in disguise (split, encoded). Steps, and the task code they run (tests, builds, install scripts), are trusted: they run as you and can push anything by many routes the guard doesn't see, such as git by its full path, a cleared environment, another language's git library, gh, curl or the GitHub API. The guard stops ordinary pushes, not a determined script."

    /// What steps get from his environment, and what they can read anyway.
    static let passEnvNote = "Steps get only PATH, HOME, USER, LOGNAME, SHELL, LANG, TMPDIR, SSH_AUTH_SOCK, the HECATE_ values and what's named here (not git's, Hecate's, Claude's or Node's own settings). They run as you with your HOME, so they can still read any file in it, Hecate's own key files included."

    /// Names or addresses typed separated by spaces or commas.
    static func words(_ text: String) -> [String] {
        text.split(whereSeparator: { $0 == " " || $0 == "," || $0 == "\n" }).map(String.init)
    }
}

extension View {
    /// Before Ship runs a task that changed files that can change what the recipe runs: those files, and his click.
    func shipWarning(isPresented: Binding<Bool>, files: [ShipWarningFile], ship: @escaping () -> Void) -> some View {
        confirmationDialog("This task changed what the ship runs", isPresented: isPresented, titleVisibility: .visible) {
            Button("Ship anyway", role: .destructive, action: ship)
            Button("Cancel", role: .cancel) {}
        } message: {
            Text(
                "Read these in the diff first; they run as you, outside the sandbox:\n"
                    + files.prefix(12).map { "\($0.file) (\($0.why))" }.joined(separator: "\n")
                    + (files.count > 12 ? "\nand \(files.count - 12) more" : ""))
        }
    }
}

private extension View {
    /// Commands are typed as they are: no capital, no correction.
    func noAutocorrect() -> some View {
        #if os(macOS)
            self
        #else
            autocorrectionDisabled().textInputAutocapitalization(.never)
        #endif
    }
}

#if os(macOS)
    /// The design's three window dots (11 pt, grey, a faint edge; red, amber and green tints on hover). The sheet has no
    /// window controls of its own, so the first one closes it (the others are only drawn, as the design draws them); Esc
    /// closes it too.
    struct TrafficDots: View {
        let close: () -> Void
        @State private var hover = false

        var body: some View {
            HStack(spacing: 8) {
                Button(action: close) { dot(ThemeColor.danger) }
                    .buttonStyle(.plain).keyboardShortcut(.cancelAction).accessibilityLabel("Close")
                dot(ThemeColor.warning).accessibilityHidden(true)
                dot(ThemeColor.done).accessibilityHidden(true)
            }
            .onHover { hover = $0 }
        }

        private func dot(_ tint: ThemeColor) -> some View {
            Circle().fill(hover ? AnyShapeStyle(tint.soft(.mark)) : AnyShapeStyle(ThemeExtra.lineStrong)).frame(width: 11, height: 11)
                .overlay(Circle().strokeBorder(ThemeExtra.hover))
        }
    }

    /// The recipe as a sheet from a project's header: the design's Project Settings window.
    struct ShipRecipeSheetA: View {
        @Environment(\.dismiss) private var dismiss
        let projectId: String
        let projectName: String
        var preset: (recipe: ShipRecipe, proof: String)?
        /// Servers and choices to show without asking the hub (the render tests').
        var tools: ToolsPreset?
        @Environment(HubStore.self) private var store

        var body: some View {
            VStack(spacing: 0) {
                HStack {
                    TrafficDots(close: { dismiss() }).frame(maxWidth: .infinity, alignment: .leading)
                    Text("Project Settings").textRole(.body, weight: .medium).foregroundStyle(RL.ink)
                    HStack(spacing: 6) {
                        ResultDot(color: RL.done)
                        Text(projectName).textRole(.callout).foregroundStyle(RL.secondary)
                    }
                    .frame(maxWidth: .infinity, alignment: .trailing)
                }
                .padding(.horizontal, 16).frame(height: 48)
                .background(ThemeColor.bar)
                .overlay(alignment: .bottom) { Rectangle().fill(ThemeColor.line).frame(height: 1) }
                ScrollView {
                    VStack(alignment: .leading, spacing: 18) {
                        // Connected tools first, as the design draws it; saved on each change. Not drawn with no hub to ask.
                        if tools != nil || store.client != nil { ConnectedToolsA(projectId: projectId, preset: tools) }
                        ShipRecipeView(projectId: projectId, preset: preset)
                    }
                    .padding(.horizontal, 22).padding(.top, 20).padding(.bottom, 24)
                }
            }
            .frame(width: 822, height: 590)
            .background(RL.window)
            .sharedTheme(.hecate) // a Mac sheet's root takes the theme itself
        }
    }
#else
    /// The recipe pushed from a project's page on iPhone.
    struct ShipRecipePage: View {
        @Environment(HubStore.self) private var store
        let projectId: String

        var body: some View {
            ScrollView { ShipRecipeView(projectId: projectId).padding(16).tapTargets() }
                .background(RL.window)
                .phoneBarA(title: "Ship recipe", subtitle: store.project(projectId)?.name)
        }
    }
#endif
