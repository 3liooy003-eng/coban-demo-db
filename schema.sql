-- الوافي للعود والطيب والبخور: قاعدة البيانات
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  pass_hash TEXT NOT NULL,
  salt TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'staff' CHECK (role IN ('super','admin','staff')),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS login_attempts (
  ip TEXT NOT NULL,
  at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_login_ip ON login_attempts(ip, at);

CREATE TABLE IF NOT EXISTS products (
  id TEXT PRIMARY KEY,
  cat TEXT NOT NULL,
  name TEXT NOT NULL,
  sub TEXT NOT NULL DEFAULT '',
  art TEXT NOT NULL DEFAULT 'bottle',
  style TEXT NOT NULL DEFAULT '{}',
  sizes TEXT NOT NULL DEFAULT '[]',
  image TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  sort INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS areas (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  fee REAL NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT UNIQUE,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  customer_name TEXT NOT NULL,
  phone TEXT NOT NULL,
  area_id INTEGER,
  area_name TEXT NOT NULL,
  address TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  items TEXT NOT NULL,
  subtotal REAL NOT NULL,
  delivery REAL NOT NULL,
  total REAL NOT NULL,
  payment TEXT NOT NULL CHECK (payment IN ('iban','cod')),
  payment_status TEXT NOT NULL DEFAULT 'unpaid' CHECK (payment_status IN ('unpaid','review','paid')),
  receipt TEXT,
  status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new','confirmed','preparing','out','delivered','cancelled')),
  updated_by TEXT,
  updated_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status, id);

-- بيانات أولية (تقدر تعدّلها من صفحة الأدمن)
INSERT OR IGNORE INTO settings (key, value) VALUES
  ('store_name','الوافي للعود والطيب والبخور'),
  ('whatsapp',''),
  ('bank_name',''),
  ('account_name',''),
  ('iban',''),
  ('benefit_number',''),
  ('free_over','30'),
  ('iban_enabled','1'),
  ('cod_enabled','1');

INSERT INTO areas (name, fee) SELECT * FROM (VALUES
  ('المنامة',1.5),('المحرق',1.5),('مدينة عيسى',1.5),('الرفاع',2),('مدينة حمد',2),('سترة',2),('البديع',2),('عالي',2)
) WHERE NOT EXISTS (SELECT 1 FROM areas);

INSERT OR IGNORE INTO products (id,cat,name,sub,art,style,sizes,sort) VALUES
 ('dk','دهن العود','دهن العود الكمبودي','معتّق سنتين','bottle','{"liq":["#3a1606","#b5651d","#2a0f04"],"cap":"#0a0a0a"}','[["٣ مل",25],["٦ مل",48],["١٢ مل",90]]',1),
 ('dh','دهن العود','دهن العود الهندي','عميق وجلدي','bottle','{"liq":["#1f0b04","#6e3311","#140602"],"cap":"#0a0a0a"}','[["٣ مل",30],["٦ مل",58]]',2),
 ('dr','دهن العود','دهن العود بالورد','عود كمبودي مع ورد الطائف','bottle','{"liq":["#3a0c0c","#9c3b2a","#240606"],"cap":"#b89a5e"}','[["٦ مل",40],["١٢ مل",75]]',3),
 ('ck','العود','عود كمبودي ملكي','حلو ويثبت في المجلس','wood','{"tone":"#6b3a1f"}','[["نص تولة",12],["تولة",22]]',4),
 ('ch','العود','عود هندي آسامي','ثقيل بطابع قديم','wood','{"tone":"#2e1a10"}','[["نص تولة",15],["تولة",28]]',5),
 ('cm','العود','عود ماليزي','ناعم للاستخدام اليومي','wood','{"tone":"#9a6a3a"}','[["تولة",6],["ربع كيلو",95]]',6),
 ('bk','البخور','معمول العود','بدهن العود والورد','jar','{}','[["١٠٠ غم",15]]',7),
 ('mb','المباخر','مبخرة سوداء مطفية','سيراميك ونحاس','burner','{}','[["قطعة",32]]',8);
