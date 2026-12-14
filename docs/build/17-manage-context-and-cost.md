# 17. Manage context and cost

Long chats can take more tokens, and dropping their oldest messages can lose decisions. Record reported token usage on the run ledger and summarize older Teams turns before dropping them from the active history. You'll be able to compare seven days of usage in the web app and confirm that a long conversation's older decisions survive in its summary.

## Record usage and compact Teams history

1. In `engagement/runs.py`, add `input_tokens`, `cached_tokens`, and `output_tokens` to run rows. Add the columns to existing SQLite databases without replacing them. In `main.py` and `helpers.py`, accumulate usage from completed Responses events and helper responses when the provider reports it.
2. In `teams.py`, check history length after replying. At 20 entries, ask the summarizer in `helpers.py` to fold the oldest eight into the saved summary. Keep newer entries and preserve decisions, commitments, and unresolved questions in the summary. Record the model call on its own run and leave history intact if it fails.
3. In `src/web/api/src/routes/run-costs.ts`, total the fields by UTC day for the last seven days and return the five highest-usage recent runs. Register the route in `src/web/api/src/app.ts` and display the results in `src/web/client/src/pages/overview.tsx`.

## Check your work

From the repository root, run:

```powershell
Push-Location src\engagement-agent
uv run pytest tests/test_runs.py tests/test_teams.py
Pop-Location
Push-Location src\web\api
npm test
Pop-Location
```

Expect both suites to pass. Check that reported usage persists on a run, the API rolls up those rows, and compaction saves a summary while keeping newer messages. Older rows and runs without a provider usage report can show zeroes.

In the hosted environment:

1. In web chat, send `List the accounts you track.` In the engagement storage account's `runs` table, find the completed `responses` row. When the deployment reports usage, `input_tokens` and `output_tokens` should be positive; `cached_tokens` may be zero.
2. In a test Teams chat, include a recognizable decision early in the conversation, then keep chatting until the history reaches 20 entries. Check the Teams history row for a `history_summary` containing the decision and verify that the eight oldest entries were removed. The `runs` table should contain a successful `history_compaction` run.
3. In **Overview** > **Agent usage, past 7 days**, compare the UTC day's total against input plus output tokens on the run rows. Cached input is shown separately and is already included in input tokens. **Highest token runs** lists up to five recent runs by total tokens.

Use the panel to compare token usage, not to estimate your bill. Pricing depends on the model and deployment.
