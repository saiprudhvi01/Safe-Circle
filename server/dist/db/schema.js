export const SCHEMA_SQL = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT UNIQUE NOT NULL,
  phone TEXT NOT NULL,
  full_name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('USER', 'VOLUNTEER', 'ADMIN')),
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'SUSPENDED')),
  medical_notes TEXT DEFAULT '',
  safety_notes TEXT DEFAULT '',
  cancel_pin_hash TEXT,
  permissions_json TEXT NOT NULL DEFAULT '{"location":false,"microphone":false,"motion":false,"notifications":true}',
  last_lat REAL,
  last_lng REAL,
  last_accuracy REAL,
  last_location_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_users_role_status ON users(role, status);
CREATE INDEX IF NOT EXISTS idx_users_location ON users(last_lat, last_lng);

CREATE TABLE IF NOT EXISTS refresh_tokens (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  token_hash TEXT UNIQUE NOT NULL,
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  replaced_by_id TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_refresh_user ON refresh_tokens(user_id);

CREATE TABLE IF NOT EXISTS emergency_contacts (
  id TEXT PRIMARY KEY,
  owner_user_id TEXT NOT NULL,
  linked_user_id TEXT,
  name TEXT NOT NULL,
  relationship TEXT NOT NULL,
  phone TEXT NOT NULL,
  email TEXT DEFAULT '',
  priority INTEGER NOT NULL DEFAULT 1,
  channel TEXT NOT NULL DEFAULT 'SMS' CHECK (channel IN ('PUSH', 'SMS', 'EMAIL', 'IN_APP')),
  is_active INTEGER NOT NULL DEFAULT 1,
  access_token TEXT UNIQUE NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (owner_user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (linked_user_id) REFERENCES users(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_contacts_owner ON emergency_contacts(owner_user_id, priority);

CREATE TABLE IF NOT EXISTS volunteer_profiles (
  user_id TEXT PRIMARY KEY,
  address_line TEXT DEFAULT '',
  city TEXT DEFAULT '',
  state TEXT DEFAULT '',
  postal_code TEXT DEFAULT '',
  gov_id_last4 TEXT DEFAULT '',
  id_doc_path TEXT,
  address_proof_path TEXT,
  profile_photo_path TEXT,
  service_types_json TEXT NOT NULL DEFAULT '[]',
  availability TEXT NOT NULL DEFAULT 'OFFLINE' CHECK (availability IN ('AVAILABLE', 'BUSY', 'OFFLINE')),
  verification_status TEXT NOT NULL DEFAULT 'UNSUBMITTED' CHECK (verification_status IN ('UNSUBMITTED', 'PENDING', 'APPROVED', 'REJECTED', 'SUSPENDED')),
  rejection_reason TEXT,
  verified_by_admin_id TEXT,
  verified_at TEXT,
  bio TEXT DEFAULT '',
  rating REAL NOT NULL DEFAULT 5.0,
  completed_assists INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (verified_by_admin_id) REFERENCES users(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_volunteer_status ON volunteer_profiles(verification_status, availability);

CREATE TABLE IF NOT EXISTS sos_alerts (
  id TEXT PRIMARY KEY,
  client_idempotency_key TEXT UNIQUE,
  user_id TEXT NOT NULL,
  trigger_type TEXT NOT NULL CHECK (trigger_type IN ('ONE_TAP','VOICE_COMMAND','AI_SCREAM','AI_DISTRESS','AI_HELP_REQUEST','FALL_DETECTED','AUTO_ESCALATED')),
  status TEXT NOT NULL CHECK (status IN ('TRIGGERED','NOTIFIED','DISPATCHED','ACCEPTED','EN_ROUTE','ON_SCENE','RESOLVED','CANCELLED','SAFE_CONFIRMED')),
  share_token TEXT UNIQUE NOT NULL,
  latitude REAL NOT NULL,
  longitude REAL NOT NULL,
  accuracy REAL DEFAULT 15,
  address_label TEXT DEFAULT '',
  note TEXT DEFAULT '',
  voice_transcript TEXT DEFAULT '',
  is_auto_triggered INTEGER NOT NULL DEFAULT 0,
  assigned_volunteer_id TEXT,
  triggered_at TEXT NOT NULL,
  acknowledged_at TEXT,
  resolved_at TEXT,
  cancelled_at TEXT,
  resolution_reason TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (assigned_volunteer_id) REFERENCES users(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_sos_user ON sos_alerts(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sos_status ON sos_alerts(status, triggered_at DESC);
CREATE INDEX IF NOT EXISTS idx_sos_coords ON sos_alerts(latitude, longitude);

CREATE TABLE IF NOT EXISTS location_pings (
  id TEXT PRIMARY KEY,
  sos_alert_id TEXT,
  user_id TEXT NOT NULL,
  latitude REAL NOT NULL,
  longitude REAL NOT NULL,
  accuracy REAL DEFAULT 15,
  heading REAL,
  speed REAL,
  source TEXT NOT NULL DEFAULT 'GPS' CHECK (source IN ('GPS','MANUAL','SIMULATED','OFFLINE_SYNC')),
  recorded_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY (sos_alert_id) REFERENCES sos_alerts(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_pings_sos ON location_pings(sos_alert_id, recorded_at DESC);

CREATE TABLE IF NOT EXISTS ai_detection_events (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  sos_alert_id TEXT,
  event_type TEXT NOT NULL CHECK (event_type IN ('SCREAM','DISTRESS_SOUND','HELP_REQUEST','VOICE_COMMAND','FALL','NORMAL_ACTIVITY')),
  detection_status TEXT NOT NULL CHECK (detection_status IN ('IDLE','MONITORING','SUSPECTED','CONFIRMED','FALSE_ALARM','ESCALATED')),
  classification_label TEXT NOT NULL,
  confidence REAL NOT NULL,
  model_version TEXT NOT NULL,
  threshold_used REAL NOT NULL,
  raw_features_json TEXT NOT NULL DEFAULT '{}',
  is_false_alarm INTEGER NOT NULL DEFAULT 0,
  user_feedback TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (sos_alert_id) REFERENCES sos_alerts(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_ai_user ON ai_detection_events(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ai_sos ON ai_detection_events(sos_alert_id);

CREATE TABLE IF NOT EXISTS volunteer_dispatches (
  id TEXT PRIMARY KEY,
  sos_alert_id TEXT NOT NULL,
  volunteer_user_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('NOTIFIED','ACCEPTED','DECLINED','EN_ROUTE','ON_SCENE','ASSISTED','COMPLETED','RELEASED')),
  distance_km REAL NOT NULL,
  eta_minutes INTEGER NOT NULL,
  decline_reason TEXT,
  notes TEXT DEFAULT '',
  notified_at TEXT NOT NULL,
  responded_at TEXT,
  en_route_at TEXT,
  arrived_at TEXT,
  completed_at TEXT,
  updated_at TEXT NOT NULL,
  UNIQUE(sos_alert_id, volunteer_user_id),
  FOREIGN KEY (sos_alert_id) REFERENCES sos_alerts(id) ON DELETE CASCADE,
  FOREIGN KEY (volunteer_user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_dispatch_volunteer ON volunteer_dispatches(volunteer_user_id, status);
CREATE INDEX IF NOT EXISTS idx_dispatch_sos ON volunteer_dispatches(sos_alert_id, status);

CREATE TABLE IF NOT EXISTS alert_deliveries (
  id TEXT PRIMARY KEY,
  sos_alert_id TEXT NOT NULL,
  recipient_type TEXT NOT NULL CHECK (recipient_type IN ('CONTACT','VOLUNTEER','ADMIN','USER')),
  recipient_id TEXT NOT NULL,
  recipient_label TEXT NOT NULL,
  channel TEXT NOT NULL CHECK (channel IN ('PUSH','SMS','EMAIL','IN_APP','WHATSAPP')),
  status TEXT NOT NULL CHECK (status IN ('QUEUED','SENT','DELIVERED','FAILED')),
  provider TEXT NOT NULL DEFAULT 'local-queue',
  external_message_id TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  payload_summary TEXT NOT NULL,
  error_message TEXT,
  sent_at TEXT,
  delivered_at TEXT,
  read_at TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (sos_alert_id) REFERENCES sos_alerts(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_deliveries_sos ON alert_deliveries(sos_alert_id, created_at DESC);

CREATE TABLE IF NOT EXISTS push_tokens (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  platform TEXT NOT NULL CHECK (platform IN ('FCM_ANDROID','FCM_IOS','FCM_WEB','WEB_PUSH')),
  token TEXT NOT NULL,
  subscription_json TEXT,
  device_label TEXT DEFAULT '',
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(user_id, token),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_push_tokens_user ON push_tokens(user_id, is_active);

CREATE TABLE IF NOT EXISTS incidents (
  id TEXT PRIMARY KEY,
  sos_alert_id TEXT UNIQUE NOT NULL,
  user_id TEXT NOT NULL,
  assigned_volunteer_id TEXT,
  status TEXT NOT NULL CHECK (status IN ('OPEN','ACKNOWLEDGED','IN_PROGRESS','RESOLVED','FALSE_ALARM','CANCELLED')),
  severity TEXT NOT NULL DEFAULT 'HIGH' CHECK (severity IN ('LOW','MEDIUM','HIGH','CRITICAL')),
  summary TEXT NOT NULL,
  admin_notes TEXT DEFAULT '',
  resolution_summary TEXT DEFAULT '',
  opened_at TEXT NOT NULL,
  resolved_at TEXT,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (sos_alert_id) REFERENCES sos_alerts(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (assigned_volunteer_id) REFERENCES users(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_incidents_status ON incidents(status, opened_at DESC);

CREATE TABLE IF NOT EXISTS incident_timeline (
  id TEXT PRIMARY KEY,
  incident_id TEXT NOT NULL,
  sos_alert_id TEXT NOT NULL,
  actor_user_id TEXT,
  actor_role TEXT NOT NULL,
  event_type TEXT NOT NULL,
  message TEXT NOT NULL,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  FOREIGN KEY (incident_id) REFERENCES incidents(id) ON DELETE CASCADE,
  FOREIGN KEY (sos_alert_id) REFERENCES sos_alerts(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_timeline_incident ON incident_timeline(incident_id, created_at ASC);

CREATE TABLE IF NOT EXISTS risk_zones (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  center_lat REAL NOT NULL,
  center_lng REAL NOT NULL,
  radius_meters REAL NOT NULL,
  risk_level TEXT NOT NULL CHECK (risk_level IN ('LOW','MEDIUM','HIGH')),
  base_score REAL NOT NULL,
  lighting_score REAL NOT NULL,
  incident_density REAL NOT NULL,
  description TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id TEXT PRIMARY KEY,
  actor_user_id TEXT,
  actor_role TEXT NOT NULL,
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT,
  details_json TEXT NOT NULL DEFAULT '{}',
  ip_address TEXT DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_audit_entity ON audit_logs(entity_type, entity_id);
CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_logs(created_at DESC);
`;
//# sourceMappingURL=schema.js.map