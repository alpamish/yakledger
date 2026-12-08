# AI Assistant and Chat Module — Product and Technical Specification

## Status

Implementation is in progress on `phase1c/financial-data-integrity`.

### Implemented

- Migration `0036_ai_assistant_chat.sql` creates the dedicated `ai:chat` permission and tenant/user-scoped `ai.conversation` and `ai.message` tables.
- Duplicate migration version `0036` was resolved into one migration; `ai:chat` is opt-in and is not granted to business roles by default.
- Conversation ownership is enforced by a composite company/user foreign key as well as handler predicates.
- Rust routes are registered under `/api/v1/ai`:
  - `GET /ai/conversations`
  - `POST /ai/conversations`
  - `GET /ai/conversations/{conversation_id}/messages`
  - `DELETE /ai/conversations/{conversation_id}` (soft-delete)
- Every implemented handler enforces `ai:chat` and filters by the authenticated company and user.
- Conversation titles are validated; message history is bounded to 500 records.
- The Next.js BFF routes `/api/bff/ai/*` to Rust.
- Unit coverage validates conversation-title rules; PostgreSQL integration coverage verifies permission denial, owner isolation, company isolation, and soft deletion.
- The floating widget is mounted in `AppShell`, hidden unless the explicit `ai:chat` grant is present, and supports English/Dari labels, conversation history, and mobile/desktop dialog layouts.

### Not yet implemented

- Message submission and model-generated responses.
- Provider-neutral adapter and provider configuration/secret validation.
- Allowlisted read-only ERP tools for project expenses and budget variance; contractor balances are now implemented.
- Message submission and model-generated responses.
- Database-backed cross-user/cross-company tests, provider failure tests, rate limiting, retention policy/job, and browser acceptance.

No provider is enabled and no ERP data is sent to an external AI service.

## Product experience

The assistant is a **floating chat widget**, not a dedicated page or sidebar destination.

- Show a fixed assistant icon/button at the bottom-right of the authenticated application shell.
- Show it only when the signed-in user has `ai:chat`; the backend independently enforces the permission on every request.
- Clicking opens a compact responsive dialog over the current page. Closing returns to the same ERP screen.
- Support conversation history, new conversation, timestamps, loading, retry, and clear provider-unavailable/error states.
- On small screens use a near-full-screen dialog; on desktop use a bounded floating panel. Respect Dari RTL and keyboard accessibility.
- Natural-language questions use server-side allowlisted, read-only, permission-aware data tools. This is not an unrestricted SQL console.
- Every data query must enforce the signed-in user's company, project membership, and module permissions.
- Initial data tools: permitted project expenses, approved budget variance, and contractor balances.
- No initial-release tool can create, edit, approve, reverse, delete, or otherwise mutate ERP records.

## Provider architecture

Use a provider-neutral server-side adapter. Do not assume a provider, model, endpoint, or API key is configured. Provider selection and deployment configuration must be explicit. Keep credentials server-side and never log secrets or send them to the browser. Bound request time, input/context size, output tokens, and rate per user.

Do not introduce a provider dependency or send company data externally until the provider contract, configuration, data handling, and deployment requirements are reviewed. An absent or invalid provider configuration must produce a clear unavailable state, never a fabricated answer.

## Security and data handling

- Conversation and message reads/writes are scoped to the authenticated company and user.
- The database composite foreign key ties each message to the exact conversation/company/user tuple.
- Do not accept SQL, table names, column names, or query fragments from the model or browser.
- Every read-only tool uses fixed parameterized SQL or an existing permission-aware Rust service.
- Project-scoped users must not see unassigned or out-of-scope project records.
- Tool results are bounded and must not disclose secrets or unnecessary personal data.
- Define retention, deletion, and audit metadata before production use. Soft-delete is currently implemented for conversations; a retention job is still pending.

## Delivery sequence

1. Complete persistence/API integration tests, including denied permission and cross-company/user isolation.
2. Implement a provider-neutral adapter with explicit configuration, safe timeouts, rate limits, and fail-closed behavior.
3. Implement allowlisted read-only ERP tools for expenses, budget variance, and contractor balances with project and module permission checks.
4. Implement the provider-neutral adapter and a typed message-submission API with fail-closed behavior.
5. Implement the allowlisted read-only ERP data tools, including project-scope and module-permission enforcement.
6. Wire the floating widget composer to the message API; do not add a dedicated page or sidebar item.
7. Add API rate limiting, retention/deletion behavior, and full browser/API acceptance.
8. Run frontend and Rust/PostgreSQL CI, then complete security review before enabling a provider in production.

## Acceptance criteria

- A user with `ai:chat` can open the widget from any authenticated ERP page and resume their own conversation.
- An unauthorized user cannot use any chat endpoint even when calling the API directly.
- Cross-company, cross-user, and out-of-scope project data are inaccessible.
- Answers are grounded only in permitted ERP data and identify the relevant period/source.
- No initial-release tool can mutate ERP records.
- Provider credentials never reach the browser or logs.
- Missing provider configuration produces a clear unavailable state.
- English, Dari, RTL, keyboard navigation, and mobile layout work correctly.
- CI and database-backed security tests pass before the feature is treated as complete.

## Explicit exclusions

- No connection to YakAssist or its codebase, database, bot, or AI runtime.
- No direct database/SQL agent.
- No automatic financial actions or approvals.
- No production provider calls or data export until configuration, permissions, and deployment review are complete.
