/**
 * Published per-token API prices used to estimate the
 * API-equivalent dollar value of locally observed usage (e.g. Claude Code /
 * Codex session logs, where the provider never reports a price).
 *
 * Estimates only — always surfaced with costConfidence "estimated". Rules are
 * matched top-down; first match wins. Unknown models return undefined so
 * callers can label the record "missing" instead of inventing a number.
 */
export const PRICING_TABLE_AS_OF = "2026-12-27";

export type TokenUsage = {
  /** Billable, uncached input tokens. */
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens?: number;
  cacheWrite5mTokens?: number;
  cacheWrite1hTokens?: number;
  /** Explicit reasoning/thought tokens, priced on the output side when supported. */
  thoughtTokens?: number;
  /** Explicit tool prompt tokens, priced on the input side when supported. */
  toolTokens?: number;
};

type PricingRates = {
  /** USD per million tokens. */
  inputPerM: number;
  outputPerM: number;
  /**
   * Defaults: cache read 0.1x input; 5m cache write 1.25x; 1h write 2x.
   * `null`: the provider publishes no such rate for the model, so usage that
   * reports any of these tokens is unpriced. It never takes the default, which
   * would be a rate nobody published.
   */
  cacheReadPerM?: number | null;
  cacheWrite5mPerM?: number | null;
  cacheWrite1hPerM?: number | null;
};

/** Some providers select one rate for the whole request from prompt size. */
type PromptTier = PricingRates & { threshold: number };

/**
 * A published price change. Its rates replace the rule's own for usage on or
 * after `from`, a UTC date (`YYYY-MM-DD`). It carries its own prompt tier, or
 * none when the new rates are flat: a tier never outlives the rates it was
 * published with.
 */
type ScheduledRates = PricingRates & { from: string; abovePromptTokens?: PromptTier };

type PricingRule = PricingRates & {
  match: RegExp;
  abovePromptTokens?: PromptTier;
  /**
   * Published price changes, oldest first. Usage with no date is never priced
   * under a rule that has any.
   */
  scheduledRates?: readonly ScheduledRates[];
};

const pricingRules: PricingRule[] = [
  // Anthropic
  // Reviewed 2026-11-13: platform.claude.com/docs/en/about-claude/pricing.
  // Retained evidence: provider-contracts/model-pricing-2026-11-13.json.
  // Fable/Mythos 5.2, released 2026-11-09, are priced below 5.1: $8 / $40, with
  // 5m writes at $10, 1h writes at $16 and cache reads at $0.20 per MTok. The IDs
  // are new, so no dated change is needed: no usage under them predates these
  // rates. Exact IDs and a dated snapshot only, and before the Fable 5 and
  // Mythos 5 prefixes below, which priced both at the Fable 5 rates until this
  // review ($10 / $50, cache reads at $1).
  { match: /^claude-(?:fable|mythos)-5-2(?:-\d{8})?$/i, inputPerM: 8, outputPerM: 40, cacheReadPerM: 0.2 },
  // Reviewed 2026-09-20: platform.claude.com/docs/en/about-claude/pricing.
  // Fable/Mythos 5.1 keep base/write rates; cache reads are $0.25 per MTok.
  { match: /^claude-(?:fable|mythos)-5-1(?:-\d{8})?$/i, inputPerM: 10, outputPerM: 50, cacheReadPerM: 0.25 },
  // Reviewed 2026-11-15, and re-read 2026-11-18, against every row of the model table on
  // platform.claude.com/docs/en/about-claude/pricing. Retained evidence:
  // provider-contracts/model-pricing-2026-11-15.json. Each Claude rule names the
  // versions it prices and takes at most a dated snapshot after them. Until this
  // review seven of them were prefixes, so a later version took its family's older
  // rates without a word: that is how Claude Fable 5.2 was priced at the Claude
  // Fable 5 rates for four days. A version no rule names now counts as missing.
  { match: /^claude-(?:fable|mythos)-5(?:-\d{8})?$/i, inputPerM: 10, outputPerM: 50 },
  // Reviewed 2026-10-06: platform.claude.com/docs/en/about-claude/pricing.
  // Opus 5.5 has lower base/write rates and a 5% cache-read rate.
  // A dated snapshot is the same model: until the 2026-11-15 review "claude-opus-5-5-<date>" missed
  // this rule and took the Claude Opus 5 rates below.
  { match: /^claude-opus-5-5(?:-\d{8})?$/i, inputPerM: 4, outputPerM: 20, cacheReadPerM: 0.2 },
  // Reviewed 2026-12-27: platform.claude.com/docs/en/about-claude/pricing. Retained
  // evidence: provider-contracts/model-pricing-2026-12-27.json. Opus 5.6 and Sonnet
  // 5.6, released 2026-12-21, have the rates of 5.5. Until this review usage on
  // both counted as missing.
  { match: /^claude-opus-5-6(?:-\d{8})?$/i, inputPerM: 4, outputPerM: 20, cacheReadPerM: 0.2 },
  { match: /^claude-sonnet-5-6(?:-\d{8})?$/i, inputPerM: 2, outputPerM: 10, cacheReadPerM: 0.1 },
  { match: /^claude-opus-5(?:-\d{8})?$/i, inputPerM: 5, outputPerM: 25 },
  // Reviewed 2026-10-08: https://platform.claude.com/docs/en/about-claude/pricing.
  // Retained evidence: provider-contracts/model-pricing-2026-10-08.json.
  // Sonnet 5.5 keeps base/write rates; exact and dated IDs use 5% cache reads.
  { match: /^claude-sonnet-5-5(?:-\d{8})?$/i, inputPerM: 2, outputPerM: 10, cacheReadPerM: 0.1 },
  { match: /^claude-sonnet-5(?:-\d{8})?$/i, inputPerM: 2, outputPerM: 10 },
  // Reviewed 2026-10-18: https://platform.claude.com/docs/en/about-claude/pricing.
  // Retained evidence: provider-contracts/model-pricing-2026-10-18.json.
  // Haiku 5.5 is priced per request by prompt length: a prompt over 100,000
  // tokens, counting cache reads and writes, moves the whole request to the
  // higher rates. Exact and dated IDs only; other Haiku 5 IDs stay unpriced.
  {
    match: /^claude-haiku-5-5(?:-\d{8})?$/i,
    inputPerM: 0.1, outputPerM: 0.5,
    cacheReadPerM: 0.01, cacheWrite5mPerM: 0.125, cacheWrite1hPerM: 0.2,
    abovePromptTokens: {
      threshold: 100_000,
      inputPerM: 0.5, outputPerM: 2.5,
      cacheReadPerM: 0.05, cacheWrite5mPerM: 0.625, cacheWrite1hPerM: 1
    }
  },
  // Claude Opus 4.5 to 4.8, the four the page prints at these rates.
  { match: /^claude-opus-4-(?:5|6|7|8)(?:-\d{8})?$/i, inputPerM: 5, outputPerM: 25 },
  // Exact and dated IDs of Opus 4 and 4.1: the deprecations page lists claude-opus-4-20250514
  // and claude-opus-4-1-20250805. Both models are retired; older transcripts still carry them.
  { match: /^claude-opus-4(-[01])?(-\d{8})?$/i, inputPerM: 15, outputPerM: 75 },
  // Claude Sonnet 4, 4.5 and 4.6 (and the "4-0" alias), and Claude Haiku 4.5.
  { match: /^claude-sonnet-4-(?:0|5|6)(?:-\d{8})?$|^claude-sonnet-4(?:-\d{8})?$/i, inputPerM: 3, outputPerM: 15 },
  { match: /^claude-haiku-4-5(?:-\d{8})?$/i, inputPerM: 1, outputPerM: 5 },
  { match: /^claude-3-7-sonnet|^claude-3-5-sonnet/i, inputPerM: 3, outputPerM: 15 },
  { match: /^claude-3-5-haiku/i, inputPerM: 0.8, outputPerM: 4 },
  // Standard API-equivalent prices reviewed 2026-10-07. Evidence and scope:
  // provider-contracts/model-pricing-2026-10-07.json. Exact IDs only.
  {
    match: /^gpt-6-astra$/i,
    inputPerM: 10, outputPerM: 50, cacheReadPerM: 1,
    abovePromptTokens: {
      threshold: 272_000,
      inputPerM: 20, outputPerM: 75, cacheReadPerM: 2
    }
  },
  {
    match: /^gpt-6\.1-sol$/i,
    inputPerM: 2, outputPerM: 10, cacheReadPerM: 0.1,
    abovePromptTokens: {
      threshold: 272_000,
      inputPerM: 4, outputPerM: 15, cacheReadPerM: 0.2
    }
  },
  // Reviewed 2026-11-07: developers.openai.com/api/docs/pricing.md. Retained
  // evidence: provider-contracts/model-pricing-2026-11-07.json.
  {
    match: /^gpt-6\.1-terra$/i,
    inputPerM: 1, outputPerM: 5, cacheReadPerM: 0.05,
    abovePromptTokens: {
      threshold: 272_000,
      inputPerM: 2, outputPerM: 7.5, cacheReadPerM: 0.1
    }
  },
  {
    match: /^gpt-6-sol$/i,
    inputPerM: 2, outputPerM: 10, cacheReadPerM: 0.2,
    abovePromptTokens: {
      threshold: 272_000,
      inputPerM: 4, outputPerM: 15, cacheReadPerM: 0.4
    }
  },
  {
    match: /^gpt-6-luna$/i,
    inputPerM: 0.1, outputPerM: 0.5, cacheReadPerM: 0.01,
    abovePromptTokens: {
      threshold: 272_000,
      inputPerM: 0.2, outputPerM: 0.75, cacheReadPerM: 0.02
    }
  },
  // Reviewed 2026-11-18: developers.openai.com/api/docs/pricing.md and each model's
  // page. Retained evidence: provider-contracts/model-pricing-2026-11-18.json.
  // OpenAI added GPT-6.2 Astra and GPT-6.2 Sol to the standard table on 2026-11-17;
  // until this review both counted as missing. Each page lists one model ID and no
  // snapshot. "For requests with more than 272K input tokens, input and cache rates
  // double and output costs 1.5 times the short-context rate for the full request."
  // Ultrafast (3x, then 6x from 2027-03-01), Batch and fast mode are not applied.
  {
    match: /^gpt-6\.2-astra$/i,
    inputPerM: 8, outputPerM: 40, cacheReadPerM: 0.4,
    abovePromptTokens: {
      threshold: 272_000,
      inputPerM: 16, outputPerM: 60, cacheReadPerM: 0.8
    }
  },
  {
    match: /^gpt-6\.2-sol$/i,
    inputPerM: 2, outputPerM: 10, cacheReadPerM: 0.1,
    abovePromptTokens: {
      threshold: 272_000,
      inputPerM: 4, outputPerM: 15, cacheReadPerM: 0.2
    }
  },
  // Reviewed 2026-12-27: developers.openai.com/api/docs/pricing.md and the model's
  // page. Retained evidence: provider-contracts/model-pricing-2026-12-27.json.
  // GPT-6.3 Astra, released 2026-12-11, has the rates of GPT-6.2 Astra in both
  // tiers. Its page lists one model ID and no snapshot. The law and healthcare
  // configurations have IDs of their own and stay unpriced. The write rate is
  // OpenAI's for 30 minutes, its shortest; it publishes none for 1 hour. No Codex
  // session gets there: the reader does not read their count of written tokens,
  // so those price as plain input, as on every OpenAI model.
  {
    match: /^gpt-6\.3-astra$/i,
    inputPerM: 8, outputPerM: 40, cacheReadPerM: 0.4, cacheWrite5mPerM: 10, cacheWrite1hPerM: null,
    abovePromptTokens: {
      threshold: 272_000,
      inputPerM: 16, outputPerM: 60, cacheReadPerM: 0.8, cacheWrite5mPerM: 20, cacheWrite1hPerM: null
    }
  },
  // OpenAI (newer and more specific families must precede the GPT-5 fallback).
  // Rates from developers.openai.com/api/docs/pricing cross-checked against each
  // model's own doc page, both fetched 2026-08-25.
  //
  // GPT-5.6 ships exactly three API models — sol, terra, luna
  // (developers.openai.com/api/docs/models, 2026-08-25). Each 5.6/5.5/5.4 rule
  // below is END-ANCHORED on purpose: an undocumented or future sibling
  // (gpt-5.6-cyber, gpt-5.7-sol) must fall through to
  // honest-unpriced rather than inherit a neighbour's rate. That is the 0.9.4
  // `^kimi-k2` mistake one family up, and it is the expensive direction here —
  // the pre-0.9.6 `^gpt-5.6(?:-sol)?$` rule carried GPT-5.5's numbers, so every
  // gpt-5.6-sol record was overstated by 25% on input and 50% on output.
  //
  // Long context, published identically on all three 5.6 pages plus 5.5/5.4:
  // "Prompts with >272K input tokens are priced at 2x input and 1.5x output for
  // the full request." Cached input scales with the 2x input leg.
  {
    // developers.openai.com/api/docs/models/gpt-5.6-sol, 2026-08-25.
    // Reviewed 2026-11-06. Retained evidence:
    // provider-contracts/model-pricing-2026-11-06.json. $4 / $0.40 / $20 are
    // promotional: "available until November 30, 2026" (it read "at least
    // through November 21" until November 2026). OpenAI names no rate for
    // afterwards, so the schedule returns to the rates published before the
    // promotion, $5 / $0.50 / $30, which are also what its stated 20% input and
    // 33% output reductions give. OpenAI names no time zone and "until" does not
    // settle November 30 itself: that day stays promotional, and the change
    // applies from the next UTC day, as usage is bucketed. The later rates are an
    // inference, not a published price: the evidence names a re-check by
    // 2026-12-01, and a release test goes red the next day until it is done.
    match: /^gpt-5\.6-sol$/i,
    inputPerM: 4,
    outputPerM: 20,
    cacheReadPerM: 0.4,
    abovePromptTokens: {
      threshold: 272_000,
      inputPerM: 8,
      outputPerM: 30,
      cacheReadPerM: 0.8
    },
    scheduledRates: [
      {
        from: "2026-12-01",
        inputPerM: 5,
        outputPerM: 30,
        cacheReadPerM: 0.5,
        abovePromptTokens: {
          threshold: 272_000,
          inputPerM: 10,
          outputPerM: 45,
          cacheReadPerM: 1
        }
      }
    ]
  },
  {
    // developers.openai.com/api/docs/models/gpt-5.6-terra, 2026-08-25
    match: /^gpt-5\.6-terra$/i,
    inputPerM: 2,
    outputPerM: 12,
    cacheReadPerM: 0.2,
    abovePromptTokens: {
      threshold: 272_000,
      inputPerM: 4,
      outputPerM: 18,
      cacheReadPerM: 0.4
    }
  },
  {
    // developers.openai.com/api/docs/models/gpt-5.6-luna, 2026-08-25
    match: /^gpt-5\.6-luna$/i,
    inputPerM: 0.2,
    outputPerM: 1.2,
    cacheReadPerM: 0.02,
    abovePromptTokens: {
      threshold: 272_000,
      inputPerM: 0.4,
      outputPerM: 1.8,
      cacheReadPerM: 0.04
    }
  },
  {
    // developers.openai.com/api/docs/models/gpt-5.5, 2026-08-25
    match: /^gpt-5\.5$/i,
    inputPerM: 5,
    outputPerM: 30,
    cacheReadPerM: 0.5,
    abovePromptTokens: {
      threshold: 272_000,
      inputPerM: 10,
      outputPerM: 45,
      cacheReadPerM: 1
    }
  },
  {
    // developers.openai.com/api/docs/pricing.md, reviewed 2026-11-07. The cached
    // column is a dash, and the model page says "does not offer a cached input
    // discount": a cached token costs what an uncached one costs, in either tier.
    match: /^gpt-5\.5-pro$/i,
    inputPerM: 30,
    outputPerM: 180,
    cacheReadPerM: 30,
    abovePromptTokens: {
      threshold: 272_000,
      inputPerM: 60,
      outputPerM: 270,
      cacheReadPerM: 60
    }
  },
  // gpt-5.5-codex bills at the 5.5 base rate but is absent from the published
  // long-context list, so it deliberately carries no >272K tier.
  { match: /^gpt-5\.5-codex$/i, inputPerM: 5, outputPerM: 30, cacheReadPerM: 0.5 },
  { match: /^gpt-5\.4-mini/i, inputPerM: 0.75, outputPerM: 4.5, cacheReadPerM: 0.075 },
  { match: /^gpt-5\.4-nano/i, inputPerM: 0.2, outputPerM: 1.25, cacheReadPerM: 0.02 },
  {
    // developers.openai.com/api/docs/models/gpt-5.4, 2026-08-25
    match: /^gpt-5\.4$/i,
    inputPerM: 2.5,
    outputPerM: 15,
    cacheReadPerM: 0.25,
    abovePromptTokens: {
      threshold: 272_000,
      inputPerM: 5,
      outputPerM: 22.5,
      cacheReadPerM: 0.5
    }
  },
  {
    // developers.openai.com/api/docs/pricing.md, reviewed 2026-11-07. This row and
    // gpt-5.2-pro, gpt-5-pro and o3-pro print a dash for cached input, and their
    // pages say nothing more, so no cached rate is assumed (see `cacheReadPerM`).
    match: /^gpt-5\.4-pro$/i,
    inputPerM: 30,
    outputPerM: 180,
    cacheReadPerM: null,
    abovePromptTokens: {
      threshold: 272_000,
      inputPerM: 60,
      outputPerM: 270,
      cacheReadPerM: null
    }
  },
  { match: /^gpt-5\.3-codex/i, inputPerM: 1.75, outputPerM: 14, cacheReadPerM: 0.175 },
  // Before the gpt-5.2 prefix below, which priced this model and its dated snapshot
  // at 1/12 of the published rates until the 2026-11-07 review.
  { match: /^gpt-5\.2-pro(?:-|$)/i, inputPerM: 21, outputPerM: 168, cacheReadPerM: null },
  // The four IDs OpenAI's docs name at these rates, and a dated snapshot (reviewed 2026-11-15).
  // As a prefix this rule also priced gpt-5.2-codex-max and gpt-5.2-codex-mini, which no page lists.
  { match: /^gpt-5\.2(?:-codex|-chat-latest|-\d{4}-\d{2}-\d{2})?$/i, inputPerM: 1.75, outputPerM: 14, cacheReadPerM: 0.175 },
  { match: /^gpt-5\.1$/i, inputPerM: 1.25, outputPerM: 10, cacheReadPerM: 0.125 },
  // developers.openai.com/api/docs/models/gpt-5.1-codex-mini, reviewed 2026-11-07. A prefix
  // on the rule below priced this model at 5x its published rates until that review.
  { match: /^gpt-5\.1-codex-mini$/i, inputPerM: 0.25, outputPerM: 2, cacheReadPerM: 0.025 },
  // The IDs OpenAI prices at these rates, and no others: gpt-5-codex-mini is named on the
  // deprecations page and no page prints a rate for it, so it counts as missing.
  { match: /^gpt-5-codex$|^gpt-5\.1-codex(?:-max)?$/i, inputPerM: 1.25, outputPerM: 10, cacheReadPerM: 0.125 },
  // gpt-5-mini and its dated snapshot. The rule used to take gpt-5.1-mini as well, an ID no OpenAI
  // page lists (reviewed 2026-11-15); it counts as missing now.
  { match: /^gpt-5-mini(?:-\d{4}-\d{2}-\d{2})?$/i, inputPerM: 0.25, outputPerM: 2, cacheReadPerM: 0.025 },
  // developers.openai.com/api/docs/models/gpt-5-nano, 2026-08-25. Before 0.9.6
  // this fell through to the ^gpt-5 fallback and billed at $1.25/$10 — 25x the
  // real rate in both directions. No published long-context tier.
  { match: /^gpt-5-nano/i, inputPerM: 0.05, outputPerM: 0.4, cacheReadPerM: 0.005 },
  // Before the fallback below, which priced this model and its dated snapshot at
  // 1/12 of the published rates until the 2026-11-07 review.
  { match: /^gpt-5-pro(?:-|$)/i, inputPerM: 15, outputPerM: 120, cacheReadPerM: null },
  // GPT-5 base, its snapshot and the two variants OpenAI prices at the same rates. Named IDs
  // only, so this cannot swallow a family it knows nothing about: gpt-5.7-*, gpt-5.6-cyber,
  // any future gpt-5.6-<variant> and any other gpt-5-<variant> return undefined -> "missing"
  // instead of silently billing at GPT-5's $1.25/$10.
  { match: /^gpt-5(?:-2025-08-07|-chat-latest|-search-api)?$/i, inputPerM: 1.25, outputPerM: 10, cacheReadPerM: 0.125 },
  { match: /^gpt-4\.1-nano/i, inputPerM: 0.1, outputPerM: 0.4, cacheReadPerM: 0.025 },
  { match: /^gpt-4\.1-mini/i, inputPerM: 0.4, outputPerM: 1.6, cacheReadPerM: 0.1 },
  { match: /^gpt-4\.1/i, inputPerM: 2, outputPerM: 8, cacheReadPerM: 0.5 },
  // developers.openai.com/api/docs/pricing.md, reviewed 2026-11-07. These two rules were
  // prefixes, so they also priced IDs OpenAI bills differently or prints no such rate for:
  // realtime at 2x to 4x these rates, gpt-4o-mini-tts and -transcribe, and the audio and
  // search previews. Those count as missing now. So does gpt-4o-2024-05-13, the snapshot
  // the page no longer lists: OpenAI's pricing page of 2026-04-26 printed it at $5 / $15
  // with no cached rate, not at these rates.
  { match: /^gpt-4o-mini(?:-2024-07-18)?$/i, inputPerM: 0.15, outputPerM: 0.6, cacheReadPerM: 0.075 },
  { match: /^gpt-4o(?:-2024-08-06|-2024-11-20)?$/i, inputPerM: 2.5, outputPerM: 10, cacheReadPerM: 1.25 },
  { match: /^o3-pro$/i, inputPerM: 20, outputPerM: 80, cacheReadPerM: null },
  { match: /^o3$/i, inputPerM: 2, outputPerM: 8, cacheReadPerM: 0.5 },
  // developers.openai.com/api/docs/models/o4-mini, reviewed 2026-11-07. Named IDs only:
  // o4-mini-deep-research bills at other rates and counts as missing.
  { match: /^o4-mini(?:-2025-04-16)?$/i, inputPerM: 1.1, outputPerM: 4.4, cacheReadPerM: 0.275 },
  // Google (Gemini API list prices)
  // Reviewed 2026-10-18: https://ai.google.dev/gemini-api/docs/pricing.
  // Retained evidence: provider-contracts/model-pricing-2026-10-18.json.
  // Gemini 4 Argon is paid-tier only, with one input rate for every modality
  // and no prompt-size tier. Thinking tokens bill as output; caching is
  // implicit only. Google doubles every rate from 2026-12-01 without naming
  // a time zone, so the change applies from that UTC day, as usage is bucketed.
  {
    match: /^gemini-4-argon$/i,
    inputPerM: 2,
    outputPerM: 10,
    cacheReadPerM: 0.1,
    scheduledRates: [{ from: "2026-12-01", inputPerM: 4, outputPerM: 20, cacheReadPerM: 0.2 }]
  },
  // Reviewed 2026-11-18: https://aistudio.google.com/docs/pricing.md. Retained
  // evidence: provider-contracts/model-pricing-2026-11-18.json. Gemini 4 Neon joined
  // the page on 2026-11-18, the day Google released it: paid tier only, one input
  // rate for every modality, no prompt-size tier and no dated change; caching is
  // implicit only.
  { match: /^gemini-4-neon$/i, inputPerM: 3, outputPerM: 15, cacheReadPerM: 0.15 },
  // Reviewed 2026-11-15 and re-read 2026-11-18: https://aistudio.google.com/docs/pricing.md.
  // Retained evidence: provider-contracts/model-pricing-2026-11-15.json. Gemini 4
  // Carbon (released 2026-11-10) and Gemini 4 Hydrogen (2026-11-12) counted as
  // missing. Carbon is paid-tier only and prints the same rates as Argon, with
  // the same doubling from 2026-12-01. Hydrogen prints one flat rate. Both have
  // one input rate for every modality and implicit caching only, as Argon does.
  {
    match: /^gemini-4-carbon$/i,
    inputPerM: 2,
    outputPerM: 10,
    cacheReadPerM: 0.1,
    scheduledRates: [{ from: "2026-12-01", inputPerM: 4, outputPerM: 20, cacheReadPerM: 0.2 }]
  },
  { match: /^gemini-4-hydrogen$/i, inputPerM: 1.5, outputPerM: 7.5, cacheReadPerM: 0.075 },
  // Reviewed 2026-12-27: https://aistudio.google.com/docs/pricing.md. Retained
  // evidence: provider-contracts/model-pricing-2026-12-27.json. Gemini Helium,
  // released 2026-12-18 under an ID without a version number, has Hydrogen's paid
  // rates: one input rate, no prompt-size tier, no dated change, implicit caching
  // only. Google publishes no write rate for it. Written tokens bill as input for
  // now, and that is how a Gemini CLI session, which has no count of them, prices.
  {
    match: /^gemini-helium$/i,
    inputPerM: 1.5, outputPerM: 7.5, cacheReadPerM: 0.075, cacheWrite5mPerM: null, cacheWrite1hPerM: null
  },
  // Reviewed 2026-11-04: https://aistudio.google.com/docs/pricing.md (the Gemini
  // Developer API docs moved there from ai.google.dev). Retained evidence:
  // provider-contracts/model-pricing-2026-11-04.json. Gemini 2.5 Pro is
  // deprecated: effective 2026-12-01 every request to it routes to Gemini 3.8
  // Flash and is billed at 3.8 Flash rates, which have no prompt-size tier and
  // double on 2027-01-01. Google names no time zone, so each change applies
  // from its UTC day, as usage is bucketed. Through 2026-11-30 the published
  // 2.5 Pro rates and its >200K-token request tier still apply.
  {
    match: /^gemini-2\.5-pro$/i,
    inputPerM: 1.25,
    outputPerM: 10,
    cacheReadPerM: 0.125,
    abovePromptTokens: {
      threshold: 200_000,
      inputPerM: 2.5,
      outputPerM: 15,
      cacheReadPerM: 0.25
    },
    scheduledRates: [
      { from: "2026-12-01", inputPerM: 0.75, outputPerM: 3.75, cacheReadPerM: 0.075 },
      { from: "2027-01-01", inputPerM: 1.5, outputPerM: 7.5, cacheReadPerM: 0.15 }
    ]
  },
  // Gemini CLI's persisted Flash/Flash-Lite summary does not retain token
  // modality, while published audio and non-audio input/cache rates differ.
  // Until modality is explicit, returning undefined is safer than silently
  // applying the text/image/video rate to a potentially multimodal request.
  // DeepSeek (official API list prices)
  // Exact IDs since the 2026-11-15 review. DeepSeek's pricing page lists only its V4 models now
  // (unpriced below: their rates change by time of day), so these rates cannot be re-read; they stay
  // for older transcripts, and no later version can take them.
  { match: /^deepseek-chat$|^deepseek-v3$/i, inputPerM: 0.27, outputPerM: 1.1 },
  { match: /^deepseek-reasoner$|^deepseek-r1$/i, inputPerM: 0.55, outputPerM: 2.19 },
  // Moonshot / Kimi (official list prices, platform.kimi.ai/docs/pricing/*,
  // fetched 2026-08-25; cache-hit input is a distinct published rate). Order
  // matters: k2.7-code-highspeed before its k2.7-code prefix, dot families
  // before the legacy K2 rule.
  // Reviewed 2026-11-15 and re-read 2026-11-18: platform.kimi.ai/docs/pricing/chat.
  // Retained evidence: provider-contracts/model-pricing-2026-11-15.json. Kimi
  // publishes no release date for K3.1 Pro; the page lists
  // kimi-k3.1-pro and kimi-k3.1-pro-highspeed, which the `^kimi-k3` prefix priced
  // at K3's rates: 50% too high for the first, 25% too low for the second. It
  // also prints cache writes for the K3 series at 1x input for 5 minutes and 2x
  // for 1 hour, where this table's default charged 1.25x for 5 minutes. Exact IDs
  // only. The Anthropic-style "kimi-k3[1m]" suffix is taken off before a rule is
  // looked up (see findPricingRule): every K3 model has one 1,048,576-token window.
  { match: /^kimi-k3\.1-pro-highspeed$/i, inputPerM: 4, outputPerM: 20, cacheReadPerM: 0.2, cacheWrite5mPerM: 4, cacheWrite1hPerM: 8 },
  { match: /^kimi-k3\.1-pro$/i, inputPerM: 2, outputPerM: 10, cacheReadPerM: 0.2, cacheWrite5mPerM: 2, cacheWrite1hPerM: 4 },
  { match: /^kimi-k3$/i, inputPerM: 3, outputPerM: 15, cacheReadPerM: 0.3, cacheWrite5mPerM: 3, cacheWrite1hPerM: 6 },
  { match: /^kimi-k2\.7-code-highspeed$/i, inputPerM: 1.9, outputPerM: 8, cacheReadPerM: 0.38 },
  { match: /^kimi-k2\.7-code$/i, inputPerM: 0.95, outputPerM: 4, cacheReadPerM: 0.19 },
  { match: /^kimi-k2\.6$/i, inputPerM: 0.95, outputPerM: 4, cacheReadPerM: 0.16 },
  // Legacy K2 (kimi-k2, kimi-k2-*) and moonshot-v1-* (sunset 2026-08-31 —
  // still prices past transcripts). Deliberately does NOT match the dot
  // families above: 0.9.3's `^kimi-k2` prefix silently priced kimi-k2.7-code
  // at these old K2 rates (~$0.60/$2.50 vs the real $0.95/$4.00).
  { match: /^kimi-k2(?:$|-)|^moonshot/i, inputPerM: 0.6, outputPerM: 2.5 },
  // xAI / Grok. Reviewed 2026-11-15 and re-read 2026-11-18: docs.x.ai/developers/models
  // ("Text API pricing"). Retained evidence: provider-contracts/model-pricing-2026-11-15.json.
  // xAI's release notes date Grok 4.20 to March 2026, Grok Build 0.1 to May, Grok 4.5
  // to July, Grok 4.6 to August and Grok 4.7 to September, each at these rates.
  // A `^grok-4` prefix priced every Grok 4.x model at $3 / $15, the rates of a
  // model the page no longer lists: 50% too high on input and 2.5 times on output
  // for Grok 4.5 to 4.7, and 2.4 and 6 times for Grok 4.3 and the 4.20 models.
  // xAI bills the whole request at the long-context rates once its prompt
  // "reaches" 200k tokens, so the tier here starts above 199,999. Cached input is
  // a published rate on every row. Exact IDs only.
  {
    match: /^grok-4\.(?:6|7)$/i,
    inputPerM: 2, outputPerM: 6, cacheReadPerM: 0.5,
    abovePromptTokens: { threshold: 199_999, inputPerM: 4, outputPerM: 12, cacheReadPerM: 1 }
  },
  {
    match: /^grok-4\.5$/i,
    inputPerM: 2, outputPerM: 6, cacheReadPerM: 0.3,
    abovePromptTokens: { threshold: 199_999, inputPerM: 4, outputPerM: 12, cacheReadPerM: 0.6 }
  },
  {
    match: /^grok-4\.3$|^grok-4\.20-0309-(?:reasoning|non-reasoning)$|^grok-4\.20-multi-agent-0309$/i,
    inputPerM: 1.25, outputPerM: 2.5, cacheReadPerM: 0.2,
    abovePromptTokens: { threshold: 199_999, inputPerM: 2.5, outputPerM: 5, cacheReadPerM: 0.4 }
  },
  {
    match: /^grok-build-0\.1$/i,
    inputPerM: 1, outputPerM: 2, cacheReadPerM: 0.2,
    abovePromptTokens: { threshold: 199_999, inputPerM: 2, outputPerM: 4, cacheReadPerM: 0.4 }
  },
  // grok-4, grok-3 and grok-3-mini are no longer on xAI's page. Their last
  // published rates stay for older transcripts, under exact IDs.
  { match: /^grok-4$|^grok-3$/i, inputPerM: 3, outputPerM: 15 },
  { match: /^grok-3-mini$/i, inputPerM: 0.3, outputPerM: 0.5 },
  // Open-weight models with NO canonical price (llama, qwen, mistral, glm):
  // hosting rates vary several-fold by provider, so we deliberately return
  // undefined -> costConfidence "missing" instead of inventing a number.
  //
  // Deliberate deferrals (2026-08-25 CN-provider review), same honest path:
  // - First-party Qwen commercial models (qwen3.x-max/plus/flash): the
  //   canonical Model Studio price list is console-gated and aggregator
  //   numbers have been wrong for this vendor family before — no rule until
  //   a canonical price is verified.
  // - deepseek-v4-* (api-docs.deepseek.com/quick_start/pricing): published
  //   rates are time-of-day (off-peak = half price, up to 2x swing), so any
  //   flat number here would be dishonest; needs timestamp-aware pricing.
  //
  // Deliberate deferrals (2026-08-25 OpenAI review), same honest path:
  // - gpt-5.6-cyber / gpt-5.5-cyber ($12.50/$1.25/$75 on the pricing page):
  //   the two canonical sources disagree on whether the >272K tier applies —
  //   the pricing page omits cyber from its long-context list while
  //   developers.openai.com/api/docs/models/gpt-5.6-cyber states the 2x/1.5x
  //   rule does apply. Access is gated behind the Daybreak program, so the
  //   cost of leaving it unpriced is near zero and a coin-flip on the tier
  //   would be a real number that is wrong on long requests.
  // - bare gpt-5.3: the pricing page has no row for it. Its -codex and -mini
  //   variants keep their own verified rules above.
  // - gpt-5.6-codex / gpt-5.5-mini: NOT OpenAI model ids (both 404 on the model
  //   docs and are absent from developers.openai.com/api/docs/models). They
  //   appear only in this repo's fixtures and sample CSVs.
];

export function findPricingRule(model: string): PricingRule | undefined {
  // Claude Code writes a model picked with a 1M-token context as "<id>[1m]", and an
  // Anthropic-compatible endpoint echoes that string back into the transcript. It
  // selects a context window, not another model, so the ID before it is what is
  // priced. Without this an exact rule did not match "claude-opus-5-5[1m]" and a
  // family prefix priced it at an older version's rates.
  const id = model.replace(/\[1m\]$/i, "");
  return pricingRules.find((rule) => rule.match.test(id));
}

/**
 * API-equivalent USD for a usage slice, or undefined when the model has no
 * published price we recognize.
 *
 * @param usageAt ISO timestamp or UTC date of the usage. A model whose
 *   published rates change on a date is priced only when this is given.
 */
export function estimateTokenCostUsd(
  model: string,
  usage: TokenUsage,
  usageAt?: string
): number | undefined {
  const usd = rawTokenCostUsd(model, usage, undefined, usageAt);
  return usd === undefined ? undefined : roundUsd(usd);
}

/**
 * Price request-scoped usage before aggregating it. This is required for
 * models whose entire request moves to a higher rate above a prompt-size
 * threshold; pricing a daily token sum would incorrectly treat many small
 * requests as one large request.
 *
 * `tierPromptTokens[i]`, when provided, fixes the tier of `usages[i]` from
 * request-level evidence instead of the slice's own prompt total. A
 * session-cumulative slice is a sum of many requests whose prompt total
 * routinely clears a per-request threshold on cache reads alone, even though no
 * single request did; supplying the largest single request's prompt keeps such
 * a slice on the base tier (and pricing it there is exact, since the base rate
 * distributes over the sum). Omitting the array preserves single-request
 * behaviour: each slice's own prompt selects its tier.
 *
 * `usageAt`, the ISO timestamp or UTC date shared by every slice, selects the
 * rates in force that day for a model whose published prices change on a
 * date; such a model is unpriced without it.
 */
export function estimateTokenCostsUsd(
  model: string,
  usages: readonly TokenUsage[],
  tierPromptTokens?: readonly (number | undefined)[],
  usageAt?: string
): number | undefined {
  let total = 0;
  for (let index = 0; index < usages.length; index += 1) {
    const usd = rawTokenCostUsd(model, usages[index], tierPromptTokens?.[index], usageAt);
    if (usd === undefined) return undefined;
    total += usd;
  }
  return roundUsd(total);
}

/**
 * Whether this model's rate selection depends on each request's prompt size.
 * `usageAt` selects the rates in force on the usage's UTC day; without it, a
 * model whose published tier ends on a date is still treated as tiered.
 */
export function usesPromptTieredPricing(model: string, usageAt?: string): boolean {
  return promptTierThreshold(model, usageAt) !== undefined;
}

/**
 * Prompt-size threshold for tiered request pricing, when one is published for
 * the usage's day (see `usesPromptTieredPricing`).
 */
export function promptTierThreshold(model: string, usageAt?: string): number | undefined {
  const rule = findPricingRule(model);
  return rule ? promptTierOn(rule, usageAt)?.threshold : undefined;
}

/**
 * Tiered prices are selected per request, never from a multi-request sum.
 * An aggregate is still unambiguous when its entire non-negative prompt-side
 * total is at or below the threshold; then no constituent request can have
 * crossed it. It is also unambiguous when request-level evidence
 * (`maxRequestPromptTokens`, the largest single request the aggregate contains)
 * proves that no constituent request crossed the threshold: every request was
 * base-tier, so the whole sum is base-tier and prices exactly at the base rate.
 * Larger aggregates without such evidence fail closed to keep an unpriceable
 * total honestly "missing" rather than guessing a tier.
 */
export function canPriceTokenUsageAtScope(
  model: string,
  usage: TokenUsage,
  scope: "request" | "aggregate",
  maxRequestPromptTokens?: number,
  usageAt?: string
): boolean {
  const threshold = promptTierThreshold(model, usageAt);
  if (threshold === undefined || scope === "request") return true;
  if (effectivePromptTokens(usage) <= threshold) return true;
  return maxRequestPromptTokens !== undefined && maxRequestPromptTokens <= threshold;
}

/**
 * @param tierPromptTokens Prompt size used ONLY to select the request tier,
 *   when it differs from the priced slice's own prompt total (e.g. a
 *   session-cumulative slice whose tier is fixed by its largest single
 *   request). Component pricing always uses `usage`; defaults to the slice's
 *   own effective prompt so single-request callers are unchanged.
 * @param usageAt ISO timestamp or UTC date of the usage; selects scheduled rates.
 */
function rawTokenCostUsd(
  model: string,
  usage: TokenUsage,
  tierPromptTokens?: number,
  usageAt?: string
): number | undefined {
  const rule = findPricingRule(model);
  if (!rule) {
    return undefined;
  }
  const dated = ratesOn(rule, usageAt);
  if (!dated) {
    return undefined;
  }
  const promptTokens = tierPromptTokens ?? effectivePromptTokens(usage);
  const tier = dated.abovePromptTokens;
  const rates: PricingRates = tier && promptTokens > tier.threshold ? tier : dated;
  if (
    (rates.cacheReadPerM === null && (usage.cacheReadTokens ?? 0) > 0) ||
    (rates.cacheWrite5mPerM === null && (usage.cacheWrite5mTokens ?? 0) > 0) ||
    (rates.cacheWrite1hPerM === null && (usage.cacheWrite1hTokens ?? 0) > 0)
  ) {
    return undefined;
  }
  const cacheRead = rates.cacheReadPerM ?? rates.inputPerM * 0.1;
  const write5m = rates.cacheWrite5mPerM ?? rates.inputPerM * 1.25;
  const write1h = rates.cacheWrite1hPerM ?? rates.inputPerM * 2;
  const usd =
    (usage.inputTokens * rates.inputPerM +
      usage.outputTokens * rates.outputPerM +
      (usage.cacheReadTokens ?? 0) * cacheRead +
      (usage.cacheWrite5mTokens ?? 0) * write5m +
      (usage.cacheWrite1hTokens ?? 0) * write1h +
      (usage.thoughtTokens ?? 0) * rates.outputPerM +
      (usage.toolTokens ?? 0) * rates.inputPerM) /
    1_000_000;
  return usd;
}

/**
 * The rule's rates in force on the usage's UTC date. A rule with scheduled
 * price changes returns undefined without a usable date, so a rate is never
 * guessed across a published change.
 */
function ratesOn(rule: PricingRule, usageAt: string | undefined): PricingRule | ScheduledRates | undefined {
  if (!rule.scheduledRates) return rule;
  // ISO timestamps here are UTC; this is the same day the report buckets by.
  const day = usageAt?.slice(0, 10);
  if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return undefined;
  let rates: PricingRule | ScheduledRates = rule;
  for (const change of rule.scheduledRates) {
    if (day >= change.from) rates = change;
  }
  return rates;
}

/**
 * The prompt tier in force on the usage's day: a dated change's own tier once
 * one applies, otherwise the rule's. Without a usable date the rule's tier
 * stands, so undated aggregate checks stay conservative.
 */
function promptTierOn(rule: PricingRule, usageAt: string | undefined): PromptTier | undefined {
  const dated = ratesOn(rule, usageAt);
  return dated ? dated.abovePromptTokens : rule.abovePromptTokens;
}

function effectivePromptTokens(usage: TokenUsage): number {
  return usage.inputTokens +
    (usage.cacheReadTokens ?? 0) +
    (usage.cacheWrite5mTokens ?? 0) +
    (usage.cacheWrite1hTokens ?? 0) +
    (usage.toolTokens ?? 0);
}

function roundUsd(usd: number): number {
  return Math.round(usd * 10_000) / 10_000;
}
