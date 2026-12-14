# 11. Record every run

A saved review plan doesn't tell you what started the run or whether a retry sent the same card twice. Add middleware that records each run and caps its work, use stable keys for effects, and use ETags to prevent overlapping writes from losing updates. You'll be able to look up a run by its trigger and outcome and check whether it delivered a card.

## What you'll build

| Piece | Where | Purpose |
|---|---|---|
| `runs` table | Azure Tables (hosted), SQLite (local) | One row per run with trigger, status, outcome, tool-call count, and error |
| `effects` table | Azure Tables, SQLite | One row per side effect that must happen once, keyed by a hash of its idempotency key |
| `engagement/runs.py` | Agent | Run records, the two middleware classes, and the effect helpers |
| `RunRecorder` agent middleware | `main.py` | Records every run, whichever surface started it |
| `RunLimits` function middleware | `main.py` | Counts tool calls and time, and stops a run at its limits |
| `update_with_etag` | `engagement/azure_storage.py` | Read-modify-write with retry on conflict |
| Span attributes | Both middleware classes | `engagement.run_id`, `engagement.trigger`, and `engagement.owner` on the trace |

## Before you start

- Complete steps 5 through 10. Use a test azd environment with synthetic data.
- You need `azd provision` rights on the environment, because this step adds two tables in Bicep. `azd deploy` alone doesn't create them.

## What the framework gives you

The middleware below relies on the streaming behavior in the sample's pinned Agent Framework packages. Rerun the streaming tests after upgrading either package.

- `AgentMiddleware.process(context, call_next)` wraps one `agent.run`. `FunctionMiddleware.process(context, call_next)` wraps one tool call. Register both with `Agent(middleware=[...])`; the agent passes function middleware to the chat client for you.
- Values that agent middleware puts in `context.function_invocation_kwargs` reach function middleware as `context.kwargs`. They aren't passed to the tool functions, so the model can't see or supply them. That's how the run ID travels from one middleware to the other.
- In function middleware, an ordinary exception becomes a tool error and the model keeps going. `MiddlewareTermination(result=...)` ends the tool loop cleanly. `MiddlewareFailure` aborts the run.
- The Responses host always calls `agent.run(stream=True)` and doesn't pass the Responses request `metadata` to the agent. Web chat and routine runs therefore look the same to middleware. Both are recorded with trigger `responses`, with the hosted session ID as the source and the caller's user ID when the host provides one. Step 13 gives background runs their own trigger and an inbox event ID.
- With `stream=True`, `call_next` returns before the run has done any work. The run ends during the stream's pulls. `ResponseStream.with_pull_context_manager` wraps each pull, including the last one, which raises `StopAsyncIteration`. The recorder uses it to finish the run.

## Step 1: Add the run record and tables

Create `src/engagement-agent/engagement/runs.py` with a `Run` dataclass:

| Field | Meaning |
|---|---|
| `id` | `run-<UTC yyyymmddThhmmssffffffZ>-<8 hex>`, so row keys sort by start time |
| `owner` | `default` until per-owner partitions exist. It's also the table partition key |
| `trigger` | `teams` or `responses` for this chapter; step 13 records background runs as `inbox` |
| `source_id` | Teams activity ID, or the hosted session ID for Responses runs |
| `caller` | User ID from the request context, or empty |
| `status` | `running`, `succeeded`, `failed`, or `capped` |
| `outcome` | `sent` if anything reached Teams during the run, otherwise `silent`. Step 12 adds `deferred` |
| `started_at`, `ended_at` | ISO timestamps |
| `tool_calls` | Count, written when the run finishes |
| `error` | Exception type and message, first 1,000 characters |

A web chat reply is `silent`: the user is looking at the answer, so nothing was pushed to them.

Hosted, rows go to the `runs` Azure table. Add `runs` and `effects` to `tableNames` in `infra/modules/engagement-storage.bicep`. Azure Tables doesn't create a table on first write, so without them every claim fails with `TableNotFound`. Locally, `runs.py` creates `runs` and `effects` tables in the SQLite file `state.py` already uses (`ENGAGEMENT_DATA_ROOT/state/engagement.sqlite3`).

Keep three context variables in `runs.py`: the trigger, the source, and the current run ID. `runs.triggered_by("teams", activity_id)` labels runs started inside a block. Tools call `runs.current_run_id()`.

A failure to write the record is logged and never stops the user's run.

## Step 2: Record every run in one place

`teams.answer` calls `agent.run` for Teams, and the Responses host calls it for the web app and routines. Register both middleware classes on the `Agent` in `main.py`, so every path goes through the same code:

```python
agent = Agent(
    ...,
    middleware=runs.middleware(),  # [RunRecorder(), RunLimits()]
)
```

`RunRecorder.process` does this:

1. Starts a run with the trigger and source from the context variables, and sets the span attributes.
2. Puts the run ID in `context.function_invocation_kwargs["engagement_run_id"]`.
3. Calls `call_next()` with the run active. An exception finishes the run as `failed` and is re-raised.
4. For a streaming run, calls `context.result.with_pull_context_manager(...)` with a context manager that makes the run current during each pull and finishes the run on `StopAsyncIteration` (succeeded) or any other exception (failed). Then it returns.
5. For a non-streaming run, marks a Teams run with reply text as `sent` and finishes it as `succeeded`.

In `teams.answer`, wrap the call:

```python
with runs.triggered_by("teams", activity_id):
    async with asyncio.timeout(runs.max_seconds() + 30):
        result = await agent.run(...)
```

A timeout replies "That took longer than I'm allowed to run. Ask again, or ask for a smaller piece of it." instead of holding the Teams turn.

`finish` counts only the first call, so a run can't be finished twice. A run that hit its limit is recorded as `capped` whatever ended it.

## Step 3: Make side effects happen once

Add the effect helpers to `runs.py`:

- `claim(key)` inserts a `started` row whose ID is the SHA-256 of the key. The insert is the check: `create_entity` fails with `ResourceExistsError` (SQLite: `IntegrityError`) if another run holds the key. It returns `claimed`, `done` (with the stored result), or `busy`.
- `complete(claim, result)` marks the row `done`. `release(claim)` deletes it so a later attempt can try again.
- `once(key, action, done=..., busy=...)` claims, awaits the action, and completes; if the action raises, it releases and re-raises.
- `text_key(prefix, *ids, text)` builds a key from stable IDs plus a hash of free text.

A row left `started` by a run that stopped is the "side-effect watermark" from Foundry's [resilience guidance](https://learn.microsoft.com/azure/foundry/agents/concepts/long-running-agent-resilience#preserve-agent-progress). After `RUN_MAX_SECONDS + 60` it's stale, and the next claim takes it over: Tables replaces it with an ETag condition, SQLite with an `UPDATE ... WHERE started_at = ?`, so only one run wins. For a message to the user, sending twice after a crash is better than never sending.

Derive keys from stable domain IDs, not the run ID, unless the key only needs to stop repeats within one run. A retried routine starts a new run.

| Side effect | Where | Key |
|---|---|---|
| Reply to a Teams message | `teams.reply_once`, around the whole answer-and-send | `reply:<activity id>` |
| Daily status card sent outside a Teams turn | `status_card.show_status_update` | `status-card:<date>` |
| Follow-up created from work context | `work_context.add_follow_up_from_work_context` | `work-followup:<source key>` |
| Teams message from `send_teams_message` | `teams.send_teams_message`, only when a run is active | `teams-message:<run id>:<hash of text>` |

The daily routine sends its card through `show_status_update(send_to_teams=true)`, not `save_review_plan`; `save_review_plan` only shows a card during a Teams turn. The key is the date alone. A first draft keyed it on the date and title, but a retry is a new model run that usually writes a different title, so the key missed the retries it was meant to catch. The cost is that one status card per day reaches Teams outside a Teams turn. A later request that day gets "Today's status card was already sent to Teams, so it wasn't sent again. To send something new today, use send_teams_message." and the web still shows the card. Step 16 replaces this with per-account keys. The date is the container's date, which is UTC when hosted.

`present_card` takes an optional `once_key` and uses it only for sends outside a Teams turn. Inside a turn, the reply key already covers it. `_send_activity` calls `runs.mark_sent()` after a successful send, which sets the run's outcome.

The work-scan follow-up claims its key before creating the follow-up, so two overlapping scans can't both create one. It then increments `created_this_scan` through `update_with_etag` and gives the slot back if the cap was already reached.

## Step 4: Write shared rows safely

Add `update_with_etag(name, row_key, change, attempts=5)` and `ConflictError` to `azure_storage.py`. It reads the row, calls `change(row)` on a plain dict, and writes with `create_entity` if the row was missing or `update_entity(mode=MERGE, etag=..., match_condition=IfNotModified)` if not. On a 412 or 409 it waits with jittered backoff and tries again; after five tries it raises `ConflictError`. Keep `change` free of side effects, because it can run more than once.

Each module gets an `_update(change)` that uses `update_with_etag` hosted and a module `threading.Lock` around the JSON file locally. Tools run in worker threads, so the local files need the lock. Use it in:

- `teams.append_history`
- `work_context.finish_work_scan`, `_mark_processed`, `_index_meeting`, and the draft index in `save_email_draft`
- The `created_this_scan` counter in `add_follow_up_from_work_context`

Blind writes that set a whole value, such as saving the Teams conversation reference, stay as upserts. SQLite updates in `state.py` are already single statements, so they need no change.

## Step 5: Cap every run

`RunLimits` counts tool calls per run and checks elapsed time. The limits come from the environment:

| Setting | Default | Meaning |
|---|---|---|
| `RUN_MAX_TOOL_CALLS` | `40` | Tool calls allowed in one run |
| `RUN_MAX_SECONDS` | `300` | Time for one run, also used for the Teams timeout and the stale-effect rule |

Past a limit, the middleware returns "This run reached its limit. Don't call more tools. Stop, and report what you finished and what is left." as the tool result without calling the tool, and marks the run capped. If the model calls tools twice more anyway, the middleware raises `MiddlewareTermination`, which ends the tool loop. No custom exception is needed.

To change the limits hosted, add them to the agent service `env` block in `azure.yaml` and run `azd deploy`. A daily review with five accounts uses about 10 tool calls. Check the counts in the `runs` table after a week and adjust.

## Check your work

Run the unit tests from `src/engagement-agent`:

```powershell
uv run pytest -q
```

If `uv run` fails with "uv trampoline failed to canonicalize script path" (seen when the working directory has a `\\?\` prefix), call the virtual environment's Python directly: `.venv\Scripts\python.exe -m pytest -q`.

`tests/test_runs.py` drives a real `Agent` with a scripted chat client, against local storage and an in-memory fake of Azure Tables. It covers a Teams run with tools seeing the run ID, a streaming run that finishes, the tool-call cap, a failed run, `once`, stale and busy claims, release on failure, a redelivered Teams message answered once, a retried routine sending one status card even with a new title, the work scan saving one follow-up per source, and two concurrent history writes that both survive. `tests/conftest.py` points `ENGAGEMENT_DATA_ROOT` at a temporary folder for every test, so tests never write to your real data.

From the repository root, start the agent with `azd ai agent run`. In a second terminal with the same `ENGAGEMENT_DATA_ROOT`, send `azd ai agent invoke --local "Which accounts do you track?"` and read the newest run:

```powershell
python -c "import sqlite3,os; c=sqlite3.connect(os.path.join(os.environ['ENGAGEMENT_DATA_ROOT'],'state','engagement.sqlite3')); print(c.execute('select trigger,status,outcome,tool_calls from runs order by started_at desc, rowid desc limit 1').fetchone())"
```

Expect `('responses', 'succeeded', 'silent', 1)` or a similar tool count.

In the hosted environment:

1. Run `azd provision` to create the `runs` and `effects` tables, then `azd deploy`.
2. Send a Teams message. In the storage account, open the `runs` table (Azure portal Storage browser or Azure Storage Explorer). The newest row has trigger `teams`, status `succeeded`, outcome `sent`, and the Teams activity ID as `source_id`.
3. Send a web chat message. A new row has trigger `responses` and outcome `silent`.
4. Run `azd ai routine dispatch daily-review` twice. You get one card in Teams. In the second run, the status tool returns "Today's status card was already sent to Teams..." (visible in the run's trace). The `effects` table has one `done` row for the card.
5. In Application Insights, search traces for `engagement.run_id` with the ID of one run and find its spans. If the attribute isn't there, see Troubleshooting.

## Troubleshooting

| Problem | What to check |
|---|---|
| `TableNotFound` in the agent log, and no rows in `runs` | The tables don't exist. Run `azd provision`; `azd deploy` doesn't apply Bicep. |
| Runs stay in `running` | The process stopped, or a client closed a stream before the end. Treat a `running` row older than `RUN_MAX_SECONDS` as failed. Step 13's worker does this on each tick. |
| `ConflictError` appears in replies | Something writes the same row in a tight loop, or a `change` function calls `update_with_etag` on the same row. |
| `engagement.run_id` doesn't appear in traces | Check that Application Insights receives spans from the hosting library and that the run ID is set on an exported span. Use the `runs` table to look up the run while you troubleshoot trace export. |
| The daily card never sends after a crash | An effect row stuck in `started`. It becomes claimable after `RUN_MAX_SECONDS + 60`. |
| A Teams message gets no reply | Look for an `effects` row whose key is `reply:<activity id>`. If it's `started`, an earlier attempt is still answering or stopped; a stopped one becomes claimable after `RUN_MAX_SECONDS + 60`. A redelivered message is skipped on purpose while the first answer runs. |

## Costs and cleanup

The `runs` and `effects` tables add a few table transactions per run. Set a retention policy for these tables before sustained use. The inbox cleanup in step 13 doesn't delete run or effect records.

## Next step

The run ledger shows what the agent did and gives side effects a key to prevent duplicate execution. [Step 12](12-require-approval-for-irreversible-actions.md) uses that record to tie each deletion request to its originating run and moves approval from the prompt into code.
