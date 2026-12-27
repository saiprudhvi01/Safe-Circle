import { WebSocket, WebSocketServer } from 'ws';
import jwt from 'jsonwebtoken';
import { config } from '../config.js';
import { getDb } from '../db/index.js';
import { redisService } from './redisService.js';
function isValidShareToken(shareToken) {
    if (!shareToken || shareToken.length < 6)
        return false;
    try {
        const db = getDb();
        const sos = db.prepare('SELECT 1 FROM sos_alerts WHERE share_token = ? LIMIT 1').get(shareToken);
        if (sos)
            return true;
        const cnt = db.prepare('SELECT 1 FROM emergency_contacts WHERE access_token = ? LIMIT 1').get(shareToken);
        return Boolean(cnt);
    }
    catch {
        return false;
    }
}
class RealtimeService {
    wss = null;
    clients = new Set();
    unsubscribeRedis = null;
    attach(server) {
        this.wss = new WebSocketServer({ server, path: '/ws' });
        // Fan-out events received from other API replicas via Redis Pub/Sub
        this.unsubscribeRedis = redisService.onEvent((event) => {
            this.deliverLocal(event);
        });
        this.wss.on('connection', (ws, req) => {
            const url = new URL(req.url ?? '/ws', 'http://localhost');
            const token = url.searchParams.get('token');
            const shareToken = url.searchParams.get('shareToken') ?? undefined;
            const client = { ws, shareToken };
            if (token) {
                try {
                    const decoded = jwt.verify(token, config.jwtAccessSecret);
                    client.userId = decoded.sub;
                    client.role = decoded.role;
                }
                catch {
                    if (!shareToken || !isValidShareToken(shareToken)) {
                        ws.close(4001, 'Unauthorized');
                        return;
                    }
                    client.role = 'CONTACT';
                }
            }
            else if (shareToken && isValidShareToken(shareToken)) {
                client.role = 'CONTACT';
            }
            else {
                // Hardening fix: strictly reject unauthenticated sockets without valid JWT or shareToken
                ws.close(4001, 'Unauthorized: valid JWT token or shareToken required');
                return;
            }
            this.clients.add(client);
            ws.send(JSON.stringify({
                type: 'CONNECTED',
                payload: { role: client.role, userId: client.userId ?? null, timestamp: new Date().toISOString() },
            }));
            ws.on('message', (data) => {
                try {
                    const msg = JSON.parse(data.toString());
                    if (msg.type === 'PING') {
                        ws.send(JSON.stringify({ type: 'PONG', payload: { timestamp: new Date().toISOString() } }));
                    }
                    if (msg.type === 'SUBSCRIBE_SHARE' && typeof msg.shareToken === 'string' && isValidShareToken(msg.shareToken)) {
                        client.shareToken = msg.shareToken;
                    }
                }
                catch {
                    // ignore malformed frames
                }
            });
            ws.on('close', () => {
                this.clients.delete(client);
            });
        });
        this.wss.on('close', () => {
            this.unsubscribeRedis?.();
            this.unsubscribeRedis = null;
        });
    }
    deliverLocal(event) {
        const serialized = JSON.stringify({
            type: event.type,
            payload: event.payload,
            timestamp: event.timestamp ?? new Date().toISOString(),
        });
        for (const client of this.clients) {
            if (client.ws.readyState !== WebSocket.OPEN)
                continue;
            let match = false;
            if (!event.roles && !event.userIds && !event.shareToken) {
                match = true;
            }
            else {
                if (event.roles && client.role && event.roles.includes(client.role))
                    match = true;
                if (event.userIds && client.userId && event.userIds.includes(client.userId))
                    match = true;
                if (event.shareToken && client.shareToken && client.shareToken === event.shareToken)
                    match = true;
            }
            if (match) {
                client.ws.send(serialized);
            }
        }
    }
    broadcast(event) {
        const stamped = { ...event, timestamp: event.timestamp ?? new Date().toISOString() };
        // Publish over Redis Pub/Sub if connected (cross-instance), otherwise deliver locally
        const published = redisService.publishEvent({
            ...stamped,
            roles: stamped.roles,
        });
        if (!published) {
            this.deliverLocal(stamped);
        }
    }
    getConnectedCount() {
        return this.clients.size;
    }
}
export const realtimeService = new RealtimeService();
//# sourceMappingURL=realtimeService.js.map