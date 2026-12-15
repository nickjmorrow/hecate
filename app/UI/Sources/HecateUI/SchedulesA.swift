import Foundation
import SharedUI
import SwiftUI

// Schedules, copied 1:1 from design/juice/setup-schedules-phone.html ("Mac: Schedules screen and New schedule
// sheet", "iPhone: Schedules list"): cards with a name, project, when and next run, a switch, the last result and
// Run now; the New schedule form (Brief, Project, When, Time) for new and for edit. The Mac draws at the drawing's
// fixed sizes (look A); the iPhone's text follows Dynamic Type at the nearest style.
//
// Deliberate differences, each because the drawing has nothing behind it in Hecate:
// - A schedule has no name of its own: the card is named by the first line of its brief (the drawing's own script does the
//   same). The card's "3 packages bumped" and "142 tests green" have no data behind them, so the last result says how
//   it ended and when.
// - The form is a real sheet (the drawing's right-hand pane labelled "Sheet"), with Cancel where the label stands.
//   When = Every week on a day also asks for the day; Once asks for a date and time; Every N hours asks for N.
// - Edit and Delete are on a card's context menu (a long press on the iPhone).

// MARK: Words

/// What a schedule card says: plain logic, so the tests can reach it.
enum ScheduleText {
    static let weekdays = ["Sundays", "Mondays", "Tuesdays", "Wednesdays", "Thursdays", "Fridays", "Saturdays"]

    /// The card's title: the first line of the brief, whole; the card lets it use the full width (two lines at most).
    static func name(_ brief: String) -> String {
        let line = brief.split(whereSeparator: \.isNewline).first.map { $0.trimmingCharacters(in: .whitespaces) } ?? ""
        return line.isEmpty ? "Scheduled task" : line
    }

    /// "09:00" as "9:00".
    static func clock(_ at: String?) -> String {
        guard let at, at.count == 5 else { return at ?? "" }
        return at.hasPrefix("0") ? String(at.dropFirst()) : at
    }

    /// "Mondays 9:00", "every day 2:00", "weekdays 9:00", "every 6 hours", "once, Dec 12 10:00".
    static func when(_ s: Schedule) -> String {
        switch s.repeatKind {
        case .once:
            guard let at = s.onceAt else { return "once" }
            return "once, " + onceFormat.string(from: at)
        case .daily: return "every day \(clock(s.at))"
        case .weekdays: return "weekdays \(clock(s.at))"
        case .weekly: return "\(weekdays[min(max(s.weekday ?? 0, 0), 6)]) \(clock(s.at))"
        case .hours: return s.everyHours == 1 ? "every hour" : "every \(s.everyHours ?? 0) hours"
        }
    }

    private static let onceFormat: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.dateFormat = "MMM d H:mm"
        return f
    }()

    /// "next in 2 days"; nil while paused or with no next run.
    static func next(_ s: Schedule, now: Date) -> String? {
        // A once schedule's "when" already is its next run.
        guard s.enabled, s.repeatKind != .once, let at = s.nextRunAt else { return nil }
        let d = at.timeIntervalSince(now)
        switch d {
        case ..<60: return "next any moment"
        case ..<3600: return "next in \(Int(d / 60)) min"
        case ..<86400: return Int(d / 3600) == 1 ? "next in 1 hour" : "next in \(Int(d / 3600)) hours"
        default: return Int(d / 86400) == 1 ? "next in 1 day" : "next in \(Int(d / 86400)) days"
        }
    }

    /// "5 days ago".
    static func ago(_ date: Date, now: Date) -> String {
        let s = max(0, now.timeIntervalSince(date))
        switch s {
        case ..<60: return "just now"
        case ..<3600: return "\(Int(s / 60)) min ago"
        case ..<86400: return Int(s / 3600) == 1 ? "1 hour ago" : "\(Int(s / 3600)) hours ago"
        default: return Int(s / 86400) == 1 ? "1 day ago" : "\(Int(s / 86400)) days ago"
        }
    }

    /// How the last time it ran ended: a dot, the words, and when (or why it did not run).
    struct Result: Equatable {
        enum Tone { case passed, failed, working, waiting, quiet }
        var tone: Tone
        var label: String
        var detail: String?
    }

    static func result(_ s: Schedule, now: Date) -> Result {
        let note = s.lastNote.map { $0.prefix(1).uppercased() + $0.dropFirst() }
        guard let run = s.lastRun else {
            return Result(tone: .quiet, label: "Not run yet", detail: note ?? (s.repeatKind == .once ? "Scheduled once" : nil))
        }
        let when = (run.finishedAt ?? s.lastRunAt).map { ago($0, now: now) }
        let detail = note ?? when
        switch run.state {
        case "done": return Result(tone: .passed, label: "Last passed", detail: detail)
        case "failed": return Result(tone: .failed, label: "Last failed", detail: detail)
        case "blocked": return Result(tone: .waiting, label: "Last blocked", detail: detail)
        case "capped": return Result(tone: .waiting, label: "Last hit a limit", detail: detail)
        case "stopped": return Result(tone: .quiet, label: "Last stopped", detail: detail)
        case "running": return Result(tone: .working, label: "Running", detail: note)
        default: return Result(tone: .quiet, label: "Queued", detail: note)
        }
    }
}

// MARK: The form's fields

/// What the New schedule form holds, and what it sends the hub.
struct ScheduleDraft: Equatable {
    var brief = ""
    var projectId = ""
    var repeatKind: ScheduleRepeat = .weekly
    var time = "09:00"
    /// 0 (Sunday) to 6.
    var weekday = 1
    var hours = "6"
    var onceAt = Calendar.current.date(bySettingHour: 9, minute: 0, second: 0, of: Calendar.current.date(byAdding: .day, value: 1, to: .now) ?? .now) ?? .now
    /// The schedule being edited; nil for a new one.
    var editing: Schedule?

    init(projectId: String = "") { self.projectId = projectId }

    init(editing s: Schedule) {
        brief = s.brief
        projectId = s.projectId
        repeatKind = s.repeatKind
        time = s.at ?? "09:00"
        weekday = s.weekday ?? 1
        hours = String(s.everyHours ?? 6)
        if let at = s.onceAt { onceAt = at }
        editing = s
    }

    /// The time of day as the picker's date (today at that hour and minute); 09:00 when the text is not a time.
    var timeDate: Date {
        get { Self.date(fromTime: time) }
        set { time = Self.timeText(newValue) }
    }

    static func date(fromTime text: String, calendar: Calendar = .current, on day: Date = .now) -> Date {
        let parts = text.split(separator: ":").compactMap { Int($0) }
        let (h, m) = parts.count == 2 && (0...23).contains(parts[0]) && (0...59).contains(parts[1]) ? (parts[0], parts[1]) : (9, 0)
        return calendar.date(bySettingHour: h, minute: m, second: 0, of: day) ?? day
    }

    /// "HH:mm", the form the hub takes.
    static func timeText(_ date: Date, calendar: Calendar = .current) -> String {
        let c = calendar.dateComponents([.hour, .minute], from: date)
        return String(format: "%02d:%02d", c.hour ?? 9, c.minute ?? 0)
    }

    var timeValid: Bool { time.range(of: #"^([01]\d|2[0-3]):[0-5]\d$"#, options: .regularExpression) != nil }
    var hoursValue: Int? { Int(hours.trimmingCharacters(in: .whitespaces)).flatMap { (1...168).contains($0) ? $0 : nil } }

    var isValid: Bool {
        guard !projectId.isEmpty else { return false }
        if !(editing?.hasSpec ?? false), brief.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return false }
        switch repeatKind {
        case .once: return onceAt > .now || editing?.enabled == false
        case .daily, .weekdays, .weekly: return timeValid
        case .hours: return hoursValue != nil
        }
    }

    /// The body for POST or PUT /v1/schedules. A brief made from a fixed-form spec is left out while it is unchanged, so
    /// saving keeps the spec.
    func payload() -> [String: Any] {
        var body: [String: Any] = ["projectId": projectId, "repeat": repeatKind.rawValue]
        let text = brief.trimmingCharacters(in: .whitespacesAndNewlines)
        if !(editing?.hasSpec ?? false) || text != editing?.brief.trimmingCharacters(in: .whitespacesAndNewlines) { body["brief"] = text }
        switch repeatKind {
        case .once: body["onceAt"] = ISO8601DateFormatter().string(from: onceAt)
        case .daily, .weekdays: body["at"] = time
        case .weekly:
            body["at"] = time
            body["weekday"] = weekday
        case .hours: body["everyHours"] = hoursValue ?? 1
        }
        return body
    }
}

// MARK: Look

/// The drawing's colours (the .hecate theme's look A extras) and its sizes, on both platforms.
enum SchedLook {
    static let window = LookA.window
    static let card = LookA.card
    static let cardBorder = LookA.cardBorder
    static let rule = LookA.headerRule
    static let fieldBorder = LookA.inputBorder
    static let buttonFill = LookA.input
    static let buttonBorder = LookA.inputFocus
    static let pressed = LookA.pressed
    static let white = LookA.white
    static let ink = LookA.ink
    static let secondary = LookA.secondary
    static let label = LookA.label
    static let header = LookA.header
    static let placeholder = LookA.placeholder
    static let muted = LookA.muted
    static let working = LookA.working
    static let waiting = LookA.waiting
    static let done = LookA.done
    static let failed = LookA.failed

    static let cardRadius: CGFloat = 10
    static let fieldRadius: CGFloat = 8
    static let buttonRadius: CGFloat = 6
    static let dot: CGFloat = 8
    static let pausedOpacity = 0.62
    static let sheetWidth: CGFloat = 400
}

extension View {
    /// Text at a SharedUI text role (at the role's own weight unless one is given).
    func schedText(_ role: TextRole, _ weight: Font.Weight? = nil) -> some View {
        textRole(role, weight: weight ?? role.weight)
    }
}

/// The drawing's buttons: primary (the violet accent, one per decision), secondary (dark fill, outline) and ghost (outline only), small (28 pt).
struct SchedButtonStyle: ButtonStyle {
    enum Kind { case primary, secondary, ghost }
    var kind: Kind
    @Environment(\.isEnabled) private var isEnabled
    @Environment(\.tapTargetForwardedPress) private var forwardedPress

    func makeBody(configuration: Configuration) -> some View {
        let pressed = configuration.isPressed || forwardedPress
        let shape = RoundedRectangle(cornerRadius: SchedLook.buttonRadius, style: .continuous)
        let fill = switch kind {
        case .primary: AnyShapeStyle(pressed ? ThemeColor.accentBright : ThemeColor.accent)
        case .secondary: AnyShapeStyle(pressed ? SchedLook.pressed : SchedLook.buttonFill)
        case .ghost: AnyShapeStyle(Color.clear)
        }
        let border = switch kind {
        case .primary: AnyShapeStyle(ThemeColor.accent)
        case .secondary: AnyShapeStyle(SchedLook.buttonBorder)
        case .ghost: AnyShapeStyle(SchedLook.fieldBorder)
        }
        configuration.label
            .schedText(.callout, kind == .primary ? .semibold : .medium)
            .foregroundStyle(kind == .primary ? AnyShapeStyle(ThemeColor.onAccent) : AnyShapeStyle(kind == .ghost ? SchedLook.secondary : SchedLook.ink))
            .padding(.horizontal, 10).padding(.vertical, 5)
            .background(fill, in: shape)
            .overlay(shape.strokeBorder(border))
            .opacity(isEnabled ? 1 : 0.5)
            .contentShape(shape)
            .pressScaleA(pressed)
    }
}

/// The drawing's switch: 36 by 20, the violet accent when on, a 14-pt knob.
struct SchedSwitch: View {
    let on: Bool
    let label: String
    let toggle: () -> Void

    var body: some View {
        Button(action: toggle) {
            Capsule(style: .circular)
                .fill(on ? ThemeColor.accent : ThemeColor.raised)
                .overlay(Capsule(style: .circular).strokeBorder(on ? AnyShapeStyle(ThemeColor.accent) : AnyShapeStyle(SchedLook.buttonBorder)))
                .frame(width: 36, height: 20)
                .overlay(alignment: .leading) {
                    Circle().fill(SchedLook.white).frame(width: 14, height: 14)
                        .shadow(color: ThemeOverlay.shadowColor, radius: 1, y: 1)
                        .padding(.leading, 3)
                        .offset(x: on ? 16 : 0)
                }
                .animation(.easeOut(duration: 0.16), value: on)
                .contentShape(Capsule(style: .circular))
        }
        .buttonStyle(.plain)
        .tapTarget(action: toggle)
        .accessibilityLabel(label)
        .accessibilityValue(on ? "On" : "Off")
        .accessibilityAddTraits(.isToggle)
    }
}

// MARK: Card

/// One schedule: its name, project, when and next run, a switch; under a hairline, how it last ended and Run now.
struct ScheduleCard: View {
    let schedule: Schedule
    var compact = false
    var now: Date = .now
    var running = false
    let toggle: () -> Void
    let run: () -> Void
    var edit: (() -> Void)?
    var delete: (() -> Void)?

    var body: some View {
        let result = ScheduleText.result(schedule, now: now)
        // One row: the name, when it runs and how it last ended on the left; Run now and the switch on the right.
        // On the narrow phone Run now sits beside the result line instead.
        let runButton = Button(running ? "Running…" : "Run now", action: run)
            .buttonStyle(SchedButtonStyle(kind: .secondary))
            .disabled(running)
            .tapTarget(enabled: !running, action: run)
        let toggleSwitch = SchedSwitch(on: schedule.enabled, label: "Toggle \(ScheduleText.name(schedule.brief))", toggle: toggle)
        let title = Text(ScheduleText.name(schedule.brief)).schedText(.body, .medium).foregroundStyle(SchedLook.ink).lineLimit(2)
        Group {
            if compact {
                VStack(alignment: .leading, spacing: 8) {
                    HStack(alignment: .top, spacing: 12) {
                        VStack(alignment: .leading, spacing: 4) {
                            title
                            meta.textRole(.callout)
                        }
                        Spacer(minLength: 0)
                        toggleSwitch
                    }
                    // The result and Run now fill the card's width, Run now flush to its right edge.
                    HStack(spacing: 10) {
                        resultLine(result)
                        Spacer(minLength: 0)
                        runButton
                    }
                }
            } else {
                HStack(alignment: .center, spacing: 12) {
                    VStack(alignment: .leading, spacing: 4) {
                        title
                        meta.textRole(.callout)
                        resultLine(result)
                    }
                    Spacer(minLength: 0)
                    runButton
                    toggleSwitch
                }
            }
        }
        .padding(.horizontal, compact ? 13 : 16).padding(.vertical, compact ? 12 : 14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(SchedLook.card, in: RoundedRectangle(cornerRadius: SchedLook.cardRadius, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: SchedLook.cardRadius, style: .continuous).strokeBorder(SchedLook.cardBorder))
        .opacity(schedule.enabled ? 1 : SchedLook.pausedOpacity)
        .contextMenu {
            if let edit { Button("Edit…", action: edit) }
            if let delete { Button("Delete…", role: .destructive, action: delete) }
        }
    }

    /// "Kiln · Mondays 9:00 · next in 2 days", wrapping as the drawing's flex row does.
    private var meta: Text {
        let sep = Text("  ·  ").foregroundStyle(SchedLook.muted.opacity(0.6))
        var parts = [Text(schedule.projectName), Text(ScheduleText.when(schedule))]
        if let next = ScheduleText.next(schedule, now: now) { parts.append(Text(next)) } else if !schedule.enabled { parts.append(Text("paused")) }
        return parts.dropFirst().reduce(parts[0]) { $0 + sep + $1 }.foregroundStyle(SchedLook.secondary)
    }

    private func resultLine(_ r: ScheduleText.Result) -> some View {
        HStack(spacing: 7) {
            Circle().fill(dot(r.tone)).frame(width: SchedLook.dot, height: SchedLook.dot).accessibilityHidden(true)
            Group {
                if r.tone == .passed {
                    Text(r.label).foregroundStyle(ThemeColor.done)
                } else {
                    Text(r.label).foregroundStyle(SchedLook.secondary)
                }
                if !compact, let detail = r.detail {
                    Text("·").foregroundStyle(SchedLook.muted.opacity(0.6))
                    Text(detail).foregroundStyle(SchedLook.secondary).lineLimit(1)
                }
            }
            .schedText(.callout)
        }
        .accessibilityElement(children: .combine)
    }

    private func dot(_ tone: ScheduleText.Result.Tone) -> AnyShapeStyle {
        switch tone {
        case .passed: AnyShapeStyle(SchedLook.done)
        case .failed: AnyShapeStyle(SchedLook.failed)
        case .working: AnyShapeStyle(SchedLook.working)
        case .waiting: AnyShapeStyle(SchedLook.waiting)
        case .quiet: AnyShapeStyle(SchedLook.muted)
        }
    }
}

// MARK: Form

/// A drawn select: a field with a chevron that opens the list.
struct SchedSelect<Value: Hashable>: View {
    let options: [(Value, String)]
    @Binding var value: Value

    var body: some View {
        Menu {
            ForEach(options, id: \.0) { option in Button(option.1) { value = option.0 } }
        } label: {
            HStack(spacing: 8) {
                Text(options.first { $0.0 == value }?.1 ?? "").schedText(.body).foregroundStyle(SchedLook.ink).lineLimit(1).minimumScaleFactor(0.85)
                Spacer(minLength: 0)
                Image(systemName: "chevron.down").font(LookA.icon(10, .semibold)).foregroundStyle(SchedLook.placeholder)
            }
            .schedField()
        }
        .menuStyle(.button)
        .buttonStyle(.plain)
        .menuIndicator(.hidden)
    }
}

extension View {
    /// The drawing's input: a dark field, a hairline edge, 8 pt corners, 8 by 11 inside.
    func schedField(minHeight: CGFloat = 0) -> some View {
        padding(.horizontal, 11).padding(.vertical, 8)
            .frame(maxWidth: .infinity, minHeight: minHeight, alignment: .topLeading)
            .background(SchedLook.card, in: RoundedRectangle(cornerRadius: SchedLook.fieldRadius, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: SchedLook.fieldRadius, style: .continuous).strokeBorder(SchedLook.fieldBorder))
            .contentShape(.rect)
    }
}

/// A label over a control.
private struct SchedField<Content: View>: View {
    let label: String
    @ViewBuilder var content: Content

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(label).schedText(.callout, .medium).foregroundStyle(SchedLook.label)
            content
        }
    }
}

/// "New schedule" (and "Edit schedule"): Brief, Project, When and Time, Clear and Create.
struct ScheduleForm: View {
    @Binding var draft: ScheduleDraft
    let projects: [(id: String, name: String)]
    var error: String?
    var busy = false
    /// False where a text field cannot be drawn (the render test), so the text stands in.
    var drawsFields = true
    let cancel: () -> Void
    let clear: () -> Void
    let submit: () -> Void

    private var editing: Bool { draft.editing != nil }
    private static let whens: [(ScheduleRepeat, String)] = [(.once, "Once at a time"), (.daily, "Every day"), (.weekdays, "Weekdays"),
                                                            (.weekly, "Weekly on a day"), (.hours, "Every N hours")]

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            HStack {
                Text(editing ? "Edit schedule" : "New schedule").schedText(.titleSmall).foregroundStyle(SchedLook.ink)
                    .accessibilityAddTraits(.isHeader)
                Spacer(minLength: 0)
            }
            .padding(.bottom, 12)
            .overlay(alignment: .bottom) { Rectangle().fill(SchedLook.cardBorder).frame(height: 1) }

            SchedField(label: "Brief") {
                if drawsFields {
                    TextField("Brief", text: $draft.brief, prompt: Text("What should the agent do?").foregroundStyle(SchedLook.placeholder), axis: .vertical)
                        .textFieldStyle(.plain)
                        .schedText(.body).foregroundStyle(SchedLook.ink)
                        .lineLimit(3...8)
                        .schedField(minHeight: 70)
                } else {
                    Text(draft.brief).schedText(.body).foregroundStyle(SchedLook.ink).schedField(minHeight: 70)
                }
            }
            SchedField(label: "Project") {
                SchedSelect(options: projects.map { ($0.id, $0.name) }, value: $draft.projectId)
            }
            HStack(alignment: .top, spacing: 10) {
                SchedField(label: "When") { SchedSelect(options: Self.whens, value: $draft.repeatKind) }
                SchedField(label: draft.repeatKind == .hours ? "Hours" : draft.repeatKind == .once ? "Date and time" : "Time") {
                    switch draft.repeatKind {
                    case .once:
                        DatePicker("Date and time", selection: $draft.onceAt, in: Date.now...)
                            .labelsHidden().schedText(.body).schedField()
                    case .hours:
                        TextField("Hours", text: $draft.hours, prompt: Text("1 to 168").foregroundStyle(SchedLook.placeholder))
                            .textFieldStyle(.plain).schedText(.body).foregroundStyle(SchedLook.ink).schedField()
                    default:
                        if drawsFields {
                            DatePicker("Time", selection: $draft.timeDate, displayedComponents: .hourAndMinute)
                                .labelsHidden().schedText(.body).schedField()
                        } else {
                            Text(draft.time).schedText(.body).foregroundStyle(SchedLook.ink).schedField()
                        }
                    }
                }
            }
            if draft.repeatKind == .weekly {
                SchedField(label: "Day") {
                    SchedSelect(options: ScheduleText.weekdays.enumerated().map { ($0.offset, String($0.element.dropLast())) }, value: $draft.weekday)
                }
            }
            if let error {
                Text(error).schedText(.callout).foregroundStyle(SchedLook.waiting).fixedSize(horizontal: false, vertical: true)
            }
            HStack(spacing: 8) {
                Button(editing ? "Reset" : "Clear", action: clear).buttonStyle(SchedButtonStyle(kind: .ghost)).tapTarget(action: clear)
                Spacer(minLength: 0)
                Button("Cancel", action: cancel).buttonStyle(SchedButtonStyle(kind: .secondary)).keyboardShortcut(.cancelAction).tapTarget(action: cancel)
                Button(editing ? "Save changes" : "Create schedule", action: submit)
                    .buttonStyle(SchedButtonStyle(kind: .primary))
                    .keyboardShortcut(.defaultAction)
                    .disabled(!draft.isValid || busy)
                    .tapTarget(enabled: draft.isValid && !busy, action: submit)
            }
            .padding(.top, 8)
        }
        .padding(.horizontal, 22).padding(.top, 20).padding(.bottom, 24)
        .tapTargets()
        .background(SchedLook.window)
    }
}

/// The sheet over Schedules: the form, saving through the store.
struct ScheduleEditor: Identifiable {
    let id = UUID()
    var editing: Schedule?
}

struct ScheduleEditorSheet: View {
    @Environment(HubStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let editor: ScheduleEditor
    @State private var draft = ScheduleDraft()
    @State private var error: String?
    @State private var saving = false

    private var projects: [(id: String, name: String)] {
        (store.board?.projects ?? []).filter { $0.shownStatus != .archived || $0.id == editor.editing?.projectId }.map { ($0.id, $0.name) }
    }

    private var start: ScheduleDraft {
        if let s = editor.editing { return ScheduleDraft(editing: s) }
        return ScheduleDraft(projectId: projects.first?.id ?? "")
    }

    var body: some View {
        ScrollView {
            ScheduleForm(draft: $draft, projects: projects, error: error, busy: saving, cancel: { dismiss() }, clear: {
                draft = start
                error = nil
            }, submit: {
                saving = true
                Task {
                    let ok = await store.saveSchedule(draft.editing?.id, draft.payload())
                    saving = false
                    if ok { dismiss() } else { error = store.lastError }
                }
            })
        }
        .scrollBounceBehavior(.basedOnSize)
        .background(SchedLook.window)
        #if os(macOS)
            .frame(width: SchedLook.sheetWidth)
            .sharedTheme(.hecate) // a Mac sheet's root takes the theme itself
        #endif
            .onAppear { draft = start }
    }
}

// MARK: Screen

/// The Schedules screen on the Mac and the iPhone: a header, the cards, and the form as a sheet.
struct SchedulesScreen: View {
    @Environment(HubStore.self) private var store
    var compact = false
    var now: Date = .now
    /// False where a scroll view cannot be drawn (the render test).
    var scrolls = true
    @State private var editor: ScheduleEditor?
    @State private var deleting: Schedule?
    @State private var note: String?

    var body: some View {
        VStack(spacing: 0) {
            // The Mac's header is the window's toolbar (window-b.html); the iPhone's is its navigation bar (below). The
            // drawn header is only for the phone layout drawn on the Mac.
            if compact, PhoneChrome.drawsOwnHeader { header }
            if scrolls {
                ScrollView { list }.scrollBounceBehavior(.basedOnSize)
            } else {
                list
                Spacer(minLength: 0)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .background(SchedLook.window)
        .pageToolbar("Schedules", subtitle: macSubtitle, on: !compact) {
            ToolbarItem {
                Button { editor = ScheduleEditor() } label: { Label("New Schedule", systemImage: AppSymbol.new).labelStyle(.titleAndIcon) }
                    .help("A task an agent runs on its own, on the days and times you pick")
            }
        }
        #if !os(macOS)
        .phoneBarA(title: "Schedules")
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button { editor = ScheduleEditor() } label: { Label("New Schedule", systemImage: AppSymbol.new) }
            }
        }
        #endif
        .sheet(item: $editor) { ScheduleEditorSheet(editor: $0).environment(store) }
        .confirmationDialog("Delete this schedule?", isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }), presenting: deleting) { s in
            Button("Delete", role: .destructive) { Task { await store.deleteSchedule(s.id) } }
        } message: { s in
            Text("\(ScheduleText.name(s.brief)) will stop running. Tasks it already started are kept.")
        }
    }

    /// The Mac toolbar's subtitle: "4 schedules · 3 on".
    private var macSubtitle: String {
        let n = store.schedules.count, on = store.schedules.filter(\.enabled).count
        return n == 0 ? "None yet" : "\(n) \(n == 1 ? "schedule" : "schedules") · \(on) on"
    }

    /// The phone's header (the Mac's is the window's toolbar).
    private var header: some View {
        VStack(spacing: 0) {
            HStack(spacing: 16) {
                Text("Schedules").schedText(.titleSmall).foregroundStyle(SchedLook.ink).accessibilityAddTraits(.isHeader)
                Spacer(minLength: 0)
                Button { editor = ScheduleEditor() } label: { Label("New", systemImage: AppSymbol.new).labelStyle(.titleAndIcon) }
                    .buttonStyle(SchedButtonStyle(kind: .secondary)).tapTarget { editor = ScheduleEditor() }
            }
            .padding(.horizontal, 16).padding(.top, 8).padding(.bottom, 12)
            .tapTargets()
            Rectangle().fill(SchedLook.rule).frame(height: 1)
        }
    }

    private var list: some View {
        VStack(alignment: .leading, spacing: compact ? 14 : 12) {
            if let note {
                Text(note).schedText(.callout).foregroundStyle(SchedLook.waiting).fixedSize(horizontal: false, vertical: true)
            }
            if store.schedules.isEmpty {
                Text("No schedules yet. Add one and an agent does the task on its own, on the days and times you pick.")
                    .schedText(.body).foregroundStyle(SchedLook.muted).padding(.top, 8)
            }
            ForEach(store.schedules) { s in
                ScheduleCard(schedule: s, compact: compact, now: now, running: store.sending.contains("run-\(s.id)"),
                             toggle: { Task { await store.setScheduleEnabled(s.id, !s.enabled) } },
                             run: {
                                 Task {
                                     let ok = await store.runSchedule(s.id)
                                     note = ok ? nil : store.lastError
                                 }
                             },
                             edit: { editor = ScheduleEditor(editing: s) },
                             delete: { deleting = s })
            }
        }
        .padding(.horizontal, compact ? 14 : 24).padding(.top, compact ? 14 : 20).padding(.bottom, compact ? 20 : 24)
        .frame(maxWidth: .infinity, alignment: .leading)
        .tapTargets()
    }
}

#if !os(macOS)
    /// The iPhone's Schedules tab (the drawing's "iPhone: Schedules list").
    struct PhoneSchedulesTab: View {
        var body: some View { SchedulesScreen(compact: true) }
    }
#endif
