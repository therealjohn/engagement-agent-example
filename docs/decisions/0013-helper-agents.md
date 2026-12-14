# Helper agents

Give Work IQ research a narrow tool list so the helper that reads emails and transcripts can't directly change CRM records or send messages. The main agent receives a summary or validated proposal instead of the full Work IQ response.

## Requirements

| Requirement | Reason |
|---|---|
| The component reading Work IQ has no write tools | Email and chat content can contain instructions. The reader shouldn't have tools that can act on those instructions. |
| Changes from Work IQ content are validated in code | Model output from untrusted input is a proposal, not a command. |
| Long Work IQ answers don't fill the main agent's context | Each answer can be 12,000 characters. |
| No new consent for the user | Work IQ consent is per user and per connection, and a second consent flow is a support burden. |

## Decision

Run a researcher and extractor as Agent Framework `Agent` objects in the same container, each with only `ask_work_iq`:

- An extractor that returns structured items for the work scan. Code validates each item (known account, open follow-up on that account, evidence present, limits) before applying it.
- A researcher that answers a question in at most eight attributed lines. The main agent calls it through `research_work_context` and loses `ask_work_iq`.

Helpers can use a different model through `HELPER_MODEL_DEPLOYMENT`. They return results to their caller without invoking one another.

## Options considered

| Option | Decision |
|---|---|
| In-process helpers with narrow tool lists | Chosen and implemented. The helper's tool list limits its direct actions, but the shared process is not a security sandbox. No separate deployment or consent connection is configured. |
| A separate hosted agent per helper | Consider this if a helper needs a separate process, identity, or release cycle. Verify that its Work IQ connection and consent work before relying on it. |
| Foundry workflow agents | Not chosen. Routines can't invoke them, and the coordination here is a function call. |
| Keep one agent with stronger instructions | Rejected. Instructions are the control that fails under prompt injection. |

## Consequences

- A helper adds a model call and can reduce the raw text sent to the main agent. Compare total usage and response quality before assuming it's cheaper.
- Injection eval rows become part of the step 10 eval set.
- The meeting-request tools keep calling Work IQ directly, because they parse the answer in code and don't pass it to a model.
