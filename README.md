# SafeCircle AI

Production-grade **Emergency SOS Safety, Groq-Powered Distress Intelligence, Volunteer Dispatch, Safe Routing, and Incident Management** platform.

---

## Architecture Overview

```text
SafeCircle/
├── client/                  # React 18 + TypeScript + Vite + Tailwind + Leaflet PWA
│   ├── src/components/      # SafetyMap, AiDetectionPanel, SosTimeline, AppShell
│   ├── src/context/         # AuthContext (JWT + rotating refresh tokens)
│   ├── src/lib/             # API client (offline queue), AudioWorklet PCM windowing, WebSocket client
│   └── src/pages/           # AuthPage, UserPortal, VolunteerPortal, AdminPortal, ContactTrackPage
├── server/                  # Node.js + TypeScript + Express + ws WebSockets + SQLite/PostGIS
│   ├── src/db/              # Normalized schema, auto-migrations, PostgreSQL+PostGIS SQL & adapter
│   ├── src/middleware/      # JWT auth, RBAC guards, rate limiters
│   ├── src/routes/          # auth, user, sos, ai, location, volunteer, admin, signed files, webhooks
│   ├── src/services/        # Groq intelligence layer, SignalFusionEngine, KinematicsClassifier, SpatialRiskEngine, RouteOptimizer, NotificationAdapters, StorageAdapter, RedisService
│   └── tests/               # Security, engine, and end-to-end integration tests (node:test)
└── scripts/dev.mjs          # Unified dev runner for backend + frontend
```

### Intelligence & Algorithmic Engines
- **Groq Intelligence Layer (`server/src/services/groqService.ts`):** Structured JSON classification (`NORMAL`, `HELP_REQUEST`, `DISTRESS`, `SCREAM`, `EMERGENCY`), Whisper audio transcription, route advisory synthesis, and incident commander briefings with deduplication, timeouts, and exponential backoff.
- **`SignalFusionEngine` (`sc-signal-fusion-v2.1`):** Fuses Groq semantic output with acoustic spectral telemetry vectors (`rmsEnergy`, `peakFrequencyHz`, `zeroCrossingRate`, `spectralFlux`) into calibrated `fusionScore` and rationale outputs.
- **`KinematicsClassifier` (`sc-kinematics-v2.1`):** Evaluates 5-second IMU ring-buffer vectors (`peakG`, `minG`, `gyroPeakRadS`, `postImpactImmobilitySec`).
- **`SpatialRiskEngine` (`sc-spatial-risk-v2.1`) & `RouteOptimizer` (`sc-route-optimizer-v2.1`):** Computes multi-factor `routeIndex` exposure scores across corridors and ranks candidate routes against `OpenRouteService` avoidance polygons.

---

## Demo Accounts (Seeded for Hyderabad / Vijayawada, India)

| Portal | Email | Password | Notes |
| --- | --- | --- | --- |
| **User** | `maya@safecircle.ai` | `User@1234` | Cancel PIN: `1234` · 3 trusted contacts |
| **Volunteer (Verified)** | `elena@safecircle.ai` | `Volunteer@1234` | Approved · Available (`FIRST_AID`, `RESCUE`) |
| **Volunteer (Pending)** | `priya@safecircle.ai` | `Volunteer@1234` | Pending Admin KYC approval (dispatch locked) |
| **Admin Ops** | `admin@safecircle.ai` | `Admin@1234` | Live Ops, KYC Queue, Incidents, Briefings, Audit Logs |
| **Public Contact Tracker** | `/track/track-arjun-live-demo` | *(Token-scoped)* | Live map + timeline without login |

---

## Quick Start

```bash
npm run install:all
npm run seed -- --force   # optional clean re-seed
npm run dev               # API :4000 · Client :5173 · WS :4000/ws
```

---

## Key Environment Variables (`server/.env.example`)

- **Intelligence:** `GROQ_API_KEY`, `GROQ_MODEL`, `GROQ_AUDIO_MODEL`, `GROQ_TIMEOUT_MS`, `GROQ_MAX_RETRIES`, `AI_COOLDOWN_MS`
- **Notifications (Phase 1):** `RESEND_API_KEY`, `RESEND_WEBHOOK_SECRET`, `MSG91_AUTH_KEY`, `MSG91_TEMPLATE_ID`, `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_PHONE_NUMBER`, `FIREBASE_*`, `VAPID_*`
- **Routing & Geocoding (Phase 2):** `ORS_API_KEY`, `LOCATIONIQ_API_KEY`, `NOMINATIM_BASE_URL`
- **KYC Storage (Phase 3):** `STORAGE_PROVIDER=r2|s3|local`, `S3_BUCKET`, `S3_ENDPOINT`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`
- **Data & Realtime (Phase 5):** `DATABASE_URL` (`server/src/db/postgres_postgis.sql`), `REDIS_URL`, `REDIS_CHANNEL=safecircle:events`

---

## Verification

```bash
npm test       # Unit, security, engine & API integration tests
npm run build  # Type-check & build server + client
```
"# Safe-Circle" 
