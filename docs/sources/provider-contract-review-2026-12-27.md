# Provider contract review: December 27, 2026

The review of December 10 ran out on December 24, and the scheduled provider contract monitor holds fifteen open issues: #210, #211 and #214 to #224 for thirteen pages, the digest #212 for five more, and #225 for the overdue review. All nineteen registered pages were fetched twice in the evening of December 27 (00:37 and 00:44 UTC on December 28) and read. Eighteen changed since December 10; the Gemini CLI session page did not. Each of the thirteen pages with its own issue reads as the monitor last recorded it.

No rate the estimator applies moved. OpenAI and Cursor added fields to the answers the connectors read, and the connectors now know them. Four new models on the price pages had no rule in the estimator and got one the same day, in a change of its own. Two claims in the contract were wrong and are corrected.

The December 10 review kept fingerprints, not copies. This note can say which pages changed and what they say now, but not list every changed passage.

## Four new models

These four joined the official price pages after the review of November 22 and had no rule in the local estimator. Their tokens were counted, their value stayed missing, and the report said so instead of guessing. What a provider's cost API reports for them is read as usual.

| Model | Released | Published standard rates per million tokens: input, output, cached input |
| --- | --- | --- |
| Claude Opus 5.6 | December 21 | $4, $20, $0.20, the rates of Claude Opus 5.5 |
| Claude Sonnet 5.6 | December 21 | $2, $10, $0.10, the rates of Claude Sonnet 5.5 |
| GPT-6.3 Astra | December 11 | $8, $40, $0.40, the rates of GPT-6.2 Astra |
| Gemini Helium | December 18 | $1.50, $7.50, $0.075, the rates of Gemini Hydrogen |

A price is a change to the estimator and needs its own review. That followed the same day, with each model's own page and its provider's release notes beside the price page, and all four are priced now, from the day of their release. Anthropic's release notes state the price on that day; OpenAI and Google give their rates no first day. Where a provider publishes no rate for cache writes, usage that reports them stays unpriced. The evidence is `provider-contracts/model-pricing-2026-12-27.json`.

## Claims corrected

- **Anthropic freshness.** The contract said usage and cost data normally appear within minutes. The guide says usage typically appears within about 30 minutes and can take longer, that a time bucket is returned only after it ends, that cost is daily, and that the most recent day can be incomplete.
- **Claude Enterprise window.** The contract said cost queries start within the last 365 days. Anthropic's API reference, which is not one of the nineteen pages, says no more than 456 days before the current UTC day, for the Enterprise report endpoints and for their successors alike. The guide to the successor API still says 365 days. The CLI has no connector for these endpoints.

## What moved, page by page

### OpenAI

- [Usage reference](https://developers.openai.com/api/reference/resources/admin/subresources/organization/subresources/usage) (#214). The page describes a Costs result twice: with the nine fields it had, and as `UsageCostsResponse` with fourteen. The five more are `completion_window`, `list_amount`, `model`, `model_family` and `token_type`. `list_amount` is the "cost at the list prices in effect when the usage occurred, before discounts and incentives", includes signed adjustments, and is null for buckets before December 17, 2026 (UTC).
  - The connector reported all five as unknown fields. It accepts them now, and `amount` stays the only field it reads as money.
  - `quantity` is documented as a number or null. A null used to mark the read as incomplete and no longer does.
- [Pricing](https://developers.openai.com/api/docs/pricing.md) (#210). GPT-6.3 Astra leads the standard table. GPT-5, GPT-5 mini, GPT-5 nano, GPT-5 pro, o3 and o3-pro left it; the estimator keeps their last published rates for older sessions. On every other row, the figures the estimator holds equal the page's. It holds no rate for 12-hour cache writes. Codex sessions carry a count of the tokens they write to the cache, but the tool does not read it: those tokens price as plain input, below OpenAI's write rates.
  - The long-context rule is worded anew: requests with up to 272,000 input tokens, "including cached input", pay the short rates, and above that the long rates apply "to all input and output tokens in that request". The estimator already chooses the tier this way.
  - The page also states what the estimator does not apply, because it knows standard rates only: 30% off for eligible background requests with a 2-hour completion window and 40% off with an 8-hour one, on five models; 10% more for data residency on models released on or after March 5, 2026; 10% more for FedRAMP; 40% more for private inference, an alpha.
- GPT-5.6 [Sol](https://developers.openai.com/api/docs/models/gpt-5.6-sol), [Terra](https://developers.openai.com/api/docs/models/gpt-5.6-terra) and [Luna](https://developers.openai.com/api/docs/models/gpt-5.6-luna) model pages (#221, #222, #223). The rates, the long-context rule (2x input and 1.5x output above 272K input tokens) and the cache-write rule (1.25x for 30 minutes, 2.5x for 12 hours) read as reviewed.

### Anthropic

- [Usage and Cost API guide](https://platform.claude.com/docs/en/manage-claude/usage-cost-api) (#215). The freshness answer above. The legacy status, the amounts as decimal strings in cents and the Priority Tier exclusion read as reviewed.
- [Usage and Cost Analytics API guide](https://platform.claude.com/docs/en/manage-claude/usage-cost-analytics-api) (#212). The beta header, amounts with six decimal places, `list_amount`, and a refresh within 4 hours that can take up to 24 read as reviewed.
- [Cost report](https://platform.claude.com/docs/en/api/beta/organization/cost_report/retrieve) (#216) and [Messages usage](https://platform.claude.com/docs/en/api/beta/organization/usage_report/retrieve_messages) (#217) references. "[legacy]" now follows the title instead of the path, which is why a marker went missing on each. The result fields are the same.
  - The cost report documents two refusals with HTTP 400: `report_page_too_large` and `too_many_report_groups`. The connector takes neither for a complete total. A refused first page fails the read, and a refused later page leaves it partial, with a note.
- [Claude Code usage reference](https://platform.claude.com/docs/en/api/beta/organization/usage_report/retrieve_claude_code) (#218). The same fields.
- [Pricing](https://platform.claude.com/docs/en/about-claude/pricing) (#224). Claude Opus 5.6 and Claude Sonnet 5.6 lead their families. Claude Opus 5.5 and Claude Sonnet 5.5 moved down to the additional models at the rates they had. All 110 figures of the 21 models the estimator already priced are equal to its own.
- [Claude Enterprise Analytics API guide](https://platform.claude.com/docs/en/manage-claude/analytics-api) (#212). Reads as reviewed.

### Google

- [Gemini CLI session page](https://geminicli.com/docs/cli/session-management/). Unchanged. Its banner says Antigravity CLI replaced Gemini CLI on June 18, 2026 for the unpaid tier and Google One users. The contract now says that Antigravity CLI sessions are not read.
- [Gemini Developer API pricing](https://aistudio.google.com/docs/pricing.md) (#211). The headings read Gemini Carbon, Gemini Neon and Gemini Hydrogen, while the model ids keep the number. Gemini 4 Argon is gone. Every reviewed rate is unchanged, and so is the doubling of Gemini 3.8 Flash on January 1, 2027.
  - From January 12, 2027 cache writes on all Gemini 4 models cost 1.25x the base input rate. Gemini CLI sessions give no cache-write count, so a local value cannot include that charge. The contract says so.
  - An invite-only Contributor tier takes 50% off the standard token rates. The estimator does not apply it.
- [Cloud Billing export to BigQuery](https://docs.cloud.google.com/billing/docs/how-to/export-data-bigquery) (#212). The FOCUS export is marked as a preview, and the contract now calls it one. The page is dated December 10, 2026.

### Cursor

- [Admin API](https://docs.grok.com/build/agents-window/account/teams/admin-api) (#219). `POST /teams/spend` takes an optional `startDate` and `endDate` (UTC, end exclusive, at most 31 days) and answers with `period`, `limitedUsersCount`, `maxUserSpendCents` and, for each member, `includedPercentUsed`. The connector sends no dates and so keeps reading the current billing cycle. It accepts the new names and still reads only `spendCents`, the on-demand spend without included usage.
- [Models and pricing](https://docs.grok.com/build/agents-window/models-and-pricing) (#220). The reviewed plan, token-rate and data-residency claims read as before. The model table lists the four models above. The CLI keeps Cursor's spend as Cursor reports it and reprices nothing from this table.

### GitHub

- [REST billing usage](https://docs.github.com/en/rest/billing/usage) and [Copilot billing](https://docs.github.com/en/copilot/concepts/billing-and-usage/organizations-and-enterprises/billing) (#212). The fields, $0.01 per AI credit and the 1,900 and 3,900 included credits read as reviewed. The billing page also says that the organization that owns a GitHub App's installation pays for that app's usage.

## The "Log in" link on Claude's pages

Claude's documentation ends its pages with a "Log in" link on some reads and not on others. The two reads of the Claude Code usage reference, seven minutes apart, differ by that link alone. The monitor recorded the Messages usage page with the link; this review read it without. A fingerprint that includes the link turns red although nothing changed.

The check now leaves the link out, only on `platform.claude.com/docs/en/`, and only where it is the last text after the complete legal footer. Every other word, and any other ending, still counts.

## Markers

| Page | Removed | Added |
| --- | --- | --- |
| OpenAI usage | none | `UsageCostsResponse`, `list_amount` and its two sentences, `model_family`, the token categories |
| OpenAI pricing | the o3-pro row, the old wording of the long-context and data residency rules | the GPT-6.2 Sol and GPT-6.1 Terra rows, the new wording of both rules |
| Anthropic guide | none | the four freshness sentences |
| Anthropic cost report, Messages usage | the path with "[legacy]" | the path, the title with "[legacy]", `has_more`, `next_page`; on the cost report also the two refusals |
| Anthropic pricing | the Opus 5.5 and Sonnet 5.5 rows with their descriptions | the same rows without them |
| Gemini pricing | the headings with "4", everything about Argon | the headings without it, the rates of Carbon, Neon, Helium and Hydrogen, the cache-write rule of January 12, 2027 |
| Cloud Billing export | none | `FOCUS usage cost table (Preview)` |
| Cursor Admin API | none | the default window, the meaning of `spendCents`, `limitedUsersCount`, `maxUserSpendCents` |

Gemini Helium and Gemini Hydrogen print the same figures, so the rates of each are held together with the text that leads to them. On the pages as read, a change to any standard figure in the OpenAI and Anthropic tables, or to any standard rate of Carbon, Neon, Helium, Hydrogen and Gemini 3.8 Flash, moves the semantic fingerprint.

## Re-pin

Eighteen pages are re-pinned from the fetch at 00:44 UTC, each equal to the copy that was read. Fourteen have a new semantic fingerprint, because their markers changed or the text around them did. `reviewedAt` is 2026-12-27, and the review is good until January 10, 2027. Gemini's pricing page names rates that change on January 1 and January 12, 2027, so it should be read again on both days.

No rate the estimator already applied changes in this review.
