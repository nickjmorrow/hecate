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

    /// All of his servers, switched on or not, as the design counts them (Calendar off still says 4).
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
            let project = store.project(projectID)
            return ScrollView {
                VStack(spacing: 12) {
                    if let all {
                        HStack {
                            Text("Connected tools").lookARole(.footnote).foregroundStyle(PhoneLook.label)
                                .accessibilityAddTraits(.isHeader)
                            Spacer(minLength: 8)
                            Text(PhoneToolsText.connected(all.count)).lookARole(.caption).foregroundStyle(PhoneLook.muted)
                        }
                        .padding(.horizontal, 2).padding(.top, 2)
                        if all.isEmpty {
                            Text("No MCP servers in your Claude Code setup.").lookARole(.footnote).foregroundStyle(PhoneLook.secondary)
                                .frame(maxWidth: .infinity, alignment: .leading)
                        } else {
                            // One card, rows divided by a hairline, as drawn.
                            VStack(spacing: 0) {
                                ForEach(Array(all.enumerated()), id: \.element.id) { i, tool in
                                    if i > 0 { Rectangle().fill(PhoneLook.headerRule).frame(height: 1) }
                                    row(tool)
                                }
                            }
                            .background(PhoneLook.card, in: .rect(cornerRadius: Radius.control, style: .continuous))
                            .overlay(RoundedRectangle(cornerRadius: Radius.control, style: .continuous).strokeBorder(PhoneLook.cardBorder))
                        }
                    } else if failure == nil {
                        Text("Reading your tools…").lookARole(.footnote).foregroundStyle(PhoneLook.muted).frame(maxWidth: .infinity, alignment: .leading)
                    }
                    if let failure { Text(failure).lookARole(.footnote).foregroundStyle(PhoneLook.failed).frame(maxWidth: .infinity, alignment: .leading) }
                    HStack(spacing: 8) {
                        FeatherIcon(name: .how, size: 14).foregroundStyle(PhoneLook.muted)
                        Text(PhoneToolsText.note).lookARole(.caption).foregroundStyle(PhoneLook.secondary)
                    }
                    .padding(.horizontal, 14).padding(.vertical, 12)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(PhoneLook.card, in: .rect(cornerRadius: Radius.control, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: Radius.control, style: .continuous).strokeBorder(PhoneLook.cardBorder))
                }
                .padding(.horizontal, 14).padding(.top, 14).padding(.bottom, 20)
                .tapTargets()
            }
            .background(PhoneLook.window)
            // The design's title bar: "Project Settings" and the project's "dot and name" at the right.
            .phoneChatTitle(title: "Project Settings", subtitle: nil, dot: nil, live: false) {
                if let project {
                    HStack(spacing: 6) {
                        PhoneDot(color: PhoneLook.color(project.state))
                        Text(project.name).lookARole(.caption).foregroundStyle(PhoneLook.header).lineLimit(1)
                    }
                    .accessibilityElement(children: .combine)
                }
            }
            .task { if all == nil { await load() } }
        }

        private func row(_ tool: ConnectedTool) -> some View {
            let current = chosen.first { $0.name == tool.name }
            let on = Binding(get: { current != nil }, set: { set(tool.name, on: $0) })
            return HStack(spacing: 8) {
                // The design draws an icon per tool; the hub has none, so every row gets the same neutral glyph.
                Image(systemName: "wrench.and.screwdriver").font(LookA.icon(13)).foregroundStyle(PhoneLook.secondary)
                    .frame(width: 28, height: 28)
                    .background(PhoneLook.tool, in: .rect(cornerRadius: Radius.small, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: Radius.small, style: .continuous).strokeBorder(PhoneLook.cardBorder))
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 1) {
                    Text(tool.name).lookAText(14, .medium, line: 18).foregroundStyle(current == nil ? PhoneLook.secondary : PhoneLook.ink).lineLimit(1)
                    Text(PhoneToolsText.kind(tool.type)).lookAText(11, line: 14).foregroundStyle(PhoneLook.muted)
                        .lineLimit(2).fixedSize(horizontal: false, vertical: true) // wraps rather than being cut by the picker
                }
                .layoutPriority(1)
                Spacer(minLength: 4)
                Menu {
                    ForEach([ToolChoice.ask, ToolChoice.allow], id: \.self) { m in
                        Button { mode(tool.name, m) } label: { if current?.mode == m { Image(systemName: "checkmark") }; Text(PhoneToolsText.mode(m)) }
                    }
                } label: {
                    // A bordered box with a chevron, as the design's select; its 44 pt tap frame is the padding around it.
                    HStack(spacing: 4) {
                        Text(PhoneToolsText.mode(current?.mode ?? ToolChoice.ask)).lookAText(11, line: 16).lineLimit(1).fixedSize()
                        Image(systemName: "chevron.down").font(LookA.icon(8, .bold))
                    }
                    .foregroundStyle(PhoneLook.row)
                    .padding(.horizontal, 7).padding(.vertical, 6)
                    .background(PhoneLook.input, in: .rect(cornerRadius: Radius.small, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: Radius.small, style: .continuous).strokeBorder(PhoneLook.inputBorder))
                    .frame(minHeight: TapTargets.minimum).contentShape(.rect)
                }
                .buttonStyle(.plain)
                .disabled(current == nil)
                .opacity(current == nil ? 0.45 : 1)
                .accessibilityLabel("\(tool.name) permission")
                PhoneSwitchA(isOn: on, label: "Allow agents to use \(tool.name)")
            }
            .padding(.leading, 12).padding(.trailing, 4)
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
