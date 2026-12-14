# Persistent agent patterns

Use a persistent agent when work spans more than one conversation and the next action depends on what happened before. A customer check is more useful if the agent knows which commitments are still open, which it already raised, and when to look again. The [customer engagement sample](project-definition.md) shows how to build that continuity with Microsoft Foundry and Azure.

## 1. What you are building

### Tasks vs. goals

"Draft an email about the rollout" is a **task**. "Keep priority customer engagements moving" is a **goal**. Work toward the goal can span several runs: check the latest commitments, draft a follow-up when useful, and skip accounts that already have a next step. Define what the agent may decide on its own and what requires you.

### Working definitions

| Term | What it means in practice |
|---|---|
| Persistent | The agent has a stable identity and saves state that later runs use. A follow-up marked complete stays complete in a new conversation. |
| Always-on | The system can take new work between conversations without keeping the model running while it waits. |
| Proactive | A schedule or an event starts useful work without someone typing a prompt. |
| Run | One execution that handles a request or event and records an outcome. |

### First decide whether you need one

Use rules for work with a predictable answer, such as finding overdue commitments. Use the model when judgment matters, such as explaining which next step makes sense given incomplete evidence. Add autonomy gradually:

1. Observe: the agent reads and reports, but takes no actions.
2. Draft: the agent prepares actions for a human to approve.
3. Automate low-risk, reversible steps once your checks show they work. Keep approval for consequential actions.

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

Store pending work separately from the process that runs it. The inbox holds events and their status, while the timer store holds work that isn't due yet. Checkpoint long runs and save pending approvals outside the process so restarts don't lose progress. Add an outbox when delivery needs its own retries or timing rules.

In the [sample architecture](reference/architecture.md), Foundry hosts the agent, Azure Functions starts pending work, and Azure Storage keeps shared records. Application code still owns retry rules, approval checks, and what the model can do. Teams and the web app share the ledger without sharing a chat transcript.

## 3. Goals and task state

### Write the goal down

- Express each goal as an outcome with a measurable target and the metric that tracks it, plus the boundaries the agent must stay within.
- Re-load the goal and its constraints at the start of every run. Do not rely on it surviving in conversation history.
- The agent must not silently widen its own purpose. Goal changes should be visible and, for anything consequential, approved.
- Give users a way to correct what counts as success. For customer engagement, measure whether priority accounts have a useful next action or a justified reason to wait. Counting meetings alone rewards unnecessary scheduling.

### Scope agents so feedback generalizes

Choose a scope that lets corrections apply where they're relevant. A single owner's review agent can apply the owner's preferences across their accounts without turning those preferences into rules for everyone.

### Keep a task ledger outside the context window

Store tasks with an owner, deadline, and status outside the conversation. Load open tasks on each run and check current evidence before changing them. For the engagement sample, a saved proposal doesn't automatically become an accepted commitment, and a completed follow-up no longer triggers a review. [Build that ledger in SQLite first](build/04-remember-commitments.md).

### Prompt for variety and for restraint

Make "no action" a valid outcome. Test both sides of the rule: an overdue commitment should surface, while an account with an upcoming call and no new issue can wait.

## 4. Triggers and the run lifecycle

### Trigger sources

| Source | Examples | Notes |
|---|---|---|
| Real-world events | New email, opened PR, ticket update, webhook | Lowest latency. Verify signatures, acknowledge fast, process asynchronously. |
| Developer schedules | Nightly memory consolidation, weekly stale-PR sweep | Fixed cadence defined in code or config. |
| Agent schedules | "Follow up tomorrow," a daily brief the user requested | The agent sets its own timers. This is how a persistent agent orchestrates itself. |
| Heartbeat | Every N minutes, read a checklist and decide whether anything needs attention | The agent should stay silent when nothing does. It may edit its own checklist. |
| Polling | Systems without push | Persist a cursor or high-water mark. |

Start scheduled work from durable state so it doesn't depend on a particular chat thread. Route a reply to the conversation or stored request it answers. The sample's [Functions worker](build/13-add-an-event-inbox-and-timers.md) starts background runs without replaying prior chat history.

### Handle events safely

- **Deduplicate at intake.** Insert a row under a stable source event ID and treat an insert conflict as a duplicate. A stable ID alone won't prevent duplicates without a uniqueness check.
- **Allow one active worker per inbox or entity.** Two runs editing the same object cause conflicts. Batch pending events into the next run.
- **Decide what happens to events that arrive mid-run.** The options are: queue for the next run (a sensible default), fold into the current run, interrupt and restart, reject, or roll back. Choose per event type.
- **Gate before the model.** Use cheap rules or a small model to decide whether an event deserves the agent's attention at all.
- **Apply backpressure.** Bound concurrency per user or tenant, rate-limit model and tool calls, and turn low-priority backlog into a digest rather than many runs.
- **Prevent self-triggering loops.** An agent action can emit an event that wakes the same agent. Tag agent-originated events and ignore them, and apply per-entity rate limits.
- **Let the agent pause or ignore triggers.** Users and the agent itself need a way to stop or snooze a schedule. Cancelling one run does not stop an agent that will wake on the next trigger.

## 5. Durable execution and recovery

- Checkpoint completed work under a stable job ID. On retry, reload the checkpoint and continue at the saved cursor.
- Keep orchestration logic deterministic. Run nondeterministic work (model calls, tool calls) as recorded, retryable steps.
- Use a key that stays the same when the same intent is retried, such as a source event ID or the date of a daily review. Record the key before acting. If the external service accepts a send before your completion write, the record alone can't guarantee exactly-once delivery.
- Retry only transient errors, with capped exponential backoff and jitter. Cap retries overall.
- Return tool errors to the model as useful information, and distinguish "retry" (infrastructure failure) from "re-plan" (the approach was wrong).
- Cap every run by turns, tool calls, wall-clock time, and spend.
- Prefer reversible actions: drafts, staging, soft deletes, dry runs, plan-then-apply, a delay window before irreversible sends, and compensating actions for multi-step changes.
- Don't replay an irreversible action automatically when the outcome is unknown. Check the target system first.
- Decouple streaming from execution so clients can disconnect and rejoin a running job.

## 6. Memory

Use memory for context that helps the next run, such as a preference for short rationales. Keep authoritative records, such as a follow-up's due date, in the ledger. The sample's [Foundry memory adapter](build/06-add-memory.md) supports explicit save, recall, and delete operations without changing the engagement records.

### Store only what cannot be looked up

Store a reference rather than a full copy when the next run can fetch the current record from its source.

A practical set of tiers, loaded at different times:

| Tier | Contents | When loaded |
|---|---|---|
| Instructions (procedural) | Role, goal, rules, and standing instructions from the user | Every run, in full. The user isn't always present to steer, so never trim these silently; keep them small instead |
| Notes (semantic) | Facts about people, projects, and the domain, including the user's preferences and corrections | An index or a budgeted subset every run, and say what was left out; full entries on demand |
| History (episodic) | Past messages and actions, so the agent doesn't repeat itself | The last few every run for an agent that messages the user on its own; older ones searched on demand |
| Task progress | Task ledger and handoff notes | An index every run |

Instructions about agent behavior and notes about the user are different. Only the user can create an instruction, and an instruction is loaded on every run. Notes can come from the user or the agent, and they can be trimmed to a budget.

### Where memory comes from

Start with explicit corrections and confirmed outcomes. If a user asks for shorter review notes, save that preference and check that a later review follows it. A preference inferred from one edit deserves a lower trust level than an instruction the user supplied directly.

### Write policy

- Write on explicit triggers (a correction, a verified outcome), not after every turn.
- Record each entry's source, timestamp, trust level, and the run that wrote it.
- Give facts an expiry or a last-verified date.
- Do not store secrets, and minimize personal data.
- Let users inspect, correct, and delete what the agent remembers.

### Maintenance

The three hard problems are:

- Salience: what is worth keeping, and how important it is.
- Expiry: noticing when something is stale, such as a launch date that has passed.
- Duplication: merging new information into an existing entry instead of saving a copy that later contradicts it.

If you add a consolidation job, use it to merge duplicates and remove stale entries. Version the changes so you can revert a bad update.

Before compacting or replacing a long session, persist anything important to memory first. Every compaction loses detail.

### Memory can make things worse

An agent can recall a preference and still ignore it. Test what the agent does with recalled context, and give yourself a way to identify and revert an update that made behavior worse.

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

For a scheduled review, load the event, standing instructions, current records, and any relevant memories. Don't replay an entire chat to recover one decision.

- Keep the always-loaded portion (system prompt, tool list, memory index) small and stable, and use prompt caching.
- Retrieve just in time. Keep identifiers in context and fetch full content on demand.
- Give each run only the tools it needs. A scheduled review doesn't need all the tools available in interactive chat.
- Offload large tool inputs and outputs to files and keep references in context.
- Clear stale tool results. Summarize near the context limit, keeping decisions, open questions, and next steps.
- Use a read-only helper when research returns more detail than the main agent needs. In the [sample](build/15-add-helper-agents.md), helpers return a short summary or structured proposals, and code validates proposals before writing.
- Allow per-user reconfiguration of prompt, tools, and skills, especially in shared conversations.

## 8. Interacting with humans

Send an update when it helps the user act. A scheduled run can finish successfully without sending a message.

### Choose the right interaction

| Type | Use when | Example |
|---|---|---|
| Notify | Something is worth knowing, but no input is needed | "The vendor contract renews in 7 days." |
| Question | The agent is blocked on missing information or intent | "Should this go to the customer or the account team?" |
| Review | The agent proposes an action that needs approval | A drafted reply with approve / edit / reject |
| Silence | Nothing needs attention | Most heartbeats |

Record the user-facing outcome separately from whether the run succeeded, failed, or hit a limit.

### Aim for high signal

Evaluate the agent's decisions about when to speak using four outcomes:

|  | Agent acts or speaks | Agent stays silent |
|---|---|---|
| Matters | Useful action | Missed opportunity |
| Doesn't matter | Noise | Useful silence |

Noise trains users to mute the agent. Specific practices:

- Start quiet and earn more of the user's attention over time.
- Set an interrupt budget per user per day. Batch non-urgent items into digests and rank by urgency and confidence.
- Store open questions and their state. Don't repeat a question just because a timer fired again.
- Don't barge into human conversations. Decide deliberately when joining one is useful.
- Track the share of check-ins users actually act on, and the share they ignore.

### Design for fast review

- Make each request self-contained: the proposed action, why, the evidence, and a diff or preview.
- Lead with a one- or two-sentence headline and put details behind it.
- Offer one-click responses (approve, edit, reject, claim, dismiss), and capture a reason when practical.
- Consider bulk review for high-volume, low-risk actions; keep consequential decisions individually inspectable.
- Deliver messages where users already work, and post follow-ups back into the thread that started the work.

### Approvals as deferred actions

When the agent needs approval, save the exact operation and end or suspend the run. In the [sample's delete flow](build/12-require-approval-for-irreversible-actions.md), a Teams or web card sends a decision to application code. The handler checks that the request is still valid and applies the stored operation without resuming the model.

Set a timeout and a defined timeout behavior: do nothing, or escalate to another approver. Never auto-approve on timeout.

Narrow what requires approval so approvals remain meaningful. If users approve everything without reading, the control has failed.

### Build trust incrementally

Expand autonomy one action at a time based on verified outcomes and the cost of a mistake. Keep the change explicit and reversible. A good record of drafting emails doesn't authorize the agent to send them.

## 9. Identity, permissions, and security

An unattended run can access data or change records while no one is watching. Enforce permissions and approval checks in code rather than relying on prompt instructions.

### Know the five governance questions

For every deployment, you should be able to answer: which agents exist, who each one acts for, what it can do, how to shut it down, and what it did.

### Identity and credentials

- Give each agent its own identity, separate from any human's.
- For user-initiated work, run with the intersection of the user's and the agent's permissions. For background work, run under the agent's own service identity with its own narrow grants.
- Never place raw credentials in the agent's context or sandbox. Inject them through a proxy or broker outside the agent's environment.
- Avoid one shared, long-lived API key. Use short-lived, narrowly scoped tokens.
- Tie delegated grants and schedules to an owner. Revoke them when the owner leaves or the workflow is retired.

The sample's [Functions worker](build/13-add-an-event-inbox-and-timers.md) uses its own managed identity for storage and Foundry access. That identity doesn't inherit the user's [delegated Work IQ consent](build/09-add-work-context.md#step-5-sign-in-to-work-iq); unattended Work IQ scans stay disabled.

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

Correlate tool calls, state changes, errors, retries, and token usage with a run ID. Capture prompt or result content only when your access and retention rules permit it. The sample [records each run](build/11-record-every-run.md) in a ledger so you can look up the trigger and outcome even without a complete trace.

Inspect the sequence of actions as well as the final reply. A successful response doesn't tell you whether the agent called the right tool or applied the user's preference.

### Evaluate outcomes, not only outputs

An agent can produce readable reviews and still leave urgent work unassigned. Measure whether priority accounts have actionable next steps and whether the same completed follow-up keeps appearing, not just how many review messages arrived.

- Turn each goal into a metric recorded on individual traces. If the signal lives elsewhere (CRM, analytics, ticketing), instrument it back onto the trace.
- Compare successful and unsuccessful runs to find where behavior diverges.
- Benchmarks and offline evals help you ship with confidence. Production outcomes show what the tests missed. Use both.

### Build an eval program

- **Offline:** turn observed failures into regression cases with synthetic or approved fixtures. Rerun the cases after changes to prompts, tools, models, or memory.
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

Keep regression cases alongside the changes they test. The [Foundry evaluation walkthrough](build/10-improve-responses-with-evals.md) compares the same response cases before and after a fix, and checks Teams and web interactions separately.

### Investigating at scale

When you use an agent to analyze traces, guide it with named analysis methods (changes in tool usage, latency, turn counts, and tokens; signs of user dissatisfaction; unusually expensive paths for similar requests). With too little guidance it repeats a narrow set of analyses. With too much it misses related opportunities. Keep a low-frequency broad sweep outside your stated goals so you don't miss unrelated problems.

## 11. Cost control

- Let the model idle between runs. Account for other ongoing costs, such as storage and a timer polling for work.
- Gate events cheaply before invoking a large model. Use smaller models for triage and larger ones for hard steps.
- Keep the always-loaded context small and cacheable. Compact or offload aggressively.
- Batch and debounce bursts of events into a single run.
- Set budgets per run, per day, and per tenant (tokens, tool calls, wall-clock time) with hard stops on breach.
- Alert on cost per outcome and on abnormal call rates, not just total spend.
- Measure before adding memory or extra model calls. Compare token use with the quality of the outcome, not token use alone.
- Give developers per-run usage during development and operators limits and alerts in production. The [sample's usage panel](build/17-manage-context-and-cost.md) reports tokens, not a currency estimate.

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

Use these checks for your own deployment. The engagement sample illustrates the patterns; it doesn't implement every control on this list.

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

- Goals and triggers: LangChain's [From tasks to goals](https://www.langchain.com/blog/from-tasks-to-goals), Anthropic's [Building always-on agents](https://claude.com/resources/articles/building-always-on-agents), and Microsoft's [AI agent orchestration patterns](https://learn.microsoft.com/azure/architecture/ai-ml/guide/ai-agent-design-patterns).
- Context and memory: Anthropic's [Effective context engineering for AI agents](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents) and Ding et al.'s [survey on persistent memory, state, and governance](https://arxiv.org/abs/2606.30306) (preprint).
- User interaction and evaluation: LangChain's [What we've learned building proactive agents](https://www.langchain.com/blog/what-weve-learned-building-proactive-agents) and Anthropic's [Demystifying evals for AI agents](https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents).
- Security: Simon Willison's [lethal trifecta](https://simonwillison.net/2025/Jun/16/the-lethal-trifecta/), Meta's [Agents Rule of Two](https://ai.meta.com/blog/practical-ai-agent-security/), Beurer-Kellner et al.'s [prompt injection design patterns](https://arxiv.org/abs/2506.08837), and Dong et al.'s [memory injection research](https://arxiv.org/abs/2503.03704).
- Operations: the AWS Builders' Library on [timeouts, retries, and backoff](https://aws.amazon.com/builders-library/timeouts-retries-and-backoff-with-jitter/) and the [OpenTelemetry GenAI conventions](https://opentelemetry.io/docs/specs/semconv/gen-ai/).
