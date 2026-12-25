import { WebSocketServer } from 'ws';
import { verifyToken } from './auth.js';
import { insertActivity } from './db.js';

const clients = new Set();
let heartbeatTimer = null;

export function initWebSocketServer(httpServer) {
  const wss = new WebSocketServer({ server: httpServer, path: '/ws' });

  const broadcastPresence = () => {
    const stats = getConnectedStats();
    broadcastToRoles(['admin'], 'presence:updated', stats);
  };

  wss.on('connection', (ws, req) => {
    const url = new URL(req.url || '/ws', 'http://localhost');
    const token = url.searchParams.get('token');
    let user = null;
    if (token) {
      try {
        const payload = verifyToken(token);
        user = { id: Number(payload.sub), role: payload.role };
      } catch {
        // Guest sockets receive only public events
      }
    }

    const client = { ws, user, isAlive: true };
    clients.add(client);

    ws.on('pong', () => {
      client.isAlive = true;
    });

    ws.send(JSON.stringify({
      type: 'connected',
      authenticated: Boolean(user),
      role: user?.role || 'guest',
      sockets: getConnectedStats(),
      timestamp: new Date().toISOString(),
    }));

    broadcastPresence();

    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw.toString());
        if (msg.type === 'ping') {
          client.isAlive = true;
          ws.send(JSON.stringify({ type: 'pong', timestamp: Date.now() }));
        }
      } catch {
        // ignore malformed packets
      }
    });

    ws.on('close', () => {
      clients.delete(client);
      broadcastPresence();
    });

    ws.on('error', () => {
      clients.delete(client);
      broadcastPresence();
    });
  });

  // 25s heartbeat keeps mobile Wi-Fi / 4G connections accurate & cleans dead sockets
  if (heartbeatTimer) clearInterval(heartbeatTimer);
  heartbeatTimer = setInterval(() => {
    for (const client of clients) {
      if (!client.isAlive) {
        client.ws.terminate();
        clients.delete(client);
        broadcastPresence();
        continue;
      }
      client.isAlive = false;
      try {
        client.ws.ping();
      } catch {
        clients.delete(client);
      }
    }
  }, 25000);

  return wss;
}

function send(client, event) {
  if (client.ws.readyState === 1) {
    client.ws.send(JSON.stringify({ ...event, timestamp: new Date().toISOString() }));
  }
}

export function broadcastAll(type, payload) {
  const event = { type, payload };
  for (const client of clients) send(client, event);
}

export function broadcastToUser(userId, type, payload) {
  const event = { type, payload };
  for (const client of clients) {
    if (client.user && client.user.id === Number(userId)) send(client, event);
  }
}

export function broadcastToRoles(roles, type, payload) {
  const event = { type, payload };
  for (const client of clients) {
    if (client.user && roles.includes(client.user.role)) send(client, event);
  }
}

export function emitActivity({ category = 'system', severity = 'info', title, detail = '', actor_role = 'system' }) {
  try {
    const row = insertActivity({ category, severity, title, detail, actor_role });
    broadcastToRoles(['admin'], 'activity:logged', row);
    return row;
  } catch {
    return null;
  }
}

export function getConnectedStats() {
  const counts = { total: 0, customer: 0, print_shop: 0, printer_owner: 0, admin: 0, guest: 0 };
  for (const client of clients) {
    counts.total++;
    const r = client.user?.role || 'guest';
    counts[r] = (counts[r] || 0) + 1;
  }
  return counts;
}
