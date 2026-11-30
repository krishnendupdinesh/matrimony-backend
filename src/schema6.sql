-- Run with: npm run migrate (safe to run again, only creates what is missing)
-- Live realtime chat schema (conversations, messages, delivery/seen tracking, user presence)

CREATE TABLE IF NOT EXISTS conversations (
  id              BIGINT PRIMARY KEY AUTO_RANDOM,
  user_a          BIGINT NOT NULL,
  user_b          BIGINT NOT NULL,
  last_message_id BIGINT NULL,
  last_message_at TIMESTAMP NULL,
  created_at      TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_pair (user_a, user_b),
  INDEX idx_conv_a (user_a),
  INDEX idx_conv_b (user_b),
  INDEX idx_conv_last_msg (last_message_at)
);

CREATE TABLE IF NOT EXISTS messages (
  id              BIGINT PRIMARY KEY AUTO_RANDOM,
  conversation_id BIGINT NOT NULL,
  sender_id       BIGINT NOT NULL,
  receiver_id     BIGINT NULL,
  body            TEXT NOT NULL,
  status          ENUM('sent','delivered','seen') NOT NULL DEFAULT 'sent',
  read_at         TIMESTAMP NULL,
  delivered_at    TIMESTAMP NULL,
  seen_at         TIMESTAMP NULL,
  created_at      TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_msg_conv (conversation_id, created_at),
  INDEX idx_msg_receiver_status (receiver_id, status)
);
