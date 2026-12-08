# AI Assistant and Chat Module — Product and Technical Specification

## Status

Implementation in progress as a first-class YakhshiLedger module. Migration `0036_ai_assistant_chat.sql` now establishes the dedicated `ai:chat` permission and company/user-scoped conversation and message persistence. Rust chat handlers, provider adapter, read-only ERP tools, frontend page, and acceptance tests remain pending. No AI provider is enabled and no chat data is sent to an external service.

## Implementation checkpoint (2026-12-08)\n\nLanded on `phase1c/financial-data-integrity`:\n- Dedicated `ai:chat` permission, initially granted to ADMIN, MANAGER, and FINANCE roles; other users require an explicit permission grant.\n- PostgreSQL `ai.conversation` and `ai.message` tables with company/user ownership columns, conversation soft-delete timestamp, message role/content constraints, bounded content lengths, and owner/order indexes.\n- Message foreign key ties each message to the same conversation/company/user ownership tuple.\n\nNot yet implemented: authenticated Rust endpoints, model/provider adapter, read-only data tools, chat UI/navigation, retention job, and integration/security tests. The migration is schema-only; it does not send or expose ERP data to an AI provider.\n\n## Product experience

The assistant is a **floating chat widget**, not a dedicated page or sidebar destination.

- Show a fixed assistant icon/button at the bottom-right of the authenticated application shell.
- Render it only when the signed-in user has the dedicated `ai:chat` permission; the backend independently enforces the same permission on every request.
- Clicking the icon opens a compact, responsive chat dialog/panel over the current page. Closing it returns the user to exactly the same ERP screen and preserves the active conversation.
- Support conversation history, new conversation, clear/close, message timestamps, loading state, retry, and clear provider-unavailable/error states.
- On small screens the panel should use a near-full-screen dialog; on desktop it should be a bounded floating panel. Respect Dari RTL layout and keyboard accessibility.
- The user can ask natural-language questions about ERP records. The assistant uses a server-side allowlist of read-only, permission-aware data tools; it is not an unrestricted SQL console and never accepts arbitrary SQL from the model or browser.
- The assistant must apply the signed-in user's company, project membership, and module permissions to every data query. It must never reveal data merely because the user can open the widget.
- Initial supported questions should cover permitted project expenses, budget variance, and contractor balances. Add further modules only with dedicated permission-aware tools and tests.
- No initial-release tool can create, edit, approve, reverse, delete, or otherwise mutate ERP records.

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
6. Build the floating assistant widget in the authenticated AppShell (no dedicated page or sidebar item), with conversation history, composer, message rendering, responsive behavior, and English/Dari RTL support.
7. Add tests for authentication, permission denial, cross-company isolation, project scope, prompt/tool injection, bounded query results, provider failures, rate limits, and read-only enforcement.
8. Run full frontend and Rust/PostgreSQL CI, then browser/API acceptance using multiple permission profiles.

## Acceptance criteria

- A user with `ai:chat` sees a floating assistant icon at the bottom-right, can open the chat dialog from any ERP page, start/resume a conversation, ask a question, and receive a provider-generated answer.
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