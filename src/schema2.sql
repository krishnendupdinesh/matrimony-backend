-- Run with: npm run migrate (safe to run again, only adds what is missing)

CREATE TABLE IF NOT EXISTS liveness_challenges (
  token      CHAR(32) PRIMARY KEY,
  user_id    BIGINT NOT NULL,
  steps      VARCHAR(50) NOT NULL,
  used       BOOLEAN NOT NULL DEFAULT FALSE,
  expires_at TIMESTAMP NOT NULL,
  INDEX idx_user (user_id)
);

CREATE TABLE IF NOT EXISTS face_verifications (
  id          BIGINT PRIMARY KEY AUTO_RANDOM,
  user_id     BIGINT NOT NULL,
  score       DECIMAL(5,4) NOT NULL,
  passed      BOOLEAN NOT NULL,
  reason      VARCHAR(100) NULL,
  selfie_id   VARCHAR(255) NULL,
  created_at  TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_user (user_id)
);
