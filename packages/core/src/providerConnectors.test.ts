import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { buildActivitySnapshot } from "./activitySnapshot.js";
import { generateCutList } from "./cutList.js";
import {
  AGENT_ECONOMICS_RECEIPT_KIND,
  AGENT_ECONOMICS_RECEIPT_V0_VERSION,
  createAgentEconomicsReceiptV0,
  createReceiptSourceRecordReference,
  projectAgentEconomicsReceiptV0ToFocus,
  projectAgentEconomicsReceiptV0ToOpenTelemetryGenAi
} from "./agentEconomicsReceipt.js";
import {
  createProviderConnection,
  fetchProviderUsageRecords,
  normalizeAnthropicCostResponse,
  normalizeCursorSpendResponse,
  normalizeGitHubCopilotMetricsResponse,
  normalizeOpenAiCostResponse,
  normalizeOpenAiUsageResponse,
  normalizeAnthropicClaudeCodeUsageResponse,
  normalizeGitHubCopilotSeatResponse,
  isProviderAuthenticationError,
  parseCursorReconciliationEnv,
  parseGitHubCopilotReconciliationEnv,
  ProviderConnectorError,
  resolveTokenReference,
  selectProviderFinancialHeadlineRecords,
  providerAccountKey,
  providerAccountRecordIdPrefix,
  tagProviderAccountRecords,
  retainProviderRecordsForNewSync,
  providerAccountSlices,
  formatProviderAccountSlices,
  intersectProviderCoverageIntervals,
  duplicateProviderAccountSliceWarnings,
  providerSliceReplacementNotices
} from "./providerConnectors.js";

const fakeToken = "sk-" + "admin-realistic-fake-token-do-not-store";

function providerFixtureJson(name: string): unknown {
  return JSON.parse(readFileSync(new URL(`./fixtures/providers/${name}`, import.meta.url), "utf8"));
}

function providerFixtureText(name: string): string {
  return readFileSync(new URL(`./fixtures/providers/${name}`, import.meta.url), "utf8");
}

describe("real provider connector implementations", () => {
  it("normalizes OpenAI Usage API token evidence by project, user, model, and API key without overclaiming spend", () => {
    const records = normalizeOpenAiUsageResponse({
      data: [{
        start_time: 1761955200,
        results: [{
          object: "organization.usage.completions.result",
          input_tokens: 1200,
          output_tokens: 300,
          input_cached_tokens: 200,
          num_model_requests: 42,
          project_id: "proj_sales",
          user_id: "user_jose",
          api_key_id: "key_platform_sales",
          model: "gpt-5.1"
        }]
      }]
    }, { sourceId: "openai-provider-api", observedFrom: "OpenAI organization usage API" });

    expect(records).toEqual([
      expect.objectContaining({
        id: "openai-usage-1761955200-proj-sales-user-jose-key-platform-sales-gpt-5-1",
        model: "gpt-5.1",
        inputTokens: 1200,
        outputTokens: 300,
        amountUsd: null,
        costConfidence: "missing",
        projectId: "proj_sales",
        userId: "user_jose",
        apiKeyId: "key_platform_sales",
        providerCostType: "openai_usage_evidence",
        usageGranularity: "usage_bucket",
        quantity: 42,
        operation: "OpenAI completions usage evidence"
      })
    ]);
  });

  it("keeps OpenAI inclusive totals canonical while retaining multimodal and cache components", () => {
    const response = providerFixtureJson("openai-usage-official-page-1.json");
    const records = normalizeOpenAiUsageResponse(response, {
      sourceId: "openai-provider-api",
      observedFrom: "OpenAI organization usage API"
    });

    expect(records).toHaveLength(3);
    expect(records.reduce((total, record) => total + record.inputTokens, 0)).toBe(2_100);
    expect(records.reduce((total, record) => total + record.outputTokens, 0)).toBe(750);
    expect(records.find((record) => record.projectId === "proj_multimodal")).toMatchObject({
      inputTokens: 1_000,
      outputTokens: 500,
      inputUncachedTokens: 600,
      inputCacheWriteTokens: 100,
      cacheReadTokens: 300,
      inputTextTokens: 350,
      inputImageTokens: 150,
      inputAudioTokens: 100,
      inputCachedTextTokens: 200,
      inputCachedImageTokens: 60,
      inputCachedAudioTokens: 40,
      outputTextTokens: 300,
      outputImageTokens: 100,
      outputAudioTokens: 100
    });
    expect(records.find((record) => record.projectId === "proj_audio")).toMatchObject({
      inputTokens: 300,
      outputTokens: 200,
      inputAudioTokens: 300,
      outputAudioTokens: 200
    });
    expect(records.find((record) => record.projectId === "proj_cached")).toMatchObject({
      inputTokens: 800,
      outputTokens: 50,
      cacheReadTokens: 600,
      inputCachedTextTokens: 500,
      inputCachedImageTokens: 100
    });
    expect(records.some((record) => record.projectId === "proj_zero")).toBe(false);
  });

  it("keeps the corrected OpenAI totals unchanged through Receipt v0 and standards projections", () => {
    const [record] = normalizeOpenAiUsageResponse(
      providerFixtureJson("openai-usage-official-page-1.json"),
      { sourceId: "openai-provider-api", observedFrom: "OpenAI organization usage API" }
    );
    expect(record).toBeDefined();

    const sourceId = "openai-provider-api";
    const sourceRecordReferences = [createReceiptSourceRecordReference(sourceId, record!.id)];
    const receipt = createAgentEconomicsReceiptV0({
      kind: AGENT_ECONOMICS_RECEIPT_KIND,
      schemaVersion: AGENT_ECONOMICS_RECEIPT_V0_VERSION,
      generatedAt: "2025-11-02T00:00:01.000Z",
      mode: "connected",
      demoOnly: false,
      window: {
        start: "2025-11-01T00:00:00.000Z",
        end: "2025-11-02T00:00:00.000Z"
      },
      sources: [{
        id: sourceId,
        kind: "provider_usage_api",
        provider: "openai",
        validationCoverage: "live_verified",
        freshness: {
          status: "fresh",
          checkedAt: "2025-11-02T00:00:00.000Z",
          latestEvidenceAt: record!.timestamp
        }
      }],
      lines: [{
        id: "openai-usage-multimodal",
        kind: "token_usage",
        sourceId,
        provider: "openai",
        model: record!.model,
        observedAt: record!.timestamp,
        granularity: "usage_bucket",
        inputTokens: record!.inputTokens,
        outputTokens: record!.outputTokens,
        provenance: { origin: "provider_reported", transformations: ["normalized", "aggregated"] },
        sourceRecordReferences
      }],
      mappingGaps: [{ code: "cost_unpriced", lineId: "openai-usage-multimodal", sourceId }]
    });

    expect(receipt.lines[0]).toMatchObject({ inputTokens: 1_000, outputTokens: 500 });
    expect(projectAgentEconomicsReceiptV0ToOpenTelemetryGenAi(receipt).rows[0]).toMatchObject({
      attributes: {
        "gen_ai.usage.input_tokens": 1_000,
        "gen_ai.usage.output_tokens": 500
      }
    });
    expect(projectAgentEconomicsReceiptV0ToFocus(receipt, "focus_1_5_working_draft").rows)
      .toEqual(expect.arrayContaining([
        expect.objectContaining({ ConsumedQuantity: 1_000, ConsumedUnit: "input_token" }),
        expect.objectContaining({ ConsumedQuantity: 500, ConsumedUnit: "output_token" })
      ]));
  });

  it("fails malformed OpenAI usage components closed while retaining independent request evidence", async () => {
    const firstPage = providerFixtureJson("openai-usage-official-page-1.json");
    const secondPage = providerFixtureJson("openai-usage-official-page-2.json");
    const calls: string[] = [];
    const result = await fetchProviderUsageRecords({
      provider: "openai",
      sourceId: "openai-provider-api",
      authReference: "env:OPENAI_ADMIN_KEY",
      tokenResolver: () => fakeToken,
      startTime: 1761955200,
      endTime: 1762128000,
      fetcher: async (url) => {
        calls.push(url);
        if (url.includes("/organization/costs")) {
          return { ok: true, status: 200, json: async () => ({ object: "page", data: [], has_more: false }) };
        }
        return {
          ok: true,
          status: 200,
          json: async () => url.includes("page=openai-usage-page-2") ? secondPage : firstPage
        };
      }
    });

    const usageRecords = result.records.filter((record) => record.providerCostType === "openai_usage_evidence");
    expect(calls).toEqual(expect.arrayContaining([expect.stringContaining("page=openai-usage-page-2")]));
    expect(usageRecords).toHaveLength(4);
    expect(usageRecords.reduce((total, record) => total + record.inputTokens, 0)).toBe(2_100);
    expect(usageRecords.reduce((total, record) => total + record.outputTokens, 0)).toBe(750);
    expect(usageRecords.find((record) => record.projectId === "proj_request_only")).toMatchObject({
      inputTokens: 0,
      outputTokens: 0,
      quantity: 3
    });
    expect(usageRecords.some((record) => record.projectId === "proj_partial")).toBe(false);
    expect(usageRecords.some((record) => record.model === "must-not-survive")).toBe(false);
    expect(result.coverage).toBe("partial");
    expect(result.qa.responseDrift).toEqual(expect.arrayContaining([
      expect.objectContaining({ field: "data[0].results[1].input_audio_tokens" }),
      expect.objectContaining({ field: "data[0].results[1].output_tokens" }),
      expect.objectContaining({ field: "data[0].results[1].input_uncached_tokens" }),
      expect.objectContaining({ field: "data[0].results[1].input_cached_text_tokens" }),
      expect.objectContaining({ field: "data[0].results[2]" }),
      expect.objectContaining({ field: "data[1].start_time" }),
      expect.objectContaining({ field: "data[2]" })
    ]));
  });

  it("normalizes Anthropic Claude Code usage reports into per-user estimated cost and productivity records", () => {
    const records = normalizeAnthropicClaudeCodeUsageResponse({
      data: [{
        date: "2026-05-01",
        actor: { type: "user_actor", email_address: "dev@example.com" },
        organization_id: "org_123",
        terminal_type: "vscode",
        customer_type: "subscription",
        core_metrics: {
          num_sessions: 8,
          lines_of_code: { added: 420, removed: 90 },
          commits_by_claude_code: 3,
          pull_requests_by_claude_code: 1
        },
        model_breakdown: [{
          model: "claude-sonnet-4-20250514",
          tokens: { input: 1000, output: 250, cache_read: 100, cache_creation: 50 },
          estimated_cost: { amount: 175, currency: "USD" }
        }]
      }]
    }, { sourceId: "anthropic-provider-api", observedFrom: "Anthropic Claude Code Usage Report" });

    expect(records).toEqual([
      expect.objectContaining({
        model: "claude-sonnet-4-20250514",
        inputTokens: 1150,
        outputTokens: 250,
        amountUsd: 1.75,
        costConfidence: "estimated",
        userId: "dev@example.com",
        projectId: "org_123",
        providerCostType: "anthropic_claude_code_usage",
        usageGranularity: "daily_aggregate",
        quantity: 8,
        operation: "Claude Code sessions: 8; LOC +420/-90; commits 3; PRs 1"
      })
    ]);
  });

  it("derives GitHub Copilot seat estimates from each official seat plan_type and preserves unknown tiers", () => {
    const records = normalizeGitHubCopilotSeatResponse(
      providerFixtureJson("github-copilot-seats-mixed.json"),
      { sourceId: "github-copilot-provider-api", observedFrom: "GitHub Copilot billing seats API", accountId: "futurastudio" }
    );

    expect(records).toEqual(expect.arrayContaining([
      expect.objectContaining({
        model: "github-copilot-business-seat",
        userId: "alice",
        amountUsd: 19,
        costConfidence: "estimated",
        projectId: "futurastudio",
        providerCostType: "copilot_seat_reconciliation",
        usageGranularity: "seat",
        operation: "GitHub Copilot business seat; last activity 2026-08-01T12:00:00Z"
      }),
      expect.objectContaining({
        userId: "bob",
        model: "github-copilot-enterprise-seat",
        amountUsd: 39,
        costConfidence: "estimated",
        operation: "GitHub Copilot enterprise seat; last activity 2026-08-01T13:00:00Z"
      }),
      expect.objectContaining({
        userId: "casey",
        model: "github-copilot-unknown-seat",
        amountUsd: null,
        costConfidence: "missing",
        operation: "GitHub Copilot unknown seat; no recent activity reported"
      })
    ]));
  });

  it("accepts string dollar amounts from the live OpenAI costs API", () => {
    // Regression: the live API returns amount.value as a decimal string;
    // dropping it silently zeroed real spend (caught in accuracy QA 2026-06-10).
    const records = normalizeOpenAiCostResponse({
      data: [{
        object: "bucket",
        start_time: 1781049600,
        results: [{
          object: "organization.costs.result",
          amount: { value: "0.0004632000000000000000000000000", currency: "usd" },
          project_id: "proj_default",
          line_item: null
        }]
      }]
    }, { sourceId: "openai-provider-api", observedFrom: "OpenAI organization costs API" });

    expect(records).toHaveLength(1);
    expect(records[0]!.amountUsd).toBeCloseTo(0.0004632, 7);
    expect(records[0]!.costConfidence).toBe("verified");
  });

  it("normalizes OpenAI organization cost buckets with project, API key, and line item dimensions", () => {
    const records = normalizeOpenAiCostResponse({
      data: [
        {
          object: "bucket",
          start_time: 1761955200,
          end_time: 1762041600,
          results: [
            {
              object: "organization.costs.result",
              amount: { value: 12.34, currency: "usd" },
              project_id: "proj_sales",
              api_key_id: "key_platform_sales",
              line_item: "gpt-5.1 input tokens",
              quantity: 12345
            }
          ]
        }
      ]
    }, { sourceId: "openai-provider-api", observedFrom: "OpenAI organization costs API" });

    expect(records).toEqual([
      expect.objectContaining({
        id: "openai-costs-1761955200-proj-sales-key-platform-sales-gpt-5-1-input-tokens",
        model: "gpt-5.1 input tokens",
        operation: "gpt-5.1 input tokens",
        amountUsd: 12.34,
        costConfidence: "verified",
        projectId: "proj_sales",
        apiKeyId: "key_platform_sales",
        quantity: 12345,
        usageGranularity: "billing_bucket",
        source: expect.objectContaining({
          id: "openai-provider-api",
          provider: "openai",
          confidence: "verified",
          observedFrom: "OpenAI organization costs API"
        })
      })
    ]);
  });

  it("follows OpenAI pagination for costs and usage evidence without returning the raw token", async () => {
    const calls: Array<{ url: string; headers: Record<string, string> }> = [];
    const fetcher = async (url: string, init?: { headers?: Record<string, string> }) => {
      calls.push({ url, headers: init?.headers ?? {} });
      if (url.includes("/organization/costs") && !url.includes("page=cost-next")) {
        return { ok: true, status: 200, json: async () => ({ data: [{ start_time: 1761955200, end_time: 1762041600, results: [{ amount: { value: 2, currency: "usd" }, line_item: "Responses API" }] }], has_more: true, next_page: "cost-next" }) };
      }
      if (url.includes("/organization/costs") && url.includes("page=cost-next")) {
        return { ok: true, status: 200, json: async () => ({ data: [{ start_time: 1762041600, end_time: 1762128000, results: [{ amount: { value: 3, currency: "usd" }, line_item: "Batch API" }] }], has_more: false }) };
      }
      if (url.includes("/usage/completions") && !url.includes("page=usage-next")) {
        return { ok: true, status: 200, json: async () => ({ data: [{ start_time: 1761955200, end_time: 1762041600, results: [{ input_tokens: 100, output_tokens: 20, user_id: "user_1", model: "gpt-5.1" }] }], has_more: true, next_page: "usage-next" }) };
      }
      return { ok: true, status: 200, json: async () => ({ data: [{ start_time: 1762041600, end_time: 1762128000, results: [{ input_tokens: 200, output_tokens: 40, user_id: "user_2", model: "gpt-5.1" }] }], has_more: false }) };
    };

    const result = await fetchProviderUsageRecords({
      provider: "openai",
      sourceId: "openai-provider-api",
      authReference: "env:OPENAI_ADMIN_KEY",
      tokenResolver: () => fakeToken,
      startTime: 1761955200,
      endTime: 1762128000,
      fetcher
    });

    expect(calls.map((call) => call.url)).toEqual(expect.arrayContaining([
      expect.stringContaining("page=cost-next"),
      expect.stringContaining("page=usage-next")
    ]));
    expect(result.records).toHaveLength(4);
    expect(result.records.filter((record) => record.costConfidence === "verified")).toHaveLength(2);
    expect(result.records.filter((record) => record.costConfidence === "missing")).toHaveLength(2);
    expect(result.coverageInterval).toEqual({
      coverageStart: "2025-11-01T00:00:00.000Z",
      coverageEnd: "2025-11-03T00:00:00.000Z"
    });
    expect(JSON.stringify(result)).not.toContain(fakeToken);
  });

  it("stops repeated OpenAI cursors and deduplicates repeated provider rows", async () => {
    let usageCalls = 0;
    const result = await fetchProviderUsageRecords({
      provider: "openai",
      sourceId: "openai-provider-api",
      authReference: "env:OPENAI_ADMIN_KEY",
      tokenResolver: () => fakeToken,
      startTime: 1761955200,
      endTime: 1762041600,
      fetcher: async (url) => {
        if (url.includes("/organization/costs")) {
          return { ok: true, status: 200, json: async () => ({ data: [], has_more: false }) };
        }
        usageCalls += 1;
        return {
          ok: true,
          status: 200,
          json: async () => ({
            data: [{
              start_time: 1761955200,
              end_time: 1762041600,
              results: [{ input_tokens: 100, output_tokens: 20, model: "gpt-5.6" }]
            }],
            has_more: true,
            next_page: "same"
          })
        };
      }
    });

    const usage = result.records.filter((record) => record.providerCostType === "openai_usage_evidence");
    expect(usageCalls).toBe(2);
    expect(usage).toHaveLength(1);
    expect(usage[0]).toMatchObject({ inputTokens: 100, outputTokens: 20 });
    expect(result.coverage).toBe("partial");
    expect(result.qa.pagination).toEqual(expect.arrayContaining([
      expect.objectContaining({ label: "OpenAI usage API", stoppedBecause: "missing_cursor", pagesFetched: 2 })
    ]));
    expect(result.qa.responseDrift).toEqual(expect.arrayContaining([
      expect.objectContaining({ issue: expect.stringContaining("repeated a pagination cursor") }),
      expect.objectContaining({ issue: expect.stringContaining("duplicate provider record") })
    ]));
  });

  it("omits contradictory OpenAI component families and marks coverage partial", async () => {
    const result = await fetchProviderUsageRecords({
      provider: "openai",
      sourceId: "openai-provider-api",
      authReference: "env:OPENAI_ADMIN_KEY",
      tokenResolver: () => fakeToken,
      startTime: 1761955200,
      endTime: 1762041600,
      fetcher: async (url) => ({
        ok: true,
        status: 200,
        json: async () => url.includes("/organization/costs")
          ? { data: [], has_more: false }
          : {
              data: [{
                start_time: 1761955200,
                end_time: 1762041600,
                results: [{
                  input_tokens: 100,
                  input_uncached_tokens: 60,
                  input_cache_write_tokens: 60,
                  input_cached_tokens: 60,
                  input_text_tokens: 60,
                  input_image_tokens: 60,
                  input_audio_tokens: 60,
                  input_cached_text_tokens: 30,
                  input_cached_image_tokens: 30,
                  input_cached_audio_tokens: 30,
                  output_tokens: 50,
                  output_text_tokens: 40,
                  output_image_tokens: 40,
                  output_audio_tokens: 40,
                  model: "gpt-5.6"
                }]
              }],
              has_more: false
            }
      })
    });
    const [usage] = result.records.filter((record) => record.providerCostType === "openai_usage_evidence");

    expect(usage).toMatchObject({ inputTokens: 100, outputTokens: 50 });
    for (const field of [
      "inputUncachedTokens", "inputCacheWriteTokens", "cacheReadTokens",
      "inputTextTokens", "inputImageTokens", "inputAudioTokens",
      "inputCachedTextTokens", "inputCachedImageTokens", "inputCachedAudioTokens",
      "outputTextTokens", "outputImageTokens", "outputAudioTokens"
    ]) expect(usage).not.toHaveProperty(field);
    expect(result.coverage).toBe("partial");
    expect(result.qa.responseDrift).toEqual(expect.arrayContaining([
      expect.objectContaining({ issue: expect.stringContaining("contradictory component family was excluded") })
    ]));
  });

  it("excludes OpenAI buckets outside or inconsistent with the requested window", async () => {
    const result = await fetchProviderUsageRecords({
      provider: "openai",
      sourceId: "openai-provider-api",
      authReference: "env:OPENAI_ADMIN_KEY",
      tokenResolver: () => fakeToken,
      startTime: 1761955200,
      endTime: 1762041600,
      fetcher: async (url) => ({
        ok: true,
        status: 200,
        json: async () => ({
          data: url.includes("/organization/costs")
            ? [{
                start_time: 946684800,
                end_time: 946771200,
                results: [{ amount: { value: 99, currency: "usd" }, line_item: "outside window" }]
              }]
            : [{
                start_time: 1761955200,
                end_time: 1761955199,
                results: [{ input_tokens: 100, output_tokens: 20, model: "gpt-5.6" }]
              }],
          has_more: false
        })
      })
    });

    expect(result.records).toEqual([]);
    expect(result.coverage).toBe("partial");
    expect(result.coverageInterval).toEqual({
      coverageStart: "2025-11-01T00:00:00.000Z",
      coverageEnd: "2025-11-02T00:00:00.000Z"
    });
    expect(result.qa.responseDrift.filter((issue) => issue.issue.includes("bucket boundary was missing"))).toHaveLength(2);
  });

  it("excludes OpenAI buckets whose end boundary is missing from an exact requested window", async () => {
    const result = await fetchProviderUsageRecords({
      provider: "openai",
      sourceId: "openai-provider-api",
      authReference: "env:OPENAI_ADMIN_KEY",
      tokenResolver: () => fakeToken,
      startTime: 1761955200,
      endTime: 1762041600,
      fetcher: async (url) => ({
        ok: true,
        status: 200,
        json: async () => ({
          data: [{
            start_time: 1761955200,
            results: url.includes("/organization/costs")
              ? [{ amount: { value: 4.2, currency: "usd" }, line_item: "missing boundary" }]
              : [{ input_tokens: 100, output_tokens: 20, model: "gpt-5.6" }]
          }],
          has_more: false
        })
      })
    });

    expect(result.records).toEqual([]);
    expect(result.coverage).toBe("partial");
    expect(result.qa.responseDrift.filter((issue) => issue.issue.includes("bucket boundary was missing"))).toHaveLength(2);
  });

  it("excludes future-starting OpenAI buckets from an open-ended sync", async () => {
    const now = Math.floor(Date.now() / 1000);
    const futureStart = now + 86_400;
    const result = await fetchProviderUsageRecords({
      provider: "openai",
      sourceId: "openai-provider-api",
      authReference: "env:OPENAI_ADMIN_KEY",
      tokenResolver: () => fakeToken,
      startTime: now - 86_400,
      fetcher: async (url) => ({
        ok: true,
        status: 200,
        json: async () => ({
          data: [{
            start_time: futureStart,
            end_time: futureStart + 86_400,
            results: url.includes("/organization/costs")
              ? [{ amount: { value: 4.2, currency: "usd" }, line_item: "future bucket" }]
              : [{ input_tokens: 100, output_tokens: 20, model: "gpt-5.6" }]
          }],
          has_more: false
        })
      })
    });

    expect(result.records).toEqual([]);
    expect(result.coverage).toBe("partial");
    expect(result.qa.responseDrift.filter((issue) => issue.issue.includes("future-starting"))).toHaveLength(2);
  });

  it("does not infer verified zero tokens when canonical OpenAI totals are missing", async () => {
    const result = await fetchProviderUsageRecords({
      provider: "openai",
      sourceId: "openai-provider-api",
      authReference: "env:OPENAI_ADMIN_KEY",
      tokenResolver: () => fakeToken,
      startTime: 1761955200,
      fetcher: async (url) => ({
        ok: true,
        status: 200,
        json: async () => url.includes("/organization/costs")
          ? { data: [], has_more: false }
          : {
              data: [{
                start_time: 1761955200,
                end_time: 1762041600,
                results: [{ num_model_requests: 3, model: "gpt-5.6", project_id: "missing-tokens" }]
              }],
              has_more: false
            }
      })
    });

    expect(result.records).toEqual([]);
    expect(result.coverage).toBe("partial");
    expect(result.qa.responseDrift).toEqual(expect.arrayContaining([
      expect.objectContaining({ field: "data[0].results[0].input_tokens", issue: expect.stringContaining("required") }),
      expect.objectContaining({ field: "data[0].results[0].output_tokens", issue: expect.stringContaining("required") })
    ]));
  });

  it("keeps valid OpenAI billed rows but marks malformed cost rows as partial schema drift", async () => {
    const result = await fetchProviderUsageRecords({
      provider: "openai",
      sourceId: "openai-provider-api",
      authReference: "env:OPENAI_ADMIN_KEY",
      tokenResolver: () => fakeToken,
      startTime: 1761955200,
      fetcher: async (url) => ({
        ok: true,
        status: 200,
        json: async () => url.includes("/organization/costs")
          ? {
              data: [{
                start_time: 1761955200,
                results: [
                  { amount: { value: "2.00", currency: "usd" }, line_item: "valid billed row", project_id: "proj_valid" },
                  { amount: { value: "not-a-number", currency: "usd" }, line_item: "malformed billed row", project_id: "proj_bad" },
                  null
                ]
              }],
              has_more: false
            }
          : { data: [], has_more: false }
      })
    });

    expect(result.records).toEqual([
      expect.objectContaining({
        projectId: "proj_valid",
        amountUsd: 2,
        costConfidence: "verified",
        providerCostType: "openai_cost"
      })
    ]);
    expect(result.financials).toMatchObject({ providerReportedBilledUsd: 2, headlineUsd: 2 });
    expect(result.qa.pagination.every((page) => page.stoppedBecause === "complete")).toBe(true);
    expect(result.qa.responseDrift).toEqual(expect.arrayContaining([
      expect.objectContaining({
        label: "OpenAI costs API",
        field: "data[0].results[1].amount.value",
        issue: expect.stringContaining("excluded")
      }),
      expect.objectContaining({
        label: "OpenAI costs API",
        field: "data[0].results[2]",
        issue: expect.stringContaining("non-object")
      })
    ]));
    expect(result.qa.coverage).toBe("partial");
    expect(result.coverage).toBe("partial");
    expect(result.coverageInterval).toBeUndefined();
    expect(result.completeness).toBe("detected_unverified");
    expect(result.source.financialEvidence).toBe("detected_unverified");
  });

  it("rejects an inverted explicit provider coverage interval before persisting a false window", async () => {
    const fetcher = async () => ({
      ok: true,
      status: 200,
      json: async () => ({ data: [], has_more: false })
    });

    await expect(fetchProviderUsageRecords({
      provider: "openai",
      sourceId: "openai-provider-api",
      authReference: "env:OPENAI_ADMIN_KEY",
      tokenResolver: () => fakeToken,
      startTime: 1_761_955_200,
      endTime: 1_761_955_199,
      fetcher
    })).rejects.toThrow(/endTime at or after startTime/);
  });

  it("rejects a future provider coverage end before resolving credentials or fetching", async () => {
    const endTime = Math.floor(Date.now() / 1_000) + 3_600;
    const tokenResolver = vi.fn(() => fakeToken);
    const fetcher = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ data: [], has_more: false })
    }));

    await expect(fetchProviderUsageRecords({
      provider: "openai",
      sourceId: "openai-provider-api",
      authReference: "env:OPENAI_ADMIN_KEY",
      tokenResolver,
      startTime: endTime - 60,
      endTime,
      fetcher
    })).rejects.toThrow(/endTime cannot be in the future/);
    expect(tokenResolver).not.toHaveBeenCalled();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each([
    ["negative", -1],
    ["fractional", 1_761_955_200.5]
  ])("rejects a %s open-ended provider coverage start before resolving credentials or fetching", async (_label, startTime) => {
    const tokenResolver = vi.fn(() => fakeToken);
    const fetcher = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ data: [], has_more: false })
    }));

    await expect(fetchProviderUsageRecords({
      provider: "openai",
      sourceId: "openai-provider-api",
      authReference: "env:OPENAI_ADMIN_KEY",
      tokenResolver,
      startTime,
      fetcher
    })).rejects.toThrow(/startTime requires a non-negative whole-second timestamp/);
    expect(tokenResolver).not.toHaveBeenCalled();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("rejects a future open-ended provider coverage start before resolving credentials or fetching", async () => {
    const tokenResolver = vi.fn(() => fakeToken);
    const fetcher = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ data: [], has_more: false })
    }));

    await expect(fetchProviderUsageRecords({
      provider: "openai",
      sourceId: "openai-provider-api",
      authReference: "env:OPENAI_ADMIN_KEY",
      tokenResolver,
      startTime: Math.floor(Date.now() / 1_000) + 3_600,
      fetcher
    })).rejects.toThrow(/startTime cannot be in the future/);
    expect(tokenResolver).not.toHaveBeenCalled();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("preserves an explicit epoch endTime in OpenAI and Anthropic request URLs", async () => {
    const openAiCalls: string[] = [];
    await fetchProviderUsageRecords({
      provider: "openai",
      sourceId: "openai-provider-api",
      authReference: "env:OPENAI_ADMIN_KEY",
      tokenResolver: () => fakeToken,
      startTime: 0,
      endTime: 0,
      fetcher: async (url) => {
        openAiCalls.push(url);
        return { ok: true, status: 200, json: async () => ({ data: [], has_more: false }) };
      }
    });

    expect(openAiCalls).toHaveLength(2);
    expect(openAiCalls.every((url) => new URL(url).searchParams.get("end_time") === "0")).toBe(true);

    const anthropicCalls: string[] = [];
    await fetchProviderUsageRecords({
      provider: "anthropic",
      sourceId: "anthropic-provider-api",
      authReference: "env:ANTHROPIC_ADMIN_API_KEY",
      tokenResolver: () => fakeToken,
      startTime: 0,
      endTime: 0,
      fetcher: async (url) => {
        anthropicCalls.push(url);
        return { ok: true, status: 200, json: async () => ({ data: [], has_more: false }) };
      }
    });

    const costUrl = anthropicCalls.find((url) => url.includes("/cost_report"));
    expect(costUrl).toBeDefined();
    expect(new URL(costUrl!).searchParams.get("ending_at")).toBe("1970-01-01T00:00:00.000Z");
  });

  it("never claims complete provider coverage for negative or fractional usage schema", async () => {
    const result = await fetchProviderUsageRecords({
      provider: "openai",
      sourceId: "openai-provider-api",
      authReference: "env:OPENAI_ADMIN_KEY",
      tokenResolver: () => fakeToken,
      startTime: 1761955200,
      fetcher: async (url) => ({
        ok: true,
        status: 200,
        json: async () => url.includes("/organization/costs")
          ? {
              data: [{
                start_time: 1761955200,
                results: [{
                  amount: { value: "2.00", currency: "usd" },
                  line_item: "valid billed row",
                  quantity: -3
                }]
              }],
              has_more: false
            }
          : {
              data: [{
                start_time: 1761955200,
                results: [{
                  input_tokens: 100,
                  output_tokens: -2,
                  input_cached_tokens: 1.5,
                  num_model_requests: -1,
                  model: "gpt-5.1"
                }]
              }],
              has_more: false
            }
      })
    });

    expect(result.records).toEqual(expect.arrayContaining([
      expect.objectContaining({
        providerCostType: "openai_cost",
        amountUsd: 2,
        quantity: undefined
      }),
    ]));
    expect(result.records.every((record) =>
      Number.isInteger(record.inputTokens) && record.inputTokens >= 0 &&
      Number.isInteger(record.outputTokens) && record.outputTokens >= 0 &&
      (record.quantity === undefined || record.quantity >= 0)
    )).toBe(true);
    expect(result.qa.responseDrift).toEqual(expect.arrayContaining([
      expect.objectContaining({ field: "data[0].results[0].quantity", issue: expect.stringContaining("excluded") }),
      expect.objectContaining({ field: "data[0].results[0].output_tokens", issue: expect.stringContaining("non-negative integer") }),
      expect.objectContaining({ field: "data[0].results[0].input_cached_tokens", issue: expect.stringContaining("non-negative integer") }),
      expect.objectContaining({ field: "data[0].results[0].num_model_requests", issue: expect.stringContaining("non-negative integer") })
    ]));
    expect(result.coverage).toBe("partial");
    expect(result.completeness).toBe("detected_unverified");
    expect(result.source.financialEvidence).toBe("detected_unverified");
  });

  it("marks malformed Anthropic and Copilot usage quantities incomplete", async () => {
    const anthropic = await fetchProviderUsageRecords({
      provider: "anthropic",
      sourceId: "anthropic-provider-api",
      authReference: "env:ANTHROPIC_ADMIN_KEY",
      tokenResolver: () => fakeToken,
      startTime: 1761955200,
      fetcher: async (url) => ({
        ok: true,
        status: 200,
        json: async () => url.includes("cost_report")
          ? {
              data: [{
                starting_at: "2026-05-01T00:00:00Z",
                results: [{ amount: "250", currency: "USD", cost_type: "tokens" }]
              }],
              has_more: false
            }
          : {
              data: [{
                date: "2026-05-01",
                actor: { id: "dev" },
                core_metrics: { num_sessions: -1 },
                model_breakdown: [{
                  model: "claude-sonnet-4-6",
                  tokens: { input: -100, output: 1.5 },
                  estimated_cost: { amount: 123, currency: "USD" }
                }]
              }],
              has_more: false
            }
      })
    });

    expect(anthropic.coverage).toBe("partial");
    expect(anthropic.completeness).toBe("detected_unverified");
    expect(anthropic.qa.responseDrift).toEqual(expect.arrayContaining([
      expect.objectContaining({ field: "data[0].core_metrics.num_sessions" }),
      expect.objectContaining({ field: "data[0].model_breakdown[0].tokens.input" }),
      expect.objectContaining({ field: "data[0].model_breakdown[0].tokens.output" })
    ]));
    expect(anthropic.records.find((record) => record.providerCostType === "anthropic_claude_code_usage")).toMatchObject({
      inputTokens: 0,
      outputTokens: 0,
      quantity: 0
    });

    const copilotReport = JSON.stringify({
      day_totals: [{
        day: "2026-08-01",
        daily_active_users: 1,
        totals_by_model_feature: [],
        totals_by_cli: {
          request_count: -1,
          prompt_count: 1,
          session_count: 1,
          token_usage: { prompt_tokens_sum: -100, output_tokens_sum: 2.5, avg_tokens_per_request: 0 }
        }
      }]
    });
    const copilot = await fetchProviderUsageRecords({
      provider: "github-copilot",
      sourceId: "github-copilot-provider-api",
      authReference: "env:GITHUB_COPILOT_TOKEN",
      tokenResolver: () => fakeToken,
      startTime: 1761955200,
      enterprise: "futura",
      fetcher: async (url) => url.includes("api.github.com")
        ? { ok: true, status: 200, json: async () => ({ download_links: ["https://reports.example.com/copilot/invalid.ndjson"] }) }
        : { ok: true, status: 200, json: async () => ({}), text: async () => copilotReport }
    });

    expect(copilot.coverage).toBe("partial");
    expect(copilot.qa.responseDrift).toEqual(expect.arrayContaining([
      expect.objectContaining({ field: "day_totals[0].totals_by_cli.request_count" }),
      expect.objectContaining({ field: "day_totals[0].totals_by_cli.token_usage.prompt_tokens_sum" }),
      expect.objectContaining({ field: "day_totals[0].totals_by_cli.token_usage.output_tokens_sum" })
    ]));
    expect(copilot.records).toEqual([
      expect.objectContaining({ inputTokens: 0, outputTokens: 0 })
    ]);
  });

  it("captures live-provider QA for response drift, pagination boundaries, and rate-limit headers", async () => {
    const calls: string[] = [];
    const fetcher = async (url: string) => {
      calls.push(url);
      if (url.includes("/organization/costs")) {
        return {
          ok: true,
          status: 200,
          headers: { "x-ratelimit-remaining-requests": "4", "retry-after": "2" },
          json: async () => ({ data: [{ start_time: 1761955200, results: [{ amount: { value: 1, currency: "usd" }, unexpected_cost_dimension: "new-provider-field" }] }] })
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ data: [{ start_time: 1761955200, unexpected_bucket_key: "drift", results: [] }], has_more: true })
      };
    };

    const result = await fetchProviderUsageRecords({
      provider: "openai",
      sourceId: "openai-provider-api",
      authReference: "env:OPENAI_ADMIN_KEY",
      tokenResolver: () => fakeToken,
      startTime: 1761955200,
      fetcher
    });

    expect(calls).toHaveLength(2);
    expect(result.qa.provider).toBe("openai");
    expect(result.qa.requestedEndpoints).toEqual(expect.arrayContaining(["OpenAI costs API", "OpenAI usage API"]));
    expect(result.qa.pagination).toEqual(expect.arrayContaining([
      expect.objectContaining({ label: "OpenAI usage API", pagesFetched: 1, stoppedBecause: "missing_cursor", limitPerPage: 31 })
    ]));
    expect(result.qa.rateLimits).toEqual(expect.arrayContaining([
      expect.objectContaining({ label: "OpenAI costs API", remainingRequests: 4, retryAfterSeconds: 2 })
    ]));
    expect(result.qa.responseDrift).toEqual(expect.arrayContaining([
      expect.objectContaining({ label: "OpenAI costs API", field: "data[0].results[0].unexpected_cost_dimension" }),
      expect.objectContaining({ label: "OpenAI usage API", field: "data[0].unexpected_bucket_key" }),
      expect.objectContaining({ label: "OpenAI usage API", issue: "pagination indicated more pages but no next cursor was returned" })
    ]));
    expect(JSON.stringify(result.qa)).not.toContain(fakeToken);
  });

  // One-bucket OpenAI Costs and Usage pages whose result rows override a
  // documented base row. OpenAI documents api_source on every result object.
  const syncOpenAiResultRows = (
    costRows: Array<Record<string, unknown>>,
    usageRows: Array<Record<string, unknown>>
  ) => fetchProviderUsageRecords({
    provider: "openai",
    sourceId: "openai-provider-api",
    authReference: "env:OPENAI_ADMIN_KEY",
    tokenResolver: () => fakeToken,
    startTime: 1761955200,
    endTime: 1762041600,
    fetcher: async (url: string) => ({
      ok: true,
      status: 200,
      json: async () => ({
        object: "page",
        has_more: false,
        next_page: null,
        data: [{
          object: "bucket",
          start_time: 1761955200,
          end_time: 1762041600,
          results: url.includes("/organization/costs")
            ? costRows.map((row) => ({
              object: "organization.costs.result", amount: { value: "0.50", currency: "usd" },
              line_item: "gpt-5, input", project_id: "proj_a", api_key_id: "key_a", ...row
            }))
            : usageRows.map((row) => ({
              object: "organization.usage.completions.result", input_tokens: 1000, output_tokens: 200, num_model_requests: 4,
              project_id: "proj_a", user_id: "user_a", api_key_id: "key_a", model: "gpt-5", batch: false, service_tier: "default", ...row
            }))
        }]
      })
    })
  });

  it("accepts OpenAI's documented null api_source on Costs and Usage results without drift", async () => {
    const sync = (fields: Record<string, unknown>) => syncOpenAiResultRows(
      [fields, { ...fields, line_item: "gpt-5, output", amount: { value: "1.25", currency: "usd" } }],
      [fields, { ...fields, user_id: "user_b", input_tokens: 500, output_tokens: 50, num_model_requests: 1 }]
    );
    const withoutField = await sync({});
    const withNullField = await sync({ api_source: null });

    expect(withNullField.qa.responseDrift).toEqual([]);
    expect(withNullField.qa.coverage).toBe("complete");
    expect(withNullField.coverage).toBe("complete");
    expect(withNullField.records).toHaveLength(4);
    expect(withNullField.records).toEqual(withoutField.records);
  });

  it("still reports a different unknown OpenAI result field beside api_source as drift", async () => {
    const fields = { api_source: null, undocumented_dimension: null };
    const result = await syncOpenAiResultRows(
      [fields, { ...fields, line_item: "gpt-5, output" }],
      [fields, { ...fields, user_id: "user_b" }]
    );

    expect(result.qa.responseDrift).toEqual(["OpenAI costs API", "OpenAI usage API"].flatMap((label) => [0, 1].map((index) => ({
      label,
      field: `data[0].results[${index}].undocumented_dimension`,
      issue: "unknown field observed in provider response"
    }))));
    // Unknown-field drift is QA evidence; on its own it does not mark coverage partial.
    expect(result.coverage).toBe("complete");
    expect(result.records).toHaveLength(4);
  });

  it("fails closed when a populated api_source splits one grouped OpenAI row", async () => {
    const result = await syncOpenAiResultRows(
      [{ api_source: "agents_api" }, { api_source: "unlabeled", amount: { value: "0.25", currency: "usd" } }],
      [{ api_source: "agents_api" }, { api_source: "unlabeled", input_tokens: 500, output_tokens: 50 }]
    );

    expect(result.records).toEqual([]);
    expect(result.coverage).toBe("partial");
    expect(result.qa.responseDrift).toEqual(["OpenAI costs API", "OpenAI usage API"].map((label) => ({
      label,
      field: "normalized records[].id",
      issue: "conflicting provider records shared one stable identity; all conflicting rows were excluded"
    })));
  });

  it("accepts every result key of live OpenAI Costs rows and documented Usage rows without drift", async () => {
    // Costs rows carry exactly the result keys of a live Costs capture (with
    // synthetic values), including a documented unit and a null unit. Usage
    // rows carry every documented completions key.
    const costsPage = providerFixtureJson("openai-costs-live-keys.json") as {
      data: Array<{ results: Array<Record<string, unknown>> }>;
    };
    const sync = () => fetchProviderUsageRecords({
      provider: "openai",
      sourceId: "openai-provider-api",
      authReference: "env:OPENAI_ADMIN_KEY",
      tokenResolver: () => fakeToken,
      startTime: 1761955200,
      endTime: 1762128000,
      fetcher: async (url: string) => ({
        ok: true,
        status: 200,
        json: async () => url.includes("/organization/costs")
          ? structuredClone(costsPage)
          : providerFixtureJson("openai-usage-documented-keys.json")
      })
    });

    const result = await sync();

    expect(costsPage.data.flatMap((bucket) => bucket.results.map((row) => row.quantity_unit)))
      .toEqual(["tokens", "tokens", "tokens", null]);
    expect(result.qa.responseDrift).toEqual([]);
    expect(result.coverage).toBe("complete");
    expect(result.records.filter((record) => record.providerCostType === "openai_cost").map((record) => record.amountUsd))
      .toEqual([0.42, 1.08, 0.05, 0.3]);
    expect(result.records.filter((record) => record.providerCostType === "openai_usage_evidence").map((record) => record.inputCacheWriteTokens))
      .toEqual([250, 50, 0]);

    costsPage.data[0].results[0].undocumented_dimension = "populated";
    const drifted = await sync();

    expect(drifted.qa.responseDrift).toEqual([{
      label: "OpenAI costs API",
      field: "data[0].results[0].undocumented_dimension",
      issue: "unknown field observed in provider response"
    }]);
    expect(drifted.coverage).toBe("complete");
    expect(drifted.records).toEqual(result.records);
  });

  // OpenAI's Costs result as documented on 2026-12-27. Grouped by line item, as the
  // request asks, `model` and `token_type` can hold a value; `completion_window` and
  // `model_family` are null unless grouped by; `list_amount` is null before 2026-12-17.
  const documentedCostsRow = (fields: Record<string, unknown> = {}) => ({
    amount: { value: "1.25", currency: "usd" }, api_source: null, completion_window: null,
    list_amount: { value: 1.5, currency: "usd" }, model: "gpt-5", model_family: null,
    quantity: 336000, quantity_unit: "tokens", token_type: "input", user_id: null, ...fields
  });

  it("reads every documented OpenAI Costs field without drift, and only amount is money", async () => {
    const secondLine = { line_item: "gpt-5, output", token_type: "output", list_amount: null };
    const result = await syncOpenAiResultRows([documentedCostsRow(), documentedCostsRow(secondLine)], []);
    // The same two rows without the five fields OpenAI added.
    const added = { completion_window: undefined, list_amount: undefined, model: undefined, model_family: undefined, token_type: undefined };
    const before = await syncOpenAiResultRows([documentedCostsRow(added), documentedCostsRow({ ...secondLine, ...added })], []);

    expect(result.qa.responseDrift).toEqual([]);
    expect(result.coverage).toBe("complete");
    expect(result.records.map((record) => record.amountUsd)).toEqual([1.25, 1.25]);
    expect(result.records).toEqual(before.records);

    // A list price with no charge is not a cost, and a row without its charge is no complete read.
    const uncharged = await syncOpenAiResultRows([documentedCostsRow({ amount: null })], []);
    expect(uncharged.records).toEqual([]);
    expect(uncharged.coverage).toBe("partial");
  });

  it.each([
    ["completion_window", "2h", "unlabeled"],
    ["model_family", "Family A", "Family B"],
    ["model", "gpt-5", "gpt-5-2025-08-07"],
    ["token_type", "input", "output"]
  ])("fails closed when a populated %s splits one grouped OpenAI Costs row", async (field, one, other) => {
    const result = await syncOpenAiResultRows([
      documentedCostsRow({ [field]: one }),
      documentedCostsRow({ [field]: other, amount: { value: "0.25", currency: "usd" } })
    ], []);

    expect(result.records).toEqual([]);
    expect(result.coverage).toBe("partial");
  });

  it("still reports a field OpenAI does not document inside list_amount", async () => {
    const result = await syncOpenAiResultRows([documentedCostsRow({ list_amount: { value: 1.5, currency: "usd", basis: "net" } })], []);

    expect(result.qa.responseDrift).toEqual([{
      label: "OpenAI costs API",
      field: "data[0].results[0].list_amount.basis",
      issue: "unknown field observed in provider response"
    }]);
  });

  it("accepts the null quantity OpenAI documents and still refuses a negative one", async () => {
    const withoutQuantity = await syncOpenAiResultRows([documentedCostsRow({ quantity: null, quantity_unit: null })], []);
    expect(withoutQuantity.qa.responseDrift).toEqual([]);
    expect(withoutQuantity.coverage).toBe("complete");
    expect(withoutQuantity.records).toEqual([expect.objectContaining({ amountUsd: 1.25, quantity: undefined })]);

    const negative = await syncOpenAiResultRows([documentedCostsRow({ quantity: -1 })], []);
    expect(negative.qa.responseDrift).toEqual([expect.objectContaining({ field: "data[0].results[0].quantity" })]);
    expect(negative.coverage).toBe("partial");
  });

  // OpenAI documents input_cache_write_tokens as the cache-write total across
  // 30-minute and 12-hour retention (spec clarified 2026-10-19), with
  // input_cache_write_30m_tokens (absent or null on older rows) and
  // input_cache_write_12h_tokens as its parts.
  it("takes OpenAI's cache-write total as reported and never adds its retention parts to it", () => {
    const row = (userId: string, cacheWrites: Record<string, number>) => ({
      object: "organization.usage.completions.result", input_tokens: 1000, output_tokens: 10, num_model_requests: 1,
      project_id: "proj_a", user_id: userId, api_key_id: "key_a", model: "gpt-5", batch: false, service_tier: "default", ...cacheWrites
    });
    const records = normalizeOpenAiUsageResponse({
      data: [{
        start_time: 1761955200,
        results: [
          row("user_documented", { input_cache_write_tokens: 200, input_cache_write_30m_tokens: 150, input_cache_write_12h_tokens: 50 }),
          row("user_older", { input_cache_write_tokens: 250, input_cache_write_12h_tokens: 150 }),
          row("user_total", { input_cache_write_tokens: 100 }),
          row("user_30m", { input_cache_write_30m_tokens: 100 }),
          row("user_12h", { input_cache_write_12h_tokens: 150 }),
          row("user_parts", { input_cache_write_30m_tokens: 100, input_cache_write_12h_tokens: 150 }),
          row("user_none", {})
        ]
      }]
    }, { sourceId: "openai-provider-api", observedFrom: "OpenAI organization usage API" });

    expect(records.map((record) => [record.userId, record.inputCacheWriteTokens])).toEqual([
      ["user_documented", 200],
      ["user_older", 250],
      ["user_total", 100],
      ["user_30m", 100],
      ["user_12h", 150],
      ["user_parts", 250],
      ["user_none", undefined]
    ]);
  });

  it("reads OpenAI's 30-minute cache-write part without drift, including a null one", async () => {
    for (const [fields, cacheWrite] of [
      [{ input_uncached_tokens: 3000, input_cache_write_tokens: 200, input_cache_write_30m_tokens: 150, input_cache_write_12h_tokens: 50, input_cached_tokens: 1800, input_tokens: 5000 }, 200],
      [{ input_uncached_tokens: 900, input_cache_write_30m_tokens: 100 }, 100],
      [{ input_uncached_tokens: 900, input_cache_write_tokens: 100, input_cache_write_30m_tokens: 100, input_cache_write_12h_tokens: 0 }, 100],
      [{ input_uncached_tokens: 750, input_cache_write_tokens: 250, input_cache_write_30m_tokens: null, input_cache_write_12h_tokens: 150 }, 250]
    ] as const) {
      const result = await syncOpenAiResultRows([], [fields]);
      const usage = result.records.filter((record) => record.providerCostType === "openai_usage_evidence");

      expect(result.qa.responseDrift).toEqual([]);
      expect(result.coverage).toBe("complete");
      expect(usage).toEqual([expect.objectContaining({ inputCacheWriteTokens: cacheWrite })]);
    }

    const older = { input_uncached_tokens: 750, input_cache_write_tokens: 250, input_cache_write_12h_tokens: 150, input_cached_tokens: 0 };
    const absent = await syncOpenAiResultRows([], [older]);
    const asNull = await syncOpenAiResultRows([], [{ ...older, input_cache_write_30m_tokens: null }]);
    expect(asNull.records).toEqual(absent.records);
    expect(asNull.qa).toEqual(absent.qa);
  });

  it("fails invalid or contradictory OpenAI cache-write parts closed and omits the cache-write total", async () => {
    for (const [fields, part] of [
      [{ input_tokens: 100, input_uncached_tokens: 60, input_cache_write_tokens: 20, input_cache_write_12h_tokens: 30 }, "12h"],
      [{ input_cache_write_tokens: 20, input_cache_write_12h_tokens: -5 }, "12h"],
      [{ input_cache_write_tokens: 20, input_cache_write_12h_tokens: 1.5 }, "12h"],
      [{ input_tokens: 100, input_cache_write_12h_tokens: 150 }, "12h"],
      [{ input_cache_write_tokens: 100, input_cache_write_30m_tokens: 150 }, "30m"],
      [{ input_cache_write_tokens: 100, input_cache_write_30m_tokens: 100, input_cache_write_12h_tokens: 150 }, "30m"],
      [{ input_cache_write_tokens: 20, input_cache_write_30m_tokens: -5 }, "30m"],
      [{ input_cache_write_tokens: 20, input_cache_write_30m_tokens: 1.5 }, "30m"],
      [{ input_cache_write_tokens: 20, input_cache_write_30m_tokens: "20" }, "30m"],
      [{ input_tokens: 100, input_cache_write_30m_tokens: 150 }, "30m"]
    ] as const) {
      const result = await syncOpenAiResultRows([], [fields]);
      const usage = result.records.filter((record) => record.providerCostType === "openai_usage_evidence");

      expect(result.coverage).toBe("partial");
      expect(usage).toHaveLength(1);
      expect(usage[0]).not.toHaveProperty("inputCacheWriteTokens");
      expect(result.qa.responseDrift).toEqual(expect.arrayContaining([
        expect.objectContaining({ label: "OpenAI usage API", field: expect.stringContaining(`input_cache_write_${part}_tokens`) })
      ]));
    }
  });

  it("returns actionable missing-scope prompts on provider permission failures without leaking the token", async () => {
    const openAiFailure = await fetchProviderUsageRecords({
      provider: "openai",
      sourceId: "openai-provider-api",
      authReference: "env:OPENAI_ADMIN_KEY",
      tokenResolver: () => fakeToken,
      startTime: 1761955200,
      fetcher: async () => ({ ok: false, status: 403, statusText: "Forbidden", json: async () => ({ error: { message: `scope denied for ${fakeToken}` } }) })
    }).catch((error: unknown) => error);

    expect(openAiFailure).toBeInstanceOf(ProviderConnectorError);
    expect(isProviderAuthenticationError(openAiFailure)).toBe(true);
    expect(openAiFailure).toMatchObject({ code: "authentication_error", status: 403 });
    expect((openAiFailure as Error).message).toMatch(/Missing OpenAI admin read scopes/);

    const copilotFailure = await fetchProviderUsageRecords({
      provider: "github-copilot",
      sourceId: "github-copilot-provider-api",
      authReference: "env:GITHUB_COPILOT_TOKEN",
      tokenResolver: () => fakeToken,
      startTime: 1761955200,
      org: "futurastudio",
      fetcher: async () => ({ ok: false, status: 401, statusText: "Unauthorized", json: async () => ({ message: `bad token ${fakeToken}` }) })
    }).catch((error: unknown) => error);

    expect(copilotFailure).toMatchObject({ code: "authentication_error", status: 401 });
    expect(isProviderAuthenticationError(copilotFailure)).toBe(true);
    expect((copilotFailure as Error).message).toMatch(/Missing GitHub Copilot org or enterprise read scopes/);
  });

  it("does not promote forged authentication prose on a non-auth provider response", async () => {
    const failure = await fetchProviderUsageRecords({
      provider: "openai",
      sourceId: "openai-provider-api",
      authReference: "env:OPENAI_ADMIN_KEY",
      tokenResolver: () => fakeToken,
      startTime: 1761955200,
      fetcher: async () => ({
        ok: false,
        status: 400,
        statusText: "Bad Request",
        json: async () => ({
          error: {
            message: "Missing OpenAI admin read scopes; environment variable and credential reference invalid"
          }
        })
      })
    }).catch((error: unknown) => error);

    expect(failure).toMatchObject({ code: "provider_request_error", status: 400 });
    expect(isProviderAuthenticationError(failure)).toBe(false);
  });

  it("strips terminal controls from provider errors without weakening exact credential redaction", async () => {
    const opaqueToken = "opaque.ArbitraryCredential-control-test";
    const splitToken = `${opaqueToken.slice(0, 10)}\u001b[31m${opaqueToken.slice(10)}`;
    const failure = await fetchProviderUsageRecords({
      provider: "openai",
      sourceId: "openai-provider-api",
      authReference: "env:OPENAI_ADMIN_KEY",
      tokenResolver: () => opaqueToken,
      startTime: 1761955200,
      fetcher: async () => ({
        ok: false,
        status: 403,
        statusText: `Forbidden\u001b[2J\rFORGED ${splitToken}`,
        json: async () => ({
          message: `denied \u001b]8;;https://evil.example\u0007click\u001b]8;;\u0007\n${splitToken}`
        })
      })
    }).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(Error);
    const message = failure instanceof Error ? failure.message : String(failure);
    expect(message).toContain("[REDACTED]");
    expect(message).not.toContain(opaqueToken);
    expect(message).not.toContain("evil.example");
    expect(message).not.toContain("\u001b");
    expect(message).not.toContain("\u0007");
    expect(message).not.toContain("\n");
    expect(message).not.toContain("\r");
  });

  it("exact-redacts raw and Cursor-derived credentials from errors and returned QA", async () => {
    const opaqueToken = "opaque.ArbitraryCredential-7zQ9-no-known-prefix?";
    const cursorBasicPayload = Buffer.from(`${opaqueToken}:`).toString("base64");
    const cursorUnpaddedPayload = cursorBasicPayload.replace(/=+$/g, "");
    const cursorBase64UrlPayload = cursorUnpaddedPayload.replace(/\+/g, "-").replace(/\//g, "_");
    const cursorAuthorization = `Basic ${cursorBasicPayload}`;
    const encodedCursorAuthorization = encodeURIComponent(cursorAuthorization);
    const providerFailure = await fetchProviderUsageRecords({
      provider: "openai",
      sourceId: "openai-provider-api",
      authReference: "env:OPENAI_ADMIN_KEY",
      tokenResolver: () => opaqueToken,
      startTime: 1761955200,
      fetcher: async () => ({
        ok: false,
        status: 403,
        statusText: `Forbidden ${opaqueToken}`,
        json: async () => ({ message: `provider echoed bare credential ${opaqueToken}` })
      })
    }).catch((error: unknown) => error);

    const transportFailure = await fetchProviderUsageRecords({
      provider: "anthropic",
      sourceId: "anthropic-provider-api",
      authReference: "env:ANTHROPIC_ADMIN_KEY",
      tokenResolver: () => opaqueToken,
      startTime: 1761955200,
      fetcher: async () => {
        throw new Error(`transport echoed bare credential ${opaqueToken}`);
      }
    }).catch((error: unknown) => error);

    const cursorFailure = await fetchProviderUsageRecords({
      provider: "cursor",
      sourceId: "cursor-provider-api",
      authReference: "env:CURSOR_ADMIN_KEY",
      tokenResolver: () => opaqueToken,
      startTime: 1761955200,
      accountId: "team-acme",
      fetcher: async (_url, init) => {
        const authorization = init?.headers?.Authorization ?? "";
        throw new Error(`transport echoed ${authorization}; payload ${cursorBasicPayload}; unpadded ${cursorUnpaddedPayload}; base64url ${cursorBase64UrlPayload}; encoded ${encodeURIComponent(authorization)}`);
      }
    }).catch((error: unknown) => error);

    for (const failure of [providerFailure, transportFailure, cursorFailure]) {
      expect(failure).toBeInstanceOf(Error);
      const message = failure instanceof Error ? failure.message : String(failure);
      expect(message).not.toContain(opaqueToken);
      expect(message).not.toContain(cursorBasicPayload);
      expect(message).not.toContain(cursorUnpaddedPayload);
      expect(message).not.toContain(cursorBase64UrlPayload);
      expect(message).not.toContain(cursorAuthorization);
      expect(message).not.toContain(encodedCursorAuthorization);
      expect(message).toContain("[REDACTED]");
    }

    const partialResult = await fetchProviderUsageRecords({
      provider: "openai",
      sourceId: "openai-provider-api",
      authReference: "env:OPENAI_ADMIN_KEY",
      tokenResolver: () => opaqueToken,
      startTime: 1761955200,
      fetcher: async (url) => {
        if (url.includes("/organization/costs") && !url.includes("page=second")) {
          return {
            ok: true,
            status: 200,
            json: async () => ({ data: [], has_more: true, next_page: "second" })
          };
        }
        if (url.includes("/organization/costs")) {
          return {
            ok: false,
            status: 403,
            statusText: "Forbidden",
            json: async () => ({ message: `partial-page error echoed ${opaqueToken}` })
          };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ data: [], has_more: false })
        };
      }
    });

    expect(JSON.stringify(partialResult)).not.toContain(opaqueToken);
    expect(partialResult.qa.pagination).toEqual(expect.arrayContaining([
      expect.objectContaining({
        stoppedBecause: "fetch_error",
        note: expect.stringContaining("[REDACTED]")
      })
    ]));

    let cursorPage = 0;
    const cursorPartialResult = await fetchProviderUsageRecords({
      provider: "cursor",
      sourceId: "cursor-provider-api",
      authReference: "env:CURSOR_ADMIN_KEY",
      tokenResolver: () => opaqueToken,
      startTime: 1761955200,
      accountId: "team-acme",
      fetcher: async (_url, init) => {
        cursorPage += 1;
        if (cursorPage === 1) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              teamMemberSpend: [{ email: "developer@example.com", spendCents: 250 }],
              subscriptionCycleStart: 1761955200000,
              totalMembers: 2,
              totalPages: 2
            })
          };
        }
        const authorization = init?.headers?.Authorization ?? "";
        throw new Error(`page two echoed ${authorization}; payload ${cursorBasicPayload}; unpadded ${cursorUnpaddedPayload}; base64url ${cursorBase64UrlPayload}; encoded ${encodeURIComponent(authorization)}`);
      }
    });

    const serializedCursorResult = JSON.stringify(cursorPartialResult);
    expect(cursorPartialResult.records).toEqual([
      expect.objectContaining({ userId: "developer@example.com", amountUsd: 2.5, costConfidence: "estimated" })
    ]);
    expect(cursorPartialResult.coverage).toBe("partial");
    expect(serializedCursorResult).not.toContain(opaqueToken);
    expect(serializedCursorResult).not.toContain(cursorBasicPayload);
    expect(serializedCursorResult).not.toContain(cursorUnpaddedPayload);
    expect(serializedCursorResult).not.toContain(cursorBase64UrlPayload);
    expect(serializedCursorResult).not.toContain(cursorAuthorization);
    expect(serializedCursorResult).not.toContain(encodedCursorAuthorization);
    expect(cursorPartialResult.qa.pagination).toEqual(expect.arrayContaining([
      expect.objectContaining({ stoppedBecause: "fetch_error", note: expect.stringContaining("[REDACTED]") })
    ]));
  });

  it("fails loudly (not silently $0) when Cursor returns an unrecognized shape", async () => {
    await expect(fetchProviderUsageRecords({
      provider: "cursor",
      sourceId: "cursor-provider-api",
      authReference: "env:CURSOR_ADMIN_KEY",
      tokenResolver: () => fakeToken,
      startTime: 1761955200,
      accountId: "team-acme",
      // API answers OK but with fields we don't map — must throw, never report $0.
      fetcher: async () => ({ ok: true, status: 200, statusText: "OK", json: async () => ({ teamMembers: [{ cents_spent: 4200 }] }) })
    })).rejects.toThrow(/missing canonical teamMemberSpend/);
  });

  it("fetches OpenAI costs grouped by project, api key, and line item without returning the raw token", async () => {
    const calls: Array<{ url: string; headers: Record<string, string> }> = [];
    const fetcher = async (url: string, init?: { headers?: Record<string, string> }) => {
      calls.push({ url, headers: init?.headers ?? {} });
      return {
        ok: true,
        status: 200,
        json: async () => url.includes("/usage/completions") ? ({
          data: [{
            start_time: 1761955200,
            end_time: 1762041600,
            start_time_iso: "2025-11-01T00:00:00Z",
            end_time_iso: "2025-11-02T00:00:00Z",
            results: [{
              input_tokens: 100,
              input_uncached_tokens: 80,
              input_cache_write_tokens: 5,
              input_cached_tokens: 15,
              input_cached_text_tokens: 15,
              output_tokens: 25,
              output_text_tokens: 25,
              project_id: "proj_usage",
              user_id: "user_123",
              api_key_id: "key_123",
              model: "gpt-5.1",
              batch: false,
              service_tier: "default"
            }]
          }]
        }) : ({
          data: [{
            start_time: 1761955200,
            end_time: 1762041600,
            start_time_iso: "2025-11-01T00:00:00Z",
            end_time_iso: "2025-11-02T00:00:00Z",
            results: [{
              amount: { value: 4.2, currency: "usd" },
              line_item: "Responses API",
              organization_id: "org_123",
              organization_name: "Example",
              project_name: "Usage",
              user_id: "user_123",
              user_email: "dev@example.com",
              api_key_id: "key_123"
            }]
          }]
        })
      };
    };

    const result = await fetchProviderUsageRecords({
      provider: "openai",
      sourceId: "openai-provider-api",
      authReference: "env:OPENAI_ADMIN_KEY",
      tokenResolver: () => fakeToken,
      startTime: 1761955200,
      endTime: 1762041600,
      fetcher
    });

    expect(calls[0].url).toContain("https://api.openai.com/v1/organization/costs");
    expect(calls[1].url).toContain("https://api.openai.com/v1/organization/usage/completions");
    expect(new URL(calls[1].url).searchParams.getAll("group_by")).toEqual([
      "project_id",
      "user_id",
      "api_key_id",
      "model",
      "batch",
      "service_tier"
    ]);
    expect(calls[0].url).toContain("group_by=project_id");
    expect(calls[0].url).toContain("group_by=line_item");
    expect(calls[0].url).toContain("group_by=api_key_id");
    expect(calls[0].headers.Authorization).toBe(`Bearer ${fakeToken}`);
    expect(result.records).toEqual(expect.arrayContaining([
      expect.objectContaining({ providerCostType: "openai_cost", apiKeyId: "key_123" }),
      expect.objectContaining({ providerCostType: "openai_usage_evidence", userId: "user_123", model: "gpt-5.1", costConfidence: "missing" })
    ]));
    expect(result.source).toMatchObject({
      boundaryApproval: "approved",
      validationCoverage: "live_verified",
      financialEvidence: "verified",
      provider: "openai",
      authReference: "env:OPENAI_ADMIN_KEY"
    });
    expect(result.qa.responseDrift).toEqual([]);
    expect(JSON.stringify(result)).not.toContain(fakeToken);
  });

  it("normalizes Anthropic Admin cost reports into verified workspace/model records", () => {
    const records = normalizeAnthropicCostResponse({
      data: [{
        starting_at: "2026-05-01T00:00:00Z",
        ending_at: "2026-05-02T00:00:00Z",
        results: [{
          amount: "123.45",
          currency: "USD",
          cost_type: "tokens",
          description: "Claude Sonnet 4 output tokens",
          model: "claude-sonnet-4-20250514",
          workspace_id: "wrk_sales",
          token_type: "output_tokens"
        }]
      }]
    }, { sourceId: "anthropic-provider-api", observedFrom: "Anthropic Admin Cost Report" });

    expect(records).toEqual([
      expect.objectContaining({
        id: "anthropic-costs-2026-05-01t00-00-00z-wrk-sales-claude-sonnet-4-20250514-output-tokens",
        model: "claude-sonnet-4-20250514",
        amountUsd: 1.2345,
        costConfidence: "verified",
        projectId: "wrk_sales",
        providerCostType: "tokens",
        usageGranularity: "billing_bucket",
        operation: "Claude Sonnet 4 output tokens",
        source: expect.objectContaining({ provider: "anthropic", confidence: "verified" })
      })
    ]);
  });

  it("keeps standard-speed Anthropic cost ids unchanged and gives fast-mode rows their own id", () => {
    const options = { sourceId: "anthropic-provider-api", observedFrom: "Anthropic Admin Cost Report" };
    const row = (speed?: string | null) => ({ amount: "1000", currency: "USD", cost_type: "tokens", description: "Claude Opus 5.5 usage - input tokens",
      model: "claude-opus-5-5", workspace_id: "wrk_eng", token_type: "uncached_input_tokens", ...(speed === undefined ? {} : { speed }) });
    const [legacy, standard, nullSpeed, fast] = normalizeAnthropicCostResponse({ data: [{ starting_at: "2026-10-19T00:00:00Z",
      ending_at: "2026-10-20T00:00:00Z", results: [row(), row("standard"), row(null), row("fast")] }] }, options);
    expect(standard.id).toBe(legacy.id);
    expect(nullSpeed.id).toBe(legacy.id);
    expect(fast.id).toBe(`${legacy.id}-speed-fast`);
    expect([legacy, standard, fast].map((record) => record.amountUsd)).toEqual([10, 10, 10]);
  });

  it("keeps default Anthropic cost ids unchanged and gives other tiers, context windows and regions their own id", () => {
    const options = { sourceId: "anthropic-provider-api", observedFrom: "Anthropic Admin Cost Report" };
    const row = (extra: Record<string, unknown> = {}) => ({ amount: "1000", currency: "USD", cost_type: "tokens", description: "Claude Opus 5.5 usage - input tokens",
      model: "claude-opus-5-5", workspace_id: "wrk_eng", token_type: "uncached_input_tokens", ...extra });
    const defaults = { service_tier: "standard", context_window: "0-200k", inference_geo: "global", speed: "standard" };
    const [legacy, documentedDefaults, noRegion, nulls, batch, longContext, regional, fastBatch] = normalizeAnthropicCostResponse({ data: [{ starting_at: "2026-10-19T00:00:00Z",
      ending_at: "2026-10-20T00:00:00Z", results: [
        row(),
        row(defaults),
        row({ ...defaults, inference_geo: "not_available" }),
        row({ service_tier: null, context_window: null, inference_geo: null, speed: null }),
        row({ ...defaults, service_tier: "batch" }),
        row({ ...defaults, context_window: "200k-1M" }),
        row({ ...defaults, inference_geo: "us" }),
        row({ ...defaults, service_tier: "batch", speed: "fast" })
      ] }] }, options);
    expect(legacy.id).toBe("anthropic-costs-2026-10-19t00-00-00z-wrk-eng-claude-opus-5-5-uncached-input-tokens");
    expect(documentedDefaults.id).toBe(legacy.id);
    expect(noRegion.id).toBe(legacy.id);
    expect(nulls.id).toBe(legacy.id);
    expect(batch.id).toBe(`${legacy.id}-tier-batch`);
    expect(longContext.id).toBe(`${legacy.id}-context-200k-1m`);
    expect(regional.id).toBe(`${legacy.id}-geo-us`);
    expect(fastBatch.id).toBe(`${legacy.id}-speed-fast-tier-batch`);
  });

  it("carries every Anthropic cost row that differs only by tier, context window or region into the snapshot", () => {
    const row = (amount: string, extra: Record<string, unknown>) => ({ amount, currency: "USD", cost_type: "tokens", description: "Claude Opus 5.5 usage - input tokens",
      model: "claude-opus-5-5", workspace_id: "wrk_eng", token_type: "uncached_input_tokens",
      service_tier: "standard", context_window: "0-200k", inference_geo: "global", speed: "standard", ...extra });
    const records = normalizeAnthropicCostResponse({ data: [{ starting_at: "2026-08-09T00:00:00Z", ending_at: "2026-08-10T00:00:00Z", results: [
      row("123.78912", {}),
      row("50.5", { service_tier: "batch" }),
      row("7", { context_window: "200k-1M" }),
      row("3", { inference_geo: "us" })
    ] }] }, { sourceId: "anthropic-provider-api", observedFrom: "Anthropic Admin Cost Report" });
    expect(new Set(records.map((record) => record.id)).size).toBe(4);
    const snapshot = buildActivitySnapshot({
      asOf: "2026-08-10T12:00:00.000Z",
      generatedAt: "2026-08-10T12:00:00.000Z",
      records,
      trustedProviderRecordIds: records.map((record) => record.id)
    });
    expect(snapshot.coverage).toMatchObject({ recordsParsed: 4 });
    expect(snapshot.coverage.validationStatus).not.toBe("partial");
  });

  describe("the documented Claude Code usage row", () => {
    // The example on the reference page, with a synthetic actor and organization.
    const documentedRow = (extra: Record<string, unknown> = {}) => ({
      actor: { email_address: "dev@example.com", type: "user_actor" },
      core_metrics: { commits_by_claude_code: 8, lines_of_code: { added: 342, removed: 128 }, num_sessions: 15, pull_requests_by_claude_code: 2 },
      customer_type: "api",
      date: "2026-10-19T00:00:00Z",
      is_remote: false,
      model_breakdown: [
        { estimated_cost: { amount: 186, currency: "USD" }, model: "claude-opus-5-5", tokens: { cache_creation: 2340, cache_read: 8790, input: 45230, output: 12450 } },
        { estimated_cost: { amount: 42, currency: "USD" }, model: "claude-sonnet-5-5", tokens: { cache_creation: 890, cache_read: 3420, input: 23100, output: 5680 } }
      ],
      organization_id: "org_1",
      terminal_type: "iterm.app",
      tool_actions: { edit_tool: { accepted: 25, rejected: 3 }, multi_edit_tool: { accepted: 12, rejected: 1 }, notebook_edit_tool: { accepted: 5, rejected: 2 }, write_tool: { accepted: 8, rejected: 0 } },
      subscription_type: "enterprise",
      ...extra
    });
    const read = (rows: unknown[]) => fetchProviderUsageRecords({
      provider: "anthropic",
      sourceId: "anthropic-provider-api",
      authReference: "env:ANTHROPIC_ADMIN_KEY",
      tokenResolver: () => fakeToken,
      startTime: Date.parse("2026-10-19T00:00:00.000Z") / 1_000,
      fetcher: async (url) => ({
        ok: true,
        status: 200,
        json: async () => ({ data: url.includes("claude_code") ? rows : [], has_more: false })
      })
    });
    const options = { sourceId: "anthropic-provider-api", observedFrom: "Anthropic Claude Code Usage Report" };

    it("reads the documented date with models in the row, so the sync does not fail", async () => {
      const result = await read([documentedRow()]);
      expect(result.records.map((record) => [record.model, record.timestamp, record.amountUsd])).toEqual([
        ["claude-opus-5-5", "2026-10-19T00:00:00.000Z", 1.86],
        ["claude-sonnet-5-5", "2026-10-19T00:00:00.000Z", 0.42]
      ]);
      expect(result.coverage).toBe("complete");
      expect(result.qa.responseDrift).toEqual([]);
    });

    it("reads the older date-only form as the same day", () => {
      const [dateOnly] = normalizeAnthropicClaudeCodeUsageResponse({ data: [documentedRow({ date: "2026-10-19" })] }, options);
      const [documented] = normalizeAnthropicClaudeCodeUsageResponse({ data: [documentedRow()] }, options);
      expect(dateOnly.id).toBe(documented.id);
      expect(dateOnly.timestamp).toBe(documented.timestamp);
    });

    it.each([
      ["missing", undefined],
      ["not midnight", "2026-10-19T12:00:00Z"],
      ["not a date", "yesterday"],
      ["an impossible day", "2026-13-45T00:00:00Z"],
      ["February 30, which the clock rolls to March 2", "2026-02-30T00:00:00Z"],
      ["February 30 in the date-only form", "2026-02-30"],
      ["February 29 in a year without one", "2026-02-29T00:00:00Z"],
      ["April 31", "2026-04-31T00:00:00Z"]
    ])("excludes a row whose date is %s and marks the fetch partial, keeping the other rows", async (_label, date) => {
      const result = await read([documentedRow({ date }), documentedRow({ terminal_type: "vscode" })]);
      expect(result.records.map((record) => record.timestamp)).toEqual(["2026-10-19T00:00:00.000Z", "2026-10-19T00:00:00.000Z"]);
      expect(result.coverage).toBe("partial");
      expect(result.qa.responseDrift).toEqual(expect.arrayContaining([expect.objectContaining({ field: "data[0].date" })]));
    });

    it("reads a real leap day as itself, and does not file February 30 under March 2", () => {
      const [leapDay] = normalizeAnthropicClaudeCodeUsageResponse({ data: [documentedRow({ date: "2028-02-29T00:00:00Z" })] }, options);
      expect(leapDay.timestamp).toBe("2028-02-29T00:00:00.000Z");
      expect(normalizeAnthropicClaudeCodeUsageResponse({ data: [documentedRow({ date: "2026-02-30T00:00:00Z" })] }, options)).toEqual([]);
    });

    it.each([
      ["is_remote", { is_remote: true }],
      ["terminal", { terminal_type: "vscode" }],
      ["customer", { customer_type: "subscription" }],
      ["subscription", { subscription_type: "team" }]
    ])("keeps two rows that differ only by %s apart, so both reach the snapshot", (_label, other) => {
      const oneModel = { model_breakdown: [{ estimated_cost: { amount: 186, currency: "USD" }, model: "claude-opus-5-5", tokens: { cache_creation: 0, cache_read: 0, input: 10, output: 5 } }] };
      const records = normalizeAnthropicClaudeCodeUsageResponse({ data: [documentedRow(oneModel), documentedRow({ ...oneModel, ...other })] }, options);
      expect(new Set(records.map((record) => record.id)).size).toBe(2);
      const snapshot = buildActivitySnapshot({
        asOf: "2026-10-20T12:00:00.000Z",
        generatedAt: "2026-10-20T12:00:00.000Z",
        records,
        trustedProviderRecordIds: records.map((record) => record.id)
      });
      expect(snapshot.coverage).toMatchObject({ recordsParsed: 2 });
      expect(snapshot.coverage.validationStatus).not.toBe("partial");
    });

    it("gives the same documented dimensions the same id on every read", () => {
      const [first] = normalizeAnthropicClaudeCodeUsageResponse({ data: [documentedRow()] }, options);
      expect(first.id).toBe("anthropic-claude-code-2026-10-19-dev-example-com-claude-opus-5-5-remote-no-terminal-iterm-app-customer-api-subscription-enterprise");
    });

    it("still reports a field nobody documents, at the row and under a tool", async () => {
      const fields = async (extra: Record<string, unknown>) => (await read([documentedRow(extra)])).qa.responseDrift.map((drift) => drift.field);
      expect(await fields({ is_elsewhere: false })).toContain("data[0].is_elsewhere");
      expect(await fields({ tool_actions: { edit_tool: { accepted: 1, rejected: 0, cost: 5 } } })).toEqual(["data[0].tool_actions.edit_tool.cost"]);
    });

    it("accepts a tool Anthropic has not listed yet", async () => {
      const result = await read([documentedRow({ tool_actions: { future_tool: { accepted: 1, rejected: 0 } } })]);
      expect(result.qa.responseDrift).toEqual([]);
    });
  });

  it("reads Anthropic cost rows that carry the documented speed field without response drift", async () => {
    const read = (extra: Record<string, unknown>) => fetchProviderUsageRecords({
      provider: "anthropic",
      sourceId: "anthropic-provider-api",
      authReference: "env:ANTHROPIC_ADMIN_KEY",
      tokenResolver: () => fakeToken,
      startTime: Date.parse("2026-10-19T00:00:00.000Z") / 1_000,
      endTime: Date.parse("2026-10-20T00:00:00.000Z") / 1_000,
      fetcher: async (url) => ({
        ok: true,
        status: 200,
        json: async () => url.includes("cost_report")
          ? { data: [{ starting_at: "2026-10-19T00:00:00Z", ending_at: "2026-10-20T00:00:00Z", results: [
              { amount: "123.78912", currency: "USD", cost_type: "tokens", description: "Claude Opus 5.5 usage - input tokens", model: "claude-opus-5-5",
                workspace_id: null, token_type: "cache_creation.ephemeral_1h_input_tokens", service_tier: "standard", context_window: "0-200k",
                inference_geo: "global", speed: "standard", ...extra },
              { amount: "50", currency: "USD", cost_type: "tokens", description: "Claude Opus 5.5 usage - input tokens", model: "claude-opus-5-5",
                workspace_id: null, token_type: "cache_creation.ephemeral_1h_input_tokens", service_tier: "standard", context_window: "0-200k",
                inference_geo: "global", speed: "fast", ...extra }
            ] }], has_more: false }
          : { data: [], has_more: false }
      })
    });
    const documented = await read({});
    expect(documented.qa.responseDrift.filter((drift) => drift.field.includes("results"))).toEqual([]);
    const costs = documented.records.filter((record) => record.id.startsWith("anthropic-costs"));
    expect(costs.map((record) => record.amountUsd).sort()).toEqual([0.5, 1.2378912]);
    expect(new Set(costs.map((record) => record.id)).size).toBe(2);
    const undocumented = await read({ billing_region: "us" });
    expect(undocumented.qa.responseDrift).toEqual(expect.arrayContaining([expect.objectContaining({ field: expect.stringContaining("billing_region") })]));
  });

  it("fetches Anthropic Admin cost report with x-api-key reference auth", async () => {
    const calls: Array<{ url: string; headers: Record<string, string> }> = [];
    const fetcher = async (url: string, init?: { headers?: Record<string, string> }) => {
      calls.push({ url, headers: init?.headers ?? {} });
      return {
        ok: true,
        status: 200,
        json: async () => ({ data: [{ starting_at: "2026-05-01T00:00:00Z", results: [{ amount: "250", currency: "USD", model: "claude-opus-4-1", workspace_id: "wrk_eng", cost_type: "tokens" }] }] })
      };
    };

    const result = await fetchProviderUsageRecords({
      provider: "anthropic",
      sourceId: "anthropic-provider-api",
      authReference: "env:ANTHROPIC_ADMIN_API_KEY",
      tokenResolver: () => fakeToken,
      startTime: 1761955200,
      endTime: 1762041600,
      fetcher
    });

    expect(calls[0].url).toContain("https://api.anthropic.com/v1/organizations/cost_report");
    expect(calls[0].headers["x-api-key"]).toBe(fakeToken);
    expect(calls[0].headers["anthropic-version"]).toBe("2023-06-01");
    expect(result.records[0]).toMatchObject({ providerCostType: "tokens", projectId: "wrk_eng" });
    expect(JSON.stringify(result)).not.toContain(fakeToken);
  });

  it("keeps valid Anthropic billed rows but marks malformed cost rows as partial schema drift", async () => {
    const result = await fetchProviderUsageRecords({
      provider: "anthropic",
      sourceId: "anthropic-provider-api",
      authReference: "env:ANTHROPIC_ADMIN_API_KEY",
      tokenResolver: () => fakeToken,
      startTime: 1761955200,
      fetcher: async (url) => ({
        ok: true,
        status: 200,
        json: async () => url.includes("/organizations/cost_report")
          ? {
              data: [{
                starting_at: "2026-05-01T00:00:00Z",
                results: [
                  { amount: "250", currency: "USD", model: "claude-opus", workspace_id: "wrk_valid", cost_type: "tokens" },
                  { amount: "not-a-number", currency: "USD", model: "claude-sonnet", workspace_id: "wrk_bad", cost_type: "tokens" },
                  { amount: "100", currency: 840, model: "claude-haiku", workspace_id: "wrk_bad_currency", cost_type: "tokens" }
                ]
              }],
              has_more: false
            }
          : { data: [], has_more: false }
      })
    });

    expect(result.records).toEqual([
      expect.objectContaining({
        workspaceId: "wrk_valid",
        amountUsd: 2.5,
        costConfidence: "verified",
        providerCostType: "tokens"
      })
    ]);
    expect(result.financials).toMatchObject({ providerReportedBilledUsd: 2.5, headlineUsd: 2.5 });
    expect(result.qa.responseDrift).toEqual(expect.arrayContaining([
      expect.objectContaining({
        label: "Anthropic Admin cost report",
        field: "data[0].results[1].amount",
        issue: expect.stringContaining("excluded")
      }),
      expect.objectContaining({
        label: "Anthropic Admin cost report",
        field: "data[0].results[2].currency",
        issue: expect.stringContaining("unsupported currency")
      })
    ]));
    expect(result.qa.coverage).toBe("partial");
    expect(result.coverage).toBe("partial");
    expect(result.completeness).toBe("detected_unverified");
    expect(result.source.financialEvidence).toBe("detected_unverified");
  });

  it("keeps explicit zero provider costs verified and complete", async () => {
    const result = await fetchProviderUsageRecords({
      provider: "openai",
      sourceId: "openai-provider-api",
      authReference: "env:OPENAI_ADMIN_KEY",
      tokenResolver: () => fakeToken,
      startTime: 1761955200,
      fetcher: async (url) => ({
        ok: true,
        status: 200,
        json: async () => url.includes("/organization/costs")
          ? { data: [{ start_time: 1761955200, results: [{ amount: { value: "0", currency: "usd" }, line_item: "zero billed row" }] }], has_more: false }
          : { data: [], has_more: false }
      })
    });

    expect(result.records).toEqual([
      expect.objectContaining({ amountUsd: 0, costConfidence: "verified", providerCostType: "openai_cost" })
    ]);
    expect(result.qa.responseDrift).toEqual([]);
    expect(result.coverage).toBe("complete");
    expect(result.completeness).toBe("verified");
    expect(result.financials.headlineUsd).toBe(0);
  });

  it("normalizes GitHub Copilot enterprise/org usage metrics as verified usage evidence", () => {
    const records = normalizeGitHubCopilotMetricsResponse({
      day_totals: [{
        day: "2026-05-01",
        daily_active_users: 12,
        totals_by_model_feature: [{ model: "gpt-4.1", feature: "chat", user_initiated_interaction_count: 44 }],
        totals_by_cli: { request_count: 9, token_usage: { prompt_tokens_sum: 1000, output_tokens_sum: 250 } }
      }]
    }, { sourceId: "github-copilot-provider-api", observedFrom: "GitHub Copilot metrics API", accountId: "futurastudio" });

    expect(records).toEqual(expect.arrayContaining([
      expect.objectContaining({
        model: "gpt-4.1",
        amountUsd: null,
        costConfidence: "missing",
        operation: "chat",
        providerCostType: "copilot_usage_metrics",
        usageGranularity: "daily_aggregate",
        projectId: "futurastudio"
      }),
      expect.objectContaining({
        model: "github-copilot-cli",
        inputTokens: 1000,
        outputTokens: 250,
        providerCostType: "copilot_cli_metrics",
        usageGranularity: "daily_aggregate"
      })
    ]));
  });

  it("fetches every signed GitHub Copilot NDJSON report with the current API version and no credential forwarding", async () => {
    const calls: Array<{ url: string; headers: Record<string, string> }> = [];
    const manifest = providerFixtureJson("github-copilot-metrics-manifest.json");
    const fetcher = async (url: string, init?: { headers?: Record<string, string> }) => {
      calls.push({ url, headers: init?.headers ?? {} });
      if (url.includes("/copilot/metrics/reports/organization-28-day/latest")) {
        return { ok: true, status: 200, headers: { "x-ratelimit-remaining": "4999" }, json: async () => manifest };
      }
      if (url.includes("reports.example.com/copilot/part-1.ndjson")) {
        return { ok: true, status: 200, json: async () => ({}), text: async () => providerFixtureText("github-copilot-metrics-part-1.ndjson") };
      }
      if (url.includes("reports.example.com/copilot/part-2.ndjson")) {
        return { ok: true, status: 200, json: async () => ({}), text: async () => providerFixtureText("github-copilot-metrics-part-2.ndjson") };
      }
      if (url.includes("/copilot/billing/seats") && !url.includes("page=2")) {
        return {
          ok: true,
          status: 200,
          headers: {
            link: '<https://api.github.com/orgs/futurastudio/copilot/billing/seats?per_page=100&page=2>; rel="next"',
            "x-ratelimit-remaining": "4999"
          },
          json: async () => ({ total_seats: 2, seats: [{ assignee: { login: "alice" }, plan_type: "business" }] })
        };
      }
      if (url.includes("/copilot/billing/seats") && url.includes("page=2")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ total_seats: 2, seats: [{ assignee: { login: "bob" }, plan_type: "enterprise" }] })
        };
      }
      if (url.includes("/settings/billing/ai_credit/usage")) {
        return { ok: true, status: 200, json: async () => providerFixtureJson("github-copilot-ai-credit-usage.json") };
      }
      throw new Error(`Unexpected fixture URL: ${url}`);
    };

    const result = await fetchProviderUsageRecords({
      provider: "github-copilot",
      sourceId: "github-copilot-provider-api",
      authReference: "env:GITHUB_COPILOT_TOKEN",
      tokenResolver: () => fakeToken,
      startTime: 1761955200,
      org: "futurastudio",
      fetcher
    });

    expect(calls[0].url).toContain("https://api.github.com/orgs/futurastudio/copilot/metrics/reports/organization-28-day/latest");
    expect(calls[0].headers["X-GitHub-Api-Version"]).toBe("2026-03-10");
    expect(calls.map((call) => call.url)).toEqual(expect.arrayContaining([
      expect.stringContaining("reports.example.com/copilot/part-1.ndjson"),
      expect.stringContaining("reports.example.com/copilot/part-2.ndjson"),
      expect.stringContaining("/copilot/billing/seats?per_page=100"),
      expect.stringContaining("page=2"),
      expect.stringMatching(/https:\/\/api\.github\.com\/organizations\/futurastudio\/settings\/billing\/ai_credit\/usage\?year=\d{4}&month=\d{1,2}/)
    ]));
    expect(calls[0].headers.Authorization).toBe(`Bearer ${fakeToken}`);
    expect(calls.filter((call) => call.url.includes("reports.example.com")).every((call) => call.headers.Authorization === undefined)).toBe(true);
    expect(result.records).toEqual(expect.arrayContaining([
      expect.objectContaining({ model: "gpt-5", providerCostType: "copilot_usage_metrics" }),
      expect.objectContaining({ model: "claude-sonnet-4.5", providerCostType: "copilot_usage_metrics" }),
      expect.objectContaining({ userId: "alice", providerCostType: "copilot_seat_reconciliation" }),
      expect.objectContaining({ userId: "bob", amountUsd: 39, providerCostType: "copilot_seat_reconciliation" }),
      // The 2026 AI-credit usage report carries billed net dollars, but this
      // fixture-verified connector labels them estimated until a reconciliation
      // run proves the total against the billing page.
      expect.objectContaining({
        model: "gpt-5",
        providerCostType: "copilot_ai_credit_billing",
        amountUsd: 26.2,
        costConfidence: "estimated",
        usageGranularity: "billing_bucket",
        timestamp: "2026-08-01T00:00:00.000Z"
      }),
      expect.objectContaining({ model: "claude-sonnet-4.5", providerCostType: "copilot_ai_credit_billing", amountUsd: 17.06, costConfidence: "estimated" })
    ]));
    expect(result.qa.pagination).toEqual(expect.arrayContaining([
      expect.objectContaining({ label: "GitHub Copilot metrics reports", pagesFetched: 2, stoppedBecause: "complete" }),
      expect.objectContaining({ label: "GitHub Copilot seats", pagesFetched: 2, stoppedBecause: "complete", limitPerPage: 100 })
    ]));
    expect(result.qa.rateLimits).toEqual(expect.arrayContaining([
      expect.objectContaining({ label: "GitHub Copilot seats", remainingRequests: 4999 })
    ]));
    // Seat dollars are estimated (plan-price reconciliation), so the result
    // and source labels must say estimated — never "verified" over estimates.
    expect(result.completeness).toBe("estimated");
    expect(result.coverage).toBe("complete");
    expect(result.source).toMatchObject({
      provider: "github-copilot",
      validationCoverage: "fixture_verified",
      financialEvidence: "estimated"
    });
    expect(JSON.stringify(result)).not.toContain(fakeToken);
  });

  it("rejects cross-origin pagination links before forwarding provider authorization", async () => {
    const calls: Array<{ url: string; authorization?: string }> = [];
    const fetcher = async (url: string, init?: { headers?: Record<string, string> }) => {
      calls.push({ url, authorization: init?.headers?.Authorization });
      if (url.includes("/copilot/metrics/reports/")) {
        return { ok: true, status: 200, json: async () => ({ download_links: ["https://reports.example.com/copilot/metrics.ndjson"], report_start_day: "2026-07-05", report_end_day: "2026-08-01" }) };
      }
      if (url.includes("reports.example.com/copilot/metrics.ndjson")) {
        return { ok: true, status: 200, json: async () => ({}), text: async () => providerFixtureText("github-copilot-metrics-part-1.ndjson") };
      }
      if (url.includes("/copilot/billing/seats")) {
        return {
          ok: true,
          status: 200,
          headers: { link: '<https://evil.example/steal>; rel="next"' },
          json: async () => ({ total_seats: 1, seats: [{ assignee: { login: "alice" }, plan_type: "business" }] })
        };
      }
      if (url.includes("/settings/billing/ai_credit/usage")) {
        // Token lacks the billing permission: the sync must degrade honestly
        // instead of discarding metrics/seat evidence.
        return { ok: false, status: 403, statusText: "Forbidden", json: async () => ({ message: "Resource not accessible" }) };
      }
      throw new Error(`Unexpected fixture URL: ${url}`);
    };

    const result = await fetchProviderUsageRecords({
      provider: "github-copilot",
      sourceId: "github-copilot-provider-api",
      authReference: "env:GITHUB_COPILOT_TOKEN",
      tokenResolver: () => fakeToken,
      startTime: 1761955200,
      org: "futurastudio",
      fetcher
    });

    expect(calls.some((call) => call.url.startsWith("https://evil.example"))).toBe(false);
    expect(result.coverage).toBe("partial");
    expect(result.completeness).toBe("detected_unverified");
    expect(result.records.some((record) => record.providerCostType === "copilot_ai_credit_billing")).toBe(false);
    expect(result.qa.instructions.some((line) =>
      line.includes("GitHub AI-credit usage report was unavailable (HTTP 403)") && line.includes("Administration: read")
    )).toBe(true);
    expect(result.qa.pagination).toEqual(expect.arrayContaining([
      expect.objectContaining({ label: "GitHub Copilot seats", stoppedBecause: "unsafe_next_link" })
    ]));
    expect(result.qa.responseDrift).toEqual(expect.arrayContaining([
      expect.objectContaining({ field: "headers.link", issue: expect.stringContaining("same-origin") })
    ]));
  });

  it("rejects missing, unsafe, or malformed Copilot report downloads instead of silently returning zero", async () => {
    const base = {
      provider: "github-copilot" as const,
      sourceId: "github-copilot-provider-api",
      authReference: "env:GITHUB_COPILOT_TOKEN",
      tokenResolver: () => fakeToken,
      startTime: 1761955200,
      enterprise: "futura"
    };

    await expect(fetchProviderUsageRecords({
      ...base,
      fetcher: async () => ({ ok: true, status: 200, json: async () => ({ report_start_day: "2026-07-05", report_end_day: "2026-08-01" }) })
    })).rejects.toThrow(/no signed NDJSON download_links/);

    const unsafeCalls: string[] = [];
    await expect(fetchProviderUsageRecords({
      ...base,
      fetcher: async (url) => {
        unsafeCalls.push(url);
        return { ok: true, status: 200, json: async () => ({ download_links: ["http://127.0.0.1/private.ndjson"] }) };
      }
    })).rejects.toThrow(/unsafe signed download URL/);
    expect(unsafeCalls).toHaveLength(1);

    await expect(fetchProviderUsageRecords({
      ...base,
      fetcher: async (url) => url.includes("api.github.com")
        ? { ok: true, status: 200, json: async () => ({ download_links: ["https://reports.example.com/copilot/bad.ndjson"] }) }
        : { ok: true, status: 200, json: async () => ({}), text: async () => `{not-json-${fakeToken}}` }
    })).rejects.toThrow(/malformed NDJSON at line 1/);
  });

  it("marks Copilot seat coverage partial when total_seats exceeds returned pages", async () => {
    const result = await fetchProviderUsageRecords({
      provider: "github-copilot",
      sourceId: "github-copilot-provider-api",
      authReference: "env:GITHUB_COPILOT_TOKEN",
      tokenResolver: () => fakeToken,
      startTime: 1761955200,
      org: "futurastudio",
      fetcher: async (url) => {
        if (url.includes("/copilot/metrics/reports/")) {
          return { ok: true, status: 200, json: async () => ({ download_links: ["https://reports.example.com/copilot/metrics.ndjson"] }) };
        }
        if (url.includes("reports.example.com")) {
          return { ok: true, status: 200, json: async () => ({}), text: async () => providerFixtureText("github-copilot-metrics-part-1.ndjson") };
        }
        return { ok: true, status: 200, json: async () => ({ total_seats: 2, seats: [{ assignee: { login: "alice" }, plan_type: "business" }] }) };
      }
    });

    expect(result.coverage).toBe("partial");
    expect(result.qa.pagination).toEqual(expect.arrayContaining([
      expect.objectContaining({ label: "GitHub Copilot seats", stoppedBecause: "missing_cursor", note: expect.stringContaining("reported 2 seats") })
    ]));
  });

  it("normalizes Cursor Admin API spend when a real team API path is available", () => {
    const records = normalizeCursorSpendResponse(
      providerFixtureJson("cursor-spend-page-1.json"),
      { sourceId: "cursor-provider-api", observedFrom: "Cursor Admin API", accountId: "futura-team" }
    );

    expect(records).toEqual(expect.arrayContaining([
      expect.objectContaining({
        model: "cursor-team-usage",
        // Cursor connector is spec-built, not live-verified: estimated.
        costConfidence: "estimated",
        userId: "developer@example.com",
        projectId: "futura-team",
        providerCostType: "cursor_spend"
      })
    ]));
    expect(records.find((record) => record.userId === "developer@example.com")?.amountUsd).toBeCloseTo(24.50125487, 8);
  });

  it("fetches every canonical Cursor spend page and proves member completeness", async () => {
    const member = (index: number) => ({ email: `developer-${index}@example.com`, spendCents: 100 + index });
    const pageOne = { teamMemberSpend: Array.from({ length: 100 }, (_, index) => member(index)), subscriptionCycleStart: 1785542400000, totalMembers: 101, totalPages: 2 };
    const pageTwo = { teamMemberSpend: [member(100)], subscriptionCycleStart: 1785542400000, totalMembers: 101, totalPages: 2 };
    const calls: Array<{ authorization?: string; body?: string }> = [];
    const result = await fetchProviderUsageRecords({
      provider: "cursor",
      sourceId: "cursor-provider-api",
      authReference: "env:CURSOR_ADMIN_KEY",
      tokenResolver: () => fakeToken,
      startTime: 1761955200,
      accountId: "team-acme",
      fetcher: async (_url, init) => {
        calls.push({ authorization: init?.headers?.Authorization, body: init?.body });
        const requestedPage = JSON.parse(init?.body ?? "{}").page;
        return { ok: true, status: 200, json: async () => requestedPage === 1 ? pageOne : pageTwo };
      }
    });

    expect(calls.map((call) => JSON.parse(call.body ?? "{}"))).toEqual([
      { page: 1, pageSize: 100 },
      { page: 2, pageSize: 100 }
    ]);
    expect(calls.every((call) => call.authorization?.startsWith("Basic "))).toBe(true);
    expect(result.records).toHaveLength(101);
    expect(result.coverage).toBe("complete");
    expect(result.qa.pagination).toEqual([
      expect.objectContaining({ label: "Cursor Admin API spend", pagesFetched: 2, stoppedBecause: "complete", limitPerPage: 100 })
    ]);
    expect(JSON.stringify(result)).not.toContain(fakeToken);
  });

  it("does not claim complete Cursor coverage when pagination metadata is malformed or changes", async () => {
    await expect(fetchProviderUsageRecords({
      provider: "cursor",
      authReference: "env:CURSOR_ADMIN_KEY",
      tokenResolver: () => fakeToken,
      startTime: 1761955200,
      fetcher: async () => ({ ok: true, status: 200, json: async () => ({ teamMemberSpend: [], totalMembers: 0 }) })
    })).rejects.toThrow(/invalid or missing totalPages/);

    await expect(fetchProviderUsageRecords({
      provider: "cursor",
      authReference: "env:CURSOR_ADMIN_KEY",
      tokenResolver: () => fakeToken,
      startTime: 1761955200,
      fetcher: async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          teamMemberSpend: [{ email: "one@example.com", spendCents: 100, fastPremiumRequests: -1 }],
          totalMembers: 1,
          totalPages: 1
        })
      })
    })).rejects.toThrow(/invalid fastPremiumRequests quantity/);

    const first = { teamMemberSpend: [{ email: "one@example.com", spendCents: 100 }], totalMembers: 2, totalPages: 2 };
    const second = { teamMemberSpend: [{ email: "two@example.com", spendCents: 100 }], totalMembers: 2, totalPages: 3 };
    const result = await fetchProviderUsageRecords({
      provider: "cursor",
      authReference: "env:CURSOR_ADMIN_KEY",
      tokenResolver: () => fakeToken,
      startTime: 1761955200,
      fetcher: async (_url, init) => ({ ok: true, status: 200, json: async () => JSON.parse(init?.body ?? "{}").page === 1 ? first : second })
    });
    expect(result.coverage).toBe("partial");
    expect(result.qa.pagination[0]).toMatchObject({ stoppedBecause: "fetch_error", note: expect.stringContaining("pagination metadata changed") });
  });

  it("accepts the documented and staff-acknowledged 2026 Cursor spend fields without drift noise", async () => {
    const result = await fetchProviderUsageRecords({
      provider: "cursor",
      sourceId: "cursor-provider-api",
      authReference: "env:CURSOR_ADMIN_KEY",
      tokenResolver: () => fakeToken,
      startTime: 1761955200,
      accountId: "futura-team",
      fetcher: async () => ({ ok: true, status: 200, json: async () => providerFixtureJson("cursor-spend-page-1.json") })
    });

    expect(result.coverage).toBe("complete");
    expect(result.qa.responseDrift.filter((issue) => issue.issue.includes("unknown field"))).toEqual([]);
    // Without a reconciliation request, behavior is unchanged: estimated.
    expect(result.records.every((record) => record.costConfidence === "estimated")).toBe(true);
    expect(result.records.every((record) => record.operation?.includes("on-demand"))).toBe(true);
  });

  it("flips Cursor evidence to verified only through a matching live reconciliation run", async () => {
    // Fixture cycle total: 2450.125487 + 1875.5 = 4325.625487 cents.
    // The dashboard rounds to cents, so the operator reads $43.26.
    const result = await fetchProviderUsageRecords({
      provider: "cursor",
      sourceId: "cursor-provider-api",
      authReference: "env:CURSOR_ADMIN_KEY",
      tokenResolver: () => fakeToken,
      startTime: 1761955200,
      accountId: "futura-team",
      reconciliation: { expectedOnDemandUsd: 43.26, expectedCycleStartDate: "2026-08-01" },
      fetcher: async () => ({ ok: true, status: 200, json: async () => providerFixtureJson("cursor-spend-page-1.json") })
    });

    expect(result.records).toHaveLength(2);
    expect(result.records.every((record) => record.costConfidence === "verified")).toBe(true);
    expect(result.records.every((record) => record.source.confidence === "verified")).toBe(true);
    expect(result.records.every((record) => record.operation?.includes("reconciled to the operator-read"))).toBe(true);
    expect(result.financials.headlineBasis).toBe("provider_reported_billed_cost");
    expect(result.financials.headlineUsd).toBeCloseTo(43.25625487, 6);
    expect(result.completeness).toBe("verified");
    expect(result.qa.responseDrift).toEqual([]);
    expect(result.source.financialEvidence).toBe("verified");
    expect(result.qa.instructions.some((line) => line.startsWith("Reconciliation verified:"))).toBe(true);
    expect(JSON.stringify(result)).not.toContain(fakeToken);
  });

  it("keeps Cursor evidence estimated with an honest diagnostic when reconciliation mismatches", async () => {
    const result = await fetchProviderUsageRecords({
      provider: "cursor",
      sourceId: "cursor-provider-api",
      authReference: "env:CURSOR_ADMIN_KEY",
      tokenResolver: () => fakeToken,
      startTime: 1761955200,
      accountId: "futura-team",
      reconciliation: { expectedOnDemandUsd: 50, expectedCycleStartDate: "2026-08-01" },
      fetcher: async () => ({ ok: true, status: 200, json: async () => providerFixtureJson("cursor-spend-page-1.json") })
    });

    expect(result.records.every((record) => record.costConfidence === "estimated")).toBe(true);
    expect(result.financials.headlineBasis).toBe("provider_estimated_cost");
    expect(result.completeness).toBe("estimated");
    expect(result.qa.responseDrift).toEqual(expect.arrayContaining([
      expect.objectContaining({
        field: "teamMemberSpend[].spendCents (cycle total)",
        issue: expect.stringContaining("Cursor reconciliation mismatch: connector on-demand total $43.26 vs operator-read $50.00")
      })
    ]));
    expect(result.qa.instructions.some((line) => line.startsWith("Reconciliation mismatch:"))).toBe(true);
  });

  it("refuses to verify Cursor evidence from a partial reconciliation window", async () => {
    const first = { teamMemberSpend: [{ email: "one@example.com", spendCents: 100 }], subscriptionCycleStart: 1785542400000, totalMembers: 2, totalPages: 2 };
    const second = { teamMemberSpend: [{ email: "two@example.com", spendCents: 100 }], subscriptionCycleStart: 1785542400000, totalMembers: 2, totalPages: 3 };
    const result = await fetchProviderUsageRecords({
      provider: "cursor",
      authReference: "env:CURSOR_ADMIN_KEY",
      tokenResolver: () => fakeToken,
      startTime: 1761955200,
      reconciliation: { expectedOnDemandUsd: 2, expectedCycleStartDate: "2026-08-01" },
      fetcher: async (_url, init) => ({ ok: true, status: 200, json: async () => JSON.parse(init?.body ?? "{}").page === 1 ? first : second })
    });

    expect(result.coverage).toBe("partial");
    expect(result.records.every((record) => record.costConfidence === "estimated")).toBe(true);
    expect(result.qa.instructions.some((line) =>
      line.startsWith("Reconciliation not_provable:") && line.includes("partial window cannot verify billed dollars")
    )).toBe(true);
  });

  it("refuses to verify Cursor evidence when the declared cycle window does not match the provider's", async () => {
    const result = await fetchProviderUsageRecords({
      provider: "cursor",
      authReference: "env:CURSOR_ADMIN_KEY",
      tokenResolver: () => fakeToken,
      startTime: 1761955200,
      reconciliation: { expectedOnDemandUsd: 43.26, expectedCycleStartDate: "2026-07-01" },
      fetcher: async () => ({ ok: true, status: 200, json: async () => providerFixtureJson("cursor-spend-page-1.json") })
    });

    expect(result.records.every((record) => record.costConfidence === "estimated")).toBe(true);
    expect(result.qa.responseDrift).toEqual(expect.arrayContaining([
      expect.objectContaining({
        issue: expect.stringContaining("declared cycle start 2026-07-01 does not match the provider-reported cycle start 2026-08-01")
      })
    ]));
  });

  it("clamps an oversized Cursor reconciliation tolerance so it cannot rubber-stamp a mismatch", async () => {
    const result = await fetchProviderUsageRecords({
      provider: "cursor",
      authReference: "env:CURSOR_ADMIN_KEY",
      tokenResolver: () => fakeToken,
      startTime: 1761955200,
      reconciliation: { expectedOnDemandUsd: 40, expectedCycleStartDate: "2026-08-01", toleranceUsd: 1000 },
      fetcher: async () => ({ ok: true, status: 200, json: async () => providerFixtureJson("cursor-spend-page-1.json") })
    });

    // Effective tolerance is clamped to 1% of $40.00 = $0.40; the $3.26 gap fails.
    expect(result.records.every((record) => record.costConfidence === "estimated")).toBe(true);
    expect(result.qa.instructions.some((line) => line.startsWith("Reconciliation mismatch:") && line.includes("tolerance $0.40"))).toBe(true);
  });

  it("refuses to verify a zero-dollar Cursor reconciliation window", async () => {
    const result = await fetchProviderUsageRecords({
      provider: "cursor",
      authReference: "env:CURSOR_ADMIN_KEY",
      tokenResolver: () => fakeToken,
      startTime: 1761955200,
      reconciliation: { expectedOnDemandUsd: 1, expectedCycleStartDate: "2026-08-01" },
      fetcher: async () => ({
        ok: true,
        status: 200,
        json: async () => ({ teamMemberSpend: [{ email: "one@example.com", spendCents: 0 }], subscriptionCycleStart: 1785542400000, totalMembers: 1, totalPages: 1 })
      })
    });

    expect(result.records.every((record) => record.costConfidence === "estimated")).toBe(true);
    expect(result.qa.instructions.some((line) =>
      line.startsWith("Reconciliation not_provable:") && line.includes("matching $0.00 against a dashboard figure proves nothing")
    )).toBe(true);
  });

  it("parses the Cursor reconciliation environment fail-closed without echoing raw values", () => {
    expect(parseCursorReconciliationEnv({})).toEqual({});
    expect(parseCursorReconciliationEnv({
      AI_SPEND_CURSOR_RECONCILE_EXPECTED_USD: "43.26",
      AI_SPEND_CURSOR_RECONCILE_CYCLE_START: "2026-08-01"
    })).toEqual({ expectation: { expectedOnDemandUsd: 43.26, expectedCycleStartDate: "2026-08-01" } });
    expect(parseCursorReconciliationEnv({
      AI_SPEND_CURSOR_RECONCILE_EXPECTED_USD: "43.26",
      AI_SPEND_CURSOR_RECONCILE_CYCLE_START: "2026-08-01",
      AI_SPEND_CURSOR_RECONCILE_TOLERANCE_USD: "0.05"
    })).toEqual({ expectation: { expectedOnDemandUsd: 43.26, expectedCycleStartDate: "2026-08-01", toleranceUsd: 0.05 } });

    const missingPair = parseCursorReconciliationEnv({ AI_SPEND_CURSOR_RECONCILE_EXPECTED_USD: "43.26" });
    expect(missingPair.expectation).toBeUndefined();
    expect(missingPair.invalidReason).toContain("AI_SPEND_CURSOR_RECONCILE_CYCLE_START");

    const secretish = "sk-accidentally-pasted-secret";
    const badNumber = parseCursorReconciliationEnv({
      AI_SPEND_CURSOR_RECONCILE_EXPECTED_USD: secretish,
      AI_SPEND_CURSOR_RECONCILE_CYCLE_START: "2026-08-01"
    });
    expect(badNumber.expectation).toBeUndefined();
    expect(badNumber.invalidReason).toContain("must be a positive USD amount");
    expect(JSON.stringify(badNumber)).not.toContain(secretish);

    const badDate = parseCursorReconciliationEnv({
      AI_SPEND_CURSOR_RECONCILE_EXPECTED_USD: "43.26",
      AI_SPEND_CURSOR_RECONCILE_CYCLE_START: "August 1st"
    });
    expect(badDate.invalidReason).toContain("formatted YYYY-MM-DD");
  });

  it("runs the Cursor reconciliation from environment variables so the shipped CLI needs no new flags", async () => {
    const previous = {
      expected: process.env.AI_SPEND_CURSOR_RECONCILE_EXPECTED_USD,
      cycleStart: process.env.AI_SPEND_CURSOR_RECONCILE_CYCLE_START,
      tolerance: process.env.AI_SPEND_CURSOR_RECONCILE_TOLERANCE_USD
    };
    process.env.AI_SPEND_CURSOR_RECONCILE_EXPECTED_USD = "43.26";
    process.env.AI_SPEND_CURSOR_RECONCILE_CYCLE_START = "2026-08-01";
    delete process.env.AI_SPEND_CURSOR_RECONCILE_TOLERANCE_USD;
    try {
      const result = await fetchProviderUsageRecords({
        provider: "cursor",
        authReference: "env:CURSOR_ADMIN_KEY",
        tokenResolver: () => fakeToken,
        startTime: 1761955200,
        accountId: "futura-team",
        fetcher: async () => ({ ok: true, status: 200, json: async () => providerFixtureJson("cursor-spend-page-1.json") })
      });
      expect(result.records.every((record) => record.costConfidence === "verified")).toBe(true);
      expect(result.completeness).toBe("verified");
    } finally {
      for (const [key, value] of [
        ["AI_SPEND_CURSOR_RECONCILE_EXPECTED_USD", previous.expected],
        ["AI_SPEND_CURSOR_RECONCILE_CYCLE_START", previous.cycleStart],
        ["AI_SPEND_CURSOR_RECONCILE_TOLERANCE_USD", previous.tolerance]
      ] as const) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });

  const copilotReconciliationFetcher = (overrides?: {
    aiCredit?: () => Promise<{ ok: boolean; status: number; statusText?: string; json: () => Promise<unknown> }> | { ok: boolean; status: number; statusText?: string; json: () => Promise<unknown> };
  }) => async (url: string) => {
    if (url.includes("/copilot/metrics/reports/")) {
      return { ok: true, status: 200, json: async () => ({ download_links: ["https://reports.example.com/copilot/metrics.ndjson"], report_start_day: "2026-07-05", report_end_day: "2026-08-01" }) };
    }
    if (url.includes("reports.example.com/copilot/metrics.ndjson")) {
      return { ok: true, status: 200, json: async () => ({}), text: async () => providerFixtureText("github-copilot-metrics-part-1.ndjson") };
    }
    if (url.includes("/copilot/billing/seats")) {
      return { ok: true, status: 200, json: async () => ({ total_seats: 1, seats: [{ assignee: { login: "alice" }, plan_type: "business" }] }) };
    }
    if (url.includes("/settings/billing/ai_credit/usage")) {
      if (overrides?.aiCredit) return overrides.aiCredit();
      return { ok: true, status: 200, json: async () => providerFixtureJson("github-copilot-ai-credit-usage.json") };
    }
    throw new Error(`Unexpected fixture URL: ${url}`);
  };

  it("flips only GitHub Copilot AI-credit evidence to verified through a matching live reconciliation run", async () => {
    // Fixture AI-credit net total: $26.20 + $17.06 = $43.26 for 2026-08.
    const calls: string[] = [];
    const inner = copilotReconciliationFetcher();
    const result = await fetchProviderUsageRecords({
      provider: "github-copilot",
      sourceId: "github-copilot-provider-api",
      authReference: "env:GITHUB_COPILOT_TOKEN",
      tokenResolver: () => fakeToken,
      startTime: 1761955200,
      org: "futurastudio",
      copilotReconciliation: { expectedNetUsd: 43.26, expectedBillingMonth: "2026-08" },
      fetcher: async (url) => {
        calls.push(url);
        return inner(url);
      }
    });

    // The declared month drives the requested report window.
    expect(calls.some((url) => url.includes("/settings/billing/ai_credit/usage?year=2026&month=8"))).toBe(true);
    const aiCreditRecords = result.records.filter((record) => record.providerCostType === "copilot_ai_credit_billing");
    expect(aiCreditRecords).toHaveLength(2);
    expect(aiCreditRecords.every((record) => record.costConfidence === "verified")).toBe(true);
    expect(aiCreditRecords.every((record) => record.source.confidence === "verified")).toBe(true);
    expect(aiCreditRecords.every((record) => record.operation?.includes("reconciled to the operator-read"))).toBe(true);
    // Seat list-price estimates never inherit the reconciliation stamp.
    const seatRecords = result.records.filter((record) => record.providerCostType === "copilot_seat_reconciliation");
    expect(seatRecords.every((record) => record.costConfidence === "estimated")).toBe(true);
    expect(result.financials.headlineBasis).toBe("provider_reported_billed_cost");
    expect(result.financials.headlineUsd).toBeCloseTo(43.26, 6);
    expect(result.completeness).toBe("verified");
    expect(result.qa.responseDrift).toEqual([]);
    expect(result.source.financialEvidence).toBe("verified");
    expect(result.qa.instructions.some((line) => line.startsWith("Reconciliation verified:"))).toBe(true);
    expect(JSON.stringify(result)).not.toContain(fakeToken);
  });

  it("keeps GitHub Copilot evidence estimated with an honest diagnostic when reconciliation mismatches", async () => {
    const result = await fetchProviderUsageRecords({
      provider: "github-copilot",
      authReference: "env:GITHUB_COPILOT_TOKEN",
      tokenResolver: () => fakeToken,
      startTime: 1761955200,
      org: "futurastudio",
      copilotReconciliation: { expectedNetUsd: 50, expectedBillingMonth: "2026-08" },
      fetcher: copilotReconciliationFetcher()
    });

    expect(result.records.every((record) => record.costConfidence !== "verified")).toBe(true);
    expect(result.completeness).toBe("estimated");
    expect(result.qa.responseDrift).toEqual(expect.arrayContaining([
      expect.objectContaining({
        field: "usageItems[].netAmount (billing month total)",
        issue: expect.stringContaining("GitHub Copilot reconciliation mismatch: connector AI-credit net total $43.26 vs operator-read $50.00")
      })
    ]));
    expect(result.qa.instructions.some((line) => line.startsWith("Reconciliation mismatch:"))).toBe(true);
  });

  it("refuses to verify GitHub Copilot evidence when the declared billing month does not match the provider's", async () => {
    const result = await fetchProviderUsageRecords({
      provider: "github-copilot",
      authReference: "env:GITHUB_COPILOT_TOKEN",
      tokenResolver: () => fakeToken,
      startTime: 1761955200,
      org: "futurastudio",
      // The fixture report echoes timePeriod 2026-08.
      copilotReconciliation: { expectedNetUsd: 43.26, expectedBillingMonth: "2026-07" },
      fetcher: copilotReconciliationFetcher()
    });

    expect(result.records.every((record) => record.costConfidence !== "verified")).toBe(true);
    expect(result.qa.responseDrift).toEqual(expect.arrayContaining([
      expect.objectContaining({
        issue: expect.stringContaining("declared billing month 2026-07 does not match the provider-reported time period 2026-08")
      })
    ]));
  });

  it("clamps an oversized GitHub Copilot reconciliation tolerance so it cannot rubber-stamp a mismatch", async () => {
    const result = await fetchProviderUsageRecords({
      provider: "github-copilot",
      authReference: "env:GITHUB_COPILOT_TOKEN",
      tokenResolver: () => fakeToken,
      startTime: 1761955200,
      org: "futurastudio",
      copilotReconciliation: { expectedNetUsd: 40, expectedBillingMonth: "2026-08", toleranceUsd: 1000 },
      fetcher: copilotReconciliationFetcher()
    });

    // Effective tolerance is clamped to 1% of $40.00 = $0.40; the $3.26 gap fails.
    expect(result.records.every((record) => record.costConfidence !== "verified")).toBe(true);
    expect(result.qa.instructions.some((line) => line.startsWith("Reconciliation mismatch:") && line.includes("tolerance $0.40"))).toBe(true);
  });

  it("refuses to verify a zero-dollar GitHub Copilot billing month (promo credits can discount to zero)", async () => {
    const result = await fetchProviderUsageRecords({
      provider: "github-copilot",
      authReference: "env:GITHUB_COPILOT_TOKEN",
      tokenResolver: () => fakeToken,
      startTime: 1761955200,
      org: "futurastudio",
      copilotReconciliation: { expectedNetUsd: 1, expectedBillingMonth: "2026-08" },
      fetcher: copilotReconciliationFetcher({
        aiCredit: () => ({
          ok: true,
          status: 200,
          json: async () => ({
            timePeriod: { year: 2026, month: 8 },
            usageItems: [{ product: "copilot", sku: "copilot_ai_credits", model: "gpt-5", unitType: "credits", pricePerUnit: 0.01, grossQuantity: 3000, grossAmount: 30, discountQuantity: 3000, discountAmount: 30, netQuantity: 0, netAmount: 0 }]
          })
        })
      })
    });

    expect(result.records.every((record) => record.costConfidence !== "verified")).toBe(true);
    expect(result.qa.instructions.some((line) =>
      line.startsWith("Reconciliation not_provable:") && line.includes("matching $0.00 against a billing page figure proves nothing")
    )).toBe(true);
  });

  it("fails a GitHub Copilot reconciliation closed when the AI-credit report is unavailable or malformed", async () => {
    const unavailable = await fetchProviderUsageRecords({
      provider: "github-copilot",
      authReference: "env:GITHUB_COPILOT_TOKEN",
      tokenResolver: () => fakeToken,
      startTime: 1761955200,
      org: "futurastudio",
      copilotReconciliation: { expectedNetUsd: 43.26, expectedBillingMonth: "2026-08" },
      fetcher: copilotReconciliationFetcher({
        aiCredit: () => ({ ok: false, status: 403, statusText: "Forbidden", json: async () => ({ message: "denied" }) })
      })
    });
    expect(unavailable.records.every((record) => record.costConfidence !== "verified")).toBe(true);
    expect(unavailable.qa.instructions.some((line) =>
      line.startsWith("Reconciliation not_provable:") && line.includes("requires the AI-credit usage report")
    )).toBe(true);

    const malformed = await fetchProviderUsageRecords({
      provider: "github-copilot",
      authReference: "env:GITHUB_COPILOT_TOKEN",
      tokenResolver: () => fakeToken,
      startTime: 1761955200,
      org: "futurastudio",
      copilotReconciliation: { expectedNetUsd: 43.26, expectedBillingMonth: "2026-08" },
      fetcher: copilotReconciliationFetcher({
        aiCredit: () => ({
          ok: true,
          status: 200,
          json: async () => ({
            timePeriod: { year: 2026, month: 8 },
            usageItems: [
              { product: "copilot", sku: "copilot_ai_credits", model: "gpt-5", netQuantity: 4326, netAmount: 43.26 },
              { product: "copilot", sku: "copilot_ai_credits", model: "mystery", netAmount: "not-a-number" }
            ]
          })
        })
      })
    });
    // A partially malformed report can never verify, even when the valid rows
    // happen to sum to the expected figure.
    expect(malformed.records.every((record) => record.costConfidence !== "verified")).toBe(true);
    expect(malformed.coverage).toBe("partial");
    expect(malformed.qa.instructions.some((line) =>
      line.startsWith("Reconciliation not_provable:") && line.includes("incomplete or partially malformed")
    )).toBe(true);
  });

  it("parses the GitHub Copilot reconciliation environment fail-closed without echoing raw values", () => {
    expect(parseGitHubCopilotReconciliationEnv({})).toEqual({});
    expect(parseGitHubCopilotReconciliationEnv({
      AI_SPEND_COPILOT_RECONCILE_EXPECTED_USD: "43.26",
      AI_SPEND_COPILOT_RECONCILE_MONTH: "2026-08"
    })).toEqual({ expectation: { expectedNetUsd: 43.26, expectedBillingMonth: "2026-08" } });
    expect(parseGitHubCopilotReconciliationEnv({
      AI_SPEND_COPILOT_RECONCILE_EXPECTED_USD: "43.26",
      AI_SPEND_COPILOT_RECONCILE_MONTH: "2026-08",
      AI_SPEND_COPILOT_RECONCILE_TOLERANCE_USD: "0.05"
    })).toEqual({ expectation: { expectedNetUsd: 43.26, expectedBillingMonth: "2026-08", toleranceUsd: 0.05 } });

    const missingPair = parseGitHubCopilotReconciliationEnv({ AI_SPEND_COPILOT_RECONCILE_EXPECTED_USD: "43.26" });
    expect(missingPair.expectation).toBeUndefined();
    expect(missingPair.invalidReason).toContain("AI_SPEND_COPILOT_RECONCILE_MONTH");

    const secretish = "ghp_accidentally_pasted_secret";
    const badNumber = parseGitHubCopilotReconciliationEnv({
      AI_SPEND_COPILOT_RECONCILE_EXPECTED_USD: secretish,
      AI_SPEND_COPILOT_RECONCILE_MONTH: "2026-08"
    });
    expect(badNumber.expectation).toBeUndefined();
    expect(badNumber.invalidReason).toContain("must be a positive USD amount");
    expect(JSON.stringify(badNumber)).not.toContain(secretish);

    const badMonth = parseGitHubCopilotReconciliationEnv({
      AI_SPEND_COPILOT_RECONCILE_EXPECTED_USD: "43.26",
      AI_SPEND_COPILOT_RECONCILE_MONTH: "August 2026"
    });
    expect(badMonth.invalidReason).toContain("formatted YYYY-MM");

    // Optional account binding (QA C3): carried through when valid, fails
    // closed without echoing when malformed, and a dangling binding alone
    // requests nothing.
    expect(parseGitHubCopilotReconciliationEnv({
      AI_SPEND_COPILOT_RECONCILE_EXPECTED_USD: "43.26",
      AI_SPEND_COPILOT_RECONCILE_MONTH: "2026-08",
      AI_SPEND_COPILOT_RECONCILE_ACCOUNT: "org:futurastudio"
    })).toEqual({ expectation: { expectedNetUsd: 43.26, expectedBillingMonth: "2026-08", account: "org:futurastudio" } });
    const badAccount = parseGitHubCopilotReconciliationEnv({
      AI_SPEND_COPILOT_RECONCILE_EXPECTED_USD: "43.26",
      AI_SPEND_COPILOT_RECONCILE_MONTH: "2026-08",
      AI_SPEND_COPILOT_RECONCILE_ACCOUNT: "org name with spaces $(x)"
    });
    expect(badAccount.expectation).toBeUndefined();
    expect(badAccount.invalidReason).toContain("AI_SPEND_COPILOT_RECONCILE_ACCOUNT");
    expect(JSON.stringify(badAccount)).not.toContain("spaces");
    expect(parseGitHubCopilotReconciliationEnv({
      AI_SPEND_COPILOT_RECONCILE_ACCOUNT: "org:futurastudio"
    })).toEqual({});
  });

  it("runs the GitHub Copilot reconciliation from environment variables so the shipped CLI needs no new flags", async () => {
    const previous = {
      expected: process.env.AI_SPEND_COPILOT_RECONCILE_EXPECTED_USD,
      month: process.env.AI_SPEND_COPILOT_RECONCILE_MONTH,
      tolerance: process.env.AI_SPEND_COPILOT_RECONCILE_TOLERANCE_USD
    };
    process.env.AI_SPEND_COPILOT_RECONCILE_EXPECTED_USD = "43.26";
    process.env.AI_SPEND_COPILOT_RECONCILE_MONTH = "2026-08";
    delete process.env.AI_SPEND_COPILOT_RECONCILE_TOLERANCE_USD;
    try {
      const result = await fetchProviderUsageRecords({
        provider: "github-copilot",
        authReference: "env:GITHUB_COPILOT_TOKEN",
        tokenResolver: () => fakeToken,
        startTime: 1761955200,
        org: "futurastudio",
        fetcher: copilotReconciliationFetcher()
      });
      expect(result.records.filter((record) => record.providerCostType === "copilot_ai_credit_billing")
        .every((record) => record.costConfidence === "verified")).toBe(true);
      expect(result.completeness).toBe("verified");
    } finally {
      for (const [key, value] of [
        ["AI_SPEND_COPILOT_RECONCILE_EXPECTED_USD", previous.expected],
        ["AI_SPEND_COPILOT_RECONCILE_MONTH", previous.month],
        ["AI_SPEND_COPILOT_RECONCILE_TOLERANCE_USD", previous.tolerance]
      ] as const) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });

  it("dedupes GitHub Copilot seat rows repeated across pagination pages and fails the total_seats check on unique identities", async () => {
    // A GitHub page-shift during seat churn can return the same assignee on
    // two pages: raw row count then equals total_seats while a real seat
    // went unfetched, and the duplicate seat would bill its estimate twice.
    const seatsPage = (extra: Record<string, unknown>) => ({
      ok: true,
      status: 200,
      json: async () => ({ total_seats: 2, seats: [{ assignee: { login: "alice" }, plan_type: "business" }], ...extra })
    });
    const result = await fetchProviderUsageRecords({
      provider: "github-copilot",
      authReference: "env:GITHUB_COPILOT_TOKEN",
      tokenResolver: () => fakeToken,
      startTime: 1761955200,
      org: "futurastudio",
      fetcher: async (url: string) => {
        if (url.includes("/copilot/metrics/reports/")) {
          return { ok: true, status: 200, json: async () => ({ download_links: ["https://reports.example.com/copilot/metrics.ndjson"], report_start_day: "2026-07-05", report_end_day: "2026-08-01" }) };
        }
        if (url.includes("reports.example.com/copilot/metrics.ndjson")) {
          return { ok: true, status: 200, json: async () => ({}), text: async () => providerFixtureText("github-copilot-metrics-part-1.ndjson") };
        }
        if (url.includes("/copilot/billing/seats")) {
          return url.includes("page=2") ? seatsPage({}) : seatsPage({ has_more: true, next_page: "2" });
        }
        if (url.includes("/settings/billing/ai_credit/usage")) {
          return { ok: true, status: 200, json: async () => providerFixtureJson("github-copilot-ai-credit-usage.json") };
        }
        throw new Error(`Unexpected fixture URL: ${url}`);
      }
    });

    const seatRecords = result.records.filter((record) => record.providerCostType === "copilot_seat_reconciliation");
    expect(seatRecords).toHaveLength(1);
    expect(seatRecords[0]!.amountUsd).toBe(19);
    expect(result.coverage).toBe("partial");
    expect(result.qa.responseDrift).toEqual(expect.arrayContaining([
      expect.objectContaining({ issue: "duplicate provider record was excluded" }),
      expect.objectContaining({
        field: "total_seats",
        issue: expect.stringContaining("returned 1 unique seat identity")
      })
    ]));
  });

  it("binds an env reconciliation anchor to one account so a second org in the same shell cannot stamp verified", async () => {
    const previous = {
      expected: process.env.AI_SPEND_COPILOT_RECONCILE_EXPECTED_USD,
      month: process.env.AI_SPEND_COPILOT_RECONCILE_MONTH,
      account: process.env.AI_SPEND_COPILOT_RECONCILE_ACCOUNT
    };
    process.env.AI_SPEND_COPILOT_RECONCILE_EXPECTED_USD = "43.26";
    process.env.AI_SPEND_COPILOT_RECONCILE_MONTH = "2026-08";
    process.env.AI_SPEND_COPILOT_RECONCILE_ACCOUNT = "org:first-org";
    try {
      // Same shell, different org, coincidence-equal total: fails closed.
      const otherOrg = await fetchProviderUsageRecords({
        provider: "github-copilot",
        authReference: "env:GITHUB_COPILOT_TOKEN",
        tokenResolver: () => fakeToken,
        startTime: 1761955200,
        org: "other-org",
        fetcher: copilotReconciliationFetcher()
      });
      expect(otherOrg.records.every((record) => record.costConfidence !== "verified")).toBe(true);
      expect(otherOrg.qa.instructions.some((line) =>
        line.startsWith("Reconciliation not_provable:") &&
        line.includes("AI_SPEND_COPILOT_RECONCILE_ACCOUNT is bound to a different org/enterprise")
      )).toBe(true);
      expect(JSON.stringify(otherOrg.qa)).not.toContain("first-org");

      // The bound account itself still verifies (bare slug matches too).
      process.env.AI_SPEND_COPILOT_RECONCILE_ACCOUNT = "futurastudio";
      const bound = await fetchProviderUsageRecords({
        provider: "github-copilot",
        authReference: "env:GITHUB_COPILOT_TOKEN",
        tokenResolver: () => fakeToken,
        startTime: 1761955200,
        org: "futurastudio",
        fetcher: copilotReconciliationFetcher()
      });
      expect(bound.completeness).toBe("verified");
    } finally {
      for (const [key, value] of [
        ["AI_SPEND_COPILOT_RECONCILE_EXPECTED_USD", previous.expected],
        ["AI_SPEND_COPILOT_RECONCILE_MONTH", previous.month],
        ["AI_SPEND_COPILOT_RECONCILE_ACCOUNT", previous.account]
      ] as const) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });

  it("explains a day-scoped AI-credit time period without the self-contradictory month wording", async () => {
    const result = await fetchProviderUsageRecords({
      provider: "github-copilot",
      authReference: "env:GITHUB_COPILOT_TOKEN",
      tokenResolver: () => fakeToken,
      startTime: 1761955200,
      org: "futurastudio",
      copilotReconciliation: { expectedNetUsd: 43.26, expectedBillingMonth: "2026-08" },
      fetcher: copilotReconciliationFetcher({
        aiCredit: () => ({
          ok: true,
          status: 200,
          json: async () => ({
            timePeriod: { year: 2026, month: 8, day: null },
            usageItems: [{ product: "copilot", sku: "copilot_ai_credits", model: "gpt-5", netQuantity: 4326, netAmount: 43.26 }]
          })
        })
      })
    });

    expect(result.records.every((record) => record.costConfidence !== "verified")).toBe(true);
    const note = result.qa.instructions.find((line) => line.startsWith("Reconciliation not_provable:"));
    expect(note).toContain("requires a whole-month AI-credit report");
    expect(note).toContain("carries a day field");
    expect(note).not.toContain("does not match the provider-reported time period 2026-08");
  });

  it("resolves only reference-based tokens and rejects plaintext-looking secret references", () => {
    expect(resolveTokenReference("env:OPENAI_ADMIN_KEY", { OPENAI_ADMIN_KEY: fakeToken })).toBe(fakeToken);
    expect(() => resolveTokenReference(fakeToken, {})).toThrow(/must be a local reference/);
    expect(() => resolveTokenReference("env:MISSING_KEY", {})).toThrow(/not set/);
  });

  it("creates verified provider source metadata after a successful connector pull", () => {
    const source = createProviderConnection({
      provider: "openai",
      sourceId: "openai-provider-api",
      authReference: "env:OPENAI_ADMIN_KEY",
      verifiedRecordCount: 3,
      totalUsd: 42.5
    });

    expect(source).toMatchObject({
      id: "openai-provider-api",
      type: "provider_api",
      provider: "openai",
      boundaryApproval: "approved",
      validationCoverage: "live_verified",
      financialEvidence: "verified",
      fieldsVerified: expect.arrayContaining(["organization costs", "completions usage by project, user, model, API key, and service tier"]),
      authMode: "api_token_ref",
      tokenStorage: "local_reference_only",
      authReference: "env:OPENAI_ADMIN_KEY"
    });
    expect(source.scope).toContain("3 record(s); financial evidence: verified");
    expect(source.scope).toContain("$42.50");
    expect(source.fieldsMissing).toEqual(expect.arrayContaining([
      "non-completions usage families",
      "ChatGPT/Codex workspace seats, credits, and final invoice settlement"
    ]));
    expect(source.fieldsMissing).not.toContain("OpenAI Admin API key reference");
    expect(JSON.stringify(source)).not.toContain(fakeToken);
  });

  it("preserves known permanent provider coverage gaps after successful sync", () => {
    const cases = [
      {
        provider: "anthropic",
        credential: "Anthropic Admin API key reference",
        gaps: ["Messages Usage API detail", "Claude Enterprise Analytics and final invoice settlement"]
      },
      {
        provider: "cursor",
        credential: "Cursor team Admin API key reference",
        gaps: ["filtered usage-event detail and aggregate reconciliation", "seat contract and final invoice settlement"]
      },
      {
        provider: "github-copilot",
        credential: "GitHub admin token reference and organization or enterprise slug",
        gaps: ["license invoice settlement"]
      }
    ] as const;

    for (const fixture of cases) {
      const source = createProviderConnection({
        provider: fixture.provider,
        authReference: `env:${fixture.provider.toUpperCase().replaceAll("-", "_")}_ADMIN_KEY`,
        verifiedRecordCount: 2,
        totalUsd: 12.5,
        completeness: "verified"
      });
      expect(source.fieldsMissing, fixture.provider).toEqual(expect.arrayContaining([...fixture.gaps]));
      expect(source.fieldsMissing, fixture.provider).not.toContain(fixture.credential);
    }
    // Post-hoc QA M1: a verified Copilot sync must no longer publish a
    // source that claims the shipped AI-credit billing it just synced is
    // missing.
    const copilot = createProviderConnection({
      provider: "github-copilot",
      authReference: "env:GITHUB_COPILOT_ADMIN_KEY",
      verifiedRecordCount: 2,
      totalUsd: 12.5,
      completeness: "verified"
    });
    expect(copilot.fieldsMissing.join(" ")).not.toContain("AI-credit");
  });

  it("keeps an unavailable provider headline missing instead of inventing $0.00", () => {
    const source = createProviderConnection({
      provider: "openai",
      sourceId: "openai-provider-api",
      authReference: "env:OPENAI_ADMIN_KEY",
      verifiedRecordCount: 0,
      totalUsd: null,
      completeness: "missing"
    });

    expect(source.financialEvidence).toBe("missing");
    expect(source.fieldsMissing).toEqual(expect.arrayContaining([
      "provider financial headline",
      "non-completions usage families",
      "ChatGPT/Codex workspace seats, credits, and final invoice settlement"
    ]));
    expect(source.fieldsMissing).not.toContain("OpenAI Admin API key reference");
    expect(source.scope).toContain("an unavailable financial headline");
    expect(source.scope).not.toContain("$0.00");
  });

  it("labels a positive sub-cent provider headline without rounding it to zero", () => {
    const source = createProviderConnection({
      provider: "openai",
      authReference: "env:OPENAI_ADMIN_KEY",
      verifiedRecordCount: 1,
      totalUsd: 0.004,
      completeness: "verified"
    });

    expect(source.scope).toContain("less than $0.01");
    expect(source.scope).not.toContain("$0.00");
  });

  it("retries transient 429s (honoring retry-after) and succeeds", async () => {
    let costAttempts = 0;
    const fetcher = async (url: string) => {
      if (url.includes("/organization/costs")) {
        costAttempts += 1;
        if (costAttempts === 1) {
          return {
            ok: false,
            status: 429,
            statusText: "Too Many Requests",
            headers: { "retry-after": "0" },
            json: async () => ({ error: { message: "rate limited" } })
          };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ data: [{ start_time: 1761955200, results: [{ amount: { value: 2, currency: "usd" }, line_item: "Responses API" }] }] })
        };
      }
      return { ok: true, status: 200, json: async () => ({ data: [] }) };
    };

    const result = await fetchProviderUsageRecords({
      provider: "openai",
      sourceId: "openai-provider-api",
      authReference: "env:OPENAI_ADMIN_KEY",
      tokenResolver: () => fakeToken,
      startTime: 1761955200,
      fetcher
    });

    expect(costAttempts).toBe(2);
    expect(result.records).toHaveLength(1);
  });

  it("keeps already-fetched pages with a QA note when pagination fails mid-way", async () => {
    const fetcher = async (url: string) => {
      if (url.includes("/organization/costs") && !url.includes("page=next")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ data: [{ start_time: 1761955200, results: [{ amount: { value: 2, currency: "usd" }, line_item: "Responses API" }] }], has_more: true, next_page: "next" })
        };
      }
      if (url.includes("page=next")) {
        return { ok: false, status: 400, statusText: "Bad Request", json: async () => ({ error: { message: "page cursor expired" } }) };
      }
      return { ok: true, status: 200, json: async () => ({ data: [] }) };
    };

    const result = await fetchProviderUsageRecords({
      provider: "openai",
      sourceId: "openai-provider-api",
      authReference: "env:OPENAI_ADMIN_KEY",
      tokenResolver: () => fakeToken,
      startTime: 1761955200,
      fetcher
    });

    // Page 1's verified dollars survive; the failure is reported, not fatal.
    expect(result.records.filter((record) => record.providerCostType === "openai_cost")).toHaveLength(1);
    expect(result.qa.pagination).toEqual(expect.arrayContaining([
      expect.objectContaining({
        label: "OpenAI costs API",
        pagesFetched: 1,
        stoppedBecause: "fetch_error",
        note: expect.stringContaining("Stopped after 1 page")
      })
    ]));
    expect(result.coverage).toBe("partial");
    expect(result.qa.coverage).toBe("partial");
    expect(result.completeness).toBe("detected_unverified");
    expect(result.financials).toMatchObject({
      providerReportedBilledUsd: 2,
      headlineUsd: 2,
      headlineBasis: "provider_reported_billed_cost"
    });
  });

  it("keeps official Anthropic billing separate from Claude Code API-equivalent estimates", async () => {
    const fetcher = async (url: string) => {
      if (url.includes("/organizations/cost_report")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ data: [{ starting_at: "2026-05-01T00:00:00Z", ending_at: "2026-05-02T00:00:00Z", results: [{ amount: "250", currency: "USD", cost_type: "tokens", description: "Output tokens", model: "claude-opus-4-8", workspace_id: "wrk_eng", token_type: "output_tokens", inference_geo: "us" }] }], has_more: false })
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ data: [{ date: "2026-05-01", actor: { email_address: "dev@example.com" }, organization_id: "org_1", core_metrics: { num_sessions: 3, lines_of_code: { added: 10, removed: 2 }, commits_by_claude_code: 1, pull_requests_by_claude_code: 0 }, model_breakdown: [{ model: "claude-sonnet-4-6", tokens: { input: 100, output: 20, cache_read: 5, cache_creation: 2 }, estimated_cost: { currency: "USD", amount: 123 } }] }], has_more: false })
      };
    };

    const result = await fetchProviderUsageRecords({
      provider: "anthropic",
      sourceId: "anthropic-provider-api",
      authReference: "env:ANTHROPIC_ADMIN_KEY",
      tokenResolver: () => fakeToken,
      startTime: 1761955200,
      fetcher
    });

    expect(result.qa.responseDrift).toEqual([]);
    expect(result.coverage).toBe("complete");
    expect(result.completeness).toBe("verified");
    expect(result.qa.responseDrift).toEqual([]);
    expect(result.source.financialEvidence).toBe("verified");
    expect(result.financials).toEqual({
      providerReportedBilledUsd: 2.5,
      apiEquivalentEstimatedUsd: 1.23,
      providerEstimatedUsd: null,
      headlineUsd: 2.5,
      headlineBasis: "provider_reported_billed_cost"
    });
    expect(selectProviderFinancialHeadlineRecords(result.records)).toEqual([
      expect.objectContaining({ amountUsd: 2.5, costConfidence: "verified" })
    ]);
  });

  it("marks Anthropic coverage partial when a requested date range exceeds the connector cap", async () => {
    const startTime = Math.floor(Date.now() / 1_000) - 400 * 24 * 60 * 60;
    const fetcher = async (url: string) => ({
      ok: true,
      status: 200,
      json: async () => url.includes("cost_report")
        ? {
            data: [{
              starting_at: new Date(startTime * 1000).toISOString(),
              results: [{ amount: "100", currency: "USD", cost_type: "tokens" }]
            }],
            has_more: false
          }
        : { data: [], has_more: false }
    });

    const result = await fetchProviderUsageRecords({
      provider: "anthropic",
      sourceId: "anthropic-provider-api",
      authReference: "env:ANTHROPIC_ADMIN_KEY",
      tokenResolver: () => fakeToken,
      startTime,
      endTime: startTime + 371 * 24 * 60 * 60,
      fetcher
    });

    expect(result.coverage).toBe("partial");
    expect(result.completeness).toBe("detected_unverified");
    expect(result.financials.headlineUsd).toBe(1);
    expect(result.qa.pagination).toEqual(expect.arrayContaining([
      expect.objectContaining({ stoppedBecause: "max_range_days", note: expect.stringContaining("370-day") })
    ]));
  });

  it("reports zero response drift for legitimate copilot and cursor fields", async () => {
    const copilotFetcher = async (url: string) => {
      if (url.includes("/copilot/metrics/reports/")) {
        return { ok: true, status: 200, json: async () => ({ download_links: ["https://reports.example.com/copilot/metrics.ndjson"], report_start_day: "2026-07-05", report_end_day: "2026-08-01" }) };
      }
      if (url.includes("reports.example.com/copilot/metrics.ndjson")) {
        return { ok: true, status: 200, json: async () => ({}), text: async () => providerFixtureText("github-copilot-metrics-part-1.ndjson") };
      }
      if (url.includes("/copilot/billing/seats")) {
        return { ok: true, status: 200, json: async () => ({ total_seats: 1, seats: [{ assignee: { login: "alice" }, last_activity_at: "2026-06-30T00:00:00Z", plan_type: "business" }] }) };
      }
      if (url.includes("/settings/billing/ai_credit/usage")) {
        return { ok: true, status: 200, json: async () => providerFixtureJson("github-copilot-ai-credit-usage.json") };
      }
      throw new Error(`Unexpected fixture URL: ${url}`);
    };
    const copilot = await fetchProviderUsageRecords({
      provider: "github-copilot",
      sourceId: "github-copilot-provider-api",
      authReference: "env:GITHUB_COPILOT_TOKEN",
      tokenResolver: () => fakeToken,
      startTime: 1761955200,
      org: "futurastudio",
      fetcher: copilotFetcher
    });
    expect(copilot.qa.responseDrift).toEqual([]);

    const cursor = await fetchProviderUsageRecords({
      provider: "cursor",
      sourceId: "cursor-provider-api",
      authReference: "env:CURSOR_ADMIN_KEY",
      tokenResolver: () => fakeToken,
      startTime: 1761955200,
      accountId: "team-acme",
      fetcher: async () => ({ ok: true, status: 200, json: async () => ({ teamMemberSpend: [{ email: "dev@example.com", spendCents: 345 }], subscriptionCycleStart: 1785542400000, totalMembers: 1, totalPages: 1 }) })
    });
    expect(cursor.qa.responseDrift).toEqual([]);
    // Cursor is spec-built, not live-verified: never labeled verified.
    expect(cursor.completeness).toBe("estimated");
    expect(cursor.records[0]).toMatchObject({ usageGranularity: "user_aggregate" });
  });

  it("accepts the window and summary fields Cursor documents with its optional dates, and still sends no dates", async () => {
    const bodies: unknown[] = [];
    const read = (summary: Record<string, unknown>, memberFields: Record<string, unknown> = {}) => fetchProviderUsageRecords({
      provider: "cursor",
      sourceId: "cursor-provider-api",
      authReference: "env:CURSOR_ADMIN_KEY",
      tokenResolver: () => fakeToken,
      startTime: 1761955200,
      accountId: "team-acme",
      fetcher: async (_url, init) => {
        bodies.push(JSON.parse(init?.body ?? "{}"));
        const page = providerFixtureJson("cursor-spend-page-1.json") as { teamMemberSpend: Record<string, unknown>[] };
        return { ok: true, status: 200, json: async () => ({ ...page, ...summary,
          teamMemberSpend: page.teamMemberSpend.map((member) => ({ ...member, ...memberFields })) }) };
      }
    });
    const period = { startDate: 1785542400000, endDate: 1788220800000 };
    const documented = await read({ period, limitedUsersCount: 0, maxUserSpendCents: 2450.125487 }, { includedPercentUsed: 12.5 });

    expect(documented.qa.responseDrift).toEqual([]);
    expect(documented.coverage).toBe("complete");
    // The team's highest member is a summary, never a third member or extra money.
    expect(documented.records).toHaveLength(2);
    expect(documented.records).toEqual((await read({})).records);
    // A field nobody documented is still reported, at the top level and inside the window.
    const unknown = await read({ period: { ...period, basis: "contract" }, surprise: 1 });
    expect(unknown.qa.responseDrift.map((issue) => issue.field)).toEqual(["period.basis", "surprise"]);
    // Without dates the response covers the current billing cycle, which is what the records say.
    expect(bodies).toEqual([{ page: 1, pageSize: 100 }, { page: 1, pageSize: 100 }, { page: 1, pageSize: 100 }]);
  });

  it("keeps real adapter aggregate shapes out of call-level cut modeling", () => {
    const options = { sourceId: "provider", observedFrom: "provider API", accountId: "org" };
    const records = [
      ...normalizeOpenAiCostResponse({ data: [{ start_time: 1761955200, results: [{ amount: { value: 40, currency: "usd" }, line_item: "gpt-5.5 input tokens" }] }] }, options),
      ...normalizeOpenAiUsageResponse({ data: [{ start_time: 1761955200, results: [{ input_tokens: 200_000, output_tokens: 1_000, num_model_requests: 20, model: "gpt-5.5" }] }] }, options),
      ...normalizeAnthropicCostResponse({ data: [{ starting_at: "2026-05-01T00:00:00Z", results: [{ amount: "4000", currency: "USD", cost_type: "tokens", description: "research_summary", model: "claude-fable-5" }] }] }, options),
      ...normalizeAnthropicClaudeCodeUsageResponse({ data: [{ date: "2026-05-01", actor: { id: "dev" }, core_metrics: { num_sessions: 3 }, model_breakdown: [{ model: "claude-fable-5", tokens: { input: 200_000, output: 1_000 }, estimated_cost: { amount: 4000, currency: "USD" } }] }] }, options),
      ...normalizeGitHubCopilotSeatResponse({ seats: [{ assignee: { login: "dev" }, plan_type: "business" }] }, options),
      ...normalizeCursorSpendResponse({ teamMemberSpend: [{ email: "dev@example.com", spendCents: 4_000 }], totalPages: 1, totalMembers: 1 }, options)
    ];

    expect(new Set(records.map((record) => record.usageGranularity))).toEqual(new Set([
      "billing_bucket",
      "usage_bucket",
      "daily_aggregate",
      "seat",
      "user_aggregate"
    ]));
    expect(generateCutList(records)).toEqual([]);
  });
});

describe("provider account slices (multi-org accumulation)", () => {
  const accountRecord = (overrides: {
    id: string;
    provider?: string;
    account?: string;
    amountUsd?: number;
    costConfidence?: "verified" | "estimated";
  }) => ({
    id: overrides.id,
    timestamp: "2026-08-01T00:00:00.000Z",
    source: {
      id: `${overrides.provider ?? "openai"}-provider-api`,
      name: "Provider API",
      provider: overrides.provider ?? "openai",
      confidence: overrides.costConfidence ?? "verified" as const,
      observedFrom: "provider API",
      ...(overrides.account ? { account: overrides.account } : {})
    },
    model: "billing",
    inputTokens: 0,
    outputTokens: 0,
    amountUsd: overrides.amountUsd ?? 1,
    costConfidence: overrides.costConfidence ?? "verified" as const,
    providerCostType: "openai_cost",
    usageGranularity: "billing_bucket" as const
  });

  it("keys the account by explicit org/enterprise/account flags before the auth reference", () => {
    expect(providerAccountKey({ provider: "github-copilot", authReference: "env:GITHUB_TOKEN", org: "acme" }))
      .toBe("org:acme");
    expect(providerAccountKey({ provider: "github-copilot", authReference: "env:GITHUB_TOKEN", enterprise: "globex" }))
      .toBe("enterprise:globex");
    expect(providerAccountKey({ provider: "cursor", authReference: "env:CURSOR_ADMIN_KEY", accountId: "team-a" }))
      .toBe("account:team-a");
    // OpenAI/Anthropic admin keys are org-scoped; the user-chosen reference
    // NAME is the account identity (never any part of the secret).
    expect(providerAccountKey({ provider: "openai", authReference: "env:OPENAI_ADMIN_KEY_ORG2" }))
      .toBe("env:OPENAI_ADMIN_KEY_ORG2");
  });

  it("tags records with the account slice and account-prefixed deterministic ids", () => {
    const record = accountRecord({ id: "openai-costs-1-responses" });
    const [first] = tagProviderAccountRecords([record], "env:OPENAI_ADMIN_KEY_ORG2");
    const [again] = tagProviderAccountRecords([record], "env:OPENAI_ADMIN_KEY_ORG2");
    const [other] = tagProviderAccountRecords([record], "env:OPENAI_ADMIN_KEY");

    expect(first!.source.account).toBe("env:OPENAI_ADMIN_KEY_ORG2");
    // slug + sha256(raw key) first 8 hex — pinned so the digest algorithm
    // (and therefore every persisted record id) can never drift silently.
    expect(first!.id).toBe("env-openai-admin-key-org2-e837306d-openai-costs-1-responses");
    expect(providerAccountRecordIdPrefix("env:OPENAI_ADMIN_KEY_ORG2"))
      .toBe("env-openai-admin-key-org2-e837306d");
    // Idempotent per account; distinct across accounts even for identical buckets.
    expect(again!.id).toBe(first!.id);
    expect(other!.id).not.toBe(first!.id);
  });

  it("keeps slug-equivalent account spellings in disjoint record-id namespaces (QA M3)", () => {
    const record = accountRecord({ id: "cursor-spend-dev", provider: "cursor" });
    const [spacey] = tagProviderAccountRecords([record], "account:team a");
    const [dashy] = tagProviderAccountRecords([record], "account:team-a");

    // Both slug to "account-team-a"; the raw-key digest keeps them apart.
    expect(spacey!.id).toBe("account-team-a-ba2a8d48-cursor-spend-dev");
    expect(dashy!.id).toBe("account-team-a-4035d82b-cursor-spend-dev");
    expect(spacey!.id).not.toBe(dashy!.id);
  });

  it("retains other providers and other account slices; replaces the same slice and unlabeled legacy rows", () => {
    const prior = [
      accountRecord({ id: "a", account: "env:OPENAI_ADMIN_KEY", amountUsd: 0.81 }),
      accountRecord({ id: "b", account: "env:OPENAI_ADMIN_KEY_ORG2", amountUsd: 8.66 }),
      accountRecord({ id: "c", amountUsd: 5 }), // legacy: unnamed openai slice
      accountRecord({ id: "d", provider: "anthropic", amountUsd: 2 })
    ];

    const retained = retainProviderRecordsForNewSync(
      prior,
      "openai",
      "env:OPENAI_ADMIN_KEY_ORG2",
      tagProviderAccountRecords([accountRecord({ id: "fresh" })], "env:OPENAI_ADMIN_KEY_ORG2")
    );

    expect(retained.map((record) => record.id)).toEqual(["a", "d"]);
  });

  it("drops retained rows whose ids collide with the fresh sync or each other (fail-closed)", () => {
    // Pre-digest state: "team a" and "team-a" slices persisted with ONE
    // shared id — the double-count QA repro C2. The next sync of any other
    // account must keep only one copy, and a retained row may never shadow a
    // freshly synced id.
    const collidingId = "account-team-a-cursor-spend-dev";
    const prior = [
      accountRecord({ id: collidingId, provider: "cursor", account: "account:team a", amountUsd: 12.4 }),
      accountRecord({ id: collidingId, provider: "cursor", account: "account:team-a", amountUsd: 12.4 }),
      accountRecord({ id: "stale-copy-of-fresh", provider: "cursor", account: "account:team-c", amountUsd: 1 })
    ];
    const synced = [
      accountRecord({ id: "stale-copy-of-fresh", provider: "cursor", account: "account:team-b", amountUsd: 2 })
    ];

    const retained = retainProviderRecordsForNewSync(prior, "cursor", "account:team-b", synced);

    expect(retained).toHaveLength(1);
    expect(retained[0]!.id).toBe(collidingId);
    expect(retained[0]!.source.account).toBe("account:team a");
  });

  it("groups per-account slices and prints them with record counts and billed sums", () => {
    const records = [
      ...tagProviderAccountRecords(
        [accountRecord({ id: "a1", amountUsd: 0.4 }), accountRecord({ id: "a2", amountUsd: 0.41 })],
        "env:OPENAI_ADMIN_KEY"
      ),
      ...tagProviderAccountRecords(
        [accountRecord({ id: "b1", amountUsd: 8.66 })],
        "env:OPENAI_ADMIN_KEY_ORG2"
      ),
      accountRecord({ id: "legacy", amountUsd: 1 }),
      accountRecord({ id: "other", provider: "anthropic", amountUsd: 2 })
    ];

    const slices = providerAccountSlices(records, "openai");

    expect(slices).toEqual([
      { account: null, recordCount: 1, billedUsd: 1 },
      { account: "env:OPENAI_ADMIN_KEY", recordCount: 2, billedUsd: 0.81 },
      { account: "env:OPENAI_ADMIN_KEY_ORG2", recordCount: 1, billedUsd: 8.66 }
    ]);
    expect(formatProviderAccountSlices(slices)).toBe(
      "earlier sync (unlabeled account) (1 record, billed $1.00) + " +
      "env:OPENAI_ADMIN_KEY (2 records, billed $0.81) + " +
      "env:OPENAI_ADMIN_KEY_ORG2 (1 record, billed $8.66)"
    );
  });

  it("omits billed sums for slices without verified rows (beta connectors stay honest)", () => {
    const slices = providerAccountSlices(
      tagProviderAccountRecords(
        [accountRecord({ id: "c1", provider: "cursor", amountUsd: 12.4, costConfidence: "estimated" })],
        "account:team-a"
      ),
      "cursor"
    );

    expect(formatProviderAccountSlices(slices)).toBe("account:team-a (1 record)");
  });

  it("intersects coverage intervals and fails closed on disjoint or malformed windows", () => {
    const january = { coverageStart: "2026-01-01T00:00:00.000Z", coverageEnd: "2026-01-31T00:00:00.000Z" };
    const midJanuary = { coverageStart: "2026-01-10T00:00:00.000Z", coverageEnd: "2026-02-10T00:00:00.000Z" };
    const march = { coverageStart: "2026-03-01T00:00:00.000Z", coverageEnd: "2026-03-31T00:00:00.000Z" };

    expect(intersectProviderCoverageIntervals(january, midJanuary)).toEqual({
      coverageStart: "2026-01-10T00:00:00.000Z",
      coverageEnd: "2026-01-31T00:00:00.000Z"
    });
    expect(intersectProviderCoverageIntervals(january, march)).toBeUndefined();
    expect(intersectProviderCoverageIntervals(january, undefined)).toBeUndefined();
    expect(intersectProviderCoverageIntervals(
      january,
      { coverageStart: 5, coverageEnd: "2026-01-31T00:00:00.000Z" } as never
    )).toBeUndefined();
  });
});

describe("duplicate-slice diagnostics and replacement notices (QA M1/M2)", () => {
  const sliceRecord = (input: {
    innerId: string;
    account: string;
    amountUsd: number;
    provider?: string;
  }) => tagProviderAccountRecords([{
    id: input.innerId,
    timestamp: "2026-08-01T00:00:00.000Z",
    source: {
      id: `${input.provider ?? "openai"}-provider-api`,
      name: "Provider API",
      provider: input.provider ?? "openai",
      confidence: "verified" as const,
      observedFrom: "provider API"
    },
    model: "billing",
    inputTokens: 0,
    outputTokens: 0,
    amountUsd: input.amountUsd,
    costConfidence: "verified" as const,
    providerCostType: "openai_cost",
    usageGranularity: "billing_bucket" as const
  }], input.account)[0]!;

  it("warns when two slices of one provider hold identical inner record ids", () => {
    const records = [
      sliceRecord({ innerId: "openai-costs-1-a", account: "env:OPENAI_ADMIN_KEY", amountUsd: 0.4 }),
      sliceRecord({ innerId: "openai-costs-1-b", account: "env:OPENAI_ADMIN_KEY", amountUsd: 0.41 }),
      sliceRecord({ innerId: "openai-costs-1-a", account: "env:OPENAI_ADMIN_KEY_B", amountUsd: 0.4 }),
      sliceRecord({ innerId: "openai-costs-1-b", account: "env:OPENAI_ADMIN_KEY_B", amountUsd: 0.41 })
    ];

    const warnings = duplicateProviderAccountSliceWarnings(records, "openai");

    expect(warnings).toEqual([
      "openai slices env:OPENAI_ADMIN_KEY and env:OPENAI_ADMIN_KEY_B contain identical records — " +
      "likely the same organization under two references; the combined total counts it twice. " +
      "Remove one: npx aibill drop-slice --provider openai --account \"env:OPENAI_ADMIN_KEY_B\""
    ]);
  });

  it("stays quiet for genuinely different orgs and unnamed legacy rows", () => {
    const records = [
      sliceRecord({ innerId: "openai-costs-1-a", account: "env:OPENAI_ADMIN_KEY", amountUsd: 0.4 }),
      sliceRecord({ innerId: "openai-costs-2-z", account: "env:OPENAI_ADMIN_KEY_ORG2", amountUsd: 8.66 })
    ];

    expect(duplicateProviderAccountSliceWarnings(records, "openai")).toEqual([]);
    // Subset overlap is not identity — no warning on partial overlap either.
    expect(duplicateProviderAccountSliceWarnings([
      ...records,
      sliceRecord({ innerId: "openai-costs-1-a", account: "env:OPENAI_ADMIN_KEY_ORG2", amountUsd: 0.4 })
    ], "openai")).toEqual([]);
  });

  it("names dropped slices with billed sums in replacement notices", () => {
    const legacy = {
      id: "legacy-openai-cost",
      timestamp: "2026-08-01T00:00:00.000Z",
      source: {
        id: "openai-provider-api",
        name: "Provider API",
        provider: "openai",
        confidence: "verified" as const,
        observedFrom: "provider API"
      },
      model: "billing",
      inputTokens: 0,
      outputTokens: 0,
      amountUsd: 123.45,
      costConfidence: "verified" as const,
      providerCostType: "openai_cost",
      usageGranularity: "billing_bucket" as const
    };
    const synced = sliceRecord({ innerId: "fresh", account: "env:OPENAI_ADMIN_KEY", amountUsd: 8.66 });

    const notices = providerSliceReplacementNotices({
      provider: "openai",
      accountKey: "env:OPENAI_ADMIN_KEY",
      priorRecords: [legacy],
      retainedRecords: [],
      syncedRecordCount: 1,
      syncedBilledUsd: 8.66
    });

    expect(notices).toEqual([
      "replaced prior unlabeled slice: $123.45 billed from 1 record superseded"
    ]);
    expect(synced.source.account).toBe("env:OPENAI_ADMIN_KEY");
  });

  it("reports a same-slice re-sync only when it removes billed evidence", () => {
    const prior = [
      sliceRecord({ innerId: "openai-costs-1-a", account: "env:OPENAI_ADMIN_KEY", amountUsd: 3 }),
      sliceRecord({ innerId: "openai-costs-1-b", account: "env:OPENAI_ADMIN_KEY", amountUsd: 1 })
    ];

    // Empty re-sync erases the slice: must say so.
    expect(providerSliceReplacementNotices({
      provider: "openai",
      accountKey: "env:OPENAI_ADMIN_KEY",
      priorRecords: prior,
      retainedRecords: [],
      syncedRecordCount: 0,
      syncedBilledUsd: null
    })).toEqual([
      "replaced prior slice env:OPENAI_ADMIN_KEY: $4.00 billed from 2 records superseded " +
      "(this sync returned 0 records, no billed evidence)"
    ]);

    // Routine idempotent re-sync at the same or higher billed total: silent.
    expect(providerSliceReplacementNotices({
      provider: "openai",
      accountKey: "env:OPENAI_ADMIN_KEY",
      priorRecords: prior,
      retainedRecords: [],
      syncedRecordCount: 2,
      syncedBilledUsd: 4
    })).toEqual([]);
  });
});
