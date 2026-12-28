import express from 'express';
import multer from 'multer';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';

import * as authController from '../controllers/authController.js';
import * as uploadController from '../controllers/uploadController.js';
import * as adminController from '../controllers/adminController.js';
import * as nightSessionController from '../controllers/nightSessionController.js';
import * as pairController from '../controllers/pairController.js';
import authMiddleware from '../middleware/authMiddleware.js';
import adminMiddleware from '../middleware/adminMiddleware.js';
import jwt from 'jsonwebtoken';

const router = express.Router();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Setup multer for local storage strategy
const isVercel = !!(process.env.VERCEL || process.env.VERCEL_ENV || process.env.NOW_REGION);
const uploadDir = isVercel
    ? path.join('/tmp', 'uploads')
    : path.join(__dirname, '../../uploads');

// Only attempt to create directory if not on Vercel or if we're in /tmp
if (!fs.existsSync(uploadDir)) {
    try {
        fs.mkdirSync(uploadDir, { recursive: true });
        console.log(`Created upload directory at: ${uploadDir}`);
    } catch (err) {
        if (isVercel) {
            console.warn('Vercel: Could not create upload directory, but continuing...', err.message);
        } else {
            console.error('Failed to create upload directory:', err);
        }
    }
}

const storage = multer.diskStorage({
    destination: function (req, file, cb) {
        cb(null, uploadDir);
    },
    filename: function (req, file, cb) {
        const userId = req.user ? req.user.userId : 'anonymous';
        const cleanName = file.originalname.replace(/[^a-zA-Z0-9._-]/g, '_');
        cb(null, `${userId}_${Date.now()}_${cleanName}`);
    }
});
const uploadLocal = multer({ storage: storage });

// ==================== AUTH ENDPOINTS ====================
router.post('/auth/register', authController.register);
router.post('/auth/login', authController.login);
router.post('/auth/google', authController.googleLogin);
router.post('/auth/refresh', authMiddleware, authController.refreshToken);
router.post('/auth/consent', authMiddleware, authController.updateConsent);

// ==================== UPLOAD & SESSIONS ENDPOINTS (Einsdream 2.0 & Legacy APK) ====================
// Upload initialization (Presigned URLs or local target)
router.post('/upload/init', authMiddleware, uploadController.initUpload);

// Local audio file upload endpoint
router.post('/upload/local', authMiddleware, uploadLocal.single('audio'), uploadController.handleLocalUpload);

// Save recording metadata (from Web and Mobile APK)
router.post('/upload/metadata', authMiddleware, uploadController.saveMetadata);

// Bulk sync endpoint for offline queued recordings
router.post('/sessions/bulk', authMiddleware, uploadController.bulkUploadMetadata);

// Query sessions & stats for current user
router.get('/sessions/me', authMiddleware, uploadController.getMySessions);
router.get('/sessions/stats', authMiddleware, uploadController.getSessionStats);
router.get('/sessions/night', authMiddleware, uploadController.getNightSession);
router.get('/sessions/night/:date', authMiddleware, uploadController.getNightSession);

// ==================== HEALTH CONNECT & NIGHT ENGINE SESSIONS ====================
router.post('/night-sessions', authMiddleware, nightSessionController.syncNightSession);
router.get('/night-sessions/dates', authMiddleware, nightSessionController.getNightSessionDates);
router.get('/night-sessions/history', authMiddleware, nightSessionController.getNightSessionsHistory);
router.get('/night-sessions/reports', authMiddleware, nightSessionController.getNightSessionsHistory);
router.get('/night-sessions/trends', authMiddleware, nightSessionController.getTrendsBenchmark);
router.get('/night-sessions/predict-bedtime', authMiddleware, nightSessionController.getOptimalBedtime);
router.get('/night-sessions/latest-analysis', authMiddleware, nightSessionController.getLatestAnalysis);
router.get('/night-sessions/date/:date', authMiddleware, nightSessionController.getNightSessionByDate);
router.get('/night-sessions/:idOrDate/report', authMiddleware, nightSessionController.getSdrReport);
router.post('/night-sessions/:idOrDate/subjective', authMiddleware, nightSessionController.saveSubjectiveEvaluation);
router.post('/night-sessions/seed-normative', authMiddleware, nightSessionController.seedNormativeSample);
router.get('/sdr/catalog', nightSessionController.getSdrCatalog);
router.get('/night-sessions/:id', authMiddleware, nightSessionController.getNightSessionById);

// ==================== SLEEP TEST & BASELINE PROFILE ====================
router.post('/sleep-test', authMiddleware, nightSessionController.saveSleepTest);
router.get('/sleep-test', authMiddleware, nightSessionController.getSleepTest);

// Audio playback & streaming
router.get('/sessions/:id/audio', authMiddleware, uploadController.getAudioById);
router.get('/sessions/:id/stream', authMiddleware, uploadController.streamAudioSession);

// Session deletion (App & User)
router.delete('/sessions/:id', authMiddleware, uploadController.deleteSession);
router.delete('/night-sessions/:id', authMiddleware, nightSessionController.deleteNightSession);

// Event comments & annotations
router.post('/sessions/:id/comments', authMiddleware, uploadController.addSessionComment);

// Diagnostics & System Health
router.get('/diagnostics/status', authMiddleware, uploadController.getDiagnosticsStatus);

// ==================== ADMIN ENDPOINTS ====================
router.get('/admin/stats', authMiddleware, adminMiddleware, adminController.getAdminStats);
router.get('/admin/users', authMiddleware, adminMiddleware, adminController.getUsers);
router.post('/admin/users', authMiddleware, adminMiddleware, adminController.createUser);
router.put('/admin/users/:id', authMiddleware, adminMiddleware, adminController.updateUser);
router.get('/admin/logs', authMiddleware, adminMiddleware, adminController.getLoginLogs);
router.get('/admin/sessions', authMiddleware, adminMiddleware, adminController.getAudioSessions);
router.delete('/admin/sessions/:id', authMiddleware, adminMiddleware, adminController.deleteAudioSession);

// ==================== OPTIONAL AUTH MIDDLEWARE ====================
const optionalAuth = (req, res, next) => {
    const authHeader = req.headers.authorization;
    let token = null;
    if (authHeader && authHeader.startsWith('Bearer ')) {
        token = authHeader.split(' ')[1];
    } else if (authHeader) {
        token = authHeader;
    }
    if (token) {
        try {
            const JWT_SECRET = process.env.JWT_SECRET || 'einsdream_super_secret_jwt_key_2026';
            req.user = jwt.verify(token, JWT_SECRET);
        } catch (e) {
            req.user = { userId: `anon_${Date.now()}` };
        }
    } else {
        req.user = { userId: `anon_${Date.now()}` };
    }
    next();
};

// ==================== DUAL PHONE / EINSDREAM PAIR ENDPOINTS ====================
router.post('/pair/create', optionalAuth, pairController.createRoom);
router.post('/pair/join', optionalAuth, pairController.joinRoom);
router.get('/pair/status/:roomId', optionalAuth, pairController.getRoomStatus);
router.post('/pair/sync-clock', optionalAuth, pairController.syncClock);
router.post('/pair/start', optionalAuth, pairController.startNight);
router.post('/pair/events', optionalAuth, pairController.pushEvents);
router.post('/pair/reconcile', optionalAuth, pairController.reconcileRoom);

export default router;
