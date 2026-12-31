-- 缺少小区配置时沿用物业统一标准；独立记录避免修改既有收费项目及账单。
CREATE TABLE IF NOT EXISTS community_fee_settings (
 property_id VARCHAR(64) NOT NULL, fee_item_id VARCHAR(64) NOT NULL, community_id VARCHAR(64) NOT NULL,
 cycle VARCHAR(16) NOT NULL, basis VARCHAR(16) NOT NULL, unit_price_cents INTEGER NOT NULL,
 enabled INTEGER NOT NULL DEFAULT 1,
 PRIMARY KEY(property_id,fee_item_id,community_id),
 FOREIGN KEY(property_id,fee_item_id) REFERENCES fee_items(property_id,id),
 FOREIGN KEY(property_id,community_id) REFERENCES communities(property_id,id)
);
