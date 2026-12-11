#if os(macOS)
    import AVFoundation
    import SharedUI
    import SwiftUI

    /// The orchestrator's replies read aloud on this Mac, with the system's voice (nothing leaves the Mac). Off until he
    /// turns it on; then each new reply is read as it arrives, one after another. He cuts it off with Stop in the
    /// header, Esc in the message box, by sending a message, or by starting to talk (the microphone would hear it).
    @MainActor @Observable
    final class Speaker: NSObject, AVSpeechSynthesizerDelegate {
        static let shared = Speaker()

        /// Kept across launches.
        var isOn: Bool = UserDefaults.standard.bool(forKey: Speaker.key) {
            didSet {
                UserDefaults.standard.set(isOn, forKey: Self.key)
                if !isOn { stop() }
            }
        }

        private(set) var isSpeaking = false
        /// The newest reply he has seen or heard: anything older is never read, so turning it on doesn't read history.
        private var lastSeen: String?
        private let synthesizer = AVSpeechSynthesizer()
        private static let key = "readRepliesAloud"

        override private init() {
            super.init()
            synthesizer.delegate = self
        }

        /// The conversation changed: read the replies that came after the last one seen, if he has it on.
        func heard(_ chat: [ChatMessage]) {
            let fresh = Self.toRead(chat, after: lastSeen)
            lastSeen = chat.last?.id ?? lastSeen
            guard isOn else { return }
            // An empty utterance may never call the delegate back, which would leave "Stop reading" up.
            for text in fresh.map({ Self.plain($0.text) }) where !text.isEmpty {
                synthesizer.speak(AVSpeechUtterance(string: text))
                isSpeaking = true
            }
        }

        /// Stops at once, dropping anything queued.
        func stop() {
            guard synthesizer.isSpeaking || isSpeaking else { return }
            synthesizer.stopSpeaking(at: .immediate)
            isSpeaking = false
        }

        /// Read the synthesizer once back on the main actor: a late callback from a stopped reply must not hide Stop
        /// while a newer one is being read.
        nonisolated func speechSynthesizer(_: AVSpeechSynthesizer, didFinish _: AVSpeechUtterance) {
            Task { @MainActor in self.isSpeaking = self.synthesizer.isSpeaking }
        }

        nonisolated func speechSynthesizer(_: AVSpeechSynthesizer, didCancel _: AVSpeechUtterance) {
            Task { @MainActor in self.isSpeaking = self.synthesizer.isSpeaking }
        }

        /// The orchestrator's replies after `last` (his own messages and its steps are never read). With no `last` (the app just
        /// opened), nothing: what was already there is history.
        nonisolated static func toRead(_ chat: [ChatMessage], after last: String?) -> [ChatMessage] {
            guard let last, let i = chat.lastIndex(where: { $0.id == last }) else { return [] }
            return chat[(i + 1)...].filter { !$0.isOwner && !$0.isStep && !$0.isSuggestion }
        }

        /// A reply as it should sound: markdown's marks, code fences and link targets left out.
        nonisolated static func plain(_ markdown: String) -> String {
            let lines = markdown.split(separator: "\n", omittingEmptySubsequences: false).filter { !$0.hasPrefix("```") }
            var text = lines.map { line in
                var l = Substring(line).drop { $0 == " " }
                for bullet in ["- ", "* ", "> "] where l.hasPrefix(bullet) {
                    l = l.dropFirst(bullet.count)
                }
                while l.hasPrefix("#") {
                    l = l.dropFirst()
                }
                return String(l).trimmingCharacters(in: .whitespaces)
            }.joined(separator: "\n")
            text = text.replacingOccurrences(of: #"\[([^\]]+)\]\([^)]*\)"#, with: "$1", options: .regularExpression)
            for mark in ["**", "__", "`"] {
                text = text.replacingOccurrences(of: mark, with: "")
            }
            return text.trimmingCharacters(in: .whitespacesAndNewlines)
        }
    }

    /// The header's read-aloud control: Stop while it speaks, else a toggle.
    struct SpeakerToggle: View {
        @State private var speaker = Speaker.shared

        var body: some View {
            if speaker.isSpeaking {
                Button { speaker.stop() } label: {
                    HStack(spacing: 6) {
                        Image(systemName: "speaker.wave.2.fill").font(LookA.icon(11))
                        Text("Stop reading")
                    }
                }
                .buttonStyle(.plain)
                .foregroundStyle(LookA.ink)
                .help("Stop reading aloud (or Esc in the message box)")
            } else {
                Button { speaker.isOn.toggle() } label: {
                    Image(systemName: speaker.isOn ? "speaker.wave.2" : "speaker.slash").font(LookA.icon(12))
                        .frame(width: 20, height: 20)
                        .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .foregroundStyle(speaker.isOn ? LookA.ink : LookA.muted)
                .help(speaker.isOn ? "Replies are read aloud: click to turn off" : "Read replies aloud")
                .accessibilityLabel("Read replies aloud")
                .accessibilityValue(speaker.isOn ? "On" : "Off")
            }
        }
    }
#endif
