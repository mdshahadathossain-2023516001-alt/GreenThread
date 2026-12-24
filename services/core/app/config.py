"""Settings from environment variables (12-factor; secrets come from the host's secret store)."""
from __future__ import annotations

import os
from dataclasses import dataclass, field
from functools import lru_cache


def _float(name: str, default: float) -> float:
    v = os.environ.get(name)
    return float(v) if v else default


@dataclass(frozen=True)
class Settings:
    database_url: str = field(default_factory=lambda: os.environ.get("DATABASE_URL", ""))
    # shared secret for calls from the Next.js server and pg_cron (header X-Core-Key)
    core_api_key: str = field(default_factory=lambda: os.environ.get("CORE_API_KEY", ""))
    supabase_url: str = field(default_factory=lambda: os.environ.get("SUPABASE_URL", "").rstrip("/"))
    supabase_service_key: str = field(default_factory=lambda: os.environ.get("SUPABASE_SERVICE_ROLE_KEY")
                                      or os.environ.get("SUPABASE_SERVICE_KEY", ""))
    # verifying users' Supabase access tokens (assistant endpoints): the project's JWT
    # secret for HS256 tokens, else the JWKS published at {SUPABASE_URL}/auth/v1/.well-known/jwks.json
    supabase_jwt_secret: str = field(default_factory=lambda: os.environ.get("SUPABASE_JWT_SECRET", ""))
    # AI providers are read from the environment on each call (not cached here):
    #   LLM_PROVIDER         gemini (default, GEMINI_API_KEY) | anthropic (ANTHROPIC_API_KEY)
    #                        -> app/ai/models.py; models per task: BILL_MODEL, TOPIC_MODEL, ...
    #   EMBEDDINGS_PROVIDER  gemini (default) | openai (OPENAI_API_KEY) | hashing (tests only)
    #   EMBEDDING_MODEL      overrides the provider's default model; bge-m3 picks BGE-M3
    #                        -> app/assistant/store.py
    # knowledge base (plan 3): top 4 passages within the question's topic; below 0.75
    # cosine similarity the answer is "not found in the knowledge base"
    retrieval_k: int = 4
    retrieval_min_similarity: float = field(default_factory=lambda: _float("RETRIEVAL_MIN_SIMILARITY", 0.75))
    # a question that names a standard (keyword topics such as scope3, pef, dpp) is
    # searched only within that standard's documents, so a lower cut-off is safe there:
    # "What does our buyer need for Scope 3 reporting?" is on topic but vague
    retrieval_min_similarity_topic: float = field(
        default_factory=lambda: _float("RETRIEVAL_MIN_SIMILARITY_TOPIC", 0.65))
    # AI models per task: app/ai/models.py (BILL_MODEL, TOPIC_MODEL, PASSPORT_MODEL,
    # STANDARDS_MODEL, ASSISTANT_MODEL). A factory's monthly AI budget when it has no
    # ai_budgets row:
    ai_monthly_budget_usd: float = field(default_factory=lambda: _float("AI_MONTHLY_BUDGET_USD", 20.0))
    # used when Supabase Storage is not configured (local dev, tests)
    local_storage_dir: str = field(default_factory=lambda: os.environ.get("LOCAL_STORAGE_DIR", ".data/storage"))
    # trained models go to Supabase Storage only; writing them to the local directory
    # (lost when a container restarts) needs this explicit opt-in: tests and offline dev
    allow_local_model_storage: bool = field(
        default_factory=lambda: os.environ.get("ALLOW_LOCAL_MODEL_STORAGE", "").lower() in ("1", "true", "yes"))
    bill_tariff_tolerance: float = 0.15      # units x tariff within 15% of the billed amount
    bill_auto_approve: float = field(default_factory=lambda: _float("BILL_AUTO_APPROVE", 0.9))
    mqtt_url: str = field(default_factory=lambda: os.environ.get("MQTT_URL", ""))
    late_data_days: int = 7
    interpolate_max_minutes: int = 60
    model_fill_max_minutes: int = 24 * 60
    min_days_for_factory_model: int = 30
    sentry_dsn: str = field(default_factory=lambda: os.environ.get("SENTRY_DSN", ""))


@lru_cache
def get_settings() -> Settings:
    return Settings()
