import SharedUI
import SwiftUI
#if os(macOS)
    import AppKit
#else
    import UIKit
#endif

/// What an unpaired app shows: how to pair it, with the command in a code block and a Copy button, on the window's own
/// surface (the screen paints none of its own).
struct PairScreenA: View {
    /// Why the last pairing link failed, if one did.
    var problem: String?

    /// The command to run on the Mac that runs the hub.
    static let command = "bin/hecate pair <device name>"
    @State private var copied = false

    var body: some View {
        VStack(spacing: 6) {
            Image(systemName: "link").font(LookA.glyph(30)).foregroundStyle(LookA.muted).padding(.bottom, 6).accessibilityHidden(true)
            Text("Pair with your hub").lookAText(15, .semibold, line: 22).foregroundStyle(LookA.ink).accessibilityAddTraits(.isHeader)
            if let problem {
                Text(problem).lookAText(13, line: 19).foregroundStyle(LookA.failed).multilineTextAlignment(.center).frame(maxWidth: 420)
            }
            Text("On the Mac that runs the hub, run this command, then open the hecate:// link it prints on this device.")
                .lookAText(13, line: 19).foregroundStyle(LookA.secondary).multilineTextAlignment(.center)
                .frame(maxWidth: 420)
            HStack(spacing: 10) {
                Text(Self.command).font(LookA.mono(12.5)).foregroundStyle(LookA.ink).textSelection(.enabled).lineLimit(2)
                Spacer(minLength: 0)
                Button(copied ? "Copied" : "Copy") { copy() }
                    .buttonStyle(SmallButtonA(kind: .secondary))
                    .accessibilityHint("Copies the pairing command")
            }
            .padding(.horizontal, 12).padding(.vertical, 10)
            .background(LookA.input, in: RoundedRectangle(cornerRadius: LookA.smallRadius, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: LookA.smallRadius, style: .continuous).strokeBorder(LookA.inputBorder))
            .frame(maxWidth: 420)
            .padding(.top, 8)
        }
        .padding(24)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(LookA.window, ignoresSafeAreaEdges: .all)
        .accessibilityElement(children: .contain)
    }

    private func copy() {
        #if os(macOS)
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString(Self.command, forType: .string)
        #else
            UIPasteboard.general.string = Self.command
        #endif
        copied = true
        Task {
            try? await Task.sleep(for: .seconds(2))
            copied = false
        }
    }
}
