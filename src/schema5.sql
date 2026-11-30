-- Run with: npm run migrate (safe to run again, only creates what is missing)

CREATE TABLE IF NOT EXISTS call_logs (
  id           BIGINT PRIMARY KEY AUTO_RANDOM,
  member_id    BIGINT NOT NULL,
  staff_id     BIGINT NOT NULL,
  outcome      ENUM('answered','no_answer','interested','not_interested','call_back_later','wrong_number') NOT NULL,
  note         TEXT NULL,
  follow_up_at TIMESTAMP NULL,
  created_at   TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_call_logs_member (member_id, created_at),
  INDEX idx_call_logs_followup (follow_up_at)
);

CREATE TABLE IF NOT EXISTS banners (
  id         BIGINT PRIMARY KEY AUTO_RANDOM,
  title      VARCHAR(150) NOT NULL,
  subtitle   VARCHAR(300) NOT NULL DEFAULT '',
  image_url  VARCHAR(500) NOT NULL DEFAULT '',
  public_id  VARCHAR(255) NULL,
  link       VARCHAR(500) NOT NULL DEFAULT '',
  placement  ENUM('hero','bottom') NOT NULL DEFAULT 'hero',
  active     BOOLEAN NOT NULL DEFAULT TRUE,
  sort_order INT NOT NULL DEFAULT 0,
  start_at   TIMESTAMP NULL,
  end_at     TIMESTAMP NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX idx_banners_active_order (active, sort_order)
);

CREATE TABLE IF NOT EXISTS faqs (
  id         BIGINT PRIMARY KEY AUTO_RANDOM,
  question   VARCHAR(300) NOT NULL,
  answer     TEXT NOT NULL,
  category   VARCHAR(80) NOT NULL DEFAULT 'General',
  sort_order INT NOT NULL DEFAULT 0,
  active     BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX idx_faqs_active_order (active, sort_order)
);

CREATE TABLE IF NOT EXISTS success_stories (
  id           BIGINT PRIMARY KEY AUTO_RANDOM,
  couple_names VARCHAR(150) NOT NULL,
  story        TEXT NOT NULL,
  photo_url    VARCHAR(500) NOT NULL DEFAULT '',
  public_id    VARCHAR(255) NULL,
  wedding_date DATE NULL,
  status       ENUM('pending','published','hidden') NOT NULL DEFAULT 'pending',
  created_at   TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at   TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX idx_stories_status (status, wedding_date)
);

CREATE TABLE IF NOT EXISTS announcements (
  id              BIGINT PRIMARY KEY AUTO_RANDOM,
  title           VARCHAR(150) NOT NULL,
  message         TEXT NOT NULL,
  audience        ENUM('all','free','premium') NOT NULL DEFAULT 'all',
  sent_at         TIMESTAMP NULL,
  sent_by         BIGINT NULL,
  recipient_count INT NOT NULL DEFAULT 0,
  created_at      TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_announcements_sent (sent_at)
);

CREATE TABLE IF NOT EXISTS reviews (
  id                BIGINT PRIMARY KEY AUTO_RANDOM,
  user_id           BIGINT NULL,
  name              VARCHAR(100) NOT NULL,
  place             VARCHAR(120) NOT NULL DEFAULT '',
  rating            TINYINT NOT NULL DEFAULT 5,
  comment           TEXT NOT NULL,
  photo_url         VARCHAR(500) NOT NULL DEFAULT '',
  public_id         VARCHAR(255) NULL,
  photo_fit         ENUM('cover','contain') NOT NULL DEFAULT 'cover',
  photo_position    VARCHAR(30) NOT NULL DEFAULT '50% 30%',
  photo_zoom        DECIMAL(3,2) NOT NULL DEFAULT 1.00,
  photo_height      INT NOT NULL DEFAULT 240,
  status            ENUM('pending','approved','rejected') NOT NULL DEFAULT 'pending',
  promoted_story_id BIGINT NULL,
  created_at        TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at        TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX idx_reviews_status (status, created_at)
);

CREATE TABLE IF NOT EXISTS subscription_plans (
  id             VARCHAR(30) PRIMARY KEY,
  name           VARCHAR(80) NOT NULL,
  blurb          VARCHAR(200) NOT NULL DEFAULT '',
  price_inr      INT NOT NULL DEFAULT 0,
  months         INT NOT NULL DEFAULT 0,
  period_label   VARCHAR(40) NOT NULL DEFAULT '',
  contacts_limit INT NOT NULL DEFAULT 0,
  cta_label      VARCHAR(60) NOT NULL DEFAULT '',
  popular        BOOLEAN NOT NULL DEFAULT FALSE,
  active         BOOLEAN NOT NULL DEFAULT TRUE,
  sort_order     INT NOT NULL DEFAULT 0,
  features_json  JSON NOT NULL,
  updated_at     TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
);
