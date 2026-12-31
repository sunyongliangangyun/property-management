-- 仅新增业主授权身份和住宅绑定，不改动或清空现有档案、账单及交易。
-- 全局授权身份归属平台目录；住宅绑定及账务账号仍归各自物业。
CREATE TABLE IF NOT EXISTS owner_identities (
 property_id VARCHAR(64) NOT NULL, id VARCHAR(64) NOT NULL,
 provider VARCHAR(16) NOT NULL, app_id VARCHAR(100) NOT NULL, open_id VARCHAR(128) NOT NULL,
 name VARCHAR(80) NOT NULL, verified_phone VARCHAR(20) NOT NULL,
 enabled INTEGER NOT NULL DEFAULT 1, created_at VARCHAR(32) NOT NULL,
 PRIMARY KEY(property_id,id), UNIQUE(property_id,provider,app_id,open_id),
 FOREIGN KEY(property_id) REFERENCES properties(property_id), CHECK(property_id='platform')
);
CREATE TABLE IF NOT EXISTS residence_bindings (
 property_id VARCHAR(64) NOT NULL, id VARCHAR(64) NOT NULL,
 identity_property_id VARCHAR(64) NOT NULL DEFAULT 'platform', identity_id VARCHAR(64) NOT NULL,
 house_id VARCHAR(64) NOT NULL, user_id VARCHAR(64), applicant_name VARCHAR(80) NOT NULL,
 verified_phone VARCHAR(20) NOT NULL, status VARCHAR(16) NOT NULL,
 verification_method VARCHAR(24) NOT NULL, reviewer_id VARCHAR(64), review_note VARCHAR(500),
 created_at VARCHAR(32) NOT NULL, reviewed_at VARCHAR(32),
 PRIMARY KEY(property_id,id), UNIQUE(property_id,identity_id,house_id),
 FOREIGN KEY(identity_property_id,identity_id) REFERENCES owner_identities(property_id,id),
 FOREIGN KEY(property_id,house_id) REFERENCES houses(property_id,id),
 FOREIGN KEY(property_id,user_id) REFERENCES users(property_id,id),
 FOREIGN KEY(property_id,reviewer_id) REFERENCES users(property_id,id),
 CHECK(identity_property_id='platform'), CHECK(status IN ('pending','approved','rejected'))
);
