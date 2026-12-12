---
title: Engagement Agent
description: Build a persistent customer engagement agent with Microsoft Foundry, one runnable step at a time.
template: home.html
hide_sidebar: true
---

<div class="ea-home" markdown>

<section class="ea-hero" markdown>
<div class="ea-hero__copy" markdown>

# An agent that keeps your customer conversations moving

<p class="ea-lede">Engagement Agent reviews your priority accounts every weekday morning. It tells you which conversations need attention and why, proposes the next step, and remembers what everyone promised. You build it yourself on Microsoft Foundry, one runnable step at a time.</p>

<div class="ea-actions" markdown>
[Build your own](build/01-set-up-workspace.md){ .ea-btn .ea-btn--primary }
[How it works](#how-a-review-works){ .ea-btn .ea-btn--ghost }
</div>

<p class="ea-stack">Microsoft Foundry hosted agent &middot; Agent Framework for Python &middot; Azure Storage &middot; React web app &middot; Microsoft Teams &middot; Work IQ &middot; Entra ID, no keys</p>

</div>

<figure class="ea-teams" aria-label="Example daily review message in Microsoft Teams">
<div class="ea-teams__clock" aria-hidden="true">08:00</div>
<div class="ea-teams__window">
<div class="ea-teams__bar">
<span class="ea-teams__avatar" aria-hidden="true">EA</span>
<span class="ea-teams__name">Engagement Agent</span>
<span class="ea-teams__time">Thu 08:00</span>
</div>
<div class="ea-teams__msg">
<p class="ea-teams__title">Daily review, Thursday, December 10</p>
<p class="ea-teams__intro">Three accounts need attention today. One can wait.</p>
<ol class="ea-review">
<li class="ea-review__item ea-review__item--act">
<span class="ea-review__acct">Fabrikam</span>
<span class="ea-review__why">Security questionnaire is 5 days overdue (Jordan Patel). Production rollout waits on it.</span>
<span class="ea-review__next">Ask Jordan for a send date before the December 16 call.</span>
</li>
<li class="ea-review__item ea-review__item--act">
<span class="ea-review__acct">Adventure Works</span>
<span class="ea-review__why">Weekly active users are 32% below the pre-outage level.</span>
<span class="ea-review__next">Propose a recovery check-in with the account owner.</span>
</li>
<li class="ea-review__item ea-review__item--act">
<span class="ea-review__acct">Contoso</span>
<span class="ea-review__why">14 support tickets in 7 days, above the threshold of 10, after two teams joined the pilot.</span>
<span class="ea-review__next">Draft the support-readiness plan before the December 18 call.</span>
</li>
<li class="ea-review__item ea-review__item--wait">
<span class="ea-review__acct">Northwind Traders</span>
<span class="ea-review__why">A 4% usage dip is within normal variation. Renewal pricing is due December 20.</span>
<span class="ea-review__next">Wait. Nothing new to discuss before the December 15 call.</span>
</li>
</ol>
</div>
</div>
</figure>
</section>

<section class="ea-section ea-does" markdown>

## What it does

<div class="ea-does__grid" markdown>

<div class="ea-does__lead" markdown>
The agent's job is a pipeline of customer conversations that keeps moving: each priority account has a justified next engagement or an explicit reason to wait, and every commitment has an owner and a date. It doesn't book meetings to raise a number.
</div>

<dl class="ea-does__list">
<div>
<dt>Reviews every weekday</dt>
<dd>A Foundry routine runs the review at 08:00 and sends the summary to you in Teams. It reads priority accounts, telemetry signals, and open commitments.</dd>
</div>
<div>
<dt>Remembers what was promised</dt>
<dd>Accepted follow-ups, owners, and due dates persist between runs. Foundry memory keeps your instructions, preferences, and outcomes across sessions.</dd>
</div>
<div>
<dt>Works where you do</dt>
<dd>Chat with it in a personal Teams bot or in a React web app that shows customers, activity, blockers, and follow-ups from the same data.</dd>
</div>
<div>
<dt>Reads your work context</dt>
<dd>Through Work IQ it can read meetings, transcripts, chats, and email, then suggest follow-ups and save email drafts. It never sends email on its own.</dd>
</div>
</dl>

</div>
</section>

<section class="ea-section ea-preview" markdown>

## See it in use

The web app brings account health, blockers, and follow-ups into one workspace.

![Engagement Agent overview showing customer attention, blocker and follow-up counts, and due work.](assets/images/engagement-overview.png)

See how the agent [delivers the daily review in Teams](build/08-add-teams.md#routine-to-teams).

</section>

<section class="ea-section ea-run" id="how-a-review-works" markdown>

## How a review works

<p class="ea-section__lede">Code decides what to look at and checks the answer. The model explains and proposes. That split keeps reviews repeatable and every proposal tied to evidence.</p>

<ol class="ea-run__steps">
<li><span class="ea-run__who">Code</span><strong>Load</strong>Priority accounts, recent signals, and open commitments from engagement state.</li>
<li><span class="ea-run__who">Code</span><strong>Find candidates</strong>Accounts with no next engagement, overdue commitments, or signals above a threshold.</li>
<li><span class="ea-run__who ea-run__who--model">Model</span><strong>Judge and explain</strong>A next step or an explicit reason to wait, citing the evidence used.</li>
<li><span class="ea-run__who">Code</span><strong>Validate</strong>Every priority account covered, every claim backed by known evidence, every commitment owned and dated.</li>
</ol>

</section>

<section class="ea-section ea-build" markdown>

## Build it step by step

<p class="ea-section__lede">Each step ends with something you can run and check before moving on. Start on your machine with sample data, then host it, then bring it into your workday.</p>

<div class="ea-route" markdown>

<div class="ea-leg" markdown>
<h3 class="ea-leg__title">Run it on your machine</h3>

1. [Set up your workspace](build/01-set-up-workspace.md)<span>A Foundry project, a model deployment, and a private data folder.</span>
2. [Run a daily review on sample data](build/02-run-daily-review.md)<span>Your first plan: who needs attention, why, and what to do next.</span>
3. [Use your own data privately](build/03-use-private-data.md)<span>Real accounts that never enter the repository.</span>
4. [Remember commitments between reviews](build/04-remember-commitments.md)<span>Follow-ups with owners and due dates that persist.</span>

</div>

<div class="ea-leg" markdown>
<h3 class="ea-leg__title">Host it in Foundry</h3>

5. [Deploy the agent to Foundry](build/05-deploy-to-foundry.md)<span>A hosted agent backed by Azure Table and Blob Storage.</span>
6. [Add Foundry memory](build/06-add-memory.md)<span>Instructions, preferences, and outcomes recalled across sessions.</span>

</div>

<div class="ea-leg" markdown>
<h3 class="ea-leg__title">Bring it into your day</h3>

7. [Add the web app](build/07-add-web-app.md)<span>Review customers and follow-ups, and chat with the agent.</span>
8. [Add the Teams bot and daily routine](build/08-add-teams.md)<span>The weekday review arrives in Teams at 08:00.</span>
9. [Add Microsoft 365 work context](build/09-add-work-context.md)<span>Meetings, chats, and email turned into follow-ups and drafts.</span>

</div>

</div>

<div class="ea-actions ea-actions--center" markdown>
[Build your own](build/01-set-up-workspace.md){ .ea-btn .ea-btn--primary }
[See the whole path](build/README.md){ .ea-btn .ea-btn--quiet }
</div>

</section>

<section class="ea-section ea-deeper" markdown>

## Go deeper

<div class="ea-deeper__grid" markdown>

[**Persistent agent concepts**<span>The patterns behind always-on, proactive agents, independent of any product.</span>](persistent-agents-guide.md)

[**Decision records**<span>Why each Microsoft technology was chosen and what was considered instead.</span>](decisions/README.md)

[**Reference**<span>Repository layout, configuration, and architecture for adapting the sample.</span>](reference/README.md)

[**Documentation map**<span>Every page, the scenario, and the private data boundary.</span>](overview.md)

</div>

</section>

</div>
