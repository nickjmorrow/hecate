// Frontend performance baseline (bench/BASELINE.md): decoding, the per-refresh work of the conversation, the diff
// parse, and laying out the result page and a conversation in a hosting view, on the hub responses
// bench/hub-bench.ts writes. Runs only when HECATE_PERF_FIXTURES names that fixtures folder (bench/run does it);
// otherwise it does nothing, so scripts/check stays fast. HECATE_PERF_OUT, when set, gets the numbers as JSON.
#if os(macOS)
    import AppKit
    import Foundation
    import SharedUI
    import SwiftUI
    import Testing
    @testable import HecateUI

    @MainActor
    private final class PerfLog {
        var rows: [(String, Double, Double)] = []
        let runs: Int
        init(runs: Int) { self.runs = runs }

        /// Times `body` `runs` times (after one warm-up) and records the median and the fastest, in ms.
        @discardableResult
        func time(_ label: String, runs: Int? = nil, _ body: () throws -> Void) rethrows -> Double {
            try body()
            var ms: [Double] = []
            let clock = ContinuousClock()
            for _ in 0..<(runs ?? self.runs) {
                let d = try clock.measure(body)
                ms.append(Double(d.components.attoseconds) / 1e15 + Double(d.components.seconds) * 1000)
            }
            ms.sort()
            let median = ms[ms.count / 2]
            rows.append((label, median, ms[0]))
            return median
        }

        func note(_ label: String, _ value: Double) { rows.append((label, value, value)) }
    }

    /// A conversation as ConversationPane draws it (TranscriptRow is private there): the same rows from LookA, built
    /// from the same items, in a LazyVStack in a ScrollView. Reading `tick` stands in for a HubStore change that makes
    /// the pane's body run again (the board is replaced on every refresh).
    @MainActor @Observable
    private final class Tick { var n = 0 }

    private struct ConversationStandIn: View {
        /// What ConversationPane keeps in state (a ConversationFeed): the items and each agent row's styled text.
        let feed: ConversationFeed
        let tick: Tick

        var body: some View {
            _ = tick.n
            let items = feed.items
            return ScrollView {
                LazyVStack(alignment: .leading, spacing: 20) {
                    ForEach(items) { item in
                        switch item {
                        case let .owner(_, text): UserBubbleA(text: text)
                        case let .agent(_, text): ReplyBodyA(source: .fixed(text))
                        case let .tool(_, title, result, _): ToolRowA(symbol: "checkmark", title: title, detail: result)
                        case let .asked(_, _, _, title, answer): ToolRowA(symbol: "questionmark", title: title, detail: answer)
                        case let .verdict(_, _, text, _): ToolRowA(symbol: "checkmark.seal", title: "Check passed", detail: text)
                        case let .note(_, title, detail, _): ToolRowA(symbol: "checkmark", title: title, detail: detail)
                        }
                    }
                }
                .frame(maxWidth: LookA.column)
                .padding(.horizontal, 28)
            }
        }
    }

    /// Lays a view out in an offscreen hosting view (never shown, never made key) and returns it.
    @MainActor
    private func host(_ view: some View, _ size: CGSize) -> NSHostingView<AnyView> {
        let h = NSHostingView(rootView: AnyView(view))
        h.frame = CGRect(origin: .zero, size: size)
        h.layoutSubtreeIfNeeded()
        return h
    }

    /// Lets SwiftUI apply pending changes, then lays out.
    @MainActor
    private func settle(_ h: NSView) {
        RunLoop.main.run(until: Date())
        h.layoutSubtreeIfNeeded()
    }

    @MainActor
    @Test func perfBaseline() throws {
        guard let dir = ProcessInfo.processInfo.environment["HECATE_PERF_FIXTURES"] else { return }
        SharedTheme.appDefault = .hecate
        let runs = Int(ProcessInfo.processInfo.environment["HECATE_PERF_RUNS"] ?? "") ?? 10
        let log = PerfLog(runs: runs)
        let read = { (name: String) throws -> Data in try Data(contentsOf: URL(fileURLWithPath: dir).appendingPathComponent(name)) }
        let d = HubJSON.decoder
        struct Schedules: Decodable { let schedules: [Schedule] }

        // Decoding, as HubClient.send does for each response (off the main actor in the app, but on every refresh).
        let boardData = try read("board.json"), answeredData = try read("inbox-answered.json"), openData = try read("inbox-open.json")
        let chatData = try read("chat.json"), schedulesData = try read("schedules.json"), eventsData = try read("events-kiln-300.json")
        let resultData = try read("result.json")
        try log.time("decode board") { _ = try d.decode(Board.self, from: boardData) }
        try log.time("decode inbox answered") { _ = try d.decode([InboxItem].self, from: answeredData) }
        try log.time("decode inbox open") { _ = try d.decode([InboxItem].self, from: openData) }
        try log.time("decode orchestrator chat") { _ = try d.decode([ChatMessage].self, from: chatData) }
        try log.time("decode schedules") { _ = try d.decode(Schedules.self, from: schedulesData) }
        let refreshDecode = log.rows.suffix(5).reduce(0) { $0 + $1.1 }
        log.note("decode, one whole refresh (sum of the 5 above)", refreshDecode)
        try log.time("decode Kiln events (300)") { _ = try d.decode([HubEvent].self, from: eventsData) }
        try log.time("decode result (3000-line diff)") { _ = try d.decode(TaskResult.self, from: resultData) }

        // What if dates were parsed with one kept formatter instead of a new one per date (HubJSON.parse)?
        let kept = ISO8601DateFormatter()
        kept.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let fast = JSONDecoder()
        fast.dateDecodingStrategy = .custom { decoder in
            let s = try decoder.singleValueContainer().decode(String.self)
            if let date = kept.date(from: s) { return date }
            throw DecodingError.dataCorrupted(.init(codingPath: decoder.codingPath, debugDescription: "bad date \(s)"))
        }
        try log.time("what-if: decode Kiln events with a kept date formatter") { _ = try fast.decode([HubEvent].self, from: eventsData) }
        try log.time("what-if: decode inbox answered with a kept date formatter") { _ = try fast.decode([InboxItem].self, from: answeredData) }
        try log.time("what-if: decode board with a kept date formatter") { _ = try fast.decode(Board.self, from: boardData) }

        // The board is never equal to the last one: its clock and the runner's last beat change every read.
        let board = try d.decode(Board.self, from: boardData)
        let later = try d.decode(Board.self, from: try read("board-later.json"))
        var a = board, b = later
        a.at = .distantPast; b.at = .distantPast; a.runner.lastSeen = nil; b.runner.lastSeen = nil
        log.note("board != board 1 s later (1 = yes)", board != later ? 1 : 0)
        log.note("board == board 1 s later ignoring at and lastSeen (1 = yes)", a == b ? 1 : 0)
        log.time("board == comparison") { _ = board == later }

        // The conversation's own work each time ConversationPane's body runs (any HubStore change it reads).
        let events = try d.decode([HubEvent].self, from: eventsData)
        var items: [TranscriptItem] = []
        log.time("Transcript.items (300 events)") { items = Transcript.items(events) }
        log.note("transcript items shown", Double(items.count))
        let agentTexts = items.compactMap { if case let .agent(_, text) = $0 { text } else { nil } }
        log.time("Transcript.styled, every agent row (\(agentTexts.count))") { for t in agentTexts { _ = Transcript.styled(t) } }
        log.time("StreamMarkdown.blocks, every agent row (\(agentTexts.count))") { for t in agentTexts { _ = StreamMarkdown.blocks(t) } }
        log.time("resultTask lookups (events.first per row)") {
            for item in items { _ = events.first { $0.seq == item.id }?.taskId }
        }

        // The result page: parse, then lay it out the way the sheet does (a ScrollView over a plain VStack).
        let result = try d.decode(TaskResult.self, from: resultData)
        var files: [DiffFile] = []
        log.time("DiffParser.parse (3000 lines, 200 files)") { files = DiffParser.parse(result.diff?.text ?? "") }
        log.note("diff lines parsed", Double(files.reduce(0) { $0 + $1.hunks.reduce(0) { $0 + $1.lines.count } }))
        let store = HubStore(board: board, inbox: [])
        let page = { (r: TaskResult) in TaskResultPage(taskId: r.task.id, model: ResultModel(result: r, ships: [], holdKey: "perf")).environment(store) }
        var small = result
        if let text = small.diff?.text {
            // The first 5 files only: about what one window shows.
            let cut = text.components(separatedBy: "\ndiff --git ").prefix(5).joined(separator: "\ndiff --git ")
            small.diff?.text = cut
            small.files = Array(small.files.prefix(5))
        }
        let size = CGSize(width: 900, height: 1000)
        log.time("result page first layout, 5 files", runs: max(3, runs / 2)) { _ = host(page(small), size) }
        log.time("result page first layout, 200 files / 3000 lines", runs: max(3, runs / 2)) { _ = host(page(result), size) }

        // A comment box opening on one line: every line reads the model's composing and drafts.
        let model = ResultModel(result: result, ships: [], holdKey: "perf")
        let opened = host(TaskResultPage(taskId: result.task.id, model: model).environment(store), size)
        let first = files.first, line = first?.hunks.first?.lines.first { $0.new != nil }
        if let first, let line, let key = LineKey(file: first.path, line) {
            log.time("result page: open and close a line's comment box (2 updates)", runs: max(3, runs / 2)) {
                model.toggleComposer(key)
                settle(opened)
                model.toggleComposer(key)
                settle(opened)
            }
            log.time("result page: add a draft comment (1 update)", runs: max(3, runs / 2)) {
                model.addDraft(.line(key), "x")
                settle(opened)
            }
        }
        log.time("result page: settle with nothing changed (baseline)") { settle(opened) }

        // The conversation, laid out, and run again as on a refresh that replaced the board.
        var feed = ConversationFeed()
        feed.load(project: "p", boardSeq: 1, events: events)
        log.time("ConversationFeed: refresh with nothing new (append of [])") { _ = feed.append(boardSeq: 2, events: []) }
        log.time("ConversationFeed: full load (300 events: items and styled text)") {
            var f = ConversationFeed()
            f.load(project: "p", boardSeq: 1, events: events)
        }
        let tick = Tick()
        log.time("conversation first layout (300 events, lazy)", runs: max(3, runs / 2)) { _ = host(ConversationStandIn(feed: feed, tick: tick), size) }
        let convo = host(ConversationStandIn(feed: feed, tick: tick), size)
        log.time("conversation: one refresh that re-runs its body") {
            tick.n += 1
            settle(convo)
        }

        var lines = ["| Measure | median ms | fastest ms |", "|---|---:|---:|"]
        for (label, median, fastest) in log.rows { lines.append("| \(label) | \(String(format: "%.2f", median)) | \(String(format: "%.2f", fastest)) |") }
        let table = lines.joined(separator: "\n")
        print("\nPERF BASELINE (runs: \(runs))\n" + table + "\n")
        try appendOut(table)
    }

    /// The screens' loads end to end against the bench's hub (HECATE_PERF_HUB and HECATE_PERF_TOKEN, set by
    /// bench/hub-bench.ts --then): the requests, the transfer and the decoding, as HubStore and the screens run them.
    @Test func perfScreenLoads() async throws {
        let env = ProcessInfo.processInfo.environment
        guard let hub = env["HECATE_PERF_HUB"].flatMap(URL.init(string:)), let token = env["HECATE_PERF_TOKEN"], let dir = env["HECATE_PERF_FIXTURES"] else { return }
        let runs = Int(env["HECATE_PERF_RUNS"] ?? "") ?? 10
        let client = HubClient(baseURL: hub, token: token)
        let fixture = try Data(contentsOf: URL(fileURLWithPath: dir).appendingPathComponent("result.json"))
        let result = try HubJSON.decoder.decode(TaskResult.self, from: fixture)
        let clock = ContinuousClock()
        func median(_ body: () async throws -> Void) async throws -> Double {
            try await body()
            var ms: [Double] = []
            for _ in 0..<runs {
                let d = try await clock.measure(body)
                ms.append(Double(d.components.attoseconds) / 1e15 + Double(d.components.seconds) * 1000)
            }
            return ms.sorted()[ms.count / 2]
        }
        // HubStore.refresh(): the first screen has its data when all of this is back.
        let launch = try await median {
            async let b = client.board()
            async let open = client.inbox(status: "open")
            async let done = client.inbox(status: "answered")
            async let talk = client.chat()
            _ = try await (b, open, done, talk)
            _ = try await client.schedules()
            _ = try await client.updates()
        }
        let board = try await median { _ = try await client.board() }
        let answered = try await median { _ = try await client.inbox(status: "answered") }
        let conversation = try await median { _ = try await client.latestEvents(project: result.task.projectId, count: 300) }
        let page = try await median {
            _ = try await client.taskResult(result.task.id)
            _ = try await client.ships(task: result.task.id)
        }
        let f = { (v: Double) in String(format: "%.1f", v) }
        let table = """
        | Screen load, end to end over HTTP | median ms |
        |---|---:|
        | launch: one HubStore.refresh (6 requests) | \(f(launch)) |
        | board alone | \(f(board)) |
        | inbox answered alone | \(f(answered)) |
        | open a conversation (latest 300 events) | \(f(conversation)) |
        | open a result page (result + ships) | \(f(page)) |
        """
        print("\nPERF SCREEN LOADS (runs: \(runs))\n" + table + "\n")
        try appendOut(table)
    }

    /// Adds a table to HECATE_PERF_OUT, when set.
    private func appendOut(_ table: String) throws {
        guard let out = ProcessInfo.processInfo.environment["HECATE_PERF_OUT"] else { return }
        let url = URL(fileURLWithPath: out)
        let before = (try? String(contentsOf: url, encoding: .utf8)) ?? ""
        try Data((before + table + "\n\n").utf8).write(to: url)
    }
#endif
