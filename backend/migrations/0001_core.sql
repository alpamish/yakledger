-- YakhshiLedger 2.0 — Phase 0/1: Core schema
-- Company, users, roles, permissions, sessions, audit, idempotency, outbox.

CREATE SCHEMA IF NOT EXISTS core;

CREATE EXTENSION IF NOT EXISTS citext;
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ── Company ─────────────────────────────────────────────────────────────
CREATE TABLE core.company (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    code                TEXT NOT NULL,
    name                TEXT NOT NULL,
    legal_name          TEXT,
    tax_id              TEXT,
    base_currency       CHAR(3) NOT NULL DEFAULT 'AFN',
    country_code        CHAR(2) NOT NULL DEFAULT 'AF',
    timezone            TEXT NOT NULL DEFAULT 'Asia/Kabul',
    status              TEXT NOT NULL DEFAULT 'ACTIVE'
                        CHECK (status IN ('ACTIVE','SUSPENDED','ARCHIVED')),
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    version             INTEGER NOT NULL DEFAULT 1,
    UNIQUE (code)
);

-- ── Users ───────────────────────────────────────────────────────────────
CREATE TABLE core.app_user (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id      UUID NOT NULL REFERENCES core.company(id),
    email           CITEXT NOT NULL,
    password_hash   TEXT NOT NULL,
    full_name       TEXT NOT NULL,
    status          TEXT NOT NULL DEFAULT 'ACTIVE'
                    CHECK (status IN ('ACTIVE','LOCKED','DISABLED')),
    is_super_admin  BOOLEAN NOT NULL DEFAULT false,
    last_login_at   TIMESTAMPTZ,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    version         INTEGER NOT NULL DEFAULT 1,
    UNIQUE (company_id, email)
);

-- ── Roles ───────────────────────────────────────────────────────────────
CREATE TABLE core.role (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id  UUID NOT NULL REFERENCES core.company(id),
    code        TEXT NOT NULL,
    name        TEXT NOT NULL,
    is_system   BOOLEAN NOT NULL DEFAULT false,
    UNIQUE (company_id, code)
);

-- ── Permissions ─────────────────────────────────────────────────────────
CREATE TABLE core.permission (
    code        TEXT PRIMARY KEY,
    module      TEXT NOT NULL,
    description TEXT NOT NULL
);

CREATE TABLE core.role_permission (
    role_id         UUID NOT NULL REFERENCES core.role(id) ON DELETE CASCADE,
    permission_code TEXT NOT NULL REFERENCES core.permission(code),
    PRIMARY KEY (role_id, permission_code)
);

CREATE TABLE core.user_role (
    user_id UUID NOT NULL REFERENCES core.app_user(id) ON DELETE CASCADE,
    role_id UUID NOT NULL REFERENCES core.role(id) ON DELETE CASCADE,
    PRIMARY KEY (user_id, role_id)
);

CREATE TABLE core.user_permission_override (
    user_id         UUID NOT NULL REFERENCES core.app_user(id) ON DELETE CASCADE,
    permission_code TEXT NOT NULL REFERENCES core.permission(code),
    effect          TEXT NOT NULL CHECK (effect IN ('GRANT','DENY')),
    PRIMARY KEY (user_id, permission_code)
);

-- ── Sessions (server-side, HttpOnly cookie auth) ────────────────────────
CREATE TABLE core.session (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id         UUID NOT NULL REFERENCES core.app_user(id) ON DELETE CASCADE,
    company_id      UUID NOT NULL REFERENCES core.company(id),
    token_hash      BYTEA NOT NULL UNIQUE,
    family_id       UUID NOT NULL,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    expires_at      TIMESTAMPTZ NOT NULL,
    revoked_at      TIMESTAMPTZ,
    ip_address      TEXT,
    user_agent      TEXT
);

CREATE INDEX idx_session_user ON core.session(user_id);
CREATE INDEX idx_session_token_hash ON core.session(token_hash);
CREATE INDEX idx_session_expires ON core.session(expires_at);

-- ── Audit events (append-only, same transaction as mutation) ────────────
CREATE TABLE core.audit_event (
    id              BIGSERIAL PRIMARY KEY,
    company_id      UUID NOT NULL REFERENCES core.company(id),
    actor_id        UUID REFERENCES core.app_user(id),
    action          TEXT NOT NULL,
    entity_type     TEXT NOT NULL,
    entity_id       UUID,
    before          JSONB,
    after           JSONB,
    reason          TEXT,
    request_id      TEXT,
    ip_address      TEXT,
    user_agent      TEXT,
    occurred_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_audit_entity ON core.audit_event (company_id, entity_type, entity_id, occurred_at DESC);
CREATE INDEX idx_audit_actor ON core.audit_event (company_id, actor_id, occurred_at DESC);
CREATE INDEX idx_audit_occurred ON core.audit_event (occurred_at DESC);

-- ── Idempotency keys ────────────────────────────────────────────────────
CREATE TABLE core.idempotency_key (
    company_id      UUID NOT NULL REFERENCES core.company(id),
    key             TEXT NOT NULL,
    endpoint        TEXT NOT NULL,
    request_hash    TEXT NOT NULL,
    response_status INTEGER,
    response_body   JSONB,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    expires_at      TIMESTAMPTZ,
    PRIMARY KEY (company_id, key)
);

-- ── Outbox events (transactional side effects) ──────────────────────────
CREATE TABLE core.outbox_event (
    id              BIGSERIAL PRIMARY KEY,
    company_id      UUID NOT NULL REFERENCES core.company(id),
    aggregate_type  TEXT NOT NULL,
    aggregate_id    UUID NOT NULL,
    event_type      TEXT NOT NULL,
    payload         JSONB NOT NULL,
    occurred_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    processed_at    TIMESTAMPTZ,
    attempts        INTEGER NOT NULL DEFAULT 0,
    last_error      TEXT
);

CREATE INDEX idx_outbox_pending ON core.outbox_event (occurred_at) WHERE processed_at IS NULL;
CREATE INDEX idx_outbox_company ON core.outbox_event (company_id, occurred_at);

-- ── Business number sequences ──────────────────────────────────────────
CREATE TABLE core.sequence (
    company_id   UUID NOT NULL REFERENCES core.company(id),
    key          TEXT NOT NULL,
    next_value   BIGINT NOT NULL DEFAULT 1,
    prefix       TEXT,
    padding      SMALLINT NOT NULL DEFAULT 5,
    PRIMARY KEY (company_id, key)
);

-- ── Settings (company-level JSON, replaces legacy AppSettings singleton) ─
CREATE TABLE core.company_setting (
    company_id UUID PRIMARY KEY REFERENCES core.company(id),
    settings   JSONB NOT NULL DEFAULT '{}',
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
