CREATE SCHEMA IF NOT EXISTS ai;

-- AI Assistant chat foundation: tenant/user-scoped conversations and messages.
-- The model/provider is deliberately not invoked by this migration.
INSERT INTO core.permission (code, module, description)
VALUES ('ai:chat', 'ai', 'Use the read-only AI assistant')
ON CONFLICT (code) DO UPDATE
SET module = EXCLUDED.module, description = EXCLUDED.description;

-- Keep initial access narrow. Additional roles/users can be granted explicitly
-- through the existing permission administration workflow.
INSERT INTO core.role_permission (role_id, permission_code)
SELECT r.id, 'ai:chat'
FROM core.role r
WHERE r.code IN ('ADMIN', 'MANAGER', 'FINANCE')
ON CONFLICT (role_id, permission_code) DO NOTHING;

CREATE TABLE ai.conversation (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id      UUID NOT NULL REFERENCES core.company(id) ON DELETE CASCADE,
    user_id         UUID NOT NULL REFERENCES core.app_user(id) ON DELETE CASCADE,
    title           TEXT NOT NULL DEFAULT 'New conversation'
                    CHECK (length(title) BETWEEN 1 AND 160),
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_message_at TIMESTAMPTZ,
    deleted_at      TIMESTAMPTZ,
    UNIQUE (id, company_id, user_id)
);

CREATE INDEX idx_ai_conversation_owner_recent
    ON ai.conversation (company_id, user_id, updated_at DESC)
    WHERE deleted_at IS NULL;

CREATE TABLE ai.message (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    conversation_id UUID NOT NULL,
    company_id      UUID NOT NULL,
    user_id         UUID NOT NULL,
    role            TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
    content         TEXT NOT NULL CHECK (length(content) BETWEEN 1 AND 20000),
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    metadata        JSONB NOT NULL DEFAULT '{}'::jsonb
                    CHECK (jsonb_typeof(metadata) = 'object'),
    FOREIGN KEY (conversation_id, company_id, user_id)
        REFERENCES ai.conversation (id, company_id, user_id) ON DELETE CASCADE
);

CREATE INDEX idx_ai_message_conversation_order
    ON ai.message (conversation_id, created_at, id);

-- Prevent callers from using the chat store as a cross-tenant message sink.
CREATE INDEX idx_ai_message_owner
    ON ai.message (company_id, user_id, created_at DESC);
