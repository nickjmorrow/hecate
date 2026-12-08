#if os(macOS)
    import SharedUI
    import SwiftUI

    // MARK: Connected tools: what the hub already holds

    /// One of his Claude Code MCP servers as the hub lists it (GET /v1/tools): the name and how it runs, never its definition.
    struct McpServer: Decodable, Equatable, Identifiable {
        var name: String
        var type: String
        var id: String { name }
    }

    /// A project's choice of one server: switched on, and whether each call asks him or runs without asking.
    struct ToolPick: Equatable, Identifiable {
        var name: String
        var mode: String
        var id: String { name }
        static let ask = "ask"
        static let allow = "allow"
    }

    /// GET /v1/projects/:id/tools: what a project has switched on, and whether each server is still in his setup.
    private struct ProjectToolsReply: Decodable {
        struct Entry: Decodable {
            var name: String
            var mode: String
            var available: Bool
        }

        var tools: [Entry]
    }

    private struct ServerList: Decodable {
        var tools: [McpServer]
    }

    extension HubClient {
        func mcpServers() async throws -> [McpServer] { try await send(request("GET", "/v1/tools"), as: ServerList.self).tools }

        /// Only servers still in his setup: the hub keeps a choice for one he removed, and it grants nothing.
        func toolPicks(project id: String) async throws -> [ToolPick] {
            try await send(request("GET", "/v1/projects/\(id)/tools"), as: ProjectToolsReply.self).tools.filter(\.available).map { ToolPick(name: $0.name, mode: $0.mode) }
        }

        /// Sends the list; the reply is the list the hub now holds (only servers still in his setup).
        func setToolPicks(project id: String, _ picks: [ToolPick]) async throws -> [ToolPick] {
            let reply = try await send(request("PUT", "/v1/projects/\(id)/tools", body: ["tools": picks.map { ["name": $0.name, "mode": $0.mode] }]), as: ProjectToolsReply.self)
            return reply.tools.filter(\.available).map { ToolPick(name: $0.name, mode: $0.mode) }
        }
    }

    /// The words of both screens, kept apart so a test can read them.
    enum ToolsText {
        static let note = "Agents get only the tools you switch on here."
        static let rulesTitle = "Agents load your rules and skills"

        static func connected(_ n: Int) -> String { "\(n) connected" }

        /// How the hub says a server runs, in plain words: it holds no description of what a server is for.
        static func kind(_ type: String) -> String {
            switch type {
            case "stdio": "Runs on this Mac"
            case "http", "sse": "Remote server"
            default: type
            }
        }

        static func mode(_ mode: String) -> String { mode == ToolPick.allow ? "Runs without asking" : "Ask me each time" }

        /// The line under the rules switch: the dry run's counts.
        static func rulesHelp(_ preview: OwnerSetupPreview?) -> String {
            guard let preview else { return "Your CLAUDE.md, rules and skills from ~/.claude" }
            let skills = "\(preview.skills.count) \(preview.skills.count == 1 ? "skill" : "skills")"
            return preview.rules > 0 ? "\(skills) · \(preview.rules) \(preview.rules == 1 ? "rule" : "rules") from your Claude setup" : "\(skills) · rules from your Claude setup"
        }
    }

    /// What changing one row does to the list the hub is sent (the hub takes the whole list).
    enum ToolPicks {
        static func switched(_ picks: [ToolPick], _ name: String, on: Bool) -> [ToolPick] {
            let rest = picks.filter { $0.name != name }
            return on ? rest + [ToolPick(name: name, mode: picks.first { $0.name == name }?.mode ?? ToolPick.ask)] : rest
        }

        static func mode(_ picks: [ToolPick], _ name: String, _ mode: String) -> [ToolPick] {
            picks.map { $0.name == name ? ToolPick(name: name, mode: mode) : $0 }
        }
    }

    /// The list on screen and its saving. A change shows at once; sends go one after another. The hub's reply to each is the
    /// confirmed list. When one is refused the screen goes back to the last confirmed list and the changes queued behind it
    /// are dropped (they were made on top of the refused one).
    @MainActor @Observable
    final class ToolPicksSync {
        private(set) var picks: [ToolPick]
        private(set) var problem: String?
        private var confirmed: [ToolPick]
        private var generation = 0
        private var tail: Task<Void, Never>?
        /// Sends a whole list and returns the list the hub holds; nil with no hub to ask.
        var send: (([ToolPick]) async throws -> [ToolPick])?

        init(picks: [ToolPick]) {
            self.picks = picks
            confirmed = picks
        }

        /// A list read from the hub: shown and taken as confirmed.
        func load(_ list: [ToolPick]) {
            generation += 1 // changes queued before this read must not overwrite it
            picks = list
            confirmed = list
            problem = nil
        }

        func fail(_ message: String) { problem = message }

        func change(_ next: [ToolPick]) {
            picks = next
            problem = nil
            guard let send else { return }
            let mine = generation
            let before = tail
            tail = Task {
                await before?.value
                guard mine == generation else { return }
                do {
                    confirmed = try await send(next)
                    if mine == generation, picks == next { picks = confirmed }
                } catch {
                    generation += 1
                    picks = confirmed
                    problem = "Couldn't save: \(error.localizedDescription)"
                }
            }
        }

        /// Waits for the sends in flight (tests).
        func settled() async { await tail?.value }
    }

    /// Servers and choices to show without asking the hub (the render tests').
    struct ToolsPreset {
        var servers: [McpServer]
        var picks: [ToolPick]
    }

    /// The design's Connected tools list (Project Settings, setup-schedules-phone.html): each of his MCP servers with how it
    /// runs, who decides each call, and the switch that gives this project the server. A change is sent at once.
    struct ConnectedToolsA: View {
        @Environment(HubStore.self) private var store
        let projectId: String
        @State private var servers: [McpServer]?
        @State private var sync: ToolPicksSync
        private var picks: [ToolPick] { sync.picks }
        private var problem: String? { sync.problem }

        init(projectId: String, preset: ToolsPreset? = nil) {
            self.projectId = projectId
            _servers = State(initialValue: preset?.servers)
            _sync = State(initialValue: ToolPicksSync(picks: preset?.picks ?? []))
        }

        var body: some View {
            ResultSection(title: "Connected tools", sub: servers.map { ToolsText.connected($0.count) }) {
                VStack(alignment: .leading, spacing: 16) {
                    if let servers {
                        if servers.isEmpty {
                            Text("No MCP servers in your Claude Code setup.").font(RL.text(12)).foregroundStyle(RL.muted)
                        } else {
                            VStack(spacing: 0) {
                                ForEach(Array(servers.enumerated()), id: \.element.id) { i, server in
                                    if i > 0 { Rectangle().fill(UpdatesLook.rowRule).frame(height: 1) }
                                    row(server)
                                }
                            }
                            .frame(maxWidth: .infinity)
                            .resultCard(radius: RL.r10)
                        }
                    } else if problem == nil {
                        Text("Reading your tools…").font(RL.text(12)).foregroundStyle(RL.muted)
                    }
                    if let problem { Text(problem).font(RL.text(12)).foregroundStyle(RL.badInk).fixedSize(horizontal: false, vertical: true) }
                    HStack(spacing: 8) {
                        Image(systemName: "info.circle").font(LookA.icon(12)).foregroundStyle(RL.muted).frame(width: 14)
                        Text(ToolsText.note).lookAText(12, line: 18).foregroundStyle(RL.secondary)
                    }
                    .padding(.horizontal, 12).padding(.vertical, 9)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(RL.card, in: RoundedRectangle(cornerRadius: RL.r8, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: RL.r8, style: .continuous).strokeBorder(RL.border))
                }
            }
            .task(id: projectId) { if servers == nil { await load() } }
        }

        private func row(_ server: McpServer) -> some View {
            let current = picks.first { $0.name == server.name }
            return HStack(spacing: 14) {
                HStack(spacing: 10) {
                    // The hub has no icon for a server: one neutral glyph for all.
                    FeatherIcon(name: .board, size: 14).foregroundStyle(RL.row)
                        .frame(width: 28, height: 28)
                        .background(RGB(0x191C1B).color, in: RoundedRectangle(cornerRadius: RL.r7, style: .continuous))
                        .overlay(RoundedRectangle(cornerRadius: RL.r7, style: .continuous).strokeBorder(RGB(0x2A2D2C).color))
                    VStack(alignment: .leading, spacing: 1) {
                        Text(server.name).lookAText(14, .medium, line: 19).foregroundStyle(RL.ink).lineLimit(1)
                        Text(ToolsText.kind(server.type)).lookAText(12, line: 16).foregroundStyle(RL.muted)
                    }
                }
                Spacer(minLength: 0)
                HStack(spacing: 12) {
                    modeMenu(server.name, current: current?.mode ?? ToolPick.ask).opacity(current == nil ? 0.4 : 1).allowsHitTesting(current != nil)
                    SwitchA(on: current != nil, label: "Allow agents to use \(server.name)") { change(ToolPicks.switched(picks, server.name, on: current == nil)) }
                }
            }
            .padding(.horizontal, 14).padding(.vertical, 12)
        }

        private func modeMenu(_ name: String, current: String) -> some View {
            Menu {
                ForEach([ToolPick.ask, ToolPick.allow], id: \.self) { m in
                    Button { change(ToolPicks.mode(picks, name, m)) } label: { if current == m { Image(systemName: "checkmark") }; Text(ToolsText.mode(m)) }
                }
            } label: {
                HStack(spacing: 0) {
                    Text(ToolsText.mode(current)).lookAText(12, line: 16).foregroundStyle(RL.row).lineLimit(1)
                    Spacer(minLength: 4)
                    Image(systemName: "chevron.down").font(LookA.icon(9)).foregroundStyle(RGB(0x858585).color)
                }
                .padding(.leading, 10).padding(.trailing, 9).padding(.vertical, 5)
                .frame(width: 154)
                .background(RGB(0x171918).color, in: RoundedRectangle(cornerRadius: RL.r6, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: RL.r6, style: .continuous).strokeBorder(RL.inputBorder))
                .contentShape(Rectangle())
            }
            .menuStyle(.button).buttonStyle(.plain).menuIndicator(.hidden)
            .accessibilityLabel("\(name) permission")
            .accessibilityValue(ToolsText.mode(current))
        }

        private func load() async {
            guard let client = store.client else { return }
            do {
                async let all = client.mcpServers()
                async let chosen = client.toolPicks(project: projectId)
                let (a, c) = try await (all, chosen)
                servers = a
                sync.load(c.filter { p in a.contains { $0.name == p.name } })
            } catch {
                sync.fail("Couldn't read your tools: \(error.localizedDescription)")
            }
        }

        /// Shows the change at once and sends it (see ToolPicksSync); a refusal puts back the list the hub last confirmed.
        private func change(_ next: [ToolPick]) {
            if let client = store.client {
                let project = projectId
                sync.send = { try await client.setToolPicks(project: project, $0) }
            }
            sync.change(next)
        }
    }
#endif
