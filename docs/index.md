---
title: Engagement Agent
description: Build an agent that reviews customer accounts, remembers follow-ups across runs, and delivers updates with Microsoft Foundry and Azure.
template: home.html
hide_sidebar: true
---

<div class="ea-home" markdown>

<section class="ea-hero" markdown>
<div class="ea-hero__copy" markdown>

# An agent that keeps your customer conversations moving

<p class="ea-lede">Build an agent that picks up where the last review left off. Engagement Agent checks which customer conversations need attention, proposes a next step, and keeps accepted follow-ups available for the next run. Start locally with sample data, then host the agent on Microsoft Foundry and add shared storage and scheduling on Azure.</p>

<div class="ea-actions" markdown>
[Build your own](build/01-set-up-workspace.md){ .ea-btn .ea-btn--primary }
[How it works](#how-a-review-works){ .ea-btn .ea-btn--ghost }
</div>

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
Each priority account gets a next action or a reason to wait. A later run checks what's changed, so a completed follow-up doesn't keep coming back as overdue.
</div>

<dl class="ea-does__list">
<div>
<dt>Reviews every weekday</dt>
<dd>After you enable the daily timer, an Azure Functions worker starts the review on weekday mornings. The hosted agent checks priority accounts and delivers the summary to your personal Teams chat.</dd>
</div>
<div>
<dt>Remembers what was promised</dt>
<dd>Azure Storage keeps the follow-ups and due dates available after a chat ends. An optional memory store keeps preferences and standing instructions separate from those records.</dd>
</div>
<div>
<dt>Works where you do</dt>
<dd>Chat with it in a personal Teams bot or in a React web app that shows customers, activity, blockers, and follow-ups from the same data.</dd>
</div>
<div>
<dt>Reads your work context</dt>
<dd>When you connect Work IQ and grant consent, the agent can use meetings, transcripts, chats, and email to suggest follow-ups and save email drafts. It doesn't send email.</dd>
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

<p class="ea-section__lede">Code applies the same review rules on every run. The model proposes a next step for accounts that need attention, and code checks its output before saving the plan.</p>

<ol class="ea-run__steps">
<li><span class="ea-run__who">Code</span><strong>Load</strong>Priority accounts, recent signals, and open commitments from engagement state.</li>
<li><span class="ea-run__who">Code</span><strong>Find candidates</strong>Accounts with no next engagement, overdue commitments, or signals at or above a threshold.</li>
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

[**Persistent agent patterns**<span>Decide what to persist, when to run, and which actions need approval.</span>](persistent-agents-guide.md)

[**Technology choices**<span>See what each component does and when another approach might fit.</span>](decisions/README.md)

[**Reference**<span>Repository layout, configuration, and architecture for adapting the sample.</span>](reference/README.md)

[**Customer engagement workflow**<span>See what happens between reviews and what Foundry and Azure handle.</span>](project-definition.md)

</div>

</section>

</div>
