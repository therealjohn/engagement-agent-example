# Stage 3: Use your own data privately

**Status:** Guide written. The private-data walkthrough hasn't been run end to end.

Run the [stage 2 agent](02-run-daily-review.md) against a small set of your own accounts. Keep the synthetic inputs and plans intact so you can switch back. The agent's tools and review rules stay the same; only its input data changes.

This stage uses local copies of source records so you can check what the model sees before giving an agent live access to a CRM, telemetry service, or account-manager workspace. It doesn't connect to or write back to those systems. No Azure resources are created, but model calls use your existing Foundry deployment and incur its usual charges.

## Before you start

- Complete stage 2 through the sample review, including setting `ENGAGEMENT_DATA_ROOT` in the selected `azd` environment. Stop the sample run with `Ctrl+C`.
- Choose two or three accounts that you're authorized to use with the selected Foundry project and model deployment. A local agent still sends prompts and tool results to the model. Inspector also shows request and tool details. Check your organization's policies for this data and keep transcripts, traces, and plans private. Use invented values if approval is unclear. See the [private data boundary](../private-data.md).
- Pick a review date. Include one account with a clear trigger, such as a commitment due before that date, and one with a meeting after that date and no overdue commitments or signals at threshold. Include only fields needed for the review. Leave out contact details, raw logs, and notes unrelated to the decision.

Run the PowerShell commands from the repository root unless told otherwise. Keep the same terminal open so it retains the folder paths.

## Step 1: Create a separate folder for the pilot

1. Read the folder that `azd` currently uses for the stage 2 sample:

    ```powershell
    $sampleRoot = azd env get-value ENGAGEMENT_DATA_ROOT
    if ($LASTEXITCODE -ne 0 -or -not $sampleRoot) {
        throw "Set ENGAGEMENT_DATA_ROOT in azd as described in stage 2, step 1."
    }
    $sampleRoot
    ```

    Confirm this is the stage 2 data folder outside the repository. You'll restore this value after the pilot.

2. The folder from stage 1 is already private and outside the repository. This child folder is optional; it keeps pilot records and plans separate from the stage 2 sample so you can switch between them without copying data back and forth. Create it if you want to preserve both sets:

    ```powershell
    $pilotRoot = Join-Path $sampleRoot "private-pilot"
    New-Item -ItemType Directory -Path $pilotRoot -ErrorAction Stop | Out-Null
    ```

    If `private-pilot` already exists, choose a new folder name in the first command rather than overwriting any earlier data. Using a child folder doesn't make the data more private; it's just an organizational boundary.

## Step 2: Prepare the inputs

For a few records, **skip to step 3 and enter them in Inspector**. The agent will create the JSON files for you. If you have data in a spreadsheet or an approved export, use the batch path below. The conversion runs locally without a model call.

### Batch path: Convert CSV snapshots locally

1. Create a folder for the CSV copies:

    ```powershell
    New-Item -ItemType Directory -Path (Join-Path $pilotRoot "exports") | Out-Null
    ```

2. In Excel or another local editor, make three UTF-8 CSV files in `exports`. Copy only the pilot rows and rename or select columns to match these headers. Include the header even when there are no signal or commitment rows.

    | File | CSV headers | How to map your export |
    |---|---|---|
    | `accounts.csv` | `id,name,owner,goal,last_engagement,next_engagement` | One row per priority account. Use a stable key such as `acct-01`. Leave `next_engagement` empty only if nothing is scheduled. |
    | `signals.csv` | `id,account_id,observed_on,metric,value,threshold,description` | Use a summarized measurement, such as ticket count, not the underlying tickets. Reuse the account key and give each signal a distinct ID such as `sig-01`. Use plain numbers with the same units for `value` and `threshold`. |
    | `commitments.csv` | `id,account_id,owner,due,description,status` | One row per promise, linked to the account key. Use a distinct ID such as `cmt-01` and set `status` to `open` or `done`. |

    Use `YYYY-MM-DD` for dates. Keep IDs unique across all three files. Include only signals relevant to your chosen review date: the stage 2 rules compare thresholds but don't filter signals by observation date.

3. Run this from the repository root. It converts the CSV rows, checks them with the stage 2 store, and writes the JSON copies only if the set is valid. It reuses the Python environment from stage 2.

    ```powershell
    cd src\agent-framework-agent-basic-responses
    @'
    import csv
    import math
    import os
    import sys
    from dataclasses import fields
    from pathlib import Path

    from engagement import store

    os.environ["ENGAGEMENT_DATA_ROOT"] = sys.argv[1]
    root = store.data_root()
    if any((root / "inputs" / f"{name}.json").exists() for name in store.FILES):
        raise SystemExit("Input JSON already exists. Import into a new pilot folder.")

    records = {}
    for name, record_type in store.FILES.items():
        path = root / "exports" / f"{name}.csv"
        expected = {field.name for field in fields(record_type)}
        with path.open(encoding="utf-8-sig", newline="") as source:
            reader = csv.DictReader(source)
            headers = reader.fieldnames or []
            if len(headers) != len(expected) or set(headers) != expected:
                raise SystemExit(f"{path.name}: expected columns {', '.join(sorted(expected))}.")
            rows = []
            for row in reader:
                location = f"{path.name} line {reader.line_num}"
                if None in row or any(value is None for value in row.values()):
                    raise SystemExit(f"{location}: row doesn't match the header.")
                row = {key: value.strip() for key, value in row.items()}
                if any(not value for key, value in row.items() if key != "next_engagement"):
                    raise SystemExit(f"{location}: a required value is blank.")
                if name == "accounts":
                    row["next_engagement"] = row["next_engagement"] or None
                if name == "signals":
                    for column in ("value", "threshold"):
                        try:
                            number = float(row[column])
                        except ValueError:
                            raise SystemExit(f"{location}: {column} must be a number.") from None
                        if not math.isfinite(number):
                            raise SystemExit(f"{location}: {column} must be finite.")
                        row[column] = number
                rows.append(record_type(**row))
        records[name] = rows

    if not records["accounts"]:
        raise SystemExit("accounts.csv must contain at least one account.")
    try:
        store.save(store.EngagementData(**records))
    except store.DataError as error:
        raise SystemExit(str(error)) from None
    print("Imported " + ", ".join(f"{len(rows)} {name}" for name, rows in records.items()) + ".")
    '@ | uv run --no-sync python - "$pilotRoot"
    cd ..\..
    ```

    Check that the counts match your exports. If validation fails, correct the CSV copies before proceeding. The conversion doesn't edit the source CSVs or send them to Foundry.

## Step 3: Start the pilot in Agent Inspector

1. Point the same `azd` environment at the pilot folder and check the active value:

    ```powershell
    azd env set ENGAGEMENT_DATA_ROOT "$pilotRoot"
    azd env get-value ENGAGEMENT_DATA_ROOT
    ```

    The value must end with the pilot folder name, not the sample folder. Leave the shell's `ENGAGEMENT_DATA_ROOT` unchanged; use `$pilotRoot` in PowerShell when opening pilot files.

2. Start a fresh local run. `azd` opens Agent Inspector:

    ```powershell
    azd ai agent run
    ```

3. If you skipped the CSV import, start a new conversation and send one message per record. Replace the angle-bracketed values with the approved pilot details. Wait for the agent to confirm each addition before sending the next one.

    | Record | Message to send |
    |---|---|
    | Account | `Add a customer: <name>, owned by <owner>. Goal: <short goal>. Last met <date>. Next meeting <date>.` If nothing is booked, say `No meeting is scheduled.` |
    | Signal, if needed | `Record a signal for <customer>: <metric> was <value> on <date>, with threshold <threshold>. Observation: <short factual description>.` |
    | Open commitment, if needed | `Record an open commitment for <customer>: <owner> promised to <short description> by <date>.` |

4. Send `List the accounts in this data set. Don't add or change anything.` Compare the names and count with your pilot list. If synthetic accounts appear, stop before requesting a review and check the `azd` path in step 3.1.

## Step 4: Run the review and check the plan

1. In Inspector, send `Create the engagement review as of <YYYY-MM-DD>.` Use the date you picked before starting.
2. Check that the plan covers every pilot account once. The triggered account should get a model decision with evidence from that account. The model may still recommend waiting if it explains why. The account without a trigger should get the automatic wait outcome. Compare cited signals and commitments with your source records.
3. Stop the agent with `Ctrl+C`. Confirm that the plan was saved under the pilot folder:

    ```powershell
    $reviewDate = Read-Host "Enter the review date (YYYY-MM-DD)"
    Get-Content -LiteralPath (Join-Path $pilotRoot "output\plan-$reviewDate.md")
    ```

    The saved file should record the same outcomes you saw in Inspector. Keep it outside the repository and out of shared screenshots or issue reports.

## Step 5: Switch back to the sample

From the same terminal, restore the original path before your next local run:

```powershell
azd env set ENGAGEMENT_DATA_ROOT "$sampleRoot"
azd env get-value ENGAGEMENT_DATA_ROOT
```

Confirm the value is the original sample folder. The pilot run doesn't change the sample files. Retain or remove the pilot exports, input copies, and plans according to your data policy. Deleting the pilot folder doesn't remove any conversation or telemetry data retained by your tooling or model service.

## Troubleshooting

| Problem | What to check |
|---|---|
| An import says `Duplicate id` or `unknown account` | Check that record IDs are unique and each `account_id` matches an `id` in `accounts.csv`. |
| A signal unexpectedly triggers a review | Check that `value` and `threshold` use the same units. Remove stale or future-dated observations from the pilot inputs. |
| Inspector still shows sample accounts | Check the selected `azd` environment and its `ENGAGEMENT_DATA_ROOT`. Stop the old run and restart after setting the pilot path. |
| No new plan file was saved | Check the reply for validation problems. If validation fails, an older plan for the same date isn't replaced. |

## Next

Stage 4 adds SQLite for follow-ups the team accepts and whether they are complete. Account, signal, and source-commitment snapshots remain in `inputs/`.
