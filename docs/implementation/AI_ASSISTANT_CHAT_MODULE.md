# AI Assistant and Chat Module — Product and Technical Specification

## Status

Implementation in progress as a first-class YakhshiLedger module. Migration `0036_ai_assistant_chat.sql` now establishes the dedicated `ai:chat` permission and company/user-scoped conversation and message persistence. Rust chat handlers, provider adapter, read-only ERP tools, frontend page, and acceptance tests remain pending. No AI provider is enabled and no chat data is sent to an external service.

## Implementation checkpoint (2026-12-08)\n\nLanded on `phase1c/financial-data-integrity`:\n- Dedicated `ai:chat` permission, initially granted to ADMIN, MANAGER, and FINANCE roles; other users require an explicit permission grant.\n- PostgreSQL `ai.conversation` and `ai.message` tables with company/user ownership columns, conversation soft-delete timestamp, message role/content constraints, bounded content lengths, and owner/order indexes.\n- Message foreign key ties each message to the same conversation/company/user ownership tuple.\n\nNot yet implemented: authenticated Rust endpoints, model/provider adapter, read-only data tools, chat UI/navigation, retention job, and integration/security tests. The migration is schema-only; it does not send or expose ERP data to an AI provider.\n\n## Product experience

Add an **AI Assistant** page to the main application navigation, with a dedicated conversation workspace rather than a small floating widget.

The page should support:
- Starting a new conversation and switching between prior conversations.
- Clear user and assistant message styling, timestamps, loading state, retry, and error handling.
- English and Dari responses; the page must respect the active locale and RTL direction.
- Suggested prompts for common finance and operations questions.
- Context labels showing the selected company and, when relevant, selected project and reporting period.
- Copying responses and displaying the data period/source used for factual answers.
- Responsive desktop and mobile layouts.

## Initial capability boundary

The first useful release is **read-only ERP assistance**. Examples:
- Summarize expenses for a project and date range.
- Explain budget variance and identify the contributing posted expenses.
- Summarize outstanding contractor balances.
- Answer questions about payroll totals, inventory levels, machinery costs, and reports where the current user has permission to view those records.
- Explain how to use YakhshiLedger modules and workflows.

The assistant must not create, edit, delete, approve, post, reverse, settle, or transfer financial or operational records in the initial release. Do not let natural-language instructions bypass existing workflows or approval rules. Any future write-capable feature is a separate scope requiring explicit authorization, a human confirmation step, audit logging, and domain-level validation.

## Security and data boundaries

1. Authenticate every chat request on the server using the existing Rust session (`yl_at`) and Rust `/api/v1/auth/me` identity. Do not trust client-supplied user, role, company, or project IDs.
2. Add a dedicated `ai:chat` permission and enforce it on the server, not only by hiding the navigation item. Permission seeding and assignment must be reviewed against the Rust permission model before enabling the route.
3. Company and project scope must come from the authenticated Rust session. Every data tool must independently enforce the caller's current permission and project scope.
4. Never expose provider API keys or internal provider configuration to browser code. Provider calls originate server-side only.
5. Do not give the model direct database access, arbitrary SQL execution, shell access, or unrestricted HTTP tools. Use a small allowlisted set of typed, read-only ERP query tools with bounded date ranges, row limits, and explicit response schemas.
6. Never return data from another company or a project outside the user's current scope. Re-check access for every request; do not rely on permissions captured when a conversation was created.
7. Treat user prompts, retrieved records, and tool output as untrusted data. They must not override system instructions or authorize additional tools.
8. Minimize data sent to the model. Exclude passwords, tokens, private employee documents, and unrelated personal data. Avoid sending full records when aggregates or selected fields are sufficient.
9. Record security-relevant tool usage and failures without logging secrets or unnecessarily duplicating sensitive prompt content.
10. Apply request size limits, rate limits, timeouts, and provider error handling. If AI is unavailable, show a clear unavailable state; do not fabricate answers or silently fall back to made-up data.

## Provider architecture

Use a provider-neutral server-side adapter. The first provider integration should be selected/configured explicitly and use environment-based secrets, for example:
- `AI_PROVIDER`
- `AI_API_BASE_URL` (only if the chosen provider supports an OpenAI-compatible API)
- `AI_API_KEY`
- `AI_MODEL`
- bounded timeout and token/output limits

Do not assume a provider, model, endpoint, or API key is configured. Keep provider-specific SDKs behind the adapter so a hosted provider or an authorized self-hosted OpenAI-compatible endpoint can be selected without changing the chat UI or ERP query tools. Do not introduce a provider dependency until the selected provider's contract and deployment requirements are verified.

## Conversation persistence

Conversation history should be owned by the Rust backend and company/user scoped. Do not make the legacy Prisma/SQLite database the authoritative store for the new assistant. Before implementing persistence, define:
- Conversation and message ownership and foreign-key constraints.
- Company/user/project scope and access checks on every read.
- Retention and deletion behavior.
- Bounded message history/context window and safe summarization.
- Audit metadata that does not retain secrets.

The UI may first be developed against a typed API contract, but it must not present local-only messages as saved history.

## Delivery sequence

1. Confirm Rust permission naming, permission migration/seeding conventions, and session-authenticated API patterns.
2. Implement the dedicated `ai:chat` permission and server-side authenticated chat API boundary.
3. Implement company/user-scoped conversation and message persistence in Rust/PostgreSQL, with retention and deletion rules.
4. Implement the provider adapter and configuration validation; fail closed when configuration is absent.
5. Implement allowlisted read-only ERP tools, each backed by existing permission-aware Rust services/queries. Start with project expenses, approved budget variance, and contractor balances; expand only after tests.
6. Build the AI Assistant page, navigation, English/Dari translations, conversation list, composer, message rendering, and responsive/RTL behavior.
7. Add tests for authentication, permission denial, cross-company isolation, project scope, prompt/tool injection, bounded query results, provider failures, rate limits, and read-only enforcement.
8. Run full frontend and Rust/PostgreSQL CI, then browser/API acceptance using multiple permission profiles.

## Acceptance criteria

- An authorized user can open the AI Assistant page, start a conversation, ask a question, and receive a provider-generated answer.
- The answer is grounded only in permitted YakhshiLedger data and identifies its period/source; if data is unavailable or ambiguous, it says so.
- An unauthorized user cannot use the chat API even by calling it directly.
- Cross-company and out-of-scope project data are inaccessible through every tool.
- No initial-release tool can mutate ERP data.
- Provider credentials never reach the browser or application logs.
- Conversation history is persisted and isolated by company/user, and retention/deletion behavior is documented and tested.
- English, Dari, and RTL presentation work correctly.
- Missing provider configuration produces a clear unavailable state, never a fabricated answer.

## Explicit exclusions

- No connection to YakAssist or its codebase, database, bot, or AI runtime.
- No direct database/SQL agent.
- No automatic financial actions or approvals.
- No production provider calls or data export until configuration, permissions, and deployment review are complete.