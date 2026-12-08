// Connected tools and Your rules and skills on the Mac: their words and list logic, and renders from made-up data (they
// run only when HECATE_RENDER_DIR names a folder).
#if os(macOS)
    import AppKit
    import Foundation
    import SharedUI
    import SwiftUI
    import Testing
    @testable import HecateUI

    private let servers: [McpServer] = [
        McpServer(name: "Orchard", type: "http"), McpServer(name: "Notebook", type: "stdio"),
        McpServer(name: "Atlas", type: "stdio"), McpServer(name: "Meridian", type: "sse"),
    ]

    @Test func serversAreDescribedByHowTheyRunAndNothingElse() {
        #expect(ToolsText.kind("stdio") == "Runs on this Mac")
        #expect(ToolsText.kind("http") == "Remote server")
        #expect(ToolsText.kind("sse") == "Remote server")
        #expect(ToolsText.mode(ToolPick.ask) == "Ask me each time")
        #expect(ToolsText.mode(ToolPick.allow) == "Runs without asking")
        #expect(ToolsText.connected(4) == "4 connected")
    }

    @Test func switchingARowKeepsItsModeAndTheOthers() {
        let on = [ToolPick(name: "Orchard", mode: "allow"), ToolPick(name: "Atlas", mode: "ask")]
        #expect(ToolPicks.switched(on, "Notebook", on: true).map(\.name) == ["Orchard", "Atlas", "Notebook"])
        #expect(ToolPicks.switched(on, "Notebook", on: true).last?.mode == "ask", "a new one starts as Ask")
        #expect(ToolPicks.switched(on, "Orchard", on: false) == [ToolPick(name: "Atlas", mode: "ask")])
        #expect(ToolPicks.mode(on, "Atlas", "allow") == [ToolPick(name: "Orchard", mode: "allow"), ToolPick(name: "Atlas", mode: "allow")])
        #expect(ToolPicks.mode(on, "Notebook", "allow") == on, "a server that is off gains nothing from a mode")
    }

    @Test func theRulesLineShowsTheDryRunsCounts() throws {
        func preview(skills: Int, rules: Int) throws -> OwnerSetupPreview {
            let names = (0..<skills).map { "\"s\($0)\"" }.joined(separator: ",")
            return try HubJSON.decoder.decode(OwnerSetupPreview.self, from: Data(#"{"files":[],"skipped":[],"skills":[\#(names)],"rules":\#(rules),"claudeMd":true}"#.utf8))
        }
        #expect(ToolsText.rulesHelp(try preview(skills: 12, rules: 0)) == "12 skills · rules from your Claude setup")
        #expect(ToolsText.rulesHelp(try preview(skills: 1, rules: 1)) == "1 skill · 1 rule from your Claude setup")
        #expect(ToolsText.rulesHelp(try preview(skills: 12, rules: 3)) == "12 skills · 3 rules from your Claude setup")
        #expect(ToolsText.rulesHelp(nil).contains("~/.claude"))
    }

    private struct Refused: Error {}

    /// Two quick changes, the first refused: the screen goes back to the list the hub last confirmed, and the second
    /// (made on top of the refused one) is never sent.
    @MainActor
    @Test func aRefusedSaveRestoresTheLastConfirmedListAndDropsTheQueuedChange() async {
        let confirmed = [ToolPick(name: "Atlas", mode: "ask")]
        let sync = ToolPicksSync(picks: confirmed)
        var sent: [[ToolPick]] = []
        sync.send = { list in
            sent.append(list)
            throw Refused()
        }
        sync.change(ToolPicks.switched(sync.picks, "Orchard", on: true))
        sync.change(ToolPicks.switched(sync.picks, "Notebook", on: true))
        #expect(sync.picks.map(\.name) == ["Atlas", "Orchard", "Notebook"], "both show at once")
        await sync.settled()
        #expect(sent.count == 1, "the second was made on the refused one and is dropped")
        #expect(sync.picks == confirmed)
        #expect(sync.problem?.hasPrefix("Couldn't save") == true)
    }

    /// A save that succeeds becomes the confirmed list: a later refusal goes back to it, not to the start.
    @MainActor
    @Test func aRefusalGoesBackToTheListTheHubLastConfirmed() async {
        let sync = ToolPicksSync(picks: [])
        var calls = 0
        // The hub's reply to the first send differs from what was sent: a server no longer in his setup is left out.
        let reply = [ToolPick(name: "Atlas", mode: "ask")]
        sync.send = { _ in
            calls += 1
            if calls == 2 { throw Refused() }
            return reply
        }
        sync.change([ToolPick(name: "Atlas", mode: "ask"), ToolPick(name: "Gone", mode: "ask")])
        await sync.settled()
        #expect(sync.picks == reply, "the screen shows what the hub holds, not what was sent")
        sync.change([ToolPick(name: "Atlas", mode: "allow"), ToolPick(name: "Orchard", mode: "ask")])
        await sync.settled()
        #expect(sync.picks == reply, "the refusal restores the hub's reply, not the list sent before it")
    }

    @MainActor
    @Test func renderToolsAndRules() throws {
        guard let dir = ProcessInfo.processInfo.environment["HECATE_RENDER_DIR"] else { return }
        SharedTheme.appDefault = .hecate

        // Project Settings (the ship recipe sheet) with Connected tools above the recipe.
        let recipe = try HubJSON.decoder.decode(ShipRecipe.self, from: Data("""
        {"steps":["npm test","npm run build","./scripts/deploy.sh","git push"],"autoShip":false,"privacyCheck":"./scripts/privacy-check.sh --strict",
         "passEnv":[],"allowEmails":[],"updatedAt":null,"ships":[]}
        """.utf8))
        let picks = [ToolPick(name: "Orchard", mode: "ask"), ToolPick(name: "Notebook", mode: "ask"), ToolPick(name: "Atlas", mode: "ask")]
        let sheet = ShipRecipeSheetA(projectId: "kiln", projectName: "Kiln", preset: (recipe, ""), tools: ToolsPreset(servers: servers, picks: picks))
            .environment(HubStore(board: nil, inbox: []))
        try hosted(sheet, CGSize(width: 822, height: 590), "tools-mac", dir)

        // Settings, with the switch on and the dry run's lists beside it.
        let preview = try HubJSON.decoder.decode(OwnerSetupPreview.self, from: Data("""
        {"files":["CLAUDE.md","rules/style.md","skills/atlas/SKILL.md","skills/atlas/notes.md","skills/orchard/SKILL.md"],
         "skipped":[{"path":"rules/old.md","reason":"looks like it holds a secret"}],
         "skills":["atlas","orchard"],"rules":1,"claudeMd":true}
        """.utf8))
        let settings = fxStore(board: try fixtureBoard(), inbox: [])
        settings.ownerSetupPreview = preview
        settings.ownerSetupOn = true
        try hosted(UpdatesSettingsA().background(LookA.window).environment(settings), CGSize(width: 440, height: 662), "rules-mac", dir)
    }
#endif
