# Native Codex telemetry assessment

Assessed 2026-12-14 against installed Codex CLI 0.172.0 and the current official documentation. No exporter, collector, or user setting was enabled or changed.

## Feasibility

The [Codex configuration guide](https://learn.chatgpt.com/docs/config-file/config-advanced#observability-and-telemetry) documents native OpenTelemetry log export through OTLP/HTTP or OTLP/gRPC. Documented events cover API attempts, stream completion token counts, tool results, and approval decisions. Metadata includes conversation identity, model, and client version. Telemetry configuration belongs at user or managed scope; project-local `otel` settings are ignored.

The [configuration reference](https://learn.chatgpt.com/docs/config-file/config-reference) separately exposes log, trace, and metrics exporters, raw-prompt/response logging controls, and a tool-result byte limit. Prompt logging being disabled does not mean every other logged field is free of sensitive text.

Prefer this native producer to adding an OpenAI SDK instrumentation package inside Proof. Proof's hooks do not own Codex's model requests, so SDK instrumentation inside the plugin would not establish those timings or token counts.

## Verified here

- The installed CLI reports version 0.172.0 and generated its app-server protocol schema.
- Current documentation describes the event families and configuration surfaces above.
- No actual OTLP payload was captured. App-server schema generation does not verify the telemetry wire schema.
- Actual client execution stopped before app-server initialization because its user-state location was read-only. Consequently no conversation-to-hook correlation, retry representation, export shutdown flush, or duplicate handling was validated.

## Proposed bridge contract

Keep any future bridge outside gate execution. It should accept explicitly selected local telemetry files or a separately configured local collector, normalize only allowlisted scalar facts, and expose provenance and client/schema version. Keep the current hook/ledger evidence available when telemetry is absent or rejected.

Before implementation, capture a sanitized real payload containing one tool call and one model completion. Verify whether its conversation and call identifiers match the hook identifiers. Never match unrelated sessions using timing proximity alone. Correlation that cannot be verified remains unavailable.

Define a stable event identity from verified producer IDs and event type; suppress repeated exports while keeping separate API retry attempts. Missing timestamps or durations remain unknown. Tokens must come from an explicit completion usage record. Costs require a separately selected pricing source and are outside this assessment.

Bound input size, retention, and processing time; preserve malformed/truncated-source notices. Reject executable or nested raw content. Allowlist only IDs, typed outcomes, timing values, and explicit usage counters after correlation. Do not include prompts, response text, tool output snippets, collector credentials, headers, or private paths in a shareable report.

## Decision

Native Codex telemetry is a viable producer to investigate. A production ingestion bridge is not validated by this environment and is not part of the initial implementation. Ship local evidence and offline reports independently, then use the real-payload/correlation probe to decide the follow-up. Collector failure must never change whether Proof allows or blocks a tool or commit.
