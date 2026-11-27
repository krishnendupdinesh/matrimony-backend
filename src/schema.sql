CREATE TABLE IF NOT EXISTS users (
  id            BIGINT PRIMARY KEY AUTO_RANDOM,
  profile_for   VARCHAR(20)  NOT NULL,
  name          VARCHAR(100) NOT NULL,
  gender        ENUM('male','female') NOT NULL,
  dob           DATE NOT NULL,
  religion      VARCHAR(30)  NOT NULL,
  mobile        CHAR(10)     NOT NULL,
  email         VARCHAR(255) NOT NULL,
  password_hash VARCHAR(255) NOT NULL,
  status        ENUM('pending_otp','pending_review','approved','suspended') NOT NULL DEFAULT 'pending_otp',
  mobile_verified_at TIMESTAMP NULL,
  email_verified_at  TIMESTAMP NULL,
  created_at    TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_mobile (mobile),
  UNIQUE KEY uq_email (email)
);

CREATE TABLE IF NOT EXISTS otps (
  id         BIGINT PRIMARY KEY AUTO_RANDOM,
  user_id    BIGINT NOT NULL,
  code_hash  VARCHAR(255) NOT NULL,
  attempts   TINYINT NOT NULL DEFAULT 0,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  expires_at TIMESTAMP NOT NULL,
  INDEX idx_user (user_id)
);

CREATE TABLE IF NOT EXISTS photos (
  id         BIGINT PRIMARY KEY AUTO_RANDOM,
  user_id    BIGINT NOT NULL,
  url        VARCHAR(500) NOT NULL,
  is_primary BOOLEAN DEFAULT FALSE,
  status     ENUM('pending','approved','rejected') DEFAULT 'pending',
  INDEX idx_user (user_id)
);

CREATE TABLE IF NOT EXISTS id_documents (
  id          BIGINT PRIMARY KEY AUTO_RANDOM,
  user_id     BIGINT NOT NULL,
  storage_key VARCHAR(500) NOT NULL,
  status      ENUM('pending','approved','rejected') DEFAULT 'pending',
  reviewed_by BIGINT NULL,
  reviewed_at TIMESTAMP NULL,
  INDEX idx_user (user_id)
);
