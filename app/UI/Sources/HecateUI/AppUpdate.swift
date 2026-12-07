#if os(macOS)
    import AppKit
    import CoreGraphics
    import Observation
    import os

    /// A new build waiting beside the running app. app/scripts/build-mac.sh never replaces a running Hecate: it
    /// stages the new copy as `.Hecate.app.staged` next to it. The app notices and, unless he turned automatic reload
    /// off, swaps it in on its own once he isn't in the middle of something (AppActivity), coming back to the same
    /// screen and place (Place). "New version ready" stays as the way to do it by hand; quitting or the next launch
    /// also swaps it in.
    ///
    /// The copy it replaces is kept as `.Hecate.app.previous` until the new one has run for a few seconds. A new copy
    /// that doesn't get that far goes back to the previous one: at its next launch (it finds its probation marker
    /// from a launch that never got healthy), or from the small watcher that opened it (it isn't running and the
    /// previous copy is still there). The previous copy then tells the hub, which puts a note in the inbox.
    @MainActor @Observable public final class AppUpdate {
        public static let shared = AppUpdate(app: Bundle.main.bundleURL)
        nonisolated static let log = Logger(subsystem: "hecate", category: "update")

        /// The quiet line the sidebar foot and the menu bar menu show while one is ready.
        public static let line = "New version ready: restart to load it"

        /// Whether a complete new build is staged beside this copy.
        public private(set) var ready = false
        /// His setting (from the hub, kept here too so a launch with the hub down still honours it): swap it in on
        /// its own when he's idle.
        var autoReload = UserDefaults.standard.object(forKey: AppUpdate.autoReloadKey) as? Bool ?? true {
            didSet { UserDefaults.standard.set(autoReload, forKey: Self.autoReloadKey) }
        }
        static let autoReloadKey = "hecate.autoReload"
        /// The hub, for the notes this copy owes it (set by the store once it has refreshed).
        @ObservationIgnored var client: HubClient?

        let app: URL
        private var timer: Timer?
        private static let checkEvery: TimeInterval = 15
        /// How long he must have left the keyboard and mouse alone while Hecate is in front.
        nonisolated static let quietFor: TimeInterval = 120
        /// How long a new copy runs before it counts as healthy and the previous copy goes.
        private static let healthyAfter: TimeInterval = 8

        init(app: URL) {
            self.app = app
        }

        // MARK: Files beside the app

        nonisolated static func sibling(_ app: URL, _ suffix: String) -> URL {
            app.deletingLastPathComponent().appendingPathComponent(".\(app.lastPathComponent).\(suffix)")
        }

        /// Where build-mac.sh stages a new build of this copy.
        nonisolated static func staged(for app: URL) -> URL { sibling(app, "staged") }
        /// The copy a swap replaced, kept until the new one is healthy.
        nonisolated static func previous(for app: URL) -> URL { sibling(app, "previous") }
        /// "staged" after a swap, "launched" once the new copy has started; gone once it is healthy.
        nonisolated static func probation(for app: URL) -> URL { sibling(app, "probation") }
        /// Left by a rollback for the previous copy to report: the failed build's commit, then why.
        nonisolated static func rolledBack(for app: URL) -> URL { sibling(app, "rolledback") }
        /// While this file exists, automatic reload waits (a manual hold).
        nonisolated static func hold(for app: URL) -> URL { sibling(app, "hold") }

        /// A staged bundle counts only once it is whole (the script renames it into place last).
        nonisolated static func isComplete(_ bundle: URL) -> Bool {
            let fm = FileManager.default
            return fm.fileExists(atPath: bundle.appendingPathComponent("Contents/Info.plist").path)
                && fm.isExecutableFile(atPath: bundle.appendingPathComponent("Contents/MacOS/Hecate").path)
        }

        /// The commit a build was made from (build-mac.sh writes it into Info.plist), if it says.
        nonisolated static func commit(of bundle: URL) -> String? {
            let plist = NSDictionary(contentsOf: bundle.appendingPathComponent("Contents/Info.plist"))
            guard let sha = plist?["HecateCommit"] as? String, sha.count >= 7, sha.allSatisfy(\.isHexDigit) else { return nil }
            return sha
        }

        // MARK: Swapping

        /// Puts the staged build in this copy's place, keeping this copy as the previous one. Returns whether it did;
        /// on a failure the old copy stays.
        @discardableResult
        nonisolated static func swapIn(_ app: URL) -> Bool {
            let staged = staged(for: app)
            guard isComplete(staged) else { return false }
            let fm = FileManager.default
            let previous = previous(for: app)
            try? fm.removeItem(at: previous)
            do {
                try fm.moveItem(at: app, to: previous)
            } catch {
                return false
            }
            do {
                try fm.moveItem(at: staged, to: app)
            } catch {
                try? fm.moveItem(at: previous, to: app)
                return false
            }
            try? "staged".write(to: probation(for: app), atomically: true, encoding: .utf8)
            return true
        }

        /// Puts the previous copy back after this one failed, and leaves word for it to report.
        nonisolated static func rollBack(_ app: URL, why: String) -> Bool {
            let fm = FileManager.default
            let previous = previous(for: app)
            guard isComplete(previous) else { return false }
            let failed = commit(of: app) ?? "unknown"
            let bad = sibling(app, "bad")
            try? fm.removeItem(at: bad)
            do {
                try fm.moveItem(at: app, to: bad)
                try fm.moveItem(at: previous, to: app)
            } catch {
                return false
            }
            try? fm.removeItem(at: bad)
            try? fm.removeItem(at: probation(for: app))
            try? "\(failed)\n\(why)\n".write(to: rolledBack(for: app), atomically: true, encoding: .utf8)
            return true
        }

        /// At launch, before any window: a copy whose last launch never got healthy goes back to the previous one; a
        /// staged build replaces this copy. Returns whether this process should end at once (another copy opens).
        public nonisolated static func takeStagedAtLaunch() -> Bool {
            let app = Bundle.main.bundleURL
            // Another copy of this same app is running: its bundle isn't moved from under it; that copy swaps on quit.
            guard !otherCopyRunning(app) else { return false }
            let probation = probation(for: app)
            let state = (try? String(contentsOf: probation, encoding: .utf8))?.trimmingCharacters(in: .whitespacesAndNewlines)
            if state == "launched", rollBack(app, why: "it closed before it was ready") {
                relaunch(app, background: false, watch: false)
                return true
            }
            if state == "staged" { try? "launched".write(to: probation, atomically: true, encoding: .utf8) }
            guard swapIn(app) else { return false }
            relaunch(app, background: false, watch: true)
            return true
        }

        nonisolated static func otherCopyRunning(_ app: URL) -> Bool {
            let me = getpid()
            return NSWorkspace.shared.runningApplications.contains {
                $0.processIdentifier != me && $0.bundleURL?.resolvingSymlinksInPath().path == app.resolvingSymlinksInPath().path
            }
        }

        // MARK: Running

        /// Watches for a staged build, swaps one in when he's idle or when the app quits, and marks this copy healthy.
        public func start() {
            guard timer == nil else { return }
            check()
            timer = Timer.scheduledTimer(withTimeInterval: Self.checkEvery, repeats: true) { _ in
                MainActor.assumeIsolated { AppUpdate.shared.tick() }
            }
            Timer.scheduledTimer(withTimeInterval: Self.healthyAfter, repeats: false) { _ in
                MainActor.assumeIsolated { AppUpdate.shared.healthy() }
            }
            NotificationCenter.default.addObserver(forName: NSApplication.willTerminateNotification, object: nil, queue: nil) { [app] _ in
                // Only now, as it quits: the running copy is never moved while it can still go on running.
                // A copy he quits on purpose before its probation is up still counted as working: keep it.
                MainActor.assumeIsolated { AppUpdate.shared.keepThisCopy() }
                let (restart, background) = MainActor.assumeIsolated { (AppUpdate.shared.restartAfterQuit, AppUpdate.shared.background) }
                if Self.swapIn(app), restart { Self.relaunch(app, background: background, watch: true) }
            }
        }

        func check() {
            let now = Self.isComplete(Self.staged(for: app))
            if now != ready { ready = now }
        }

        private func tick() {
            check()
            let sheet = NSApp.modalWindow != nil || NSApp.windows.contains { $0.attachedSheet != nil }
            let idle = CGEventSource.secondsSinceLastEventType(.combinedSessionState, eventType: CGEventType(rawValue: ~0)!)
            let held = FileManager.default.fileExists(atPath: Self.hold(for: app).path)
            if Self.mayReload(ready: ready, on: autoReload, held: held, busy: !AppActivity.shared.marks.isEmpty, sheet: sheet,
                              active: NSApp.isActive, idleSeconds: idle) {
                reloadNow()
            }
        }

        /// Whether to swap the staged build in now: one is ready, he hasn't turned it off, nothing holds it (a draft,
        /// dictation, an answer half-picked, a sheet), and he isn't using Hecate: it's in the background, or he hasn't
        /// touched the keyboard or mouse for `quietFor`.
        nonisolated static func mayReload(ready: Bool, on: Bool, held: Bool, busy: Bool, sheet: Bool, active: Bool, idleSeconds: TimeInterval) -> Bool {
            ready && on && !held && !busy && !sheet && (!active || idleSeconds >= quietFor)
        }

        /// The previous copy goes: this one has run long enough, or quit normally.
        private func keepThisCopy() {
            let fm = FileManager.default
            guard fm.fileExists(atPath: Self.probation(for: app).path) else { return }
            try? fm.removeItem(at: Self.probation(for: app))
            try? fm.removeItem(at: Self.previous(for: app))
        }

        /// This copy has run long enough: the previous one goes, and the hub hears what moved.
        private func healthy() {
            let fm = FileManager.default
            keepThisCopy()
            let mine = Self.commit(of: app)
            if let text = try? String(contentsOf: Self.rolledBack(for: app), encoding: .utf8) {
                try? fm.removeItem(at: Self.rolledBack(for: app))
                let lines = text.split(separator: "\n", omittingEmptySubsequences: false).map(String.init)
                if let failed = lines.first, failed.count >= 7, failed.allSatisfy(\.isHexDigit) {
                    pending.append(Note(from: mine, to: failed, outcome: .rolledBack, reason: lines.dropFirst().first))
                }
            }
            let key = "hecate.appCommit"
            let before = UserDefaults.standard.string(forKey: key)
            if let mine, let before, before != mine, pending.isEmpty {
                pending.append(Note(from: before, to: mine, outcome: .updated, reason: nil))
            }
            if let mine { UserDefaults.standard.set(mine, forKey: key) }
            if let client { Task { await sendNote(client) } }
        }

        private struct Note {
            let from: String?
            let to: String
            let outcome: UpdateNote.Outcome
            let reason: String?
        }

        /// Notes for the hub, sent once it answers.
        private var pending: [Note] = []
        private var sendingNotes = false

        func sendNote(_ client: HubClient) async {
            self.client = client
            guard !pending.isEmpty, !sendingNotes else { return }
            sendingNotes = true
            defer { sendingNotes = false }
            while let n = pending.first {
                do {
                    try await client.reportAppUpdate(from: n.from, to: n.to, outcome: n.outcome, reason: n.reason)
                } catch {
                    Self.log.error("could not leave the update note: \(error.localizedDescription, privacy: .public)")
                    return
                }
                pending.removeFirst()
            }
        }

        /// Set by "Restart" or an automatic reload: the quit that follows swaps the new build in and opens it.
        private var restartAfterQuit = false
        /// Reopened without coming to the front (it was in the background).
        private var background = false

        /// "Restart": this copy quits; as it goes, the new build goes in and starts.
        public func restartNow() {
            check()
            guard ready else { return }
            restartAfterQuit = true
            NSApp.terminate(nil)
        }

        /// The automatic reload: the same as Restart, after keeping his place, and behind other apps if it was.
        func reloadNow() {
            Place.shared.keepForReload()
            Self.log.notice("reloading onto the staged build; kept \(Place.shared.pick ?? "no screen", privacy: .public)")
            background = !NSApp.isActive
            restartNow()
        }

        /// Opens a fresh copy of the app at `app` once this one has gone, with the same launch arguments. With
        /// `watch`, it then waits for the new copy to get healthy (the previous copy goes); if the new copy isn't
        /// running and the previous one is still there, it puts the previous one back and opens that instead.
        nonisolated static func relaunch(_ app: URL, background: Bool, watch: Bool) {
            let p = Process()
            p.executableURL = URL(fileURLWithPath: "/bin/sh")
            var open = ["-n"]
            if background { open.append("-g") }
            // A stand-in copy keeps its own preferences folder.
            if let fixed = ProcessInfo.processInfo.environment["CFFIXED_USER_HOME"] { open += ["--env", "CFFIXED_USER_HOME=\(fixed)"] }
            let script = """
            pid="$1"; app="$2"; prev="$3"; probation="$4"; note="$5"; watch="$6"; shift 6
            trap '' HUP TERM INT PIPE
            log="$(dirname "$app")/.$(basename "$app").watch.log"
            say() { echo "$(date -u +%FT%TZ) $*" >> "$log"; }
            while kill -0 "$pid" 2>/dev/null; do sleep 0.2; done
            say "opening the new copy"
            /usr/bin/open "$@"
            [ "$watch" = 1 ] || exit 0
            say "watching for it to get healthy"
            i=0
            while [ $i -lt 45 ]; do
              [ -e "$prev" ] || { say "healthy"; exit 0; }
              sleep 1; i=$((i+1))
            done
            # Only a process whose executable is this copy's (a command line that merely names the path doesn't count).
            /bin/ps -axo comm= | /usr/bin/grep -qxF "$app/Contents/MacOS/Hecate" && { say "running, left alone"; exit 0; }
            say "the new copy is not running: going back to the previous one"
            failed="$(/usr/libexec/PlistBuddy -c 'Print :HecateCommit' "$app/Contents/Info.plist" 2>/dev/null || echo unknown)"
            rm -rf "$app.bad" && mv "$app" "$app.bad" && mv "$prev" "$app" || exit 1
            rm -rf "$app.bad" "$probation"
            printf '%s\\nit quit as soon as it opened\\n' "$failed" > "$note"
            /usr/bin/open "$@"
            """
            p.arguments = ["-c", script, "sh", String(getpid()), app.path, previous(for: app).path, probation(for: app).path,
                           rolledBack(for: app).path, watch ? "1" : "0"] + open + [app.path, "--args"] + CommandLine.arguments.dropFirst()
            // Nothing tied to this process: it outlives it.
            p.standardInput = FileHandle.nullDevice
            p.standardOutput = FileHandle.nullDevice
            p.standardError = FileHandle.nullDevice
            try? p.run()
        }
    }

    /// What holds an automatic reload: each view that has something he'd lose marks itself while it does.
    @MainActor final class AppActivity {
        static let shared = AppActivity()
        private(set) var marks: Set<String> = []

        func mark(_ key: String, _ on: Bool) {
            if on { marks.insert(key) } else { marks.remove(key) }
        }
    }

    /// Where he was, kept across an automatic reload: the screen picked and, per screen, the top message showing.
    @MainActor final class Place {
        static let shared = Place()
        var pick: String?
        var anchors: [String: String] = [:]
        private static let key = "hecate.placeForReload"

        private struct Saved: Codable {
            var pick: String?
            var anchors: [String: String]
        }

        /// Read once at launch: what the last copy kept as it reloaded.
        private lazy var resumed: Saved? = {
            guard let data = UserDefaults.standard.data(forKey: Self.key) else { return nil }
            UserDefaults.standard.removeObject(forKey: Self.key)
            return try? JSONDecoder().decode(Saved.self, from: data)
        }()

        func keepForReload() {
            if let data = try? JSONEncoder().encode(Saved(pick: pick, anchors: anchors)) { UserDefaults.standard.set(data, forKey: Self.key) }
        }

        /// The screen to come back to, once.
        func takePick() -> String? {
            if let p = resumed?.pick { AppUpdate.log.notice("back after a reload to \(p, privacy: .public)") }
            defer { resumed?.pick = nil }
            return resumed?.pick
        }

        /// The message to scroll back to on one screen, once.
        func takeAnchor(_ screen: String) -> String? {
            defer { resumed?.anchors[screen] = nil }
            return resumed?.anchors[screen]
        }
    }
#endif
