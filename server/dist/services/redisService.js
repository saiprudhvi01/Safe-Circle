import { Redis } from 'ioredis';
import { config } from '../config.js';
/**
 * Redis Pub/Sub + Rate-Limit backing adapter.
 * Falls back cleanly to single-instance in-memory behavior when REDIS_URL is unset.
 */
class RedisService {
    pubClient = null;
    subClient = null;
    initialized = false;
    callbacks = new Set();
    memoryCooldowns = new Map();
    isConfigured() {
        return Boolean(config.redisUrl);
    }
    async init() {
        if (this.initialized || !config.redisUrl)
            return;
        this.initialized = true;
        try {
            this.pubClient = new Redis(config.redisUrl, { maxRetriesPerRequest: 2, lazyConnect: true });
            this.subClient = new Redis(config.redisUrl, { maxRetriesPerRequest: 2, lazyConnect: true });
            await this.pubClient.connect();
            await this.subClient.connect();
            await this.subClient.subscribe(config.redisChannel);
            this.subClient.on('message', (channel, raw) => {
                if (channel !== config.redisChannel)
                    return;
                try {
                    const parsed = JSON.parse(raw);
                    for (const cb of this.callbacks)
                        cb(parsed);
                }
                catch {
                    // ignore malformed pub/sub message
                }
            });
            console.log(`[SafeCircle Redis] Connected & subscribed to ${config.redisChannel}`);
        }
        catch (err) {
            console.warn('[SafeCircle Redis] Unavailable, falling back to in-memory fan-out:', err.message);
            this.pubClient = null;
            this.subClient = null;
        }
    }
    onEvent(cb) {
        this.callbacks.add(cb);
        return () => this.callbacks.delete(cb);
    }
    publishEvent(event) {
        if (!this.pubClient || this.pubClient.status !== 'ready')
            return false;
        this.pubClient.publish(config.redisChannel, JSON.stringify(event)).catch(() => undefined);
        return true;
    }
    /**
     * Distributed AI cooldown check (Redis SET NX PX when available; in-memory Map otherwise).
     * Returns { allowed: true } or { allowed: false, retryAfterMs }.
     */
    async checkAndSetCooldown(key, cooldownMs) {
        const now = Date.now();
        if (this.pubClient && this.pubClient.status === 'ready') {
            const fullKey = `sc:cooldown:${key}`;
            const res = await this.pubClient.set(fullKey, String(now + cooldownMs), 'PX', cooldownMs, 'NX');
            if (res === 'OK')
                return { allowed: true, retryAfterMs: 0 };
            const pttl = await this.pubClient.pttl(fullKey);
            return { allowed: false, retryAfterMs: Math.max(0, pttl) };
        }
        const expiresAt = this.memoryCooldowns.get(key) ?? 0;
        if (expiresAt > now) {
            return { allowed: false, retryAfterMs: expiresAt - now };
        }
        this.memoryCooldowns.set(key, now + cooldownMs);
        return { allowed: true, retryAfterMs: 0 };
    }
    resetMemoryCooldowns() {
        this.memoryCooldowns.clear();
    }
    /**
     * Creates a lightweight express-rate-limit compatible store backed by Redis when REDIS_URL is set.
     */
    getRateLimitStore() {
        if (!this.pubClient || this.pubClient.status !== 'ready')
            return undefined;
        const client = this.pubClient;
        return {
            async increment(key) {
                const k = `sc:rl:${key}`;
                const hits = await client.incr(k);
                if (hits === 1)
                    await client.pexpire(k, 60_000);
                const pttl = await client.pttl(k);
                return { totalHits: hits, resetTime: new Date(Date.now() + Math.max(1000, pttl)) };
            },
            async decrement(key) {
                await client.decr(`sc:rl:${key}`);
            },
            async resetKey(key) {
                await client.del(`sc:rl:${key}`);
            },
        };
    }
}
export const redisService = new RedisService();
//# sourceMappingURL=redisService.js.map