-- SafeCircle AI — Production PostgreSQL + PostGIS Schema & Spatial Indexes
-- Run with: psql "$DATABASE_URL" -f server/src/db/postgres_postgis.sql

CREATE EXTENSION IF NOT EXISTS postgis;
CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT UNIQUE NOT NULL,
  phone TEXT NOT NULL,
  full_name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('USER', 'VOLUNTEER', 'ADMIN')),
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'SUSPENDED')),
  medical_notes TEXT DEFAULT '',
  safety_notes TEXT DEFAULT '',
  cancel_pin_hash TEXT,
  permissions_json JSONB NOT NULL DEFAULT '{"location":false,"microphone":false,"motion":false,"notifications":true}',
  last_location GEOGRAPHY(POINT, 4326),
  last_accuracy DOUBLE PRECISION,
  last_location_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_users_role_status ON users(role, status);
CREATE INDEX IF NOT EXISTS idx_users_last_location_gist ON users USING GIST(last_location);

CREATE TABLE IF NOT EXISTS refresh_tokens (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT UNIQUE NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  replaced_by_id UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS push_tokens (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  platform TEXT NOT NULL CHECK (platform IN ('FCM_ANDROID','FCM_IOS','FCM_WEB','WEB_PUSH')),
  token TEXT NOT NULL,
  subscription_json JSONB,
  device_label TEXT DEFAULT '',
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(user_id, token)
);

CREATE TABLE IF NOT EXISTS emergency_contacts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  linked_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  relationship TEXT NOT NULL,
  phone TEXT NOT NULL,
  email TEXT DEFAULT '',
  priority INT NOT NULL DEFAULT 1,
  channel TEXT NOT NULL DEFAULT 'SMS' CHECK (channel IN ('PUSH','SMS','EMAIL','IN_APP','WHATSAPP')),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  access_token TEXT UNIQUE NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS volunteer_profiles (
  user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  address_line TEXT DEFAULT '',
  city TEXT DEFAULT '',
  state TEXT DEFAULT '',
  postal_code TEXT DEFAULT '',
  gov_id_last4 TEXT DEFAULT '',
  id_doc_path TEXT,
  address_proof_path TEXT,
  profile_photo_path TEXT,
  service_types_json JSONB NOT NULL DEFAULT '[]',
  availability TEXT NOT NULL DEFAULT 'OFFLINE' CHECK (availability IN ('AVAILABLE','BUSY','OFFLINE')),
  verification_status TEXT NOT NULL DEFAULT 'UNSUBMITTED' CHECK (verification_status IN ('UNSUBMITTED','PENDING','APPROVED','REJECTED','SUSPENDED')),
  rejection_reason TEXT,
  verified_by_admin_id UUID REFERENCES users(id) ON DELETE SET NULL,
  verified_at TIMESTAMPTZ,
  bio TEXT DEFAULT '',
  rating DOUBLE PRECISION NOT NULL DEFAULT 5.0,
  completed_assists INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS sos_alerts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  client_idempotency_key TEXT UNIQUE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  trigger_type TEXT NOT NULL,
  status TEXT NOT NULL,
  share_token TEXT UNIQUE NOT NULL,
  location GEOGRAPHY(POINT, 4326) NOT NULL,
  accuracy DOUBLE PRECISION DEFAULT 15,
  address_label TEXT DEFAULT '',
  note TEXT DEFAULT '',
  is_auto_triggered BOOLEAN NOT NULL DEFAULT FALSE,
  assigned_volunteer_id UUID REFERENCES users(id) ON DELETE SET NULL,
  triggered_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  acknowledged_at TIMESTAMPTZ,
  resolved_at TIMESTAMPTZ,
  cancelled_at TIMESTAMPTZ,
  resolution_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_sos_location_gist ON sos_alerts USING GIST(location);
CREATE INDEX IF NOT EXISTS idx_sos_status ON sos_alerts(status, triggered_at DESC);

CREATE TABLE IF NOT EXISTS alert_deliveries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  sos_alert_id UUID NOT NULL REFERENCES sos_alerts(id) ON DELETE CASCADE,
  recipient_type TEXT NOT NULL,
  recipient_id TEXT NOT NULL,
  recipient_label TEXT NOT NULL,
  channel TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('QUEUED','SENT','DELIVERED','FAILED')),
  provider TEXT NOT NULL DEFAULT 'local-queue',
  external_message_id TEXT,
  attempts INT NOT NULL DEFAULT 0,
  payload_summary TEXT NOT NULL,
  error_message TEXT,
  sent_at TIMESTAMPTZ,
  delivered_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_deliveries_external ON alert_deliveries(external_message_id);

CREATE TABLE IF NOT EXISTS risk_zones (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  center GEOGRAPHY(POINT, 4326) NOT NULL,
  radius_meters DOUBLE PRECISION NOT NULL,
  risk_level TEXT NOT NULL CHECK (risk_level IN ('LOW','MEDIUM','HIGH')),
  base_score DOUBLE PRECISION NOT NULL,
  lighting_score DOUBLE PRECISION NOT NULL,
  incident_density DOUBLE PRECISION NOT NULL,
  description TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_risk_zones_center_gist ON risk_zones USING GIST(center);

CREATE TABLE IF NOT EXISTS audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_user_id UUID,
  actor_role TEXT NOT NULL,
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT,
  details_json JSONB NOT NULL DEFAULT '{}',
  ip_address TEXT DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
