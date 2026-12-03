CREATE TABLE inquiries (
  id TEXT PRIMARY KEY NOT NULL,
  firm_name TEXT NOT NULL,
  email TEXT NOT NULL,
  firm_url TEXT NOT NULL,
  plan_interest TEXT NOT NULL,
  message TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  notification_status TEXT NOT NULL DEFAULT 'pending'
    CHECK (notification_status IN ('pending', 'accepted', 'failed')),
  resend_id TEXT
);
