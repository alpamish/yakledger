//! OpenAPI document and Swagger UI.
//!
//! Serves a machine-readable `openapi.json` describing the YakhshiLedger API
//! and mounts Swagger UI at `/api/v1/docs`. The document is hand-authored
//! (rather than derived via `#[utoipa::path]`) so that cookie-based auth
//! handlers — which return custom `Response` values — can be documented
//! without changing their signatures.

use axum::{
    http::StatusCode,
    Json, Router,
};
use serde_json::{json, Value};
use utoipa_swagger_ui::{SwaggerUi, Url};

/// The OpenAPI document describing the YakhshiLedger HTTP API.
fn openapi_doc() -> Value {
    json!({
        "openapi": "3.0.3",
        "info": {
            "title": "YakhshiLedger API",
            "description": "Double-entry general-ledger ERP API. Financial statements are derived from posted journal lines; the GL is the sole source of truth.",
            "version": "2.0.0",
            "contact": { "name": "YakhshiLedger", "url": "https://yakhsilger.local" }
        },
        "servers": [
            { "url": "http://127.0.0.1:8080/api/v1", "description": "Local development" },
            { "url": "https://api.yakhsilger.local/api/v1", "description": "Production" }
        ],
        "tags": [
            { "name": "auth", "description": "Authentication (session + refresh-token rotation)" },
            { "name": "reports", "description": "Financial statements and exports" },
            { "name": "health", "description": "Liveness and readiness probes" }
        ],
        "paths": {
            "/health": {
                "get": {
                    "tags": ["health"],
                    "summary": "Health check",
                    "description": "Returns service status and database connectivity.",
                    "operationId": "getHealth",
                    "responses": {
                        "200": {
                            "description": "Service is healthy",
                            "content": {
                                "application/json": {
                                    "schema": {
                                        "type": "object",
                                        "properties": {
                                            "status": { "type": "string", "example": "ok" },
                                            "service": { "type": "string", "example": "yl-api" },
                                            "database": { "type": "string", "example": "connected" }
                                        },
                                        "required": ["status", "service", "database"]
                                    }
                                }
                            }
                        }
                    }
                }
            },
            "/auth/login": {
                "post": {
                    "tags": ["auth"],
                    "summary": "Log in",
                    "description": "Authenticates a user and issues HttpOnly `yl_at` (short-lived access) and `yl_rt` (long-lived refresh) cookies. Tokens are never exposed to JavaScript.",
                    "operationId": "postAuthLogin",
                    "requestBody": {
                        "required": true,
                        "content": {
                            "application/json": {
                                "schema": {
                                    "type": "object",
                                    "required": ["email", "password"],
                                    "properties": {
                                        "email": { "type": "string", "format": "email", "example": "admin@yakhsilger.local" },
                                        "password": { "type": "string", "format": "password", "example": "admin123" }
                                    }
                                }
                            }
                        }
                    },
                    "responses": {
                        "200": {
                            "description": "Authenticated; `yl_at` and `yl_rt` cookies set",
                            "content": {
                                "application/json": {
                                    "schema": {
                                        "type": "object",
                                        "properties": {
                                            "user_id": { "type": "string", "format": "uuid" },
                                            "email": { "type": "string" },
                                            "company_id": { "type": "string", "format": "uuid" }
                                        },
                                        "required": ["user_id", "email", "company_id"]
                                    }
                                }
                            }
                        },
                        "401": { "description": "Invalid credentials or inactive account" }
                    }
                }
            },
            "/auth/me": {
                "get": {
                    "tags": ["auth"],
                    "summary": "Current user",
                    "description": "Returns the authenticated user's profile, permissions and project scope from the `yl_at` session cookie.",
                    "operationId": "getAuthMe",
                    "security": [{"CookieAuth": []}],
                    "responses": {
                        "200": {
                            "description": "Authenticated user profile",
                            "content": {
                                "application/json": {
                                    "schema": {
                                        "type": "object",
                                        "properties": {
                                            "user_id": { "type": "string", "format": "uuid" },
                                            "email": { "type": "string" },
                                            "company_id": { "type": "string", "format": "uuid" },
                                            "is_super_admin": { "type": "boolean" },
                                            "permissions": { "type": "array", "items": { "type": "string" } },
                                            "projects_all": { "type": "boolean" },
                                            "project_ids": { "type": "array", "items": { "type": "string", "format": "uuid" } }
                                        },
                                        "required": ["user_id", "email", "company_id", "is_super_admin", "permissions", "projects_all", "project_ids"]
                                    }
                                }
                            }
                        },
                        "401": { "description": "Not authenticated" }
                    }
                }
            },
            "/auth/refresh": {
                "post": {
                    "tags": ["auth"],
                    "summary": "Rotate refresh token",
                    "description": "Rotates the refresh token: validates the `yl_rt` cookie, revokes the old session, issues a new session in the same refresh family, and sets new `yl_at` + `yl_rt` cookies. Reuse of a revoked token revokes the whole family (401).",
                    "operationId": "postAuthRefresh",
                    "security": [{"CookieAuth": []}],
                    "responses": {
                        "200": {
                            "description": "Rotated; new `yl_at` and `yl_rt` cookies set",
                            "content": {
                                "application/json": {
                                    "schema": {
                                        "type": "object",
                                        "properties": {
                                            "user_id": { "type": "string", "format": "uuid" },
                                            "company_id": { "type": "string", "format": "uuid" }
                                        },
                                        "required": ["user_id", "company_id"]
                                    }
                                }
                            }
                        },
                        "401": { "description": "Missing, expired, or reused refresh token" }
                    }
                }
            },
            "/auth/logout": {
                "post": {
                    "tags": ["auth"],
                    "summary": "Log out",
                    "description": "Revokes the current session and clears the `yl_at` and `yl_rt` cookies.",
                    "operationId": "postAuthLogout",
                    "security": [{"CookieAuth": []}],
                    "responses": {
                        "204": { "description": "Logged out; cookies cleared" }
                    }
                }
            },
            "/reports/trial-balance": {
                "get": {
                    "tags": ["reports"],
                    "summary": "Trial balance",
                    "description": "Returns per-account debit/credit/balance for a posting range, plus totals. `?format=csv` returns RFC 4180 CSV.",
                    "operationId": "getReportsTrialBalance",
                    "security": [{"CookieAuth": []}],
                    "parameters": [
                        { "name": "from", "in": "query", "required": false, "schema": { "type": "string", "format": "date" } },
                        { "name": "to", "in": "query", "required": false, "schema": { "type": "string", "format": "date" } },
                        { "name": "format", "in": "query", "required": false, "schema": { "type": "string", "enum": ["csv"] } }
                    ],
                    "responses": {
                        "200": {
                            "description": "Trial balance",
                            "content": {
                                "application/json": { "schema": { "$ref": "#/components/schemas/TrialBalance" } },
                                "text/csv": { "schema": { "type": "string", "format": "binary" } }
                            }
                        }
                    }
                }
            },
            "/reports/income-statement": {
                "get": {
                    "tags": ["reports"],
                    "summary": "Income statement",
                    "description": "Returns income/expense by account and net income for a posting range. `?format=csv` returns CSV.",
                    "operationId": "getReportsIncomeStatement",
                    "security": [{"CookieAuth": []}],
                    "parameters": [
                        { "name": "from", "in": "query", "required": false, "schema": { "type": "string", "format": "date" } },
                        { "name": "to", "in": "query", "required": false, "schema": { "type": "string", "format": "date" } },
                        { "name": "format", "in": "query", "required": false, "schema": { "type": "string", "enum": ["csv"] } }
                    ],
                    "responses": {
                        "200": {
                            "description": "Income statement",
                            "content": {
                                "application/json": { "schema": { "$ref": "#/components/schemas/IncomeStatement" } },
                                "text/csv": { "schema": { "type": "string", "format": "binary" } }
                            }
                        }
                    }
                }
            },
            "/reports/balance-sheet": {
                "get": {
                    "tags": ["reports"],
                    "summary": "Balance sheet",
                    "description": "Returns assets/liabilities/equity as of a date. `?format=csv` returns CSV.",
                    "operationId": "getReportsBalanceSheet",
                    "security": [{"CookieAuth": []}],
                    "parameters": [
                        { "name": "as_of", "in": "query", "required": false, "schema": { "type": "string", "format": "date" } },
                        { "name": "format", "in": "query", "required": false, "schema": { "type": "string", "enum": ["csv"] } }
                    ],
                    "responses": {
                        "200": {
                            "description": "Balance sheet",
                            "content": {
                                "application/json": { "schema": { "$ref": "#/components/schemas/BalanceSheet" } },
                                "text/csv": { "schema": { "type": "string", "format": "binary" } }
                            }
                        }
                    }
                }
            },
            "/reports/kpis": {
                "get": {
                    "tags": ["reports"],
                    "summary": "Dashboard KPIs",
                    "description": "Returns key performance indicators from the GL: income/expense/net for a range and assets/liabilities/equity/cash as of a date.",
                    "operationId": "getReportsKpis",
                    "security": [{"CookieAuth": []}],
                    "parameters": [
                        { "name": "from", "in": "query", "required": false, "schema": { "type": "string", "format": "date" } },
                        { "name": "to", "in": "query", "required": false, "schema": { "type": "string", "format": "date" } }
                    ],
                    "responses": {
                        "200": {
                            "description": "Dashboard KPIs",
                            "content": {
                                "application/json": { "schema": { "$ref": "#/components/schemas/DashboardKpi" } }
                            }
                        }
                    }
                }
            },
            "/reports/general-ledger": {
                "get": {
                    "tags": ["reports"],
                    "summary": "General ledger",
                    "description": "Returns posted journal lines for a posting range.",
                    "operationId": "getReportsGeneralLedger",
                    "security": [{"CookieAuth": []}],
                    "parameters": [
                        { "name": "from", "in": "query", "required": false, "schema": { "type": "string", "format": "date" } },
                        { "name": "to", "in": "query", "required": false, "schema": { "type": "string", "format": "date" } },
                        { "name": "account_id", "in": "query", "required": false, "schema": { "type": "string", "format": "uuid" } }
                    ],
                    "responses": {
                        "200": {
                            "description": "General ledger lines",
                            "content": {
                                "application/json": { "schema": { "$ref": "#/components/schemas/GeneralLedger" } }
                            }
                        }
                    }
                }
            },
            "/reports/reconciliation": {
                "get": {
                    "tags": ["reports"],
                    "summary": "Subledger reconciliation",
                    "description": "Returns full subledger reconciliation (supplier, contractor, retention, salary, employee loans, advances, wallets). `?format=csv` returns CSV.",
                    "operationId": "getReportsReconciliation",
                    "security": [{"CookieAuth": []}],
                    "parameters": [
                        { "name": "as_of", "in": "query", "required": false, "schema": { "type": "string", "format": "date" } },
                        { "name": "format", "in": "query", "required": false, "schema": { "type": "string", "enum": ["csv"] } }
                    ],
                    "responses": {
                        "200": {
                            "description": "Reconciliation report",
                            "content": {
                                "application/json": { "schema": { "$ref": "#/components/schemas/Reconciliation" } },
                                "text/csv": { "schema": { "type": "string", "format": "binary" } }
                            }
                        }
                    }
                }
            },
            "/reports/reconciliation/employee-loans": {
                "get": {
                    "tags": ["reports"],
                    "summary": "Employee-loan reconciliation",
                    "description": "Compares outstanding employee-loan receivables with the EmployeeLoan general-ledger account.",
                    "operationId": "getReportsReconciliationEmployeeLoans",
                    "security": [{"CookieAuth": []}],
                    "responses": {
                        "200": {
                            "description": "Employee-loan subledger reconciliation line",
                            "content": {
                                "application/json": {
                                "schema": {
                                    "type": "object",
                                    "properties": {
                                        "subledger": { "type": "string" },
                                        "subledger_name": { "type": "string" },
                                        "gl_account_code": { "type": "string" },
                                        "gl_account_name": { "type": "string" },
                                        "gl_balance_minor": { "type": "integer", "format": "int64" },
                                        "subledger_balance_minor": { "type": "integer", "format": "int64" },
                                        "difference_minor": { "type": "integer", "format": "int64" },
                                        "reconciled": { "type": "boolean" }
                                    }
                                }
                            }
                            }
                        }
                    }
                }
            }
        },
        "components": {
            "securitySchemes": {
                "CookieAuth": {
                    "type": "apiKey",
                    "in": "cookie",
                    "name": "yl_at",
                    "description": "HttpOnly session cookie set by /auth/login"
                }
            },
            "schemas": {
                "TrialBalance": {
                    "type": "object",
                    "properties": {
                        "from": { "type": "string", "format": "date" },
                        "to": { "type": "string", "format": "date" },
                        "rows": {
                            "type": "array",
                            "items": {
                                "type": "object",
                                "properties": {
                                    "account_id": { "type": "string", "format": "uuid" },
                                    "code": { "type": "string" },
                                    "name": { "type": "string" },
                                    "root_type": { "type": "string" },
                                    "debit_minor": { "type": "integer" },
                                    "credit_minor": { "type": "integer" },
                                    "balance_minor": { "type": "integer" }
                                }
                            }
                        },
                        "total_debit_minor": { "type": "integer" },
                        "total_credit_minor": { "type": "integer" },
                        "balanced": { "type": "boolean" }
                    }
                },
                "IncomeStatement": {
                    "type": "object",
                    "properties": {
                        "from": { "type": "string", "format": "date" },
                        "to": { "type": "string", "format": "date" },
                        "rows": {
                            "type": "array",
                            "items": {
                                "type": "object",
                                "properties": {
                                    "account_id": { "type": "string", "format": "uuid" },
                                    "code": { "type": "string" },
                                    "name": { "type": "string" },
                                    "amount_minor": { "type": "integer" }
                                }
                            }
                        },
                        "total_income_minor": { "type": "integer" },
                        "total_expense_minor": { "type": "integer" },
                        "net_income_minor": { "type": "integer" }
                    }
                },
                "BalanceSheet": {
                    "type": "object",
                    "properties": {
                        "as_of": { "type": "string", "format": "date" },
                        "rows": {
                            "type": "array",
                            "items": {
                                "type": "object",
                                "properties": {
                                    "account_id": { "type": "string", "format": "uuid" },
                                    "code": { "type": "string" },
                                    "name": { "type": "string" },
                                    "root_type": { "type": "string" },
                                    "balance_minor": { "type": "integer" }
                                }
                            }
                        },
                        "total_assets_minor": { "type": "integer" },
                        "total_liabilities_minor": { "type": "integer" },
                        "total_equity_minor": { "type": "integer" }
                    }
                },
                "DashboardKpi": {
                    "type": "object",
                    "properties": {
                        "from": { "type": "string", "format": "date" },
                        "to": { "type": "string", "format": "date" },
                        "total_income_minor": { "type": "integer" },
                        "total_expense_minor": { "type": "integer" },
                        "net_income_minor": { "type": "integer" },
                        "total_assets_minor": { "type": "integer" },
                        "total_liabilities_minor": { "type": "integer" },
                        "total_equity_minor": { "type": "integer" },
                        "cash_balance_minor": { "type": "integer" }
                    }
                },
                "GeneralLedger": {
                    "type": "object",
                    "properties": {
                        "from": { "type": "string", "format": "date" },
                        "to": { "type": "string", "format": "date" },
                        "rows": {
                            "type": "array",
                            "items": {
                                "type": "object",
                                "properties": {
                                    "journal_id": { "type": "string", "format": "uuid" },
                                    "posting_date": { "type": "string", "format": "date-time" },
                                    "account_code": { "type": "string" },
                                    "account_name": { "type": "string" },
                                    "debit_minor": { "type": "integer" },
                                    "credit_minor": { "type": "integer" },
                                    "description": { "type": "string" }
                                }
                            }
                        }
                    }
                },
                "Reconciliation": {
                    "type": "object",
                    "properties": {
                        "as_of": { "type": "string", "format": "date" },
                        "supplier": { "type": "object" },
                        "contractor": { "type": "object" },
                        "retention": { "type": "object" },
                        "salary": { "type": "object" },
                        "employee_loans": { "type": "object" },
                        "advances": { "type": "object" },
                        "wallets": { "type": "object" },
                        "balanced": { "type": "boolean" }
                    }
                }
            }
        }
    })
}

/// `GET /api/v1/openapi.json` — returns the OpenAPI document.
pub async fn openapi_json() -> Result<Json<Value>, StatusCode> {
    Ok(Json(openapi_doc()))
}

/// Mount the full API router including OpenAPI + Swagger UI.
///
/// Generic over state so it can be merged into the application router which
/// carries `AppState`. Swagger UI is served at `/api/v1/docs` and fetches the
/// hand-authored document from `/api/v1/openapi.json` (which the same router
/// serves).
pub fn router<S>() -> Router<S>
where
    S: Clone + Send + Sync + 'static,
{
    let swagger_ui = SwaggerUi::new("/api/v1/docs")
        .external_url_unchecked(
            Url::with_primary("YakhshiLedger API", "/api/v1/openapi.json", true),
            openapi_doc(),
        );

    Router::from(swagger_ui)
}
