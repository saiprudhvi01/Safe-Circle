import bcrypt from 'bcryptjs';
import { v4 as uuidv4 } from 'uuid';
import { config } from '../config.js';
import { getDb } from './index.js';
import { ensureDemoKycFile } from '../services/storageService.js';

export function seedDatabase(options: { force?: boolean } = {}): { seeded: boolean; message: string } {
  const db = getDb();
  const existing = db.prepare('SELECT COUNT(*) AS count FROM users').get() as { count: number };

  if (existing.count > 0 && !options.force) {
    return { seeded: false, message: 'Database already seeded.' };
  }

  if (options.force) {
    db.exec(`
      DELETE FROM audit_logs;
      DELETE FROM incident_timeline;
      DELETE FROM incidents;
      DELETE FROM alert_deliveries;
      DELETE FROM push_tokens;
      DELETE FROM volunteer_dispatches;
      DELETE FROM ai_detection_events;
      DELETE FROM location_pings;
      DELETE FROM sos_alerts;
      DELETE FROM emergency_contacts;
      DELETE FROM volunteer_profiles;
      DELETE FROM refresh_tokens;
      DELETE FROM risk_zones;
      DELETE FROM users;
    `);
  }

  const now = new Date();
  const ago = (minutes: number) => new Date(now.getTime() - minutes * 60_000).toISOString();

  const adminId = 'usr-admin-1';
  const mayaId = 'usr-maya-1';
  const arjunId = 'usr-arjun-1';
  const elenaId = 'vol-elena-1';
  const marcusId = 'vol-marcus-1';
  const priyaId = 'vol-priya-1';

  const insertUser = db.prepare(`
    INSERT INTO users (
      id, email, phone, full_name, password_hash, role, status,
      medical_notes, safety_notes, cancel_pin_hash, permissions_json,
      last_lat, last_lng, last_accuracy, last_location_at, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const pinHash = bcrypt.hashSync('1234', 10);

  // Localized for India — Hyderabad (Banjara Hills / Jubilee Hills / Hitech City / Secunderabad) & Vijayawada
  insertUser.run(
    adminId,
    'admin@safecircle.ai',
    '+919848010100',
    'Sarah Chen (Ops Admin)',
    bcrypt.hashSync('Admin@1234', 10),
    'ADMIN',
    'ACTIVE',
    '',
    'Incident Commander — Telangana & AP Desk',
    pinHash,
    JSON.stringify({ location: true, microphone: false, motion: false, notifications: true }),
    17.4239,
    78.4738,
    10,
    ago(2),
    ago(43200),
    ago(2)
  );

  insertUser.run(
    mayaId,
    'maya@safecircle.ai',
    '+919848010142',
    'Maya Lin',
    bcrypt.hashSync('User@1234', 10),
    'USER',
    'ACTIVE',
    'Mild asthma (inhaler in backpack). Blood group: O+.',
    'Commutes via Banjara Hills Road No. 12 & Jubilee Hills Metro.',
    pinHash,
    JSON.stringify({ location: true, microphone: true, motion: true, notifications: true }),
    17.4126,
    78.4483,
    8,
    ago(1),
    ago(20000),
    ago(1)
  );

  insertUser.run(
    arjunId,
    'arjun@safecircle.ai',
    '+919848010188',
    'Arjun Mehta',
    bcrypt.hashSync('User@1234', 10),
    'USER',
    'ACTIVE',
    'No known allergies.',
    'Regularly travels between Begumpet, Secunderabad, and HITEC City.',
    pinHash,
    JSON.stringify({ location: true, microphone: true, motion: true, notifications: true }),
    17.4375,
    78.4482,
    12,
    ago(3),
    ago(15000),
    ago(3)
  );

  insertUser.run(
    elenaId,
    'elena@safecircle.ai',
    '+919848010211',
    'Elena Rostova',
    bcrypt.hashSync('Volunteer@1234', 10),
    'VOLUNTEER',
    'ACTIVE',
    'EMT-B certified responder',
    'Equipped with trauma & first aid kit.',
    null,
    JSON.stringify({ location: true, microphone: false, motion: false, notifications: true }),
    17.4202,
    78.4561,
    7,
    ago(1),
    ago(30000),
    ago(1)
  );

  insertUser.run(
    marcusId,
    'marcus@safecircle.ai',
    '+919848010224',
    'Marcus Vance',
    bcrypt.hashSync('Volunteer@1234', 10),
    'VOLUNTEER',
    'ACTIVE',
    'CPR certified',
    'Verified SUV available for safe-ride extraction.',
    null,
    JSON.stringify({ location: true, microphone: false, motion: false, notifications: true }),
    17.4058,
    78.4412,
    10,
    ago(2),
    ago(25000),
    ago(2)
  );

  insertUser.run(
    priyaId,
    'priya@safecircle.ai',
    '+919848010259',
    'Priya Nair',
    bcrypt.hashSync('Volunteer@1234', 10),
    'VOLUNTEER',
    'ACTIVE',
    'Registered Nurse (RN)',
    'Applying for evening shift community response in Vijayawada/Hyderabad.',
    null,
    JSON.stringify({ location: true, microphone: false, motion: false, notifications: true }),
    16.5062,
    80.648,
    14,
    ago(20),
    ago(180),
    ago(20)
  );

  // Only generate demo SVG KYC placeholder artifacts outside production
  const kycFile = (name: string, title: string, subtitle: string, accent: string) =>
    config.isProduction ? null : ensureDemoKycFile(name, title, subtitle, accent);

  const elenaIdDoc = kycFile('elena-gov-id.svg', 'Government ID — Elena Rostova', 'Aadhaar/ID ending 4821 · Verified', '#22c55e');
  const elenaAddrDoc = kycFile('elena-address.svg', 'Address Proof — Elena Rostova', 'Utility Bill · Hyderabad, TS', '#38bdf8');
  const elenaPhoto = kycFile('elena-photo.svg', 'Profile Photo — Elena Rostova', 'EMT-B Responder Portrait', '#a78bfa');

  const marcusIdDoc = kycFile('marcus-gov-id.svg', 'Government ID — Marcus Vance', 'ID ending 9104 · Verified', '#22c55e');
  const marcusAddrDoc = kycFile('marcus-address.svg', 'Address Proof — Marcus Vance', 'Lease Statement · Hyderabad, TS', '#38bdf8');
  const marcusPhoto = kycFile('marcus-photo.svg', 'Profile Photo — Marcus Vance', 'Safe Transport Responder', '#a78bfa');

  const priyaIdDoc = kycFile('priya-gov-id.svg', 'Government ID — Priya Nair', 'ID ending 7732 · Pending Review', '#f59e0b');
  const priyaAddrDoc = kycFile('priya-address.svg', 'Address Proof — Priya Nair', 'Bank Statement · Vijayawada, AP', '#38bdf8');
  const priyaPhoto = kycFile('priya-photo.svg', 'Profile Photo — Priya Nair', 'Registered Nurse Applicant', '#a78bfa');

  const insertVolunteer = db.prepare(`
    INSERT INTO volunteer_profiles (
      user_id, address_line, city, state, postal_code, gov_id_last4,
      id_doc_path, address_proof_path, profile_photo_path, service_types_json,
      availability, verification_status, rejection_reason, verified_by_admin_id,
      verified_at, bio, rating, completed_assists, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  insertVolunteer.run(
    elenaId,
    'Road No. 12, Banjara Hills',
    'Hyderabad',
    'Telangana',
    '500034',
    '4821',
    elenaIdDoc,
    elenaAddrDoc,
    elenaPhoto,
    JSON.stringify(['FIRST_AID', 'RESCUE']),
    'AVAILABLE',
    'APPROVED',
    null,
    adminId,
    ago(18000),
    'EMT-certified community safety lead specializing in urgent first aid and rapid rescue.',
    4.95,
    18,
    ago(30000),
    ago(1)
  );

  insertVolunteer.run(
    marcusId,
    'Madhapur Main Road, Jubilee Enclave',
    'Hyderabad',
    'Telangana',
    '500081',
    '9104',
    marcusIdDoc,
    marcusAddrDoc,
    marcusPhoto,
    JSON.stringify(['TRANSPORT', 'FIRST_AID']),
    'AVAILABLE',
    'APPROVED',
    null,
    adminId,
    ago(14000),
    'Verified safe-ride driver with first-aid kit and dashcam-equipped vehicle.',
    4.88,
    11,
    ago(25000),
    ago(2)
  );

  insertVolunteer.run(
    priyaId,
    'MG Road, Near Benz Circle',
    'Vijayawada',
    'Andhra Pradesh',
    '520010',
    '7732',
    priyaIdDoc,
    priyaAddrDoc,
    priyaPhoto,
    JSON.stringify(['FIRST_AID']),
    'OFFLINE',
    'PENDING',
    null,
    null,
    null,
    'ER Registered Nurse interested in supporting evening pedestrian emergencies.',
    5.0,
    0,
    ago(180),
    ago(20)
  );

  // Emergency Contacts for Maya and Arjun
  const insertContact = db.prepare(`
    INSERT INTO emergency_contacts (
      id, owner_user_id, linked_user_id, name, relationship, phone, email,
      priority, channel, is_active, access_token, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  insertContact.run('cnt-maya-1', mayaId, null, 'David Lin', 'Brother', '+919848090901', 'david.lin@example.com', 1, 'SMS', 1, 'track-maya-david-demo', ago(19000), ago(19000));
  insertContact.run('cnt-maya-2', mayaId, null, 'Grace Lin', 'Mother', '+919848090902', 'grace.lin@example.com', 2, 'PUSH', 1, 'track-maya-grace-demo', ago(19000), ago(19000));
  insertContact.run('cnt-maya-3', mayaId, null, 'Chloe Park', 'Roommate', '+919848090903', 'chloe.park@example.com', 3, 'EMAIL', 1, 'track-maya-chloe-demo', ago(18000), ago(18000));
  insertContact.run('cnt-arjun-1', arjunId, null, 'Rohan Mehta', 'Brother', '+919848090944', 'rohan.m@example.com', 1, 'SMS', 1, 'track-arjun-rohan-demo', ago(14000), ago(14000));

  // Risk Zones across Hyderabad & Vijayawada, India
  const insertRiskZone = db.prepare(`
    INSERT INTO risk_zones (
      id, name, center_lat, center_lng, radius_meters, risk_level,
      base_score, lighting_score, incident_density, description, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  insertRiskZone.run('rz-1', 'Old City Inner Alley Stretch', 17.3616, 78.4747, 450, 'HIGH', 78, 36, 0.79, 'Crowded late-night lanes with sparse lighting near peripheral turn-offs.', ago(60));
  insertRiskZone.run('rz-2', 'Secunderabad Station East Exit', 17.4344, 78.5013, 380, 'HIGH', 74, 40, 0.72, 'High transit congestion and isolated approach roads after 9 PM.', ago(45));
  insertRiskZone.run('rz-3', 'Kukatpally Industrial Belt', 17.4849, 78.4138, 480, 'MEDIUM', 56, 50, 0.49, 'Moderate foot traffic along warehouse stretches after office hours.', ago(90));
  insertRiskZone.run('rz-4', 'Ameerpet Interchange Corridor', 17.4375, 78.4482, 340, 'MEDIUM', 52, 58, 0.44, 'Heavy evening commuter junction; stay near well-lit metro gates.', ago(120));
  insertRiskZone.run('rz-5', 'Jubilee Hills Check Post Hub', 17.4319, 78.4092, 420, 'LOW', 22, 88, 0.14, 'Well-lit commercial avenue with active patrols and CCTV coverage.', ago(30));
  insertRiskZone.run('rz-6', 'Necklace Road Tank Bund Promenade', 17.4239, 78.4738, 520, 'LOW', 24, 86, 0.16, 'Open waterfront corridor with steady pedestrian presence and police kiosks.', ago(30));
  insertRiskZone.run('rz-7', 'Vijayawada Benz Circle Transit', 16.4971, 80.6532, 390, 'MEDIUM', 50, 60, 0.42, 'Major highway junction; use lit pedestrian crossings during late hours.', ago(50));

  // Historical Resolved Incident for Maya
  const sosHist1 = 'sos-maya-hist-1';
  const incHist1 = 'inc-maya-hist-1';
  db.prepare(`
    INSERT INTO sos_alerts (
      id, client_idempotency_key, user_id, trigger_type, status, share_token,
      latitude, longitude, accuracy, address_label, note, is_auto_triggered,
      assigned_volunteer_id, triggered_at, acknowledged_at, resolved_at, resolution_reason, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    sosHist1,
    'seed-hist-1',
    mayaId,
    'VOICE_COMMAND',
    'SAFE_CONFIRMED',
    'share-maya-hist-1',
    17.4165,
    78.4498,
    9,
    'Panjagutta Metro Station, Hyderabad',
    'Voice command "Help Me" detected while walking home.',
    1,
    elenaId,
    ago(1440),
    ago(1438),
    ago(1420),
    'User marked safe after volunteer escort to metro entrance.',
    ago(1440),
    ago(1420)
  );

  db.prepare(`
    INSERT INTO incidents (
      id, sos_alert_id, user_id, assigned_volunteer_id, status, severity,
      summary, admin_notes, resolution_summary, opened_at, resolved_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    incHist1,
    sosHist1,
    mayaId,
    elenaId,
    'RESOLVED',
    'HIGH',
    'Voice SOS escalated near Panjagutta Metro',
    'Verified quick 2-minute volunteer response.',
    'Elena escorted Maya to Panjagutta Metro safely.',
    ago(1440),
    ago(1420),
    ago(1420)
  );

  db.prepare(`
    INSERT INTO volunteer_dispatches (
      id, sos_alert_id, volunteer_user_id, status, distance_km, eta_minutes,
      notes, notified_at, responded_at, en_route_at, arrived_at, completed_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    uuidv4(), sosHist1, elenaId, 'COMPLETED', 0.85, 3, 'Escorted user to safe well-lit station.',
    ago(1439), ago(1438), ago(1437), ago(1431), ago(1420), ago(1420)
  );

  db.prepare(`
    INSERT INTO ai_detection_events (
      id, user_id, sos_alert_id, event_type, detection_status, classification_label,
      confidence, model_version, threshold_used, raw_features_json, is_false_alarm, user_feedback, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    uuidv4(), mayaId, sosHist1, 'VOICE_COMMAND', 'CONFIRMED', 'Wake Phrase: "Help Me"',
    0.94, 'sc-signal-fusion-v2.1', 0.7, JSON.stringify({ transcript: 'help me please', rmsDb: -12 }), 0, 'Genuine request', ago(1440)
  );

  // Historical False Alarm AI Event
  const sosFalse = 'sos-maya-false-1';
  const incFalse = 'inc-maya-false-1';
  db.prepare(`
    INSERT INTO sos_alerts (
      id, client_idempotency_key, user_id, trigger_type, status, share_token,
      latitude, longitude, accuracy, address_label, note, is_auto_triggered,
      triggered_at, cancelled_at, resolution_reason, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    sosFalse, 'seed-false-1', mayaId, 'FALL_DETECTED', 'CANCELLED', 'share-maya-false-1',
    17.4102, 78.4445, 14, 'Road No. 1, Banjara Hills, Hyderabad', 'Phone dropped on pavement during jog.', 1,
    ago(4320), ago(4319), 'False alarm — accidental phone drop', ago(4320), ago(4319)
  );
  db.prepare(`
    INSERT INTO incidents (
      id, sos_alert_id, user_id, status, severity, summary, admin_notes, resolution_summary, opened_at, resolved_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    incFalse, sosFalse, mayaId, 'FALSE_ALARM', 'MEDIUM', 'Auto fall trigger cancelled by user',
    'Logged to false-alarm feedback queue for threshold tuning.', 'User confirmed phone drop.', ago(4320), ago(4319), ago(4319)
  );
  db.prepare(`
    INSERT INTO ai_detection_events (
      id, user_id, sos_alert_id, event_type, detection_status, classification_label,
      confidence, model_version, threshold_used, raw_features_json, is_false_alarm, user_feedback, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    uuidv4(), mayaId, sosFalse, 'FALL', 'FALSE_ALARM', 'Hard Impact — Phone Drop',
    0.76, 'sc-kinematics-v2.1', 0.65, JSON.stringify({ peakG: 2.95, immobilitySec: 2.4 }), 1, 'Dropped phone while jogging', ago(4320)
  );

  // Active Demo SOS for Arjun near Ameerpet Interchange, Hyderabad
  const sosLive = 'sos-arjun-live-1';
  const incLive = 'inc-arjun-live-1';
  db.prepare(`
    INSERT INTO sos_alerts (
      id, client_idempotency_key, user_id, trigger_type, status, share_token,
      latitude, longitude, accuracy, address_label, note, is_auto_triggered,
      triggered_at, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    sosLive, 'seed-live-1', arjunId, 'AI_DISTRESS', 'NOTIFIED', 'track-arjun-live-demo',
    17.4375, 78.4482, 11, 'Ameerpet Metro Interchange, Hyderabad',
    'Elevated distress vocalization detected near transit interchange.', 1,
    ago(4), ago(4), ago(3)
  );

  db.prepare(`
    INSERT INTO incidents (
      id, sos_alert_id, user_id, status, severity, summary, admin_notes, opened_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    incLive, sosLive, arjunId, 'OPEN', 'CRITICAL',
    'Live AI Distress Alert — Ameerpet Interchange',
    'Awaiting first verified volunteer acceptance.', ago(4), ago(3)
  );

  db.prepare(`
    INSERT INTO ai_detection_events (
      id, user_id, sos_alert_id, event_type, detection_status, classification_label,
      confidence, model_version, threshold_used, raw_features_json, is_false_alarm, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    uuidv4(), arjunId, sosLive, 'DISTRESS_SOUND', 'CONFIRMED', 'Distress Vocalization Detected',
    0.89, 'sc-signal-fusion-v2.1', 0.68, JSON.stringify({ peakHz: 1420, rmsDb: -9.4, zcr: 0.24 }), 0, ago(4)
  );

  // Notify both approved Hyderabad volunteers for Arjun's live SOS
  const insertDispatch = db.prepare(`
    INSERT INTO volunteer_dispatches (
      id, sos_alert_id, volunteer_user_id, status, distance_km, eta_minutes, notified_at, updated_at
    ) VALUES (?, ?, ?, 'NOTIFIED', ?, ?, ?, ?)
  `);
  insertDispatch.run(uuidv4(), sosLive, elenaId, 2.1, 5, ago(3), ago(3));
  insertDispatch.run(uuidv4(), sosLive, marcusId, 3.6, 8, ago(3), ago(3));

  // Location pings trail for Arjun in Hyderabad
  const insertPing = db.prepare(`
    INSERT INTO location_pings (id, sos_alert_id, user_id, latitude, longitude, accuracy, source, recorded_at, created_at)
    VALUES (?, ?, ?, ?, ?, ?, 'GPS', ?, ?)
  `);
  insertPing.run(uuidv4(), sosLive, arjunId, 17.4359, 78.4472, 13, ago(4), ago(4));
  insertPing.run(uuidv4(), sosLive, arjunId, 17.4368, 78.4477, 12, ago(3), ago(3));
  insertPing.run(uuidv4(), sosLive, arjunId, 17.4375, 78.4482, 11, ago(1), ago(1));

  // Timeline entries
  const insertTimeline = db.prepare(`
    INSERT INTO incident_timeline (id, incident_id, sos_alert_id, actor_user_id, actor_role, event_type, message, metadata_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  insertTimeline.run(uuidv4(), incHist1, sosHist1, mayaId, 'USER', 'SOS_TRIGGERED', 'Voice command "Help Me" triggered SOS.', '{}', ago(1440));
  insertTimeline.run(uuidv4(), incHist1, sosHist1, elenaId, 'VOLUNTEER', 'VOLUNTEER_ACCEPTED', 'Elena Rostova accepted dispatch.', '{}', ago(1438));
  insertTimeline.run(uuidv4(), incHist1, sosHist1, mayaId, 'USER', 'MARKED_SAFE', 'Maya marked herself safe.', '{}', ago(1420));

  insertTimeline.run(uuidv4(), incLive, sosLive, arjunId, 'SYSTEM', 'AI_CONFIRMED', 'Distress sound detected (89% confidence). Auto-escalating SOS.', '{}', ago(4));
  insertTimeline.run(uuidv4(), incLive, sosLive, null, 'SYSTEM', 'ALERT_NOTIFIED', 'Trusted contact Rohan Mehta and 2 nearby verified volunteers notified.', '{}', ago(3));

  // Deliveries for Arjun's live SOS
  const insertDelivery = db.prepare(`
    INSERT INTO alert_deliveries (
      id, sos_alert_id, recipient_type, recipient_id, recipient_label, channel, status,
      provider, payload_summary, sent_at, delivered_at, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  insertDelivery.run(uuidv4(), sosLive, 'CONTACT', 'cnt-arjun-1', 'Rohan Mehta', 'SMS', 'DELIVERED', 'local-sms-queue', 'SOS alert + live tracking link sent', ago(3), ago(3), ago(3));
  insertDelivery.run(uuidv4(), sosLive, 'VOLUNTEER', elenaId, 'Elena Rostova', 'PUSH', 'DELIVERED', 'websocket', 'Nearby SOS dispatch request (2.1 km)', ago(3), ago(3), ago(3));
  insertDelivery.run(uuidv4(), sosLive, 'VOLUNTEER', marcusId, 'Marcus Vance', 'PUSH', 'SENT', 'websocket', 'Nearby SOS dispatch request (3.6 km)', ago(3), null, ago(3));

  db.prepare(`
    INSERT INTO audit_logs (id, actor_user_id, actor_role, action, entity_type, entity_id, details_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(uuidv4(), adminId, 'ADMIN', 'VOLUNTEER_APPROVED', 'volunteer', elenaId, JSON.stringify({ serviceTypes: ['FIRST_AID', 'RESCUE'] }), ago(18000));
  db.prepare(`
    INSERT INTO audit_logs (id, actor_user_id, actor_role, action, entity_type, entity_id, details_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(uuidv4(), adminId, 'ADMIN', 'VOLUNTEER_APPROVED', 'volunteer', marcusId, JSON.stringify({ serviceTypes: ['TRANSPORT', 'FIRST_AID'] }), ago(14000));

  return { seeded: true, message: 'SafeCircle AI database seeded (India — Hyderabad / Vijayawada).' };
}

const isDirectRun = process.argv[1]?.includes('seed');
if (isDirectRun) {
  const force = process.argv.includes('--force');
  const result = seedDatabase({ force });
  console.log(result.message);
}
