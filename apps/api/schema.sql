-- MySQL 8 / SQLite 演示共用结构；生产 MySQL 使用 InnoDB、utf8mb4。
-- 金额均为分，面积为 0.01 平方米；不使用浮点数参与金额运算。
-- 所有主键、唯一键和业务外键都包含 property_id，阻断跨租户关联。
CREATE TABLE IF NOT EXISTS properties (
 property_id VARCHAR(64) NOT NULL, id VARCHAR(64) NOT NULL, name VARCHAR(120) NOT NULL,
 contact VARCHAR(80) NOT NULL, phone VARCHAR(20) NOT NULL, qualification_url VARCHAR(500) NOT NULL DEFAULT '',
 enabled INTEGER NOT NULL DEFAULT 1, created_at VARCHAR(32) NOT NULL,
 PRIMARY KEY(property_id,id), UNIQUE(property_id), CHECK(property_id=id)
);
CREATE TABLE IF NOT EXISTS merchant_accounts (
 property_id VARCHAR(64) NOT NULL, id VARCHAR(64) NOT NULL, channel VARCHAR(16) NOT NULL,
 merchant_no VARCHAR(100) NOT NULL, app_id VARCHAR(100) NOT NULL, credential_ref VARCHAR(200) NOT NULL,
 PRIMARY KEY(property_id,id), UNIQUE(property_id,channel), UNIQUE(channel,merchant_no),
 FOREIGN KEY(property_id) REFERENCES properties(property_id)
);
CREATE TABLE IF NOT EXISTS roles (
 property_id VARCHAR(64) NOT NULL, id VARCHAR(64) NOT NULL, name VARCHAR(80) NOT NULL,
 permissions TEXT NOT NULL, PRIMARY KEY(property_id,id), FOREIGN KEY(property_id) REFERENCES properties(property_id)
);
CREATE TABLE IF NOT EXISTS users (
 property_id VARCHAR(64) NOT NULL, id VARCHAR(64) NOT NULL, username VARCHAR(80) NOT NULL,
 name VARCHAR(80) NOT NULL, phone VARCHAR(20) NOT NULL DEFAULT '', password_hash VARCHAR(255) NOT NULL,
 kind VARCHAR(16) NOT NULL, role_id VARCHAR(64) NOT NULL, enabled INTEGER NOT NULL DEFAULT 1,
 PRIMARY KEY(property_id,id), UNIQUE(property_id,username), UNIQUE(property_id,phone,kind),
 FOREIGN KEY(property_id,role_id) REFERENCES roles(property_id,id)
);
CREATE TABLE IF NOT EXISTS communities (
 property_id VARCHAR(64) NOT NULL, id VARCHAR(64) NOT NULL, name VARCHAR(120) NOT NULL, address VARCHAR(255) NOT NULL,
 PRIMARY KEY(property_id,id), UNIQUE(property_id,name), FOREIGN KEY(property_id) REFERENCES properties(property_id)
);
CREATE TABLE IF NOT EXISTS buildings (
 property_id VARCHAR(64) NOT NULL, id VARCHAR(64) NOT NULL, community_id VARCHAR(64) NOT NULL,
 name VARCHAR(80) NOT NULL, unit_count INTEGER NOT NULL, PRIMARY KEY(property_id,id),
 UNIQUE(property_id,community_id,name), FOREIGN KEY(property_id,community_id) REFERENCES communities(property_id,id)
);
CREATE TABLE IF NOT EXISTS units (
 property_id VARCHAR(64) NOT NULL, id VARCHAR(64) NOT NULL, building_id VARCHAR(64) NOT NULL, name VARCHAR(80) NOT NULL,
 PRIMARY KEY(property_id,id), UNIQUE(property_id,building_id,name), FOREIGN KEY(property_id,building_id) REFERENCES buildings(property_id,id)
);
CREATE TABLE IF NOT EXISTS houses (
 property_id VARCHAR(64) NOT NULL, id VARCHAR(64) NOT NULL, unit_id VARCHAR(64) NOT NULL,
 room_no VARCHAR(40) NOT NULL, area_hundredths INTEGER NOT NULL, status VARCHAR(16) NOT NULL,
 PRIMARY KEY(property_id,id), UNIQUE(property_id,unit_id,room_no), FOREIGN KEY(property_id,unit_id) REFERENCES units(property_id,id)
);
CREATE TABLE IF NOT EXISTS house_owners (
 property_id VARCHAR(64) NOT NULL, id VARCHAR(64) NOT NULL, house_id VARCHAR(64) NOT NULL,
 name VARCHAR(80) NOT NULL, phone VARCHAR(20) NOT NULL,
 PRIMARY KEY(property_id,id), UNIQUE(property_id,house_id,phone),
 FOREIGN KEY(property_id,house_id) REFERENCES houses(property_id,id)
);
CREATE TABLE IF NOT EXISTS fee_items (
 property_id VARCHAR(64) NOT NULL, id VARCHAR(64) NOT NULL, name VARCHAR(120) NOT NULL,
 cycle VARCHAR(16) NOT NULL, basis VARCHAR(16) NOT NULL, unit_price_cents INTEGER NOT NULL, enabled INTEGER NOT NULL DEFAULT 1,
 PRIMARY KEY(property_id,id), UNIQUE(property_id,name), FOREIGN KEY(property_id) REFERENCES properties(property_id)
);
CREATE TABLE IF NOT EXISTS community_fee_settings (
 property_id VARCHAR(64) NOT NULL, fee_item_id VARCHAR(64) NOT NULL, community_id VARCHAR(64) NOT NULL,
 cycle VARCHAR(16) NOT NULL, basis VARCHAR(16) NOT NULL, unit_price_cents INTEGER NOT NULL,
 enabled INTEGER NOT NULL DEFAULT 1,
 PRIMARY KEY(property_id,fee_item_id,community_id),
 FOREIGN KEY(property_id,fee_item_id) REFERENCES fee_items(property_id,id),
 FOREIGN KEY(property_id,community_id) REFERENCES communities(property_id,id)
);
CREATE TABLE IF NOT EXISTS bills (
 property_id VARCHAR(64) NOT NULL, id VARCHAR(64) NOT NULL, house_id VARCHAR(64) NOT NULL, fee_item_id VARCHAR(64) NOT NULL,
 period VARCHAR(16) NOT NULL, area_hundredths INTEGER NOT NULL, unit_price_cents INTEGER NOT NULL,
 owner_snapshot TEXT NOT NULL, amount_cents INTEGER NOT NULL, late_fee_cents INTEGER NOT NULL DEFAULT 0,
 paid_cents INTEGER NOT NULL DEFAULT 0, refunded_cents INTEGER NOT NULL DEFAULT 0, status VARCHAR(16) NOT NULL,
 due_date VARCHAR(10) NOT NULL, deleted_at VARCHAR(32), created_at VARCHAR(32) NOT NULL,
 PRIMARY KEY(property_id,id), UNIQUE(property_id,house_id,fee_item_id,period),
 FOREIGN KEY(property_id,house_id) REFERENCES houses(property_id,id),
 FOREIGN KEY(property_id,fee_item_id) REFERENCES fee_items(property_id,id),
 CHECK(amount_cents>0 AND paid_cents>=0 AND refunded_cents>=0 AND paid_cents<=amount_cents+late_fee_cents)
);
CREATE TABLE IF NOT EXISTS payments (
 property_id VARCHAR(64) NOT NULL, id VARCHAR(64) NOT NULL, user_id VARCHAR(64) NOT NULL,
 idempotency_key VARCHAR(100) NOT NULL, channel VARCHAR(16) NOT NULL, merchant_no VARCHAR(100) NOT NULL,
 amount_cents INTEGER NOT NULL, status VARCHAR(16) NOT NULL, provider_trade_no VARCHAR(100),
 created_at VARCHAR(32) NOT NULL, expires_at VARCHAR(32) NOT NULL, paid_at VARCHAR(32),
 PRIMARY KEY(property_id,id), UNIQUE(property_id,user_id,idempotency_key), UNIQUE(property_id,channel,provider_trade_no),
 FOREIGN KEY(property_id,user_id) REFERENCES users(property_id,id)
);
CREATE TABLE IF NOT EXISTS payment_items (
 property_id VARCHAR(64) NOT NULL, id VARCHAR(64) NOT NULL, payment_id VARCHAR(64) NOT NULL, bill_id VARCHAR(64) NOT NULL,
 amount_cents INTEGER NOT NULL, PRIMARY KEY(property_id,id), UNIQUE(property_id,payment_id,bill_id),
 FOREIGN KEY(property_id,payment_id) REFERENCES payments(property_id,id), FOREIGN KEY(property_id,bill_id) REFERENCES bills(property_id,id)
);
CREATE TABLE IF NOT EXISTS refunds (
 property_id VARCHAR(64) NOT NULL, id VARCHAR(64) NOT NULL, payment_id VARCHAR(64) NOT NULL,
 bill_id VARCHAR(64) NOT NULL, applicant_id VARCHAR(64) NOT NULL, amount_cents INTEGER NOT NULL,
 reason VARCHAR(500) NOT NULL, status VARCHAR(16) NOT NULL, reviewer_id VARCHAR(64), review_note VARCHAR(500),
 provider_refund_no VARCHAR(100), created_at VARCHAR(32) NOT NULL, completed_at VARCHAR(32),
 PRIMARY KEY(property_id,id), FOREIGN KEY(property_id,payment_id) REFERENCES payments(property_id,id),
 FOREIGN KEY(property_id,bill_id) REFERENCES bills(property_id,id), FOREIGN KEY(property_id,applicant_id) REFERENCES users(property_id,id),
 FOREIGN KEY(property_id,reviewer_id) REFERENCES users(property_id,id)
);
CREATE TABLE IF NOT EXISTS audit_logs (
 property_id VARCHAR(64) NOT NULL, id VARCHAR(64) NOT NULL, actor_id VARCHAR(64) NOT NULL,
 action VARCHAR(100) NOT NULL, entity_id VARCHAR(64) NOT NULL, before_json TEXT NOT NULL, after_json TEXT NOT NULL,
 created_at VARCHAR(32) NOT NULL, PRIMARY KEY(property_id,id), FOREIGN KEY(property_id) REFERENCES properties(property_id)
);
CREATE INDEX idx_bills_status ON bills(property_id,status,due_date);
CREATE INDEX idx_owners_phone ON house_owners(property_id,phone);
CREATE INDEX idx_payments_status ON payments(property_id,status,expires_at);
CREATE INDEX idx_refunds_status ON refunds(property_id,status,created_at);
CREATE INDEX idx_audit_time ON audit_logs(property_id,created_at);
