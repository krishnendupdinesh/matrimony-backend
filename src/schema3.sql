-- Run with: npm run migrate (safe to run again, only creates what is missing)

CREATE TABLE IF NOT EXISTS profiles (
  user_id            BIGINT PRIMARY KEY,
  height_cm          SMALLINT NULL,
  marital_status     VARCHAR(30)  NOT NULL DEFAULT 'Never married',
  mother_tongue      VARCHAR(30)  NOT NULL DEFAULT 'Malayalam',
  state              VARCHAR(50)  NOT NULL DEFAULT 'Kerala',
  district           VARCHAR(60)  NOT NULL DEFAULT '',
  place              VARCHAR(100) NOT NULL DEFAULT '',
  pincode            VARCHAR(10)  NOT NULL DEFAULT '',
  house_name         VARCHAR(120) NOT NULL DEFAULT '',
  landmark           VARCHAR(150) NOT NULL DEFAULT '',
  map_link           VARCHAR(500) NOT NULL DEFAULT '',
  address_visibility VARCHAR(40)  NOT NULL DEFAULT 'Accepted matches only',
  community          VARCHAR(80)  NOT NULL DEFAULT '',
  sub_community      VARCHAR(80)  NOT NULL DEFAULT '',
  education          VARCHAR(120) NOT NULL DEFAULT '',
  college            VARCHAR(150) NOT NULL DEFAULT '',
  occupation         VARCHAR(120) NOT NULL DEFAULT '',
  employer           VARCHAR(150) NOT NULL DEFAULT '',
  income             VARCHAR(60)  NOT NULL DEFAULT '',
  work_location      VARCHAR(120) NOT NULL DEFAULT '',
  father_occupation  VARCHAR(120) NOT NULL DEFAULT '',
  mother_occupation  VARCHAR(120) NOT NULL DEFAULT '',
  siblings           VARCHAR(150) NOT NULL DEFAULT '',
  family_type        VARCHAR(30)  NOT NULL DEFAULT 'Nuclear',
  family_status      VARCHAR(40)  NOT NULL DEFAULT 'Middle class',
  star               VARCHAR(40)  NOT NULL DEFAULT '',
  rasi               VARCHAR(40)  NOT NULL DEFAULT '',
  dosham             VARCHAR(40)  NOT NULL DEFAULT 'No dosham',
  time_of_birth      VARCHAR(20)  NOT NULL DEFAULT '',
  place_of_birth     VARCHAR(100) NOT NULL DEFAULT '',
  diet               VARCHAR(30)  NOT NULL DEFAULT 'Vegetarian',
  smoking            VARCHAR(20)  NOT NULL DEFAULT 'No',
  drinking           VARCHAR(20)  NOT NULL DEFAULT 'No',
  about              TEXT NULL,
  updated_at         TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS partner_preferences (
  user_id        BIGINT PRIMARY KEY,
  age_min        TINYINT NOT NULL DEFAULT 21,
  age_max        TINYINT NOT NULL DEFAULT 35,
  height_min     SMALLINT NOT NULL DEFAULT 145,
  height_max     SMALLINT NOT NULL DEFAULT 190,
  religion       VARCHAR(30) NOT NULL DEFAULT '',
  community      VARCHAR(80) NOT NULL DEFAULT '',
  districts      JSON NULL,
  education      VARCHAR(120) NOT NULL DEFAULT '',
  marital_status VARCHAR(30) NOT NULL DEFAULT 'Never married',
  diet           VARCHAR(30) NOT NULL DEFAULT '',
  dosham         VARCHAR(40) NOT NULL DEFAULT '',
  updated_at     TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS shortlists (
  id             BIGINT PRIMARY KEY AUTO_RANDOM,
  user_id        BIGINT NOT NULL,
  target_user_id BIGINT NOT NULL,
  note           VARCHAR(300) NOT NULL DEFAULT '',
  created_at     TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_shortlist (user_id, target_user_id),
  INDEX idx_shortlist_user (user_id)
);

CREATE TABLE IF NOT EXISTS interests (
  id          BIGINT PRIMARY KEY AUTO_RANDOM,
  sender_id   BIGINT NOT NULL,
  receiver_id BIGINT NOT NULL,
  status      ENUM('pending','accepted','declined') NOT NULL DEFAULT 'pending',
  note        VARCHAR(300) NOT NULL DEFAULT '',
  created_at  TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at  TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_interest (sender_id, receiver_id),
  INDEX idx_interest_receiver (receiver_id, status),
  INDEX idx_interest_sender (sender_id, status)
);

CREATE TABLE IF NOT EXISTS conversations (
  id         BIGINT PRIMARY KEY AUTO_RANDOM,
  user_a     BIGINT NOT NULL,
  user_b     BIGINT NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_pair (user_a, user_b),
  INDEX idx_conv_a (user_a),
  INDEX idx_conv_b (user_b)
);

CREATE TABLE IF NOT EXISTS messages (
  id              BIGINT PRIMARY KEY AUTO_RANDOM,
  conversation_id BIGINT NOT NULL,
  sender_id       BIGINT NOT NULL,
  body            TEXT NOT NULL,
  read_at         TIMESTAMP NULL,
  created_at      TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_msg_conv (conversation_id, created_at)
);

CREATE TABLE IF NOT EXISTS blocks (
  id         BIGINT PRIMARY KEY AUTO_RANDOM,
  blocker_id BIGINT NOT NULL,
  blocked_id BIGINT NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_block (blocker_id, blocked_id),
  INDEX idx_blocker (blocker_id)
);

CREATE TABLE IF NOT EXISTS reports (
  id               BIGINT PRIMARY KEY AUTO_RANDOM,
  reporter_id      BIGINT NOT NULL,
  reported_user_id BIGINT NOT NULL,
  reason           VARCHAR(120) NOT NULL,
  note             TEXT NULL,
  status           ENUM('open','resolved','dismissed') NOT NULL DEFAULT 'open',
  handled_by       BIGINT NULL,
  created_at       TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_report_status (status, created_at)
);

CREATE TABLE IF NOT EXISTS notifications (
  id         BIGINT PRIMARY KEY AUTO_RANDOM,
  user_id    BIGINT NOT NULL,
  kind       VARCHAR(30)  NOT NULL,
  title      VARCHAR(150) NOT NULL,
  body       VARCHAR(300) NOT NULL DEFAULT '',
  link       VARCHAR(255) NOT NULL DEFAULT '',
  read_at    TIMESTAMP NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_notif_user (user_id, created_at)
);

CREATE TABLE IF NOT EXISTS orders (
  id                 BIGINT PRIMARY KEY AUTO_RANDOM,
  order_ref          VARCHAR(40) NOT NULL,
  user_id            BIGINT NOT NULL,
  plan_id            VARCHAR(30) NOT NULL,
  months             TINYINT NOT NULL,
  amount_inr         INT NOT NULL,
  coupon_code        VARCHAR(30) NULL,
  status             ENUM('created','success','failed','refunded') NOT NULL DEFAULT 'created',
  gateway_payment_id VARCHAR(120) NULL,
  created_at         TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_order_ref (order_ref),
  INDEX idx_order_user (user_id)
);

CREATE TABLE IF NOT EXISTS subscriptions (
  id             BIGINT PRIMARY KEY AUTO_RANDOM,
  user_id        BIGINT NOT NULL,
  plan_id        VARCHAR(30) NOT NULL,
  contacts_limit INT NOT NULL DEFAULT 0,
  contacts_used  INT NOT NULL DEFAULT 0,
  starts_at      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  expires_at     TIMESTAMP NOT NULL,
  status         ENUM('active','expired','cancelled') NOT NULL DEFAULT 'active',
  INDEX idx_sub_user (user_id, status)
);

CREATE TABLE IF NOT EXISTS profile_edit_requests (
  id           BIGINT PRIMARY KEY AUTO_RANDOM,
  user_id      BIGINT NOT NULL,
  changes_json JSON NOT NULL,
  status       ENUM('pending','approved','rejected') NOT NULL DEFAULT 'pending',
  reason       VARCHAR(200) NULL,
  reviewed_by  BIGINT NULL,
  created_at   TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  reviewed_at  TIMESTAMP NULL,
  INDEX idx_edit_status (status, created_at)
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id          BIGINT PRIMARY KEY AUTO_RANDOM,
  admin_id    BIGINT NOT NULL,
  action      VARCHAR(80) NOT NULL,
  target_type VARCHAR(40) NOT NULL,
  target_id   VARCHAR(64) NOT NULL,
  details     TEXT NULL,
  created_at  TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_audit_time (created_at)
);
