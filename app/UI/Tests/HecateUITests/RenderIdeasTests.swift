// Renders the Ideas page from made-up ideas (Kiln, Orchard, Lantern) to PNGs, to compare with the approved mocks
// (ideas-mac.png, ideas-iphone.png): the Mac page with its sidebar, the Mac empty state, and on the iPhone (in a headless
// iOS Simulator, at real Dynamic Type) the list and the empty state. Runs only when HECATE_RENDER_DIR names a folder.
import Foundation
import SharedUI
import SwiftUI
import Testing
@testable import HecateUI

#if os(macOS)
    @MainActor
    @Test func renderMacIdeas() throws {
        guard let dir = ProcessInfo.processInfo.environment["HECATE_RENDER_DIR"] else { return }
        SharedTheme.appDefault = .hecate
        let board = try fxNowNextBoard()
        let size = CGSize(width: 1280, height: 700)
        func window(_ store: HubStore) -> some View {
            HStack(spacing: 0) {
                SidebarA(pick: .constant(.tab(.ideas)), selection: .constant([]), onNew: {})
                IdeasScreen()
            }
            .environment(store).background(LookA.window)
        }
        try hosted(window(HubStore(board: board, inbox: [], live: true, ideas: fxIdeas())), size, "ideas-mac", dir)
        try hosted(window(HubStore(board: board, inbox: [], live: true, ideas: [])), size, "ideas-mac-empty", dir)
        let note = HubStore.IdeaNote(text: "Approved. It is on Kiln's Next list.", failed: false)
        try hosted(window(HubStore(board: board, inbox: [], live: true, ideas: fxIdeas(), ideaNote: note)), size, "ideas-mac-approved", dir)
    }
#endif

#if os(iOS)
    @MainActor
    @Test func renderPhoneIdeas() throws {
        guard let dir = ProcessInfo.processInfo.environment["HECATE_RENDER_DIR"] else { return }
        SharedTheme.appDefault = .hecate
        let board = try fxNowNextBoard()
        let size = CGSize(width: 393, height: 852)
        let full = try HubStore(board: board, inbox: [], live: true, ideas: fxIdeas())
        try snapshot(PushedForRender { IdeasScreen(compact: true) }.background(LookA.window).environment(full), size, "ideas-iphone", dir)
        let empty = HubStore(board: board, inbox: [], live: true, ideas: [])
        try snapshot(PushedForRender { IdeasScreen(compact: true) }.background(LookA.window).environment(empty), size, "ideas-iphone-empty", dir)
        let note = HubStore.IdeaNote(text: "Dismissed. It will not be suggested again.", failed: false)
        let answered = try HubStore(board: board, inbox: [], live: true, ideas: fxIdeas(), ideaNote: note)
        try snapshot(PushedForRender { IdeasScreen(compact: true) }.background(LookA.window).environment(answered), size, "ideas-iphone-dismissed", dir)
    }
#endif
