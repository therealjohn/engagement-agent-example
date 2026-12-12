# Engagement Agent

Engagement Agent is an open-source customer engagement assistant built on Microsoft Foundry. It reviews your priority accounts, explains which ones need attention and why, and tracks who owns each follow-up and when it's due.

## What it does

- **Reviews accounts on a schedule.** A weekday review checks usage and support signals, overdue commitments, and accounts without a planned conversation. It recommends a next action or explains why an account can wait.
- **Tracks follow-ups across runs.** See what's open, who owns it, and what's been completed.
- **Works in a web app and Microsoft Teams.** Review accounts and follow-ups in the web app, chat with the agent in either place, and receive the weekday review in Teams once the bot is set up.
- **Uses Microsoft 365 context when connected.** Work IQ lets the agent use meetings, chats, and email to suggest follow-ups and prepare email drafts. It doesn't send email or book meetings.

## Try a review

Follow the [agent's local run instructions](src/engagement-agent/README.md) to connect to a Microsoft Foundry model and start the agent with the included sample data. Ask it:

> Create the engagement review as of 2026-12-10.

For example, Fabrikam's overdue security questionnaire calls for a follow-up before the next meeting. Northwind Traders can wait: its usage dip is within the expected range and a meeting is already scheduled.

Use the [build guide](docs/build/README.md) to deploy to Foundry and add the web app and Teams. If you're adapting the sample, see the [architecture](docs/reference/architecture.md) and [guidance for using your own data](docs/private-data.md).

## License

[MIT](LICENSE)
