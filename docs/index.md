---
title: Engagement Agent
description: Build an agent that reviews customer accounts, remembers follow-ups across runs, and delivers updates with Microsoft Foundry and Azure.
template: home.html
hide_sidebar: true
---

<div class="ea-home" markdown>

<section class="ea-hero" markdown>
<div class="ea-hero__copy" markdown>

<h1 id="an-agent-that-keeps-your-customer-conversations-moving" data-hero-title>
<span class="sr-only">An agent that keeps your customer conversations moving</span>
<span class="ea-hero__prefix" aria-hidden="true">An agent that</span>
<span class="ea-hero__promises" aria-hidden="true">
<span class="ea-hero__promise" data-preview-promise="ea-preview-review" data-active>keeps customer conversations <span class="ea-hero__end">moving</span></span>
<span class="ea-hero__promise" data-preview-promise="ea-preview-meeting" hidden>spots when it’s time to check <span class="ea-hero__end">in</span></span>
<span class="ea-hero__promise" data-preview-promise="ea-preview-draft" hidden>drafts the next <span class="ea-hero__end">follow-up</span></span>
<span class="ea-hero__promise" data-preview-promise="ea-preview-follow-up" hidden>tracks commitments to <span class="ea-hero__end">completion</span></span>
</span>
</h1>

<p class="ea-lede">Start with a local review on sample data. Add durable follow-ups, scheduled checks, and Teams delivery with Microsoft Foundry and Azure.</p>

<div class="ea-actions" markdown>
[Build your own](build/01-set-up-workspace.md){ .ea-btn .ea-btn--primary }
[How it works](#how-a-review-works){ .ea-btn .ea-btn--ghost }
</div>

</div>

<figure class="ea-teams" aria-label="Example engagement agent messages" data-hero-preview>
<div class="ea-teams__window">
<div class="ea-teams__bar">
<svg class="ea-teams__avatar" viewBox="0 0 32 32" aria-hidden="true" focusable="false"><path d="M8 9h16v11H14l-4 4v-4H8z"/><path d="M12 15h1m3 0h1m3 0h1"/></svg>
<span class="ea-teams__name">Engagement Agent</span>
</div>
<div class="ea-teams__scenes">
<div class="ea-teams__scene" id="ea-preview-review" data-preview-scene data-active>
<p class="ea-teams__event"><time datetime="2026-12-14T08:00:00-05:00">Mon, 8:00 AM</time><span>Scheduled review</span></p>
<p class="ea-teams__message">Morning! Two accounts need a follow-up today. Northwind can wait.</p>
<div class="ea-teams__card">
<p class="ea-teams__title">Your daily review</p>
<ul class="ea-review">
<li>
<strong>Fabrikam</strong>
<span>Security questionnaire overdue. Ask Jordan for a send date.</span>
</li>
<li>
<strong>Adventure Works</strong>
<span>Usage is still down after the outage. Suggest a recovery check-in.</span>
</li>
<li class="ea-review__wait">
<strong>Northwind Traders</strong>
<span>No new issues. Keep the December 15 call.</span>
</li>
</ul>
</div>
</div>
<div class="ea-teams__scene" id="ea-preview-meeting" data-preview-scene hidden>
<p class="ea-teams__event"><time datetime="2026-12-14T10:42:00-05:00">Mon, 10:42 AM</time><span>Usage signal</span></p>
<p class="ea-teams__message">Contoso's weekly active users are up 28% since Nov 23. Want to check in with Mei next week about expanding the rollout?</p>
<div class="ea-teams__card">
<p class="ea-teams__title">Contoso rollout check-in</p>
<p class="ea-teams__detail">Tue, Dec 22 &middot; 10:00–10:30 AM ET &middot; Mei Tanaka</p>
<div class="ea-teams__chart">
<p class="ea-teams__chart-label">Weekly active users <strong>250 to 320</strong></p>
<svg viewBox="0 0 320 88" role="img" aria-labelledby="ea-usage-title" focusable="false">
<title id="ea-usage-title">Contoso weekly active users: 250 on Nov 23, 258 on Nov 30, 286 on Dec 7, and 320 on Dec 14.</title>
<path class="ea-teams__chart-grid" d="M29 12H311 M29 36H311 M29 60H311"/>
<path class="ea-teams__chart-area" d="M31 60L123 55L215 35L307 12V60Z"/>
<path class="ea-teams__chart-line" d="M31 60L123 55L215 35L307 12"/>
<g class="ea-teams__chart-points"><circle cx="31" cy="60" r="3"/><circle cx="123" cy="55" r="3"/><circle cx="215" cy="35" r="3"/><circle cx="307" cy="12" r="4"/></g>
<g class="ea-teams__chart-ticks"><text x="0" y="16">320</text><text x="0" y="40">285</text><text x="0" y="64">250</text><text x="29" y="82">Nov 23</text><text x="311" y="82" text-anchor="end">Dec 14</text></g>
</svg>
</div>
<div class="ea-teams__card-actions" role="group" aria-label="Meeting proposal preview">
<button type="button" class="ea-teams__accept" data-preview-decision="accept" aria-pressed="false">Accept</button>
<button type="button" data-preview-decision="discard" aria-pressed="false">Discard</button>
</div>
<p class="ea-teams__detail ea-teams__result" data-preview-result role="status">Preview only. In the sample, you send the invite in Teams.</p>
</div>
</div>
<div class="ea-teams__scene" id="ea-preview-draft" data-preview-scene hidden>
<p class="ea-teams__event"><time datetime="2026-12-15T11:15:00-05:00">Tue, 11:15 AM</time><span>Email draft</span></p>
<p class="ea-teams__message">Fabrikam's questionnaire is still open. I saved a draft for Jordan with a reminder about tomorrow's rollout call.</p>
<div class="ea-teams__card">
<p class="ea-teams__title">Security questionnaire follow-up</p>
<p class="ea-teams__detail">To: Jordan Patel &middot; Fabrikam</p>
<p class="ea-teams__draft">Hi Jordan, do you have a send date for the security questionnaire? A date before tomorrow's rollout call would help us keep the rollout on track.</p>
<p class="ea-teams__detail">Saved for review. No email sent.</p>
</div>
</div>
<div class="ea-teams__scene" id="ea-preview-follow-up" data-preview-scene hidden>
<p class="ea-teams__event"><time datetime="2026-12-16T13:15:00-05:00">Wed, 1:15 PM</time><span>Follow-up update</span></p>
<p class="ea-teams__message">Jordan confirmed the questionnaire was delivered. I marked the follow-up complete, so it won't come up as overdue tomorrow.</p>
<div class="ea-teams__card">
<p class="ea-teams__title">Fabrikam security questionnaire</p>
<dl class="ea-teams__facts">
<div><dt>Owner</dt><dd>Jordan Patel</dd></div>
<div><dt>Evidence</dt><dd>Delivery confirmed by email</dd></div>
<div><dt>Status</dt><dd class="ea-teams__complete">Completed</dd></div>
</dl>
</div>
</div>
</div>
</div>
<div class="ea-teams__controls" data-preview-controls hidden>
<div class="ea-teams__choices" role="group" aria-label="Preview messages">
<button type="button" data-preview-choice="ea-preview-review" aria-controls="ea-preview-review" aria-pressed="true" aria-label="Daily review">Review</button>
<button type="button" data-preview-choice="ea-preview-meeting" aria-controls="ea-preview-meeting" aria-pressed="false" aria-label="Meeting proposal">Meeting</button>
<button type="button" data-preview-choice="ea-preview-draft" aria-controls="ea-preview-draft" aria-pressed="false" aria-label="Email draft">Draft</button>
<button type="button" data-preview-choice="ea-preview-follow-up" aria-controls="ea-preview-follow-up" aria-pressed="false" aria-label="Completed follow-up">Follow-up</button>
</div>
<button type="button" class="ea-teams__playback" data-preview-playback>Pause</button>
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
