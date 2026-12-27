import pg from 'pg';
import { config } from '../config.js';

const { Pool } = pg;

export interface SpatialVolunteer {
  id: string;
  fullName: string;
  distanceMeters: number;
  distanceKm: number;
}

/**
 * Production PostgreSQL + PostGIS spatial repository adapter.
 * Activated when DATABASE_PROVIDER=postgres and DATABASE_URL is configured.
 * Uses GIST-indexed ST_DWithin / ST_Distance and row-level FOR UPDATE locking.
 */
class PostgresSpatialAdapter {
  private pool: pg.Pool | null = null;

  isEnabled(): boolean {
    return config.databaseProvider === 'postgres' && Boolean(config.databaseUrl);
  }

  getPool(): pg.Pool {
    if (!this.pool) {
      this.pool = new Pool({
        connectionString: config.databaseUrl,
        ssl: config.isProduction ? { rejectUnauthorized: true } : undefined,
        max: 20,
      });
    }
    return this.pool;
  }

  async findNearbyAvailableVolunteers(lat: number, lng: number, radiusMeters = 15_000): Promise<SpatialVolunteer[]> {
    const pool = this.getPool();
    const { rows } = await pool.query<{
      id: string;
      full_name: string;
      distance_meters: number;
    }>(
      `
      SELECT u.id, u.full_name,
             ST_Distance(u.last_location, ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography) AS distance_meters
      FROM users u
      JOIN volunteer_profiles vp ON vp.user_id = u.id
      WHERE u.role = 'VOLUNTEER'
        AND u.status = 'ACTIVE'
        AND vp.verification_status = 'APPROVED'
        AND vp.availability = 'AVAILABLE'
        AND u.last_location IS NOT NULL
        AND ST_DWithin(u.last_location, ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography, $3)
      ORDER BY distance_meters ASC
      LIMIT 25
      `,
      [lng, lat, radiusMeters]
    );

    return rows.map((r) => ({
      id: r.id,
      fullName: r.full_name,
      distanceMeters: Number(r.distance_meters.toFixed(1)),
      distanceKm: Number((r.distance_meters / 1000).toFixed(2)),
    }));
  }

  async countNearbyIncidents(lat: number, lng: number, radiusMeters = 1000): Promise<number> {
    const pool = this.getPool();
    const { rows } = await pool.query<{ cnt: string }>(
      `
      SELECT COUNT(*)::text AS cnt
      FROM sos_alerts
      WHERE status != 'CANCELLED'
        AND ST_DWithin(location, ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography, $3)
      `,
      [lng, lat, radiusMeters]
    );
    return Number(rows[0]?.cnt ?? 0);
  }

  /**
   * Race-safe volunteer claim using PostgreSQL row-level locking (SELECT ... FOR UPDATE).
   */
  async claimSosAtomically(sosId: string, volunteerId: string): Promise<{ claimed: boolean; reason?: string }> {
    const client = await this.getPool().connect();
    try {
      await client.query('BEGIN');
      const { rows } = await client.query<{ status: string; assigned_volunteer_id: string | null }>(
        `SELECT status, assigned_volunteer_id FROM sos_alerts WHERE id = $1 FOR UPDATE`,
        [sosId]
      );
      if (!rows[0]) {
        await client.query('ROLLBACK');
        return { claimed: false, reason: 'SOS alert not found.' };
      }
      if (rows[0].assigned_volunteer_id && rows[0].assigned_volunteer_id !== volunteerId) {
        await client.query('ROLLBACK');
        return { claimed: false, reason: 'Another volunteer already claimed this SOS.' };
      }
      await client.query(
        `UPDATE sos_alerts SET assigned_volunteer_id = $1, status = 'ACCEPTED', acknowledged_at = COALESCE(acknowledged_at, NOW()), updated_at = NOW() WHERE id = $2`,
        [volunteerId, sosId]
      );
      await client.query('COMMIT');
      return { claimed: true };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }
}

export const postgresSpatialAdapter = new PostgresSpatialAdapter();
