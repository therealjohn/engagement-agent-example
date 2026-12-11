# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Developers learning to build persistent, always-on agents on Microsoft Foundry. They want a working example they can follow step by step and then adapt.

## Product Purpose

Engagement Agent is an open-source sample: a customer engagement agent that reviews priority accounts every weekday, says which conversations need attention and why, and tracks commitments over time. The documentation teaches how to build it one runnable step at a time.

## Positioning

A complete, opinionated Microsoft Foundry implementation of persistent-agent patterns, with the reasoning behind each technology choice recorded as decision records.

## Operating Context

The agent runs as a Foundry hosted agent. People use it through a React web app and a personal Teams bot; a weekday Foundry routine sends the review to Teams at 08:00. Work IQ adds meetings, chats, and email as context.

## Capabilities and Constraints

- Code selects candidate accounts and validates output; the model explains and proposes next steps.
- Follow-ups are added only when explicitly accepted; email is draft-only.
- Entra ID authentication; no keys in source control.
- Stages 10 (coordinate and schedule) and 11 (observe and evaluate) are planned, not built.

## Brand Commitments

- Name: Engagement Agent.
- The incumbent web app uses Figtree, ink `#1b2438`, and indigo accent `#303f83`.
- Primary action wording: "Build your own". Avoid "stage" language in calls to action.
- Plain, specific prose without hype.

## Evidence on Hand

- Synthetic sample accounts in `samples/data/` (Contoso, Fabrikam, Northwind Traders, Adventure Works, Tailwind). Label any illustration built from them as sample data.
- No customers, testimonials, benchmarks, or screenshots exist. Do not invent them.

## Product Principles

- Every claim matches what the sample actually implements.
- Each build step ends with something the reader can run and check.
- Explain why a technology was chosen, not only how to use it.
