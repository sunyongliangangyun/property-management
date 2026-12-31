-- 现场收现独立台账；不伪造微信/支付宝交易及其原路退款记录。
CREATE TABLE IF NOT EXISTS cash_receipts (
 property_id VARCHAR(64) NOT NULL, id VARCHAR(64) NOT NULL,
 bill_id VARCHAR(64) NOT NULL, collector_id VARCHAR(64) NOT NULL,
 idempotency_key VARCHAR(100) NOT NULL, method VARCHAR(16) NOT NULL,
 settlement VARCHAR(16) NOT NULL, amount_cents INTEGER NOT NULL,
 note VARCHAR(500) NOT NULL, paid_at VARCHAR(32) NOT NULL,
 PRIMARY KEY(property_id,id), UNIQUE(property_id,collector_id,idempotency_key),
 FOREIGN KEY(property_id,bill_id) REFERENCES bills(property_id,id),
 FOREIGN KEY(property_id,collector_id) REFERENCES users(property_id,id),
 CHECK(method='cash'), CHECK(settlement IN ('full','partial')), CHECK(amount_cents>0)
);
