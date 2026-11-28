-- Run with: npm run migrate (safe to run again, only creates what is missing)

CREATE TABLE IF NOT EXISTS profile_views (
  id             BIGINT PRIMARY KEY AUTO_RANDOM,
  viewer_id      BIGINT NOT NULL,
  viewed_user_id BIGINT NOT NULL,
  created_at     TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_views_viewed (viewed_user_id, created_at),
  INDEX idx_views_viewer (viewer_id, created_at),
  INDEX idx_views_pair_time (viewer_id, viewed_user_id, created_at)
);

CREATE TABLE IF NOT EXISTS saved_searches (
  id           BIGINT PRIMARY KEY AUTO_RANDOM,
  user_id      BIGINT NOT NULL,
  name         VARCHAR(100) NOT NULL,
  filters_json JSON NOT NULL,
  created_at   TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_saved_search_user (user_id, created_at)
);

CREATE TABLE IF NOT EXISTS user_settings (
  user_id              BIGINT PRIMARY KEY,
  show_photo_to        ENUM('everyone','members','accepted') NOT NULL DEFAULT 'members',
  show_contact_to      ENUM('accepted_premium','accepted','none') NOT NULL DEFAULT 'accepted_premium',
  show_online_status   BOOLEAN NOT NULL DEFAULT TRUE,
  show_last_seen       BOOLEAN NOT NULL DEFAULT TRUE,
  hide_profile         BOOLEAN NOT NULL DEFAULT FALSE,
  notify_interests     BOOLEAN NOT NULL DEFAULT TRUE,
  notify_messages      BOOLEAN NOT NULL DEFAULT TRUE,
  notify_profile_views BOOLEAN NOT NULL DEFAULT TRUE,
  notify_email         BOOLEAN NOT NULL DEFAULT TRUE,
  updated_at           TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS support_tickets (
  id          BIGINT PRIMARY KEY AUTO_RANDOM,
  user_id     BIGINT NOT NULL,
  category    VARCHAR(50) NOT NULL DEFAULT 'General',
  subject     VARCHAR(150) NOT NULL,
  message     TEXT NOT NULL,
  status      ENUM('open','in_progress','resolved','closed') NOT NULL DEFAULT 'open',
  admin_reply TEXT NULL,
  handled_by  BIGINT NULL,
  created_at  TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at  TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX idx_support_user (user_id, created_at),
  INDEX idx_support_status (status, created_at)
);

CREATE TABLE IF NOT EXISTS password_resets (
  id         BIGINT PRIMARY KEY AUTO_RANDOM,
  user_id    BIGINT NOT NULL,
  token_hash CHAR(64) NOT NULL,
  expires_at TIMESTAMP NOT NULL,
  used_at    TIMESTAMP NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_reset_token_hash (token_hash),
  INDEX idx_reset_user (user_id)
);

CREATE TABLE IF NOT EXISTS coupons (
  id             BIGINT PRIMARY KEY AUTO_RANDOM,
  code           VARCHAR(30) NOT NULL,
  discount_type  ENUM('percent','flat') NOT NULL,
  discount_value INT NOT NULL,
  max_uses       INT NULL,
  used_count     INT NOT NULL DEFAULT 0,
  expires_at     TIMESTAMP NULL,
  active         BOOLEAN NOT NULL DEFAULT TRUE,
  created_at     TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_coupon_code (code)
);
