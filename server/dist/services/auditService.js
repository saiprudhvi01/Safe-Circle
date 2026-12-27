import { v4 as uuidv4 } from 'uuid';
import { getDb } from '../db/index.js';
export function logAudit(entry) {
    const db = getDb();
    const stmt = db.prepare(`
    INSERT INTO audit_logs (id, actor_user_id, actor_role, action, entity_type, entity_id, details_json, ip_address, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
    stmt.run(uuidv4(), entry.actorUserId ?? null, entry.actorRole, entry.action, entry.entityType, entry.entityId ?? null, JSON.stringify(entry.details ?? {}), entry.ipAddress ?? '', new Date().toISOString());
}
//# sourceMappingURL=auditService.js.map