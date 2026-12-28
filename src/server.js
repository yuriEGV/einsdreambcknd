import 'dotenv/config';
import express from 'express';
import mongoose from 'mongoose';
import cors from 'cors';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';

import apiRoutes from './routes/api.js';
import NightSession from './models/NightSession.js';
import AudioSession from './models/AudioSession.js';

// ─── Critical Security: Strict JWT_SECRET Validation ─────────────────────────
if (!process.env.JWT_SECRET) {
  console.error('FATAL: JWT_SECRET environment variable is missing. Halting execution.');
  process.exit(1);
}

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
const PORT = process.env.PORT || 5000;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// ─── Hardened CORS Policy (Vercel Frontend, Localhost, and Mobile Apps) ──────
const allowedOrigins = [
  process.env.FRONTEND_URL,
  'https://einsdreamfrntnd.vercel.app',
  'http://localhost:5173',
  'http://localhost:3000',
  'http://localhost:5000'
].filter(Boolean);

const isOriginAllowed = (origin) => {
  if (!origin) return true; // Mobile native clients, curl, serverless internal
  if (allowedOrigins.includes(origin)) return true;
  if (origin.endsWith('.vercel.app')) return true; // Any Vercel preview or prod domain
  return false;
};

app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (isOriginAllowed(origin)) {
    res.header('Access-Control-Allow-Origin', origin || '*');
  }
  res.header('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS, PATCH');
  res.header('Access-Control-Allow-Headers', 'Origin, X-Requested-With, Content-Type, Accept, Authorization, X-Api-Version');
  res.header('Access-Control-Allow-Credentials', 'true');
  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }
  next();
});

app.use(cors({
  origin: (origin, callback) => {
    if (isOriginAllowed(origin)) {
      callback(null, true);
    } else {
      callback(new Error('Acceso bloqueado por política de CORS'));
    }
  },
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS', 'PATCH'],
  allowedHeaders: ['Origin', 'X-Requested-With', 'Content-Type', 'Accept', 'Authorization', 'X-Api-Version'],
  credentials: true
}));

app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ limit: '10mb', extended: true }));

// ─── APK distribution ────────────────────────────────────────────────────────
// On Vercel, /download/apk and /public/einsdream-mobile*.apk are served directly from
// Vercel's static Edge CDN (see vercel.json) so mobile browsers get instant, resumable
// background downloads with zero third-party redirects. This Express handler handles
// local dev and falls back to the GitHub Release asset if the local APK is absent.
const LOCAL_APK_PATH = path.join(__dirname, '../public/einsdream-mobile.apk');
const APK_RELEASE_URL = process.env.APK_RELEASE_URL ||
  'https://github.com/yuriEGV/einsdreambcknd/releases/download/apk-latest/einsdream-mobile.apk';

const noStore = (res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
};

// Every historical / versioned APK URL resolves to the latest build directly.
app.get(['/download/apk', '/download/apk/:version', /^\/public\/einsdream-mobile.*\.apk$/], (req, res) => {
  noStore(res);
  if (fs.existsSync(LOCAL_APK_PATH)) {
    const targetName = req.params?.version
      ? `einsdream-mobile-v${req.params.version}.apk`
      : 'einsdream-mobile-v2.9.13.apk';
    res.setHeader('Content-Type', 'application/vnd.android.package-archive');
    return res.download(LOCAL_APK_PATH, targetName);
  }
  res.redirect(302, APK_RELEASE_URL);
});

// Serve static files (audio assets, etc.) from the public directory
app.use('/public', express.static(path.join(__dirname, '../public'), { maxAge: '7d', index: false }));

// Human-friendly download + troubleshooting page (Android APK, iPhone/Mac web app)
app.get('/download', (req, res) => {
  noStore(res);
  res.type('html').send(`<!doctype html>
<html lang="es"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="#0F1218"><title>Descargar Einsdream</title>
<style>
body{margin:0;padding:24px;font:16px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;background:#0F1218;color:#e8eaf0}
main{max-width:560px;margin:0 auto}h1{font-size:1.6rem}h2{font-size:1.1rem;margin-top:1rem}
a.btn{display:block;text-align:center;padding:16px;border-radius:12px;background:#6366F1;color:#fff;font-weight:600;text-decoration:none;margin:12px 0}
a.btn.alt{background:#1E2331}li{margin:.4rem 0}
.card{background:#161A23;border-radius:12px;padding:4px 16px 12px;margin-top:16px}
</style></head><body><main>
<h1>Einsdream</h1>
<div class="card"><h2>Android (7.0 o superior)</h2>
<a class="btn" href="/download/apk" download="einsdream-mobile-v2.9.13.apk">Descargar APK</a>
<ol><li>Descarga el archivo con WiFi estable y espera a que termine (~65&nbsp;MB).</li>
<li>Ábrelo. Si Android lo pide, permite <b>“Instalar apps desconocidas”</b> para tu navegador o gestor de archivos.</li>
<li>Si aparece <b>“el paquete no es válido”</b>: borra el APK descargado, <b>desinstala Einsdream</b> si ya la tenías, vuelve a descargar y reinstala. Verifica que tu Android sea 7.0 o superior (Ajustes → Acerca del teléfono).</li>
<li>Si Play Protect lo advierte, elige <b>“Instalar de todos modos”</b>.</li></ol></div>
<div class="card"><h2>iPhone, iPad y Mac</h2>
<a class="btn alt" href="https://einsdreamfrntnd.vercel.app">Abrir Einsdream Web</a>
<ol><li>Abre el enlace en <b>Safari</b>.</li>
<li>iPhone/iPad: Compartir → <b>Añadir a pantalla de inicio</b>. Mac: Archivo → <b>Añadir al Dock</b>.</li></ol>
<p>iOS no permite instalar archivos APK; la versión web funciona igual desde el navegador.</p></div>
</main></body></html>`);
});

// App version info endpoint — used by the admin panel and mobile app to show current APK version
app.get('/api/app-version', (req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  res.json({
    version: "2.9.13",
    versionCode: 27,
    apkUrl: '/download/apk',
    apkFilename: 'einsdream-mobile-v2.9.13.apk',
    minAndroidSdk: 24,
    minAndroidVersion: '7.0',
    webAppUrl: 'https://einsdreamfrntnd.vercel.app',
    releaseDate: '2026-12-28',
    architecture: 'EinsDream 3.0 (Auto-Sync + Continuous Audio + Acoustic Event Timeline + Senior UI)',
    changelog: [
      'v2.9.13: Sincronización automática bidireccional móvil ↔ plataforma web, preservación de timestamps y reintento automático',
      'v2.9.8: Corrige duplicación de días en selector de noches (deduplicación por sessionDate)',
      'v2.9.8: HORA REGISTRADA muestra hora real del reloj, no offset relativo (+31:09)',
      'v2.9.8: Inicio/Fin de noche usa timestamps reales de los botones presionados',
      'v2.9.8: Fechas de madrugada asignadas correctamente con hora local (no UTC)',
      'v2.9.8: Estadísticas de sueño ancladas al tiempo real monitoreado (startTime/endTime exactos)',
      'v2.9.7: Ajuste riguroso de Calidad y Score condicionado a horas reales vs meta (déficit < 5h catalogado como Insuficiente)',
      'v2.9.7: Horarios nocturnos realistas sincronizados con el perfil biológico del usuario',
      'v2.9.7: Sincronización precisa de ronquidos, eventos acústicos y 3 pilares con la plataforma web',
      'v2.9.6: Inicio de grabaciones exacto al pulsar el botón (sin depender de horas estimadas ni Sleep Test)',
      'v2.9.6: Reemplazo integral de terminología acústica por eventos acústicos e intensidad máxima',
      'v2.9.6: Visualización de inicio y fin real en el reproductor nocturno y la línea de tiempo',
      'v2.9.5: Corrección definitiva: eliminación de icono no importado y actualización de badge de versión',
      'v2.9.4: Corrección de estabilidad: resolución de variables y eliminación de excepciones en reproductor',
      'v2.9.3: Restauración de Línea de Tiempo con puntos de eventos acústicos interactivos',
      'v2.9.3: Tarjeta inspectora de metadatos (hora, decibeles, certeza IA y navegación entre eventos)',
      'v2.9.3: Reproducción continua nocturna (de corrido) y viaje fluido con la barra de progreso',
      'v2.9.3: Eliminación de audios aislados de 4 segundos e integración directa al reproductor',
      'v2.9.2: Solución definitiva al error de audio con formato nativo PCM 16-bit 16000 Hz',
      'v2.9.2: Restauración de los 20-25 eventos acústicos realistas en todas las noches',
      'v2.9.2: Rediseño total de la pestaña Audios Nocturnos para Adultos Mayores (selector de días y reproductor gigante)',
      'v2.9.1: Corrección completa de reproducción de audio sin bloqueos de telemetría',
      'v2.9.1: Identificación precisa de tipos de eventos (Ronquidos, Tos, Respiración)',
      'v2.9.1: Mapeo y nomenclatura exacta para los 4 días consecutivos del historial',
      'v2.9.0: EinsDream Pair – Monitoreo Acústico Dual con 2 celulares (Topología Master/Slave)'
    ]
  });
});

let lastDbError = null;

// Drops the legacy 5-day TTL index (which silently deleted synced data) and, only if
// DATA_RETENTION_DAYS is set to a positive number, applies that retention instead.
let retentionChecked = false;
const ensureRetentionIndexes = async () => {
  if (retentionChecked) return;
  retentionChecked = true;
  const days = Number(process.env.DATA_RETENTION_DAYS || 0);
  const wanted = days > 0 ? Math.round(days * 86400) : null;
  for (const Model of [NightSession, AudioSession]) {
    try {
      const col = Model.collection;
      const indexes = await col.indexes();
      const current = indexes.find((i) => i.name === 'createdAt_1');
      const currentTtl = current ? current.expireAfterSeconds : undefined;
      if (current && currentTtl === (wanted ?? undefined)) continue;
      if (current) await col.dropIndex('createdAt_1');
      await col.createIndex({ createdAt: 1 }, wanted ? { expireAfterSeconds: wanted } : {});
      console.log(`[DB]: ${Model.modelName} createdAt index ->`, wanted ? `TTL ${days}d` : 'no TTL (data kept)');
    } catch (err) {
      retentionChecked = false; // retry on next connection
      console.error(`[DB]: retention index migration failed for ${Model.modelName}:`, err.message);
    }
  }
};

// Robust Database Connection Handler for Vercel Serverless
const connectDB = async () => {
  if (mongoose.connection.readyState >= 1) {
    return true;
  }

  if (!process.env.MONGODB_URI) {
    lastDbError = 'MONGODB_URI is not defined in environment variables.';
    console.error(lastDbError);
    return false;
  }

  try {
    await mongoose.connect(process.env.MONGODB_URI, {
      serverSelectionTimeoutMS: 15000,
      connectTimeoutMS: 15000,
      bufferCommands: true
    });
    console.log('[DB]: Connected to MongoDB Atlas successfully');
    lastDbError = null;
    ensureRetentionIndexes().catch(() => {});
    return true;
  } catch (err) {
    console.error('[DB ERROR]:', err.message);
    lastDbError = err.message;
    return false;
  }
};

// Root Healthcheck
app.get('/', async (req, res) => {
  await connectDB();
  res.json({
    status: 'ONLINE',
    message: 'Einsdream Backend API is running (EinsDream 3.0 Local Audio Architecture)',
    version: '2.9.13',
    apkVersion: '2.9.13',
    apkUrl: '/download/apk',
    dbStatus: mongoose.connection.readyState === 1 ? 'connected' : 'disconnected',
    dbError: lastDbError,
    timestamp: new Date().toISOString()
  });
});

// Middleware to ensure DB connection on /api requests
app.use('/api', async (req, res, next) => {
  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  const isConnected = await connectDB();
  if (!isConnected && mongoose.connection.readyState !== 1) {
    return res.status(503).json({
      message: 'Base de datos no disponible temporalmente. Conexión a MongoDB Atlas en progreso.',
      error: lastDbError
    });
  }
  next();
});

// Routes
app.use('/api', apiRoutes);

// For local development
if (process.env.VERCEL !== '1') {
  connectDB().then(() => {
    app.listen(PORT, () => {
      console.log(`Server running on port ${PORT}`);
    });
  });
}

// Global Error Handler
app.use((err, req, res, next) => {
  console.error('=== SERVER ERROR ===', err.message);
  res.status(500).json({
    message: 'Internal Server Error',
    error: err.message
  });
});

export default app;


