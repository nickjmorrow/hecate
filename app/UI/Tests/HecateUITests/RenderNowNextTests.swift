// Renders Now and Next from made-up projects (Kiln, Orchard, Lantern, Demo), to compare with the approved mocks: on the
// Mac the sidebar with Orchard's page and its Next cards, Kiln's page while it runs, and Lantern after a Start; on the
// iPhone (in a headless iOS Simulator) the chat list and Orchard's chat. Runs only when HECATE_RENDER_DIR names a folder.
import Foundation
import SharedUI
import SwiftUI
import Testing
@testable import HecateUI

@MainActor
private func nowNextStore() throws -> HubStore {
    try HubStore(board: fxNowNextBoard(), inbox: [fxKilnQuestion()], live: true, projectChats: fxNowNextChats())
}

#if os(macOS)
    @MainActor
    @Test func renderMacNowAndNext() throws {
        guard let dir = ProcessInfo.processInfo.environment["HECATE_RENDER_DIR"] else { return }
        SharedTheme.appDefault = .hecate
        let store = try nowNextStore()
        let size = CGSize(width: 1216, height: 640)
        func window(_ id: String, _ store: HubStore) -> some View {
            HStack(spacing: 0) {
                SidebarA(pick: .constant(.project(id)), selection: .constant([]), onNew: {})
                ConversationPane(projectID: id, back: {})
            }
            .environment(store).background(LookA.window)
        }
        try hosted(window("orchard", store), size, "nownext-mac-orchard", dir)
        try hosted(window("kiln", store), size, "nownext-mac-kiln", dir)
        // Lantern after he started its retry card: the hub offers it no more, and the chat shows what he started.
        var started = try fxNowNextBoard()
        started.projects[2].next = []
        let startedStore = try HubStore(board: started, inbox: [fxKilnQuestion()], live: true, projectChats: fxNowNextChats())
        try hosted(window("lantern", startedStore), size, "nownext-mac-lantern-started", dir)
        // Demo with one task, its worker folded (the default): the Now line says what it is on, though the worker repeats it.
        var demo = try fxNowNextBoard()
        demo.projects[3] = try fxBoard([fxNowNextProject("demo", "Demo", "working",
                                                         now: fxNow("now", "Write the demo script", from: "request", at: fxAgo(2), repeats: true),
                                                         agents: """
                                                         [{"chatId":"w-demo","projectId":"demo","title":"Write the demo script","kind":"build","state":"working","queued":false,
                                                           "chatState":"open","inPlace":false,"startedBy":"orchestrator","task":{"id":"t-demo","brief":"Write the demo script"},
                                                           "lastActiveAt":"\(fxAgo(1))","context":null,"landNote":null,"owns":[]}]
                                                         """, stateAt: fxAgo(2))]).projects[0]
        let demoStore = HubStore(board: demo, inbox: [], live: true)
        try hosted(SidebarA(pick: .constant(.tab(.orchestrator)), selection: .constant([]), onNew: {}).environment(demoStore).background(LookA.window),
                   CGSize(width: 260, height: 640), "nownext-mac-sidebar-demo-one-worker", dir)
        let board = try fxNowNextBoard()
        try hosted(ScrollView { BoardSections(board: board, selection: .constant(nil), compact: false) }.environment(store).background(LookA.window),
                   CGSize(width: 900, height: 620), "nownext-mac-board", dir)
    }
#endif

#if os(iOS)
    @MainActor
    @Test func renderPhoneNowAndNext() throws {
        guard let dir = ProcessInfo.processInfo.environment["HECATE_RENDER_DIR"] else { return }
        SharedTheme.appDefault = .hecate
        let store = try nowNextStore()
        let size = CGSize(width: 393, height: 852)
        try snapshot(PhoneChatsTab(path: .constant([])).environment(store).background(LookA.window), size, "nownext-iphone-list", dir)
        // A chat opens at its end: a little taller than the screen, so the whole card shows above the conversation.
        try snapshot(PushedForRender { PhoneProjectChat(projectID: "orchard") }.background(LookA.window).environment(store),
                     CGSize(width: 393, height: 920), "nownext-iphone-orchard", dir)
        try snapshot(PushedForRender { PhoneProjectChat(projectID: "kiln") }.background(LookA.window).environment(store), size, "nownext-iphone-kiln", dir)
    }
#endif
