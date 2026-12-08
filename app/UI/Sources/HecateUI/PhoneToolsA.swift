import Foundation
import SharedUI
import SwiftUI

// MARK: Connected tools: what the hub already holds

/// One of his Claude Code MCP servers as the hub lists it (GET /v1/tools): the name and how it runs, never its definition.
public struct ConnectedTool: Codable, Equatable, Sendable, Identifiable {
    public var name: String
    public var type: String
    public var id: String { name }
}

/// A project's choice of one server: allowed, and whether the agent asks him each time or runs without asking.
public struct ToolChoice: Codable, Equatable, Sendable, Identifiable {
    public var name: String
    public var mode: String
    public var id: String { name }
    public static let ask = "ask"
    public static let allow = "allow"
}

/// What a project has switched on, and whether each server is still in his setup (GET /v1/projects/:id/tools).
struct ProjectToolsView: Decodable {
    struct Entry: Decodable {
        var name: String
        var mode: String
        var available: Bool
    }

    var tools: [Entry]
}

private struct ToolList: Decodable {
    var tools: [ConnectedTool]
}

extension HubClient {
    func connectedTools() async throws -> [ConnectedTool] { try await send(request("GET", "/v1/tools"), as: ToolList.self).tools }

    func projectTools(_ project: String) async throws -> [ToolChoice] {
        try await send(request("GET", "/v1/projects/\(project)/tools"), as: ProjectToolsView.self).tools.filter(\.available).map { ToolChoice(name: $0.name, mode: $0.mode) }
    }

    func setProjectTools(_ project: String, _ choices: [ToolChoice]) async throws {
        _ = try await send(request("PUT", "/v1/projects/\(project)/tools", body: ["tools": choices.map { ["name": $0.name, "mode": $0.mode] }]), as: ProjectToolsView.self)
    }
}

/// The words of the page, kept apart so a test can read them.
enum PhoneToolsText {
    static let note = "Agents get only the tools you switch on here."

    static func connected(_ n: Int) -> String { "\(n) connected" }

    /// How the hub says a server runs, in his words: it holds no description of what a server is for.
    static func kind(_ type: String) -> String {
        switch type {
        case "stdio": "Runs on this Mac"
        case "http", "sse": "Remote server"
        default: type
        }
    }

    static func mode(_ mode: String) -> String { mode == ToolChoice.allow ? "Runs without asking" : "Ask me each time" }

    /// The rules and skills line under the switch: the dry run's counts.
    static func rulesHelp(_ preview: OwnerSetupPreview?) -> String {
        guard let preview else { return "Your CLAUDE.md, rules and skills from ~/.claude" }
        let skills = "\(preview.skills.count) \(preview.skills.count == 1 ? "skill" : "skills")"
        return preview.rules > 0 ? "\(skills) · \(preview.rules) \(preview.rules == 1 ? "rule" : "rules") from your Claude setup" : "\(skills) · rules from your Claude setup"
    }
}

#if !os(macOS)

    /// The design's Connected tools list (Project Settings, setup-schedules-phone.html) as a pushed page of a project:
    /// each of his MCP servers with how it runs, who decides each call, and the switch that gives the project it.
    /// What the design draws and the hub can't say (a line like "Issues & cycles") is left out.
    struct PhoneConnectedTools: View {
        @Environment(HubStore.self) private var store
        let projectID: String
        @State private var all: [ConnectedTool]?
        @State private var chosen: [ToolChoice]
        @State private var failure: String?

        /// `preloaded` is for the render test: servers and choices already read.
        init(projectID: String, preloaded: (tools: [ConnectedTool], chosen: [ToolChoice])? = nil) {
            self.projectID = projectID
            _all = State(initialValue: preloaded?.tools)
            _chosen = State(initialValue: preloaded?.chosen ?? [])
        }

        var body: some View {
            let name = store.project(projectID)?.name ?? "Project"
            return ScrollView {
                VStack(spacing: 12) {
                    if let all {
                        if all.isEmpty {
                            Text("No MCP servers in your Claude Code setup.").lookARole(.footnote).foregroundStyle(PhoneLook.secondary)
                                .frame(maxWidth: .infinity, alignment: .leading)
                        }
                        VStack(spacing: 8) { ForEach(all) { row($0) } }
                    } else if failure == nil {
                        Text("Reading your tools…").lookARole(.footnote).foregroundStyle(PhoneLook.muted).frame(maxWidth: .infinity, alignment: .leading)
                    }
                    if let failure { Text(failure).lookARole(.footnote).foregroundStyle(PhoneLook.failed).frame(maxWidth: .infinity, alignment: .leading) }
                    HStack(alignment: .top, spacing: 8) {
                        FeatherIcon(name: .how, size: 14).foregroundStyle(PhoneLook.muted).padding(.top, 2)
                        Text(PhoneToolsText.note).lookARole(.caption).foregroundStyle(PhoneLook.secondary)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                .padding(.horizontal, 14).padding(.top, 14).padding(.bottom, 20)
                .tapTargets()
            }
            .background(PhoneLook.window)
            .phoneChatTitle(title: "Connected tools", subtitle: all == nil ? name : PhoneToolsText.connected(chosen.count), dot: PhoneLook.muted, live: false) { EmptyView() }
            .task { if all == nil { await load() } }
        }

        private func row(_ tool: ConnectedTool) -> some View {
            let current = chosen.first { $0.name == tool.name }
            let on = Binding(get: { current != nil }, set: { set(tool.name, on: $0) })
            return HStack(spacing: 10) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(tool.name).lookAText(14, .medium, line: 20).foregroundStyle(current == nil ? PhoneLook.secondary : PhoneLook.ink).lineLimit(1)
                    Text(PhoneToolsText.kind(tool.type)).lookARole(.caption).foregroundStyle(PhoneLook.muted)
                }
                Spacer(minLength: 8)
                Menu {
                    ForEach([ToolChoice.ask, ToolChoice.allow], id: \.self) { m in
                        Button { mode(tool.name, m) } label: { if current?.mode == m { Image(systemName: "checkmark") }; Text(PhoneToolsText.mode(m)) }
                    }
                } label: {
                    Text(PhoneToolsText.mode(current?.mode ?? ToolChoice.ask)).lookARole(.caption).foregroundStyle(PhoneLook.header).lineLimit(1)
                        .padding(.horizontal, 6).frame(minHeight: TapTargets.minimum).contentShape(.rect)
                }
                .buttonStyle(.plain)
                .disabled(current == nil)
                .opacity(current == nil ? 0.5 : 1)
                .accessibilityLabel("\(tool.name) permission")
                PhoneSwitchA(isOn: on, label: "Allow agents to use \(tool.name)")
            }
            .padding(.leading, 14).padding(.trailing, 6).padding(.vertical, 2)
            .background(PhoneLook.card, in: .rect(cornerRadius: Radius.control, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: Radius.control, style: .continuous).strokeBorder(PhoneLook.cardBorder))
        }

        private func load() async {
            guard let client = store.client else { return }
            do {
                async let tools = client.connectedTools()
                async let mine = client.projectTools(projectID)
                (all, chosen) = try await (tools, mine)
                failure = nil
            } catch {
                failure = "Couldn't read the tools: \(error.localizedDescription)"
            }
        }

        private func set(_ name: String, on: Bool) {
            if on { if !chosen.contains(where: { $0.name == name }) { chosen.append(ToolChoice(name: name, mode: ToolChoice.ask)) } } else { chosen.removeAll { $0.name == name } }
            save()
        }

        private func mode(_ name: String, _ mode: String) {
            if let i = chosen.firstIndex(where: { $0.name == name }) { chosen[i].mode = mode }
            save()
        }

        /// The whole list goes each time; a refusal puts back what the hub holds.
        private func save() {
            guard let client = store.client else { return }
            let sending = chosen
            Task {
                do {
                    try await client.setProjectTools(projectID, sending)
                    failure = nil
                } catch {
                    failure = "Not saved: \(error.localizedDescription)"
                    await load()
                }
            }
        }
    }
#endif
