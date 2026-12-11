# Building persistent, always-on, and proactive agents

A design guide for software engineers. It is technology-agnostic: where a source describes a specific product, the product is named only to illustrate a pattern. Sources are listed at the end, with notes on how much weight each deserves.

## 1. What you are building

### Tasks vs. goals

Most agents today take a **task**: a bounded action such as "write this email" or "fix this bug." A persistent agent takes a **goal**: an outcome it is responsible for over time, such as "keep my open PRs moving" or "grow blog readership 50% this year." LangChain describes the change as two shifts: "from specifying an action to specifying an outcome" and "from a bounded assignment to an ongoing responsibility."

That change has engineering consequences. The agent, not the user, chooses the next task. You can no longer predict which tools it will call. Nobody is watching when it runs. It needs a way to ask questions, a way to learn from corrections, and a way to decide that doing nothing is the right call.

### Working definitions

| Term | Meaning in this guide |
|---|---|
| Persistent | Has a stable identity and durable, mutable state, and later runs use that state. This is the defining property. |
| Always-on | A user-experience description. The agent is not running continuously. It sleeps between runs and wakes on events or timers. |
| Proactive | Starts work without a human prompt, from events, schedules, or its own follow-ups. |
| Run | One wake-up: event arrives -> session starts -> agent loop -> state is written back -> agent sleeps. |
| Harness | The agent loop and its context management, tools, hooks, and subagents. |
| Runtime | The infrastructure around the harness: triggers, queues, durable execution, storage, sandboxes, identity. |

The Always-On Agents survey (arXiv 2606.30306) gives a useful test. A system is an always-on agent if it has (1) persistent identity, (2) durable, mutable state that it owns, and (3) later actions that depend on that state. Once that state has consequences, the system also owes (4) accountability over time: you must be able to say what it knew, why it acted, and how to undo it.

Anthropic's framing is the most useful mental model for implementation: "An always-on agent is not actually 'always on.'" Each run is an ordinary agent loop. Persistence comes from what you store between runs.

### First decide whether you need one

Fixed automation is still the right choice for stable, well-defined work. Use an agent only where judgment is required, and prefer hybrids where deterministic code handles the predictable steps. Anthropic's and OpenAI's general agent guidance say the same thing: start with the simplest design that works and add autonomy only where it pays for itself.

When you do build one, roll it out the way you would onboard a new hire:

1. Observe: the agent reads and reports, but takes no actions.
2. Draft: the agent prepares actions for a human to approve.
3. Automate reversible steps once approval and edit rates show the drafts are reliably accepted.
4. Expand autonomy for a specific action only when users have stopped changing what the agent proposes for it.

## 2. Reference architecture

```text
 External events        Developer schedules      Agent-set timers
 (email, PRs, tickets)  (nightly, weekly)        (follow-ups, reminders)
        |                      |                        |
        v                      v                        v
   +-----------------------------------------------------------+
   | Event inbox (durable table; dedup by source ID; status)   |
   +-----------------------------------------------------------+
        |  one active worker per inbox/entity; batch pending events
        v
   +-------------------- Run (durable, checkpointed) ----------+
   |  Load: instructions, goal, memory index, task ledger       |
   |  Agent loop  --tool calls-->  Policy gateway  --> Tools     |
   |                                   |  (allow / block /      |
   |                                   |   hold for approval)   |
   |  Code execution --> Sandbox (no raw credentials)           |
   |  End: write state, memory, trace; then one of:             |
   |       send message | stay silent | defer for approval      |
   +-----------------------------------------------------------+
        |                     |                    |
        v                     v                    v
   Outbox / notifications   Memory + task store   Traces, outcomes,
   (where users work)       (files/DB, versioned) audit log
```

The components:

- **Event inbox.** A durable table of incoming work. The HTTP handler acknowledges quickly and writes the event. Events are deduplicated by source ID and carry a status. The inbox is the source of truth, so a run can be retried if a worker dies.
- **Timers.** A separate durable table for agent-set follow-ups (deadlines) and recurring schedules. A scheduler polls it, enqueues an event into the inbox, and wakes the worker. This can be custom code or a durable-execution engine.
- **Orchestrator and workers.** For availability, split a front-facing orchestrator that talks to users from background workers that do long jobs. Interactive work should take priority over scheduled work.
- **Durable execution.** Checkpoint progress and pending approvals outside the process. A run waiting on a human should park and hold no compute.
- **Memory and task store.** Plain files backed by a database or object store are usually enough. Models edit files well and humans can audit them.
- **Sandbox.** Keep the agent loop (the "brain") separate from code execution (the "hands"). A sandbox crash then does not lose durable state, and untrusted code stays isolated.
- **Policy gateway.** Deterministic enforcement at the model, tool, and network-egress boundaries.
- **Outbox.** A send tool is usually enough. Build a formal outbox (table plus dispatcher) only when you need pacing, batching, or delivery retries.
- **Observability.** Traces for every run, with delayed outcomes attached later, plus an audit log the agent cannot write to.

Keep agent state outside every user surface. Work that starts in a chat channel should be able to continue in a web UI or email without losing context.

## 3. Goals and task state

### Write the goal down

- Express each goal as an outcome with a measurable target and the metric that tracks it, plus the boundaries the agent must stay within.
- Re-load the goal and its constraints at the start of every run. Do not rely on it surviving in conversation history.
- The agent must not silently widen its own purpose. Goal changes should be visible and, for anything consequential, approved.
- Give users a way to correct the agent's interpretation of success. "It's never wise to blindly optimize a metric" (LangChain). Reward hacking is a real risk: an agent told to remove bugs could delete the code.

### Scope agents so feedback generalizes

Choose the unit of an agent so that one correction improves many future runs. In LangChain's account of the startup Actively, one agent per customer account meant sales reps "make the same corrections in agent after agent." Rebuilding around a "motion" (one job applied across many accounts) meant "one correction carries over to every account."

### Keep a task ledger outside the context window

The agent turns a goal into tasks, works some of them, and updates the list. Store that list as structured data with explicit status, acceptance criteria, owner, and timestamps. Anthropic's long-running harness guidance adds several concrete practices:

- An initializer run creates the environment, a progress file, and a structured task list with every item initially marked incomplete.
- Each later run starts by getting its bearings: read the progress file and recent history, verify the environment, and run smoke tests.
- Work one task at a time. End every run in a clean, resumable state with a short handoff note covering what was done, what is next, and any known issues.
- Mark a task done only on external verification (tests, checks, observed outcomes), never on the agent's own say-so. Make acceptance criteria immutable to the agent. Structured formats such as JSON are less likely to be rewritten carelessly than prose.
- Before acting on a remembered task or fact, re-check it against the live system. The world may have changed since the last run.

### Prompt for variety and for restraint

Goal-driven agents tend to propose the same few tasks repeatedly. Prompt explicitly for varied options, and evaluate for repetition. Equally, "ongoing responsibility does not mean the agent should always find something to do. Sometimes doing nothing is the right action." Make "no action" an explicit, valid outcome of every run.

## 4. Triggers and the run lifecycle

### Trigger sources

| Source | Examples | Notes |
|---|---|---|
| Real-world events | New email, opened PR, ticket update, webhook | Lowest latency. Verify signatures, acknowledge fast, process asynchronously. |
| Developer schedules | Nightly memory consolidation, weekly stale-PR sweep | Fixed cadence defined in code or config. |
| Agent schedules | "Follow up tomorrow," a daily brief the user requested | The agent sets its own timers. This is how a persistent agent orchestrates itself. |
| Heartbeat | Every N minutes, read a checklist and decide whether anything needs attention | The agent should stay silent when nothing does. It may edit its own checklist. |
| Polling | Systems without push | Persist a cursor or high-water mark. |

A schedule can either start a new thread or resume an existing one. Resuming lets a daily check remember yesterday's results. A continuation event, such as a user replying to the agent, should resume the session it belongs to.

### Handle events safely

- **Deduplicate at the edge.** Use the source event ID (or a content hash) as the key. Starting a run with a deterministic ID, such as `email-<messageId>`, gives deduplication for free.
- **Allow one active worker per inbox or entity.** Two runs editing the same object cause conflicts. Batch pending events into the next run.
- **Decide what happens to events that arrive mid-run.** The options are: queue for the next run (a sensible default), fold into the current run, interrupt and restart, reject, or roll back. Choose per event type.
- **Gate before the model.** Use cheap rules or a small model to decide whether an event deserves the agent's attention at all.
- **Apply backpressure.** Bound concurrency per user or tenant, rate-limit model and tool calls, and turn low-priority backlog into a digest rather than many runs.
- **Prevent self-triggering loops.** An agent action can emit an event that wakes the same agent. Tag agent-originated events and ignore them, and apply per-entity rate limits.
- **Let the agent pause or ignore triggers.** Users and the agent itself need a way to stop or snooze a schedule. Cancelling one run does not stop an agent that will wake on the next trigger.

## 5. Durable execution and recovery

- Persist state after every step under a thread or session ID, so a crashed run resumes instead of restarting.
- Keep orchestration logic deterministic. Run nondeterministic work (model calls, tool calls) as recorded, retryable steps.
- Make every side-effecting tool idempotent. Derive an idempotency key from the run and step IDs, check before acting, and prefer upserts. Steps re-execute on resume, so a non-idempotent tool sends the same email twice.
- Retry only transient errors, with capped exponential backoff and jitter. Cap retries overall.
- Return tool errors to the model as useful information, and distinguish "retry" (infrastructure failure) from "re-plan" (the approach was wrong).
- Cap every run by turns, tool calls, wall-clock time, and spend.
- Prefer reversible actions: drafts, staging, soft deletes, dry runs, plan-then-apply, a delay window before irreversible sends, and compensating actions for multi-step changes.
- Be careful with rollback itself. The survey notes that a retried call can duplicate an irreversible effect, or restore authority that was already used up.
- Decouple streaming from execution so clients can disconnect and rejoin a running job.

## 6. Memory

Memory is what makes a persistent agent improve. It also introduces most of the long-term risk. "Storing memory is the easy part" (LangChain). The work is in deciding what to store, keeping it current, and being able to undo it.

### Store only what cannot be looked up

"Memory should only hold what the agent can't look up again" (Anthropic). For everything else, store a pointer to the source system and fetch it when needed.

A practical set of tiers, loaded at different times:

| Tier | Contents | When loaded |
|---|---|---|
| Instructions (procedural) | Role, goal, rules, and standing instructions from the user | Every run, in full. The user isn't always present to steer, so never trim these silently; keep them small instead |
| Notes (semantic) | Facts about people, projects, and the domain, including the user's preferences and corrections | An index or a budgeted subset every run, and say what was left out; full entries on demand |
| History (episodic) | Past messages and actions, so the agent doesn't repeat itself | The last few every run for an agent that messages the user on its own; older ones searched on demand |
| Task progress | Task ledger and handoff notes | An index every run |

Instructions about agent behavior and notes about the user are different. Only the user can create an instruction, and an instruction is loaded on every run. Notes can come from the user or the agent, and they can be trimmed to a budget.

### Where memory comes from

LangChain names four signals:

- Seed: existing knowledge, such as a user's sent folder or existing docs.
- Feedback: corrections, edits, and rejections, ideally with reasons. Diffing a user's edits against the agent's drafts teaches style.
- Outcomes: delayed results, such as whether a drafted email got a reply.
- Discovery: things the agent learned while working.

Feedback should compound. "Rejecting a blog topic should inform future topic selection, not just the current draft."

### Write policy

- Write on explicit triggers (a correction, a verified outcome), not after every turn.
- Attach provenance to every entry: source, timestamp, trust level, the run that wrote it, and the authority under which it was written. The survey calls these fields a "governance envelope" and finds most systems store only the value.
- Give facts an expiry or a last-verified date.
- Do not store secrets, and minimize personal data.
- Keep memory inspectable and editable by the people it concerns. An audit cited in the survey found that 96% of 2,050 real ChatGPT memory entries were created by the system without the user authorizing them.

### Maintenance

The three hard problems are:

- Salience: what is worth keeping, and how important it is.
- Expiry: noticing when something is stale, such as a launch date that has passed.
- Duplication: merging new information into an existing entry instead of saving a copy that later contradicts it.

Run consolidation as a scheduled background job (often called "dreaming"). It reads recent traces, updates and deduplicates memory, and removes stale or contradictory entries before the next run. Version memory so a bad consolidation can be reverted.

Before compacting or replacing a long session, persist anything important to memory first. Every compaction loses detail.

### Memory can make things worse

The survey reports that consolidated memory can improve results and then decline "below the no-memory baseline." Reflection can confirm its own mistakes, and learned procedures drift. It also observes that "recall is not compliance": agents can recall a correction and still violate it. The survey's proposed rule is "controlled compounding": adaptation is safe only if you can identify, de-authorize, and revert the specific memory update that caused a regression. In practice:

- Version memory and keep the run ID that wrote each entry.
- Treat memory changes like code changes. Run regression evals after significant consolidation.
- Track whether remembered preferences are actually followed, not just recalled.

### Memory poisoning

Persistent memory turns a one-time prompt injection into a lasting compromise (MINJA, AgentPoison, OWASP agentic threats).

- Do not let content from untrusted sources write to trusted memory without validation or human review.
- Separate memory by trust tier, user, and tenant.
- Treat retrieved memory as data, not as instructions.
- Keep snapshots so you can roll back.

### Memory scope in multi-user settings

Use separate scopes: user memory (isolated per person), agent memory (shared across users of one agent), and organization memory (usually read-only, shared across agents). Deletion must propagate to every derived copy.

## 7. Context engineering for each run

Nobody types a prompt when a schedule fires. The context is assembled entirely from instructions, memory, the triggering event, and fresh data from connected systems. Context is a limited attention budget, so assemble it carefully:

- Keep the always-loaded portion (system prompt, tool list, memory index) small and stable, and use prompt caching.
- Retrieve just in time. Keep identifiers in context and fetch full content on demand.
- Use progressive disclosure: show short descriptions of tools and skills, and load full definitions when needed.
- Offload large tool inputs and outputs to files and keep references in context.
- Clear stale tool results. Summarize near the context limit, keeping decisions, open questions, and next steps.
- Use subagents for isolated research that returns a condensed result. Be cautious with parallel subagents that write shared state, because they fragment context.
- Allow per-user reconfiguration of prompt, tools, and skills, especially in shared conversations.

## 8. Interacting with humans

As agents take on more goals, "your attention becomes the scarce resource" (LangChain). A proactive agent "has to be proactive without being annoying."

### Choose the right interaction

| Type | Use when | Example |
|---|---|---|
| Notify | Something is worth knowing, but no input is needed | "The vendor contract renews in 7 days." |
| Question | The agent is blocked on missing information or intent | "Should this go to the customer or the account team?" |
| Review | The agent proposes an action that needs approval | A drafted reply with approve / edit / reject |
| Silence | Nothing needs attention | Most heartbeats |

Every run should end in exactly one of three states: sent a message, stayed silent, or deferred an action for approval.

### Aim for high signal

Evaluate the agent's decisions about when to speak using four outcomes:

|  | Agent acts or speaks | Agent stays silent |
|---|---|---|
| Matters | Useful action | Missed opportunity |
| Doesn't matter | Noise | Useful silence |

Noise trains users to mute the agent. Specific practices:

- Start quiet and earn more of the user's attention over time.
- Set an interrupt budget per user per day. Batch non-urgent items into digests and rank by urgency and confidence.
- Never ask the same question twice. A heartbeat that repeats the same ping every 30 minutes is, in LangChain's words, "a terrible UX." Store open questions and their state.
- Don't barge into human conversations. Decide deliberately when joining one is useful.
- Track the share of check-ins users actually act on, and the share they ignore.

### Design for fast review

"Review is how your feedback gets back into memory." Slow review starves the agent of feedback and turns the human into the bottleneck.

- Make each request self-contained: the proposed action, why, the evidence, and a diff or preview.
- Lead with a one- or two-sentence headline and put details behind it.
- Offer one-click responses (approve, edit, reject, claim, dismiss), and capture a reason when practical.
- Build bulk review for high-volume actions. LangChain found per-item approval in a chat tool did not scale for outbound email and built a dedicated review UI.
- Deliver messages where users already work, and post follow-ups back into the thread that started the work.

### Approvals as deferred actions

When the agent needs approval, end the run and save the session at the pending tool call. Show the request to the user. Their answer arrives as a new inbox event that resumes the session. No worker sits blocked while waiting.

Set a timeout and a defined timeout behavior: do nothing, or escalate to another approver. Never auto-approve on timeout.

Narrow what requires approval so approvals remain meaningful. If users approve everything without reading, the control has failed.

### Build trust incrementally

Memory builds trust, and trust earns autonomy. LangChain's example: let the agent book meetings without asking once users stop changing the times it proposes. Make these promotions explicit, per action type, and reversible.

## 9. Identity, permissions, and security

"Permissions are where always-on agents carry the most risk" (Anthropic), because a run holds access while nobody is watching. "You cannot rely on prompt instructions or probabilistic guardrails alone" (LangChain). Enforce boundaries in code.

### Know the five governance questions

For every deployment, you should be able to answer: which agents exist, who each one acts for, what it can do, how to shut it down, and what it did.

### Identity and credentials

- Give each agent its own identity, separate from any human's.
- For user-initiated work, run with the intersection of the user's and the agent's permissions. For background work, run under the agent's own service identity with its own narrow grants.
- Never place raw credentials in the agent's context or sandbox. Inject them through a proxy or broker outside the agent's environment.
- Avoid one shared, long-lived API key. Use short-lived, narrowly scoped tokens.
- Watch for "zombie agents" (survey): schedules that keep firing after the owner leaves or credentials lapse. Tie delegated authority to an owner and expire it.

### Shared conversations

In a channel, each message can come from a different person. Tool and credential access must depend on both the context and who is present. For example, LangChain's sales agent enables its email tools only in direct messages and disables them in shared channels.

### Prompt injection from triggers

Ambient agents read untrusted input by design: emails, tickets, web pages, webhook payloads. Apply two rules from security researchers:

- **The lethal trifecta** (Simon Willison): an agent with access to private data, exposure to untrusted content, and the ability to communicate externally can be tricked into exfiltrating data. Remove at least one of the three.
- **Agents Rule of Two** (Meta): within one session, an agent should have at most two of: processing untrusted input, accessing sensitive systems or data, and changing state or communicating externally. If it needs all three, require human approval or split the work across sessions.

Additional controls:

- Treat untrusted content as data, never as authority. Don't let it choose tools, recipients, or destinations.
- Default-deny network egress with an allowlist. Neutralize markdown images and links that can carry data out.
- Process risky input in a low-privilege context and pass only structured results to the privileged one (see the dual-LLM, plan-then-execute, and related patterns in "Design Patterns for Securing LLM Agents against Prompt Injections").
- Use classifiers and guardrails as defense in depth, not as the primary control.

### Enforce policy at three boundaries

| Boundary | Controls |
|---|---|
| Model | Model allowlist, PII stripping, hourly and daily spend caps (these also catch retry loops) |
| Tools | Per-tool allow / block / require-approval; server-side argument validation; separate read and write tools; read-only by default |
| Egress | Default-deny allowlist of domains and recipients; caps on recipients and send volume |

Classify actions by reversibility and blast radius. Reads and reversible low-risk writes can run automatically. Messages to others, purchases, publishing, account changes, deletions, and anything privileged should require approval until earned otherwise.

### Stopping the agent

Cancelling one run is not enough, because the agent wakes on the next trigger. Provide:

- A per-agent, per-tenant, and global kill switch checked at every step.
- Circuit breakers that trip on error rates, spend, or repeated identical actions.
- Credential revocation as a hard stop.
- A safe mode (read-only or notify-only).
- Easy pause, revoke, and delete controls for end users.

### Audit

Record an immutable entry for every action: the agent, who it acted for, the trigger, model and prompt versions, tool calls with arguments and results, approvals, and the policy that applied. Keep the audit log outside the agent's write access.

## 10. Observability and evaluation

### Traces are the primary record

When nobody watches the agent, traces are how you know what it did. Capture the full trajectory: prompts, tool calls, state transitions, retries, latency, tokens, and cost, correlated by run, session, and trigger. Attach delayed outcomes to the original trace, even when they arrive days later.

Persistent agents often fail "while returning a clean response": they loop, ignore preferences, or quietly give up. Status-code and keyword monitoring miss these. Look at trajectories.

### Evaluate outcomes, not only outputs

An agent can succeed at every request and still fail the goal. LangChain's internal video agent completed every edit request without errors, but edits regenerated the whole video and changed scenes the user had already approved. Projects with follow-up edits were less likely to be published. Only the production outcome (was the content actually posted?) revealed the problem.

- Turn each goal into a metric recorded on individual traces. If the signal lives elsewhere (CRM, analytics, ticketing), instrument it back onto the trace.
- Compare successful and unsuccessful runs to find where behavior diverges.
- Benchmarks and offline evals help you ship with confidence. Production outcomes show what the tests missed. Use both.

### Build an eval program

- **Offline:** datasets built from production failures, run as regression tests before every change to prompts, tools, models, or memory logic. Replay recorded event histories as fixtures.
- **Online:** continuous scoring of sampled production runs, sliced by user, surface, and trigger type, to catch drift.
- **Trajectory checks:** assert on the path, not just the final answer. Did it use the right tool? Did it respect a known preference? Did it ask for approval where required?
- **Judgment checks:** notification volume and quality against the action matrix in section 8.
- **Memory checks:** time to draft approval, edit distance between drafts and what users sent, reply rates, and whether remembered preferences are followed.
- **Governance checks:** use deterministic assertions, not model judges, for invariants such as "deleted data never reappears," "authority never widens," and "every write has provenance." Score required behavior and prohibited behavior separately. A system with no memory passes every no-leak check by doing nothing.
- **Adversarial tests:** injected instructions in emails, tickets, and documents; poisoned memory; self-triggering events.

Memory changes can alter behavior with no code change, so treat a consolidation job as a deployment that needs regression coverage.

### Improve the agent with an eval loop

A persistent agent improves through a repeatable loop that turns observed failures into eval cases:

1. **Find bad behavior.** Sources include user reports, review of transcripts and traces, online scoring, and outcome metrics that diverge from the goal.
2. **Capture it as an eval case.** Reproduce the failure with synthetic or approved data. Describe the required behavior as observable checks, such as which tool must run, what the reply must contain, and what it must never contain, rather than one exact wording.
3. **Confirm the case fails** against the current version. A case that passes before the fix can't show that the fix worked.
4. **Change the agent.** The fix might be in instructions, tool design, state handling, or presentation code. Wording changes don't fix wrong tool use.
5. **Verify.** Rerun the eval and compare its scores with the baseline run.
6. **Ship** the change together with the new case, and rerun the eval before later releases.
7. **Monitor** production and harvest new failures into the dataset, which restarts the loop.

Use evals, not unit tests, for model behavior. Replies vary from run to run, and each real reply costs a model call, so an exact-output test is either brittle or expensive. Score pass rates across the dataset and look for consistent changes rather than one row flipping. Keep unit tests for deterministic code such as renderers, state transitions, and policy checks.

Each pass adds a case to the dataset, so later changes to the prompt, model, tools, or memory are checked against every failure you've already fixed. The loop doesn't change the agent on its own. A developer reviews each new case and each change before it ships. Letting an agent rewrite its own instructions from production feedback without that review risks the memory poisoning and silent goal widening described in [Failure modes](#12-failure-modes).

The [polish guide](build/polish-agent.md) applies this loop to real response failures with Foundry evaluations.

### Investigating at scale

When you use an agent to analyze traces, guide it with named analysis methods (changes in tool usage, latency, turn counts, and tokens; signs of user dissatisfaction; unusually expensive paths for similar requests). With too little guidance it repeats a narrow set of analyses. With too much it misses related opportunities. Keep a low-frequency broad sweep outside your stated goals so you don't miss unrelated problems.

## 11. Cost control

- Sleep between runs. The agent should spend nothing when nothing is happening.
- Gate events cheaply before invoking a large model. Use smaller models for triage and larger ones for hard steps.
- Keep the always-loaded context small and cacheable. Compact or offload aggressively.
- Batch and debounce bursts of events into a single run.
- Set budgets per run, per day, and per tenant (tokens, tool calls, wall-clock time) with hard stops on breach.
- Alert on cost per outcome and on abnormal call rates, not just total spend.
- Budget for memory growth and for governance operations themselves. The survey cites a TCO study in which plain retrieval matched the best accuracy of more complex memory systems at 8.4x lower cost. Measure before adding memory complexity.
- Give makers per-run cost visibility during development, and give admins limits and alerts in production. Copilot Studio's per-run reports and tenant-level limits are one example.

## 12. Failure modes

| Failure | Mitigation |
|---|---|
| Runaway loops, retry storms | Turn, time, and spend caps; detect repeated identical calls; circuit breakers; kill switch |
| Self-triggering loops | Tag and ignore agent-originated events; per-entity rate limits |
| Duplicate side effects after a crash | Idempotency keys; durable execution; check before acting |
| Lost or duplicated events | Durable inbox as source of truth; dedup by source ID; status tracking |
| Concurrent runs on one entity | One active worker per inbox or entity |
| Declaring a task done too early | External verification; acceptance criteria the agent cannot edit |
| Local success, global failure | Outcome metrics on traces; compare successful and failed runs |
| Metric over-optimization, reward hacking | Human-correctable success criteria; governance on destructive actions |
| Repetitive or unvaried work | Prompt for variety; evaluate for repetition |
| Compulsive activity | Make "no action" a first-class outcome |
| Notification fatigue, nagging | Start quiet; interrupt budgets; digests; track open questions; measure act-on rate |
| Forgetting feedback | Write corrections to memory; check compliance, not just recall |
| Stale or contradictory memory | Expiry dates; scheduled consolidation; merge instead of append; re-verify before acting |
| Memory poisoning | Trust tiers; provenance; review gates for untrusted writes; snapshot rollback |
| Memory degrading results | Versioned memory; regression evals after consolidation; revert specific updates |
| Prompt injection and exfiltration | Rule of Two; egress allowlist; untrusted content as data only |
| Credential misuse | Per-agent identity; credential proxy; scoped, short-lived tokens; permission intersection |
| Zombie agents | Tie schedules and grants to an owner; expire delegated authority |
| Silent degradation after model or prompt changes | Versioning; offline regression evals; online monitoring; canary releases |
| Human becomes the bottleneck | Fast and bulk review; narrow approvals; earned autonomy |

## 13. Launch checklist

Goal and scope

- [ ] The goal, metric, and boundaries are written down and loaded on every run.
- [ ] Fixed automation was considered for the predictable parts.
- [ ] The agent has one owner and one purpose, and the unit of scope lets corrections generalize.
- [ ] "No action" is a valid, tested outcome.

Runtime

- [ ] Events go into a durable, deduplicated inbox with status tracking.
- [ ] Only one worker runs per inbox or entity. Mid-run events have a defined policy.
- [ ] Timers and schedules are durable and can be paused by users and the agent.
- [ ] Runs checkpoint, resume after a crash, and park without compute while awaiting approval.
- [ ] Every side-effecting tool is idempotent.
- [ ] Runs are capped by turns, tool calls, time, and spend.

Memory

- [ ] Memory holds only what cannot be looked up again.
- [ ] Every entry has provenance and an expiry or last-verified date.
- [ ] Untrusted content cannot write to trusted memory without review.
- [ ] Consolidation runs on a schedule, and memory is versioned and revertible.
- [ ] Users can see, edit, and delete what the agent remembers about them.

Human interaction

- [ ] Each run ends in message, silence, or a deferred approval.
- [ ] Interrupt budgets and digests are in place, and repeated questions are suppressed.
- [ ] Review requests are self-contained and fast, with bulk review where volume requires it.
- [ ] Approval timeouts escalate or do nothing. They never auto-approve.

Security and governance

- [ ] The agent has its own identity, and credentials never enter its context or sandbox.
- [ ] Rule of Two or lethal-trifecta analysis was done for each session type.
- [ ] Policy is enforced at the model, tool, and egress boundaries.
- [ ] Kill switches, circuit breakers, safe mode, and credential revocation are tested.
- [ ] An immutable audit log records each action, who it was for, and which policy applied.

Evaluation and operations

- [ ] Goal metrics are recorded on traces, including delayed outcomes.
- [ ] Offline regression datasets include production failures and adversarial cases.
- [ ] Online evaluation watches outcomes, notification quality, and memory compliance.
- [ ] Cost per outcome is monitored, with alerts and hard limits.

## Sources

Provided articles:

- LangChain, "From tasks to goals" (Harrison Chase, Nov 2026). Defines the task-to-goal shift and the resulting needs: task generation, tool controls, an inbox for questions, feedback, triggers, and memory. https://www.langchain.com/blog/from-tasks-to-goals
- LangChain, "Building Persistent Agents" (Dec 2026 white paper). The most complete architecture source: designed, observed, and governed behavior; harness and runtime patterns; memory signals and scopes; governance. https://www.langchain.com/blog/building-persistent-agents
- LangChain, "Toward goal-oriented agent improvement with LangSmith Engine" (Dec 2026). Outcome metrics on traces and the Content Studio case study. Partly product marketing. https://www.langchain.com/blog/goal-oriented-agent-improvement-langsmith-engine
- LangChain, "What We've Learned Building Proactive Agents" (Nov 2026). Triggers, memory maintenance, the action matrix, and review UX. https://www.langchain.com/blog/what-weve-learned-building-proactive-agents
- Anthropic, "Building always-on agents" (Nov 2026). The run model and the five primitives (inbox, timers, memory, permissions, outbox). Vendor guidance; cost figures are Anthropic's own and not independently checked. https://claude.com/resources/articles/building-always-on-agents
- Ding et al., "Always-On Agents: A Survey of Persistent Memory, State, and Governance in LLM Agents" (arXiv 2606.30306, June 2026). Definitions, the governance envelope, state lifecycle, and evaluation gaps. A preprint without peer review; the authors call their counts "scoping estimates" and their pilot "not a leaderboard." https://arxiv.org/abs/2606.30306
- Unlimited AI, "Always-On AI Agents and OpenAI Dots Explained" (Oct 2026). Useful control checklist and staged rollout. A secondary source with no named author; its claims about OpenAI products are unverified and were not used here. https://unlimitedai.org/2026/10/03/always-on-ai-agents-openai-dots/
- Microsoft, "Agents that are persistent," Copilot Studio October 2026 release roundup. Illustrates agent identity, process memory, triggers, escalation, and cost governance as product features. Marketing content with little technical depth. https://www.microsoft.com/en-us/copilot/blog/copilot-studio/new-and-improved-agents-that-are-persistent-agents-for-customer-conversations-and-improved-maker-experience-in-microsoft-copilot-studio/

Additional sources:

- Anthropic, "Building effective agents." https://www.anthropic.com/engineering/building-effective-agents
- Anthropic, "Effective harnesses for long-running agents." https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents
- Anthropic, "Effective context engineering for AI agents." https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents
- Anthropic, "How we built our multi-agent research system." https://www.anthropic.com/engineering/multi-agent-research-system
- Anthropic, "Demystifying evals for AI agents." https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents
- OpenAI, "A practical guide to building agents." https://cdn.openai.com/business-guides-and-resources/a-practical-guide-to-building-agents.pdf
- LangChain, "Introducing ambient agents" (notify / question / review). https://www.langchain.com/blog/introducing-ambient-agents
- Microsoft, "AI agent orchestration patterns." https://learn.microsoft.com/azure/architecture/ai-ml/guide/ai-agent-design-patterns
- Temporal documentation on durable workflows. https://docs.temporal.io/workflows
- AWS Builders' Library, "Timeouts, retries, and backoff with jitter." https://aws.amazon.com/builders-library/timeouts-retries-and-backoff-with-jitter/
- Park et al., "Generative Agents" (memory stream and reflection). https://arxiv.org/abs/2304.03442
- Packer et al., "MemGPT." https://arxiv.org/abs/2310.08560
- Lin et al., "Sleep-time Compute." https://arxiv.org/abs/2504.13171
- Sumers et al., "Cognitive Architectures for Language Agents" (CoALA memory taxonomy). https://arxiv.org/abs/2309.02427
- Dong et al., "Memory Injection Attacks on LLM Agents via Query-Only Interaction" (MINJA). https://arxiv.org/abs/2503.03704
- Chen et al., "AgentPoison." https://arxiv.org/abs/2407.12784
- Simon Willison, "The lethal trifecta for AI agents." https://simonwillison.net/2025/Jun/16/the-lethal-trifecta/
- Meta, "Agents Rule of Two: A practical approach to AI agent security." https://ai.meta.com/blog/practical-ai-agent-security/
- Beurer-Kellner et al., "Design Patterns for Securing LLM Agents against Prompt Injections." https://arxiv.org/abs/2506.08837
- Debenedetti et al., "Defeating Prompt Injections by Design" (CaMeL). https://arxiv.org/abs/2503.18813
- OWASP, "Agentic AI: Threats and Mitigations." https://genai.owasp.org/resource/agentic-ai-threats-and-mitigations/
- OWASP, "Top 10 for Agentic Applications for 2026." https://genai.owasp.org/resource/owasp-top-10-for-agentic-applications-for-2026/
- OpenTelemetry GenAI semantic conventions. https://opentelemetry.io/docs/specs/semconv/gen-ai/

Some practices in this guide are engineering synthesis rather than a claim from a single source: self-trigger loop prevention, interrupt budgets (no published thresholds exist), and memory expiry policies (published guidance is thin). Treat them as starting points to validate with your own evals.
