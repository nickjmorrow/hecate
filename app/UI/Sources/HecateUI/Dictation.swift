import AVFoundation
import SharedUI
import Speech
import SwiftUI
#if os(macOS)
    import AppKit
#endif

    /// Speech into a message box, recognised on the device only: nothing he says leaves it. On the Mac he holds the
    /// right ⌥ key (or clicks the microphone) to talk; on iPhone he taps the microphone. The words appear in the box as he
    /// speaks and stay there for him to edit and send.
    @MainActor @Observable
    public final class Dictation {
        public enum State: Equatable {
            case idle
            case listening
            /// Released: waiting briefly for the recogniser's last words.
            case finishing
        }

        /// Set only here (and by the tests, which can't open a microphone).
        public internal(set) var state: State = .idle
        /// Why it can't listen, in words he can act on; cleared when it next starts.
        public private(set) var problem: String?
        /// A neutral note (permission just given, nothing heard); cleared when it next starts.
        public private(set) var notice: String?

        private var recognizer: SFSpeechRecognizer?
        private var engine: AVAudioEngine?
        private var request: SFSpeechAudioBufferRecognitionRequest?
        private var task: SFSpeechRecognitionTask?
        private var base = ""
        /// The box's text as dictation last wrote it: if the box no longer says this, he has typed, edited or sent.
        private var written = ""
        private var heardAnything = false
        private var read: (() -> String)?
        private var write: ((String) -> Void)?
        /// Bumped on every start, so a late result from an earlier take is ignored.
        private var take = 0
        /// The iPhone's audio interruptions (a call, Siri, another app taking the microphone) while it listens.
        private var interruptions: NSObjectProtocol?

        /// The longest one take may listen, in case a key release is never seen.
        private static let longestTake: Duration = .seconds(120)
        private static let finishWait: Duration = .seconds(2)

        public init() {}

        public var isActive: Bool { state != .idle }

        /// Shown as listening while the system asks for a permission, before the microphone is open.
        public var isAsking: Bool { state == .listening && engine == nil }

        // Whether the take that asked for the permissions listens once they are given. On the Mac the prompts took the
        // keyboard, so the right ⌥ key's release was never seen: it doesn't (he presses again). On iPhone a tap has no
        // release to miss: the first tap after allowing listens.
        #if os(macOS)
            public static let listensAfterAsking = false
        #else
            public static let listensAfterAsking = true
        #endif

        /// Whether leaving the foreground ends a take: the iPhone stops its audio when the app isn't active, so a take
        /// would show Listening with a dead engine. Not while the permission prompt itself made the app inactive.
        public nonisolated static func endsOnLeaving(active: Bool, asking: Bool) -> Bool { !active && !asking }

        /// The box's text with what he said added after it, on the same line with one space.
        public nonisolated static func merge(_ base: String, _ spoken: String) -> String {
            let said = spoken.trimmingCharacters(in: .whitespacesAndNewlines)
            if said.isEmpty { return base }
            if base.isEmpty || base.last?.isWhitespace == true { return base + said }
            return base + " " + said
        }

        /// The box's next text for words just heard, or nil when he has changed the box since dictation last wrote
        /// it (typed, edited or sent): then dictation stops and his text stands.
        public nonisolated static func next(box: String, written: String, base: String, words: String) -> String? {
            box == written ? merge(base, words) : nil
        }

        /// Starts listening. `read` gives the box's text now; `write` replaces it.
        public func start(read: @escaping () -> String, write: @escaping (String) -> Void) async {
            #if os(macOS)
                Speaker.shared.stop() // the microphone would hear it
            #endif
            // A new press while the last take is finishing: keep what it heard and start afresh.
            if state == .finishing {
                task?.cancel()
                finish()
            }
            guard state == .idle else { return }
            problem = nil
            notice = nil
            take += 1
            let thisTake = take
            state = .listening // shown at once; refused below if a permission or the recogniser is missing
            let askingNow = SFSpeechRecognizer.authorizationStatus() == .notDetermined
                || AVCaptureDevice.authorizationStatus(for: .audio) == .notDetermined
            guard await Self.allowed() else {
                fail(Words.notAllowed)
                return
            }
            if askingNow, !Self.listensAfterAsking {
                // The permission prompts took the keyboard, so the key's release was never seen: don't listen now.
                notice = Words.allowed
                if take == thisTake, state == .listening { finish() }
                return
            }
            guard take == thisTake, state == .listening else { return } // released before the permission came back
            guard let recognizer = SFSpeechRecognizer(), recognizer.isAvailable else {
                fail("Speech recognition isn't available for your language on this \(Words.device).")
                return
            }
            guard recognizer.supportsOnDeviceRecognition else {
                fail(Words.noOnDevice)
                return
            }
            #if os(iOS)
                // The iPhone shares its audio: take the microphone for this take (other audio ducks), give it back after.
                do {
                    let session = AVAudioSession.sharedInstance()
                    try session.setCategory(.record, mode: .measurement, options: .duckOthers)
                    try session.setActive(true, options: .notifyOthersOnDeactivation)
                } catch {
                    fail("The microphone couldn't start: \(error.localizedDescription)")
                    return
                }
                // A call or another app took the audio: the engine is stopped under it, so the take ends now.
                interruptions = NotificationCenter.default.addObserver(forName: AVAudioSession.interruptionNotification, object: nil, queue: .main) { [weak self] note in
                    let began = (note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt) == AVAudioSession.InterruptionType.began.rawValue
                    MainActor.assumeIsolated {
                        guard began, let self, self.take == thisTake else { return }
                        self.end()
                    }
                }
            #endif
            let request = SFSpeechAudioBufferRecognitionRequest()
            request.requiresOnDeviceRecognition = true
            request.shouldReportPartialResults = true
            request.addsPunctuation = true
            let engine = AVAudioEngine()
            let input = engine.inputNode
            let format = input.outputFormat(forBus: 0)
            guard format.channelCount > 0 else {
                fail("No microphone found.")
                return
            }
            input.installTap(onBus: 0, bufferSize: 1024, format: format, block: Self.feeding(request))
            do {
                engine.prepare()
                try engine.start()
            } catch {
                input.removeTap(onBus: 0)
                fail("The microphone couldn't start: \(error.localizedDescription)")
                return
            }
            self.recognizer = recognizer
            self.engine = engine
            self.request = request
            base = read()
            written = base
            heardAnything = false
            self.read = read
            self.write = write
            task = recognizer.recognitionTask(with: request, resultHandler: Self.reporting(to: self, take: thisTake))
            Task { @MainActor [weak self] in
                try? await Task.sleep(for: Self.longestTake)
                guard let self, take == thisTake else { return }
                stop()
            }
        }

        /// He let go: stop the microphone and keep the last words the recogniser gives within a moment.
        public func stop() {
            guard state == .listening else { return }
            guard engine != nil else {
                // Still waiting on a permission: nothing was heard.
                state = .idle
                return
            }
            stopAudio()
            request?.endAudio()
            state = .finishing
            let thisTake = take
            Task { @MainActor [weak self] in
                try? await Task.sleep(for: Self.finishWait)
                guard let self, take == thisTake, state == .finishing else { return }
                task?.finish()
                finish()
            }
        }

        /// Ends a take at once, keeping the words already in the box and waiting for no more: he sent the message, the
        /// app left the foreground, or the audio was taken. Nothing when idle.
        public func end() {
            guard state != .idle else { return }
            task?.cancel()
            finish()
        }

        /// The audio tap runs on the audio thread: it touches only the request.
        private nonisolated static func feeding(_ request: SFSpeechAudioBufferRecognitionRequest) -> AVAudioNodeTapBlock {
            { buffer, _ in request.append(buffer) }
        }

        /// The recogniser calls back on its own queue: copy out the plain values and hop to the main actor.
        private nonisolated static func reporting(to dictation: Dictation, take: Int) -> (SFSpeechRecognitionResult?, Error?) -> Void {
            { [weak dictation] result, error in
                let words = result?.bestTranscription.formattedString
                let isFinal = result?.isFinal ?? false
                let failed = error != nil
                Task { @MainActor in dictation?.heard(words, final: isFinal, failed: failed, take: take) }
            }
        }

        private func heard(_ words: String?, final: Bool, failed: Bool, take thisTake: Int) {
            guard thisTake == take, state != .idle, let read, let write else { return }
            if let words {
                guard let text = Self.next(box: read(), written: written, base: base, words: words) else {
                    // He typed, edited or sent while it was listening: his text stands.
                    task?.cancel()
                    finish()
                    return
                }
                if !words.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { heardAnything = true }
                write(text)
                written = text
            }
            if final || failed {
                if !heardAnything { notice = Words.heardNothing }
                finish()
            }
        }

        private func finish() {
            stopAudio()
            #if os(iOS)
                if let interruptions { NotificationCenter.default.removeObserver(interruptions) }
                interruptions = nil
                try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
            #endif
            task = nil
            request = nil
            recognizer = nil
            read = nil
            write = nil
            state = .idle
        }

        private func fail(_ why: String) {
            problem = why
            finish()
        }

        private func stopAudio() {
            guard let engine else { return }
            engine.stop()
            engine.inputNode.removeTap(onBus: 0)
            self.engine = nil
        }

        /// The callback runs off the main thread: built outside the main actor.
        private nonisolated static func askSpeech(_ done: CheckedContinuation<Bool, Never>) {
            SFSpeechRecognizer.requestAuthorization { done.resume(returning: $0 == .authorized) }
        }

        /// Asks for the microphone and speech recognition the first time; the system remembers his answer.
        private static func allowed() async -> Bool {
            let speech: Bool = await withCheckedContinuation(askSpeech)
            guard speech else { return false }
            return await AVCaptureDevice.requestAccess(for: .audio)
        }

        /// What it says, in the words of the device he is holding: where its settings are and how he talks.
        enum Words {
            #if os(macOS)
                static let device = "Mac"
                static let notAllowed = "Hecate can't hear you yet: allow Microphone and Speech Recognition for Hecate in System Settings › Privacy & Security."
                static let allowed = "Allowed. Hold the right ⌥ key, or click the microphone, to talk."
                static let noOnDevice = "On-device recognition isn't installed: turn on Dictation in System Settings › Keyboard once to download it."
                static let heardNothing = "Didn't catch anything. Hold the key and speak, then let go."
            #else
                static let device = "iPhone"
                static let notAllowed = "Hecate can't hear you yet: allow Microphone and Speech Recognition for Hecate in Settings › Privacy & Security."
                static let allowed = "Allowed. Tap the microphone to talk."
                static let noOnDevice = "On-device recognition isn't installed: turn on Dictation in Settings › General › Keyboard once to download it."
                static let heardNothing = "Didn't catch anything. Tap the microphone and speak."
            #endif
        }
    }

#if os(macOS)
    /// Holding the right ⌥ key talks into the box while this view is on screen; letting go stops. A short hold, or ⌥
    /// used with another key to type a character, doesn't start it (and another key stops it). Leaving the app stops it.
    struct PushToTalk: ViewModifier {
        let dictation: Dictation
        @Binding var draft: String
        @State private var monitor: Any?
        @State private var resign: NSObjectProtocol?
        @State private var pending: Task<Void, Never>?
        @State private var held = false

        private static let holdBeforeListening: Duration = .milliseconds(250)

        /// Whether the right ⌥ key is down, from the device-dependent bit macOS keeps for it (NX_DEVICERALTKEYMASK), so
        /// the left ⌥ held at the same time doesn't hide its release.
        static func rightOptionDown(_ flags: NSEvent.ModifierFlags) -> Bool {
            flags.rawValue & 0x40 != 0
        }

        func body(content: Content) -> some View {
            content
                .onAppear { install() }
                .onDisappear { remove() }
        }

        private func install() {
            guard monitor == nil else { return }
            monitor = NSEvent.addLocalMonitorForEvents(matching: [.flagsChanged, .keyDown]) { event in
                handle(event)
                return event
            }
            // A release while another app is in front is never seen: stop when Hecate stops being in front.
            resign = NotificationCenter.default.addObserver(forName: NSApplication.didResignActiveNotification, object: nil, queue: .main) { _ in
                MainActor.assumeIsolated { letGo(always: true) }
            }
        }

        private func remove() {
            if let monitor { NSEvent.removeMonitor(monitor) }
            if let resign { NotificationCenter.default.removeObserver(resign) }
            monitor = nil
            resign = nil
            letGo(always: true)
        }

        /// Stops a take the key started; `always` also stops one the microphone button started (the box is going away,
        /// or Hecate is no longer in front).
        private func letGo(always: Bool = false) {
            pending?.cancel()
            pending = nil
            if held || always { dictation.stop() }
            held = false
        }

        private func handle(_ event: NSEvent) {
            if event.type == .keyDown {
                // ⌥ is being used to type a character: don't start listening, and stop if it had started.
                if held { letGo() }
                return
            }
            let down = Self.rightOptionDown(event.modifierFlags)
            guard down != held else { return }
            if down {
                held = true
                pending?.cancel()
                pending = Task { @MainActor in
                    try? await Task.sleep(for: Self.holdBeforeListening)
                    guard !Task.isCancelled, held else { return }
                    await dictation.start(read: { draft }, write: { draft = $0 })
                }
            } else {
                letGo()
            }
        }
    }

#endif

    /// One line under the box when it can't listen, or a note about it. While it listens, the box's own Listening pill says so.
    struct DictationStatus: View {
        let dictation: Dictation

        var body: some View {
            if let problem = dictation.problem {
                Label(problem, systemImage: "mic.slash").textRole(.fine).foregroundStyle(ThemeColor.warning)
            } else if let notice = dictation.notice {
                Label(notice, systemImage: "mic").textRole(.fine).foregroundStyle(ThemeColor.dim)
            }
        }
    }

#if os(macOS)
    extension View {
        func pushToTalk(_ dictation: Dictation, draft: Binding<String>) -> some View {
            modifier(PushToTalk(dictation: dictation, draft: draft))
        }
    }
#endif
