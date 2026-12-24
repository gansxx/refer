-- FolioStream D1 Schema (v1)
-- Keep statements single-line friendly for cf d1 query on PowerShell 5.1

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  role TEXT NOT NULL DEFAULT 'reader',
  status TEXT NOT NULL DEFAULT 'active',
  subscriptions_count INTEGER NOT NULL DEFAULT 0,
  events_count INTEGER NOT NULL DEFAULT 0,
  last_active_at TEXT NOT NULL,
  preferred_topics_json TEXT NOT NULL DEFAULT '[]'
);

CREATE TABLE IF NOT EXISTS subscriptions (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  url TEXT NOT NULL,
  source_type TEXT NOT NULL,
  category TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  enabled INTEGER NOT NULL DEFAULT 1,
  fetch_mode TEXT NOT NULL DEFAULT 'rss',
  fetch_full_content INTEGER NOT NULL DEFAULT 1,
  scraper_recipe_json TEXT,
  seen_urls_json TEXT NOT NULL DEFAULT '[]',
  last_fetched_at TEXT,
  last_fetch_status TEXT
);

CREATE TABLE IF NOT EXISTS articles (
  id TEXT PRIMARY KEY,
  source_id TEXT NOT NULL,
  source_name TEXT NOT NULL,
  source_type TEXT NOT NULL,
  title TEXT NOT NULL,
  url TEXT NOT NULL,
  author TEXT NOT NULL DEFAULT '',
  published_at TEXT NOT NULL,
  excerpt TEXT NOT NULL DEFAULT '',
  content TEXT NOT NULL DEFAULT '',
  content_gzip_b64 TEXT,
  raw_content_bytes INTEGER NOT NULL DEFAULT 0,
  compressed_content_bytes INTEGER NOT NULL DEFAULT 0,
  full_text_fetched INTEGER NOT NULL DEFAULT 0,
  category TEXT NOT NULL,
  tags_json TEXT NOT NULL DEFAULT '[]',
  read_minutes INTEGER NOT NULL DEFAULT 3,
  cover_image TEXT,
  video_meta_json TEXT,
  social_meta_json TEXT,
  ai_summary_json TEXT,
  translation_json TEXT,
  published INTEGER NOT NULL DEFAULT 1,
  featured INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS user_profiles (
  user_id TEXT PRIMARY KEY,
  recommender_params_json TEXT NOT NULL,
  reading_events_json TEXT NOT NULL DEFAULT '[]',
  article_states_json TEXT NOT NULL DEFAULT '{}',
  refresh_seed INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS app_state (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

INSERT OR IGNORE INTO users (id, display_name, email, role, status, subscriptions_count, events_count, last_active_at, preferred_topics_json)
VALUES ('usr-admin-1', '系统管理员', 'gansxxzhgo@gmail.com', 'admin', 'active', 0, 0, '2026-12-25T00:00:00.000Z', '["AI 前沿","系统工程","芯片硬件"]');
