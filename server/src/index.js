import 'dotenv/config';
import express from 'express';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import QRCode from 'qrcode';
import { fileURLToPath } from 'node:url';

import { initSchema, db } from './db.js';
import { ensureProductionDefaults } from './bootstrap.js';
import { initWebSocketServer, getConnectedStats, emitActivity } from './ws.js';
import authRoutes from './routes/auth.js';
import customerRoutes from './routes/customer.js';
import providerRoutes from './routes/provider.js';
import adminRoutes from './routes/admin.js';
import filesRoutes from './routes/files.js';
import webhookRoutes from './routes/webhooks.js';
import { getGatewayInfo } from './razorpay.js';
import { getStorageMode } from './storage.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..', '..');
const PORT = Number(process.env.PORT || 4000);

initSchema();
ensureProductionDefaults();

const app = express();
app.set('trust proxy', 1);
app.use(
  helmet({
    contentSecurityPolicy: false,
    crossOriginEmbedderPolicy: false,
    frameguard: false, // allow portal side-by-side iframe preview
  })
);
app.use(cors());
app.use(
  express.json({
    limit: '5mb',
    verify: (req, _res, buf) => {
      if (req.originalUrl && req.originalUrl.startsWith('/api/webhooks/')) {
        req.rawBody = buf.toString('utf8');
      }
    },
  })
);

function getLanIp() {
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      if (net.family === 'IPv4' && !net.internal) return net.address;
    }
  }
  return '127.0.0.1';
}

// Network & Real-Phone QR info
app.get('/api/network-info', async (req, res) => {
  const ip = getLanIp();
  const fwdProto = (req.headers['x-forwarded-proto'] || '').toString().split(',')[0].trim();
  const fwdHost = (req.headers['x-forwarded-host'] || '').toString().split(',')[0].trim();
  const reqHost = fwdHost || req.headers.host || '';
  const isPublicTunnel = Boolean(reqHost && !reqHost.includes('localhost') && !reqHost.includes('127.0.0.1') && !reqHost.startsWith('10.') && !reqHost.startsWith('192.168.') && !reqHost.startsWith('172.'));
  const base = process.env.PUBLIC_URL || (isPublicTunnel ? `${fwdProto || 'https'}://${reqHost}` : `http://${ip}:${PORT}`);
  const localBase = `http://localhost:${PORT}`;
  const urls = {
    portal: `${base}/`,
    customer: `${base}/customer/`,
    provider: `${base}/provider/`,
    admin: `${base}/admin/`,
    webhook: `${base}/api/webhooks/razorpay`,
    localBase,
    lanIp: ip,
    port: PORT,
  };
  const [customerQr, providerQr, adminQr] = await Promise.all([
    QRCode.toDataURL(urls.customer, { margin: 1, width: 180, color: { dark: '#0F172A', light: '#FFFFFF' } }),
    QRCode.toDataURL(urls.provider, { margin: 1, width: 180, color: { dark: '#0F172A', light: '#FFFFFF' } }),
    QRCode.toDataURL(urls.admin, { margin: 1, width: 180, color: { dark: '#0F172A', light: '#FFFFFF' } }),
  ]);
  res.json({
    ...urls,
    qr: { customer: customerQr, provider: providerQr, admin: adminQr },
    sockets: getConnectedStats(),
    gateway: getGatewayInfo(),
  });
});

const apiLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 600,
  standardHeaders: true,
  legacyHeaders: false,
});
app.use('/api', apiLimiter);

// Health Check
app.get('/api/health', (req, res) => {
  res.json({
    ok: true,
    platform: 'PrintPulse',
    storage: getStorageMode(),
    gateway: getGatewayInfo(),
    time: new Date().toISOString(),
  });
});

// API Routes
app.use('/api/auth', authRoutes);
app.use('/api/customer', customerRoutes);
app.use('/api/provider', providerRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/files', filesRoutes);
app.use('/api/webhooks', webhookRoutes);

if (db.prepare('SELECT COUNT(*) AS cnt FROM activity_logs').get().cnt === 0) {
  emitActivity({ category: 'system', severity: 'success', title: 'PrintPulse real-time server started', detail: `Listening on 0.0.0.0:${PORT} (LAN: ${getLanIp()})`, actor_role: 'system' });
}

// Serve built frontend apps under clean dedicated routes
function mountSpa(mountPath, distDir) {
  if (!fs.existsSync(distDir)) {
    app.get(mountPath, (req, res) => {
      res.status(503).send(`App not built yet at ${distDir}. Run npm run build.`);
    });
    return;
  }
  app.use(mountPath, express.static(distDir));
  app.get(`${mountPath}/*`, (req, res) => {
    res.sendFile(path.join(distDir, 'index.html'));
  });
}

mountSpa('/customer', path.join(ROOT_DIR, 'apps', 'customer', 'dist'));
mountSpa('/provider', path.join(ROOT_DIR, 'apps', 'provider', 'dist'));
mountSpa('/admin', path.join(ROOT_DIR, 'apps', 'admin', 'dist'));

app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'portal.html'));
});

const server = http.createServer(app);
initWebSocketServer(server);

server.listen(PORT, '0.0.0.0', () => {
  console.log(`\n================================================`);
  console.log(`  PrintPulse Platform Running on Port ${PORT}`);
  console.log(`================================================`);
  console.log(`  Launcher Hub:    http://localhost:${PORT}/`);
  console.log(`  Customer App:    http://localhost:${PORT}/customer/`);
  console.log(`  Provider App:    http://localhost:${PORT}/provider/`);
  console.log(`  Admin Dashboard: http://localhost:${PORT}/admin/`);
  console.log(`  API & WebSocket: http://localhost:${PORT}/api | ws://localhost:${PORT}/ws`);
  console.log(`================================================\n`);
});
