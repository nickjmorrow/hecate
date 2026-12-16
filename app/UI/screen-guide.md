# Hecate's screen: what each label, count and badge means

The orchestrator is given this guide in its prompt, so it can answer questions about the app he is looking at. Each line ends with the Swift file and the name that draws it, in brackets; `test/screen-guide.test.ts` fails if a name is no longer in its file. Update a line when you change what it describes. Dollar figures are API-key money only: work paid by the Claude plan shows as $0.00.

Status colours everywhere: blue working or checking; amber with a raised hand waiting on him; orange stuck (exclamation mark) or hit a limit (gauge); red failed; grey idle, done, queued, paused or stopped. [StatusTable.swift: mark]

## Mac sidebar

- "Orchestrator 0/1" (a number pair to the right of the Orchestrator row): steps done of all steps in the main orchestrator's current plan (not tasks or workers). Hovering lists the steps. [PlanViews.swift: PlanCountA] [SidebarModels.swift: short]
  - More, if he asks: Hecate ticks a step itself when its event happens (a task verified or landed, his answer); green when all are done; a pencil before it means a re-plan dropped unfinished steps.
- Small grey circular arrows by the Orchestrator row: it started afresh 3 or more times in 24 hours, so the work may be too big for one conversation. [PlanViews.swift: StrainMarkA]
- Pulsing blue dot on the Orchestrator row: it is answering, or a task it started is still open. [SidebarA.swift: orchestratorRow]
- Board row badge: open questions waiting for him (not approvals). [SidebarTree.swift: SidebarBadge]
- Inbox row badge: everything waiting for an answer, questions and approvals; notices aren't counted. Hovering offers "Use suggested answers". [SidebarA.swift: inboxRow] [SidebarA.swift: InboxClearA]
- Schedules row badge: how many schedules exist, on or off. [SidebarA.swift: navRow]
- Project row: the status symbol on the left; under the name "Now: …", "Last: … · check failed · 5h", "No work yet", or a state word ("Waiting on you", "Queued", "Hit a limit"); an inactive project reads "Inactive · 14d ago". [SidebarTree.swift: ProjectRowA] [NowNextA.swift: NowNextText]
- "3 working · 1 waiting" on a project row: its workers (agents in clones). Working includes ready, landing and catching up; waiting is held behind another worker or needing him. The chevron folds the worker rows. [Workers.swift: WorkerSummary]
- A number pair on a project row ("2/4"): that project's own orchestrator's plan, done of all steps. [SidebarTree.swift: ProjectRowA]
- Amber raised hand on a project row: something of the project waits on him while its main mark says something else. [SidebarTree.swift: asksToo]
- Worker row: a dot, the title, its own plan count, and a state word with a reason: waiting ("Waiting for B · both change a.ts"), ready (checked, waiting to land in his folder), landing, catching up (merging his folder's newer work), needs you. "working" is never written. [SidebarTree.swift: AgentRowA] [Workers.swift: WorkerState]
- Chats section: his one-off chats, with a state dot. [SidebarTree.swift: FreeChatRowA]
- Filter pills ("All 12", "Working 3", …): projects and chats in each status; empty ones hidden. "Archived 4" folds archived projects. [StatusA.swift: StatusFilterStripA] [StatusA.swift: ArchivedFoldA]
- Sidebar foot: "Reconnecting to the hub…" (amber dot) or "New version ready: restart to load it". [SidebarA.swift: foot]

## Mac page title bars

- Orchestrator: "2 active tasks" (tasks it started that haven't ended) or "Answering…"; the model label "Automatic · Sonnet 5.5" shows his pick and what the last turn really ran on. [OrchestratorA.swift: subtitle] [ModelPicker.swift: ModelText]
- Project: "stuck · 12 min · $0.31": a state word the pill doesn't already say, how long it has been working, and its all-time API-key cost. The status pill ("Working · set by you, 3h ago") changes the status when clicked. [ConversationPane.swift: subtitle] [StatusA.swift: HeaderStatusPillA]
- Worker or chat page: the context pill "62% · 124k / 200k" is how much of the model's context window its latest turn used ("124k used" when the window is unknown). [ChatPane.swift: ContextPillA]
- Board: "4 open questions · 2 working · API key $4.12 this month". [Presentation.swift: BoardSubtitle]
- Inbox: "2 notices · 1 question · 1 approval". Work: "2 running · 1 finished · 1 failed". Costs: "All time $12.40". Ideas: "3 suggested · 5 approved". Schedules: "4 schedules · 3 on". [MacShell.swift: MacInbox] [MacShell.swift: MacGraph] [IdeasBoardA.swift: macSubtitle] [SchedulesA.swift: macSubtitle]
- Usage meter on the Costs page: "Plan · 5h 23% · week 41%" is how full the Claude plan's 5-hour and weekly windows are; "API key $1.20 / $25.00" what the key paid this month against its cap; amber from 80%, red at 100%. [MacShell.swift: UsageMeterA] [Presentation.swift: UsageFooter]

## Mac conversations

- Task rows "Kiln — Fix door  working · round 2 · 3 min · $0.31": state, the round (after a send-back by the independent check), time since it started, its cost. [LookA.swift: TaskListA]
- "3 steps" with a badge running / done / 2 failed: the orchestrator's tool steps, folded. [ConversationA.swift: StepsGroupA]
- "Thinking…", "Writing Edit input… 3.2 KB", "The runner is off: it will answer once it's back": a reply as it is written. [LookA.swift: ThinkingRowA] [LiveViews.swift: LiveStatusA]
- Now/Next strip under a project's header: NOW (what runs, "step 2 of 4") or LAST, then up to three NEXT cards (a step left in a plan, a retry, a verifier's next step) with Start and ×. [NowNextA.swift: NowNextStripA]
- Model chip in the message box: "Automatic", or "New tasks: Sonnet 5.5" while a task runs. "Show earlier (12)" folds older messages. [ModelPicker.swift: ModelPickerA] [TranscriptFold.swift: TranscriptFold]

## Mac Board, Costs, Work, Ideas, Inbox, Schedules

- Board project card: state pill, Now/Last line, workers, "2 items for you" or Running/Checking, its cost; amber edge needs him, red failed, orange stuck. Question cards: "waiting a while" means open past the stale limit (72 hours by default). Goal cards: "1 of 2 projects done · $0.50 of $5.00". [BoardView.swift: ProjectCardA] [BoardView.swift: QuestionCardA] [BoardView.swift: GoalCardA]
- Costs: "This month $4.12 of $25.00" with "16.5% used" and "$20.88 left" is API-key spend against the monthly cap; "Your Claude plan pays first" says who pays now; charts by day and by project; By project lists sessions beside the chart. [CostsView.swift: CostsContent] [CostsView.swift: projectLine]
- Work: each task with "Round 2", its model, a verdict (Passed / Failed / Stopped) and cost; the stepper Brief → Work → Check → Done tints the stage it is at. [GraphView.swift: TaskRowA] [GraphView.swift: LoopStepperA]
- Ideas: suggestions from the standing roles, with a size (Small / Medium / Large) and once approved "In work", "Done" or "On Kiln's Next list". [IdeasBoardA.swift: IdeaCard]
- Inbox cards: the project, the age, "Suggested" on the usual answer, "Snooze 1h". [InboxView.swift: InboxCard]
- Schedule cards: when ("Mondays 9:00"), "next in 2 days", and the last result ("Last passed", "Last hit a limit", "Not run yet"). [SchedulesA.swift: ScheduleText]

## iPhone

- Tabs Orchestrator / Board / Chats / More; the Board badge is open questions waiting for him (not approvals). [PhoneShellA.swift: PhoneTab]
- Chats tab: the bar's subtitle is the usage line ("Plan · 5h 23% · week 41%"); the pinned Orchestrator row shows a pulsing hammer while busy, its plan pill "0/1" (steps done of all, as on the Mac), the time and its last reply. Project rows show their plan pill ("changed" before it after a re-plan dropped steps), the time and "Asks: …", "Now: …", "Failed: …" or "Queued · …". Tapping a plan pill opens Progress, the steps. [PhoneChatsA.swift: PhoneChatsTab] [PlanViews.swift: PhonePlanCount] [PlanViews.swift: PhonePlanSheet]
- "3 working · 1 waiting" and worker rows, as on the Mac. [PhoneWorkersA.swift: PhoneWorkers]
- Board tab: Open questions, In progress, Done, Goals, Inactive. [PhoneBoardA.swift: PhoneBoardSections]
- More: Inbox "3 waiting", Work "2 active", Costs "$4.12" (API key this month). [PhoneShellA.swift: PhoneMoreSummary]
