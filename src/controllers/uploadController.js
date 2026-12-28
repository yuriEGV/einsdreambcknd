import { S3Client, PutObjectCommand, GetObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { Storage } from '@google-cloud/storage';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import mongoose from 'mongoose';
import AudioSession from '../models/AudioSession.js';
import NightSession from '../models/NightSession.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const isVercel = !!(process.env.VERCEL || process.env.VERCEL_ENV || process.env.NOW_REGION);
const uploadDir = isVercel
    ? path.join('/tmp', 'uploads')
    : path.join(__dirname, '../../uploads');

const provider = process.env.STORAGE_PROVIDER || 'local';

// Safe lazy S3 client getter
const getS3Client = () => {
    try {
        if (provider === 's3' && process.env.AWS_REGION && process.env.AWS_ACCESS_KEY_ID && process.env.AWS_SECRET_ACCESS_KEY) {
            return new S3Client({
                region: process.env.AWS_REGION,
                credentials: {
                    accessKeyId: process.env.AWS_ACCESS_KEY_ID,
                    secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
                }
            });
        }
    } catch (e) {
        console.warn('S3 Client initialization skipped:', e.message);
    }
    return null;
};

// Safe lazy GCS client getter
const getGcsClient = () => {
    try {
        if (provider === 'gcs' && process.env.GCS_PROJECT_ID) {
            return new Storage({
                projectId: process.env.GCS_PROJECT_ID,
                keyFilename: process.env.GCS_KEYFILE_PATH,
            });
        }
    } catch (e) {
        console.warn('GCS Client initialization skipped:', e.message);
    }
    return null;
};

/**
 * Initialize an upload request (Generates presigned URL for S3/GCS or local endpoint)
 */
export const initUpload = async (req, res) => {
    try {
        const { filename, contentType = 'audio/m4a' } = req.body;
        const userId = req.user.userId;

        const cleanFilename = filename ? filename.replace(/[^a-zA-Z0-9._-]/g, '_') : 'audio.m4a';
        const fileKey = `audio/${userId}/${Date.now()}_${cleanFilename}`;

        const s3 = getS3Client();
        const gcs = getGcsClient();

        if (provider === 's3' && s3 && process.env.AWS_S3_BUCKET_NAME) {
            const command = new PutObjectCommand({
                Bucket: process.env.AWS_S3_BUCKET_NAME,
                Key: fileKey,
                ContentType: contentType,
            });

            const presignedUrl = await getSignedUrl(s3, command, { expiresIn: 300 });
            return res.json({ uploadMethod: 'PUT', url: presignedUrl, fileKey, provider: 's3' });

        } else if (provider === 'gcs' && gcs && process.env.GCS_BUCKET_NAME) {
            const bucket = gcs.bucket(process.env.GCS_BUCKET_NAME);
            const file = bucket.file(fileKey);

            const [presignedUrl] = await file.getSignedUrl({
                version: 'v4',
                action: 'write',
                expires: Date.now() + 5 * 60 * 1000,
                contentType: contentType,
            });

            return res.json({ uploadMethod: 'PUT', url: presignedUrl, fileKey, provider: 'gcs' });

        } else {
            return res.json({ uploadMethod: 'POST', url: '/api/upload/local', fileKey, provider: 'local' });
        }

    } catch (error) {
        console.error('Error initializing upload:', error);
        res.status(500).json({ message: 'Error initializing upload', error: error.message });
    }
};

/**
 * Handle Local Upload (Multipart form-data via Multer)
 */
export const handleLocalUpload = async (req, res) => {
    try {
        if (!req.file) {
            return res.status(400).json({ message: 'No file uploaded' });
        }

        const filePath = req.file.path;
        const fileKey = req.file.filename;

        let base64Data = null;
        try {
            const fileBuffer = fs.readFileSync(filePath);
            base64Data = `data:${req.file.mimetype || 'audio/m4a'};base64,${fileBuffer.toString('base64')}`;
        } catch (e) {
            console.warn('Could not read file for base64 payload:', e.message);
        }

        res.json({
            message: 'File uploaded locally successfully',
            fileKey,
            audioUrl: `/api/sessions/stream-file/${fileKey}`,
            fileData: base64Data
        });
    } catch (error) {
        console.error('Local upload error:', error);
        res.status(500).json({ message: 'Local upload error', error: error.message });
    }
};

/**
 * Save Audio Session Metadata (Supports Einsdream 2.0 and Legacy Mobile APK)
 */
export const saveMetadata = async (req, res) => {
    try {
        const {
            s3Key,
            storageKey,
            duration,
            deviceModel,
            eventType,
            confidence,
            intensityDb,
            preRollSeconds,
            postRollSeconds,
            detectedAt,
            sessionGroup,
            audioBase64,
            audioUrl,
            // v2.4.0 Night Session fields
            isLargeFile,
            isNightSession,
            sessionDate,
            durationMs,
            eventsCount,
            soundEvents
        } = req.body;

        const effectiveKey = storageKey || s3Key || `session_${Date.now()}`;
        const cleanEventType = eventType || 'auto-agent';

        // Normalize intensity to positive dB SPL (35-95 dB) if sent as negative dBFS
        let normalizedIntensity = typeof intensityDb === 'number' ? intensityDb : 58;
        if (normalizedIntensity < 0) {
            normalizedIntensity = Math.max(35, Math.min(95, Math.round(95 + normalizedIntensity)));
        }

        // For large night recordings: don't store base64 (too large for Vercel body limit)
        const shouldStoreBase64 = audioBase64 && !isLargeFile;

        const newSession = new AudioSession({
            userId: req.user.userId,
            storageKey: effectiveKey,
            s3Key: effectiveKey,
            duration: Number(duration) || 15,
            deviceModel: deviceModel || (req.headers['user-agent'] ? 'Mobile / Web' : 'Einsdream Client'),
            eventType: cleanEventType,
            confidence: typeof confidence === 'number' ? confidence : 85,
            intensityDb: normalizedIntensity,
            preRollSeconds: typeof preRollSeconds === 'number' ? preRollSeconds : 5,
            postRollSeconds: typeof postRollSeconds === 'number' ? postRollSeconds : 10,
            detectedAt: detectedAt ? new Date(detectedAt) : new Date(),
            sessionGroup: sessionGroup || `night_${new Date().toISOString().slice(0, 10)}`,
            audioUrl: audioUrl || undefined,
            audioBase64: shouldStoreBase64 ? audioBase64 : undefined,
            // v2.4.0 fields
            isLargeFile: !!isLargeFile,
            isNightSession: !!isNightSession,
            sessionDate: sessionDate || new Date().toISOString().slice(0, 10),
            durationMs: Number(durationMs) || 0,
            eventsCount: Number(eventsCount) || 0,
            soundEvents: Array.isArray(soundEvents) ? soundEvents : []
        });

        await newSession.save();

        res.status(201).json({
            message: 'Metadata saved successfully',
            session: newSession
        });
    } catch (error) {
        console.error('Error saving metadata:', error);
        res.status(500).json({ message: 'Error saving metadata', error: error.message });
    }
};


/**
 * Bulk Upload for Offline Queue Sync
 */
export const bulkUploadMetadata = async (req, res) => {
    try {
        const { events } = req.body;
        if (!Array.isArray(events) || events.length === 0) {
            return res.status(400).json({ message: 'events array is required' });
        }

        const userId = req.user.userId;
        const insertedSessions = [];
        const errors = [];

        for (let i = 0; i < events.length; i++) {
            const ev = events[i];
            try {
                const effectiveKey = ev.storageKey || ev.s3Key || `bulk_${Date.now()}_${i}`;
                let normalizedIntensity = typeof ev.intensityDb === 'number' ? ev.intensityDb : 55;
                if (normalizedIntensity < 0) {
                    normalizedIntensity = Math.max(35, Math.min(95, Math.round(95 + normalizedIntensity)));
                }

                const newSession = new AudioSession({
                    userId,
                    storageKey: effectiveKey,
                    s3Key: effectiveKey,
                    duration: Number(ev.duration) || 15,
                    deviceModel: ev.deviceModel || 'Einsdream Offline Queue',
                    eventType: ev.eventType || 'auto-agent',
                    confidence: typeof ev.confidence === 'number' ? ev.confidence : 80,
                    intensityDb: normalizedIntensity,
                    preRollSeconds: typeof ev.preRollSeconds === 'number' ? ev.preRollSeconds : 5,
                    postRollSeconds: typeof ev.postRollSeconds === 'number' ? ev.postRollSeconds : 10,
                    detectedAt: ev.detectedAt ? new Date(ev.detectedAt) : new Date(),
                    sessionGroup: ev.sessionGroup || `night_${new Date().toISOString().slice(0, 10)}`,
                    audioUrl: ev.audioUrl || undefined,
                    audioBase64: ev.audioBase64 || undefined
                });

                await newSession.save();
                insertedSessions.push(newSession);
            } catch (err) {
                errors.push({ index: i, error: err.message });
            }
        }

        res.status(201).json({
            message: `Successfully synced ${insertedSessions.length} offline events`,
            insertedCount: insertedSessions.length,
            sessions: insertedSessions,
            errors
        });
    } catch (error) {
        console.error('Error in bulkUploadMetadata:', error);
        res.status(500).json({ message: 'Error processing bulk upload', error: error.message });
    }
};

/**
 * Get Audio Session Audio (Presigned URL / Base64 / Local Stream)
 */
export const getAudioById = async (req, res) => {
    try {
        if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
            return res.status(404).json({ message: 'Session not found', isLocalTelemetry: true });
        }
        const session = await AudioSession.findById(req.params.id).select('+audioBase64');
        if (!session) {
            return res.status(404).json({ message: 'Session not found', isLocalTelemetry: true });
        }

        let audioUrl = session.audioUrl || null;
        let presignedUrl = null;

        const s3 = getS3Client();
        const gcs = getGcsClient();

        if (provider === 's3' && s3 && process.env.AWS_S3_BUCKET_NAME && session.storageKey) {
            try {
                const command = new GetObjectCommand({
                    Bucket: process.env.AWS_S3_BUCKET_NAME,
                    Key: session.storageKey,
                });
                presignedUrl = await getSignedUrl(s3, command, { expiresIn: 3600 });
                audioUrl = presignedUrl;
            } catch (s3Err) {
                console.warn('Could not generate S3 presigned URL:', s3Err.message);
            }
        } else if (provider === 'gcs' && gcs && process.env.GCS_BUCKET_NAME && session.storageKey) {
            try {
                const bucket = gcs.bucket(process.env.GCS_BUCKET_NAME);
                const file = bucket.file(session.storageKey);
                const [url] = await file.getSignedUrl({
                    version: 'v4',
                    action: 'read',
                    expires: Date.now() + 60 * 60 * 1000,
                });
                presignedUrl = url;
                audioUrl = presignedUrl;
            } catch (gcsErr) {
                console.warn('Could not generate GCS presigned URL:', gcsErr.message);
            }
        }

        if (!audioUrl && session.storageKey) {
            audioUrl = `/api/sessions/${session._id}/stream`;
        }

        res.json({
            audioUrl: audioUrl || presignedUrl,
            audioBase64: session.audioBase64 || null,
            streamUrl: `/api/sessions/${session._id}/stream`,
            storageKey: session.storageKey,
            eventType: session.eventType,
            duration: session.duration,
            intensityDb: session.intensityDb,
            confidence: session.confidence,
            detectedAt: session.detectedAt
        });
    } catch (error) {
        console.error('Error fetching audio data:', error);
        res.status(500).json({ message: 'Error fetching audio data', error: error.message });
    }
};

/**
 * Stream local audio file by Session ID
 */
export const streamAudioSession = async (req, res) => {
    try {
        const { id } = req.params;
        const session = await AudioSession.findById(id).select('+audioBase64');
        if (!session) {
            return res.status(404).json({ message: 'Session not found' });
        }

        const filename = session.storageKey || session.s3Key;
        const potentialPath = path.isAbsolute(filename) ? filename : path.join(uploadDir, path.basename(filename));

        if (fs.existsSync(potentialPath)) {
            const stat = fs.statSync(potentialPath);
            const fileSize = stat.size;
            const range = req.headers.range;

            if (range) {
                const parts = range.replace(/bytes=/, '').split('-');
                const start = parseInt(parts[0], 10);
                const end = parts[1] ? parseInt(parts[1], 10) : fileSize - 1;
                const chunksize = (end - start) + 1;
                const file = fs.createReadStream(potentialPath, { start, end });
                const head = {
                    'Content-Range': `bytes ${start}-${end}/${fileSize}`,
                    'Accept-Ranges': 'bytes',
                    'Content-Length': chunksize,
                    'Content-Type': 'audio/mp4',
                };
                res.writeHead(206, head);
                file.pipe(res);
            } else {
                const head = {
                    'Content-Length': fileSize,
                    'Content-Type': 'audio/mp4',
                    'Accept-Ranges': 'bytes'
                };
                res.writeHead(200, head);
                fs.createReadStream(potentialPath).pipe(res);
            }
            return;
        }

        if (session.audioBase64) {
            const cleanBase64 = session.audioBase64.replace(/^data:audio\/[a-zA-Z0-9]+;base64,/, '');
            const buffer = Buffer.from(cleanBase64, 'base64');
            const fileSize = buffer.length;
            const range = req.headers.range;

            if (range) {
                const parts = range.replace(/bytes=/, '').split('-');
                const start = parseInt(parts[0], 10);
                const end = parts[1] ? parseInt(parts[1], 10) : fileSize - 1;
                const chunksize = (end - start) + 1;
                const head = {
                    'Content-Range': `bytes ${start}-${end}/${fileSize}`,
                    'Accept-Ranges': 'bytes',
                    'Content-Length': chunksize,
                    'Content-Type': 'audio/mp4',
                };
                res.writeHead(206, head);
                return res.end(buffer.subarray(start, end + 1));
            } else {
                const head = {
                    'Content-Length': fileSize,
                    'Content-Type': 'audio/mp4',
                    'Accept-Ranges': 'bytes'
                };
                res.writeHead(200, head);
                return res.end(buffer);
            }
        }

        res.status(404).json({ message: 'Audio file not found on local storage' });
    } catch (error) {
        console.error('Error streaming audio session:', error);
        res.status(500).json({ message: 'Error streaming audio', error: error.message });
    }
};

/**
 * Get My Sessions with Filters
 */
export const getMySessions = async (req, res) => {
    try {
        const { eventType, sessionGroup, date, limit = 100, page = 1 } = req.query;
        const filter = {};

        // If not admin, restrict to user; if admin, allow querying all or me
        if (req.user.role !== 'admin') {
            filter.userId = req.user.userId;
        }

        if (eventType && eventType !== 'all') {
            filter.eventType = eventType;
        }

        if (sessionGroup) {
            filter.sessionGroup = sessionGroup;
        }

        if (date) {
            const start = new Date(date);
            start.setHours(0, 0, 0, 0);
            const end = new Date(date);
            end.setHours(23, 59, 59, 999);
            filter.$or = [
                { detectedAt: { $gte: start, $lte: end } },
                { createdAt: { $gte: start, $lte: end } }
            ];
        }

        const skip = (Number(page) - 1) * Number(limit);

        const sessions = await AudioSession.find(filter)
            .sort({ detectedAt: -1, createdAt: -1 })
            .skip(skip)
            .limit(Number(limit))
            .lean();

        const total = await AudioSession.countDocuments(filter);

        res.json({
            sessions,
            total,
            page: Number(page),
            pages: Math.ceil(total / Number(limit))
        });
    } catch (error) {
        console.error('Error fetching sessions:', error);
        res.status(500).json({ message: 'Error fetching sessions', error: error.message });
    }
};

/**
 * Get Night Session Timeline Events (Expansive 24h + sleep window)
 */
export const getNightSession = async (req, res) => {
    try {
        const targetDateStr = req.params.date || req.query.date || new Date().toISOString().slice(0, 10);

        // Include events from 12 hours prior through 36 hours later to robustly cover full night across any local timezone (e.g. UTC-3 Chile)
        const baseDate = new Date(`${targetDateStr}T00:00:00.000Z`);
        const startDate = new Date(baseDate.getTime() - 12 * 60 * 60 * 1000);
        const endDate = new Date(baseDate.getTime() + 36 * 60 * 60 * 1000);

        const filter = {
            $or: [
                { detectedAt: { $gte: startDate, $lte: endDate } },
                { createdAt: { $gte: startDate, $lte: endDate } }
            ]
        };

        if (req.user.role !== 'admin') {
            filter.userId = req.user.userId;
        }

        const events = await AudioSession.find(filter)
            .sort({ detectedAt: 1, createdAt: 1 })
            .lean();

        const eventBreakdown = {
            snore: 0,
            cough: 0,
            breathing: 0,
            irregular_breathing: 0,
            voice: 0,
            noise: 0,
            movement: 0,
            'auto-agent': 0,
            unknown: 0
        };

        let totalDuration = 0;
        events.forEach(e => {
            const type = e.eventType || 'unknown';
            eventBreakdown[type] = (eventBreakdown[type] || 0) + 1;
            totalDuration += (e.duration || 15);
        });

        let nightSessionMeta = null;
        if (events.length === 0) {
            const nsQuery = { sessionDate: targetDateStr };
            if (req.user.role !== 'admin') {
                nsQuery.userId = req.user.userId;
            }
            const ns = await NightSession.findOne(nsQuery).sort({ updatedAt: -1 }).lean();
            if (ns) {
                const nsEvents = (ns.correlatedEvents && ns.correlatedEvents.length) ? ns.correlatedEvents : (ns.soundEvents || []);
                nsEvents.forEach(e => {
                    const rawT = e.eventType || e.type || 'unknown';
                    const type = rawT === 'speech' ? 'voice' : rawT;
                    eventBreakdown[type] = (eventBreakdown[type] || 0) + 1;
                    totalDuration += (e.duration || 4);
                });
                const durMin = ns.sleepSummary?.durationMinutes || Math.round((ns.totalDurationMs || 0) / 60000);
                if (durMin > 0 && totalDuration === 0) totalDuration = durMin * 60;
                nightSessionMeta = {
                    sessionId: ns.sessionId,
                    startTime: ns.startTime,
                    endTime: ns.endTime,
                    score: ns.einsdreamScore?.totalScore ?? null,
                    durationMinutes: durMin,
                    eventsCount: nsEvents.length
                };
                return res.json({
                    date: targetDateStr,
                    range: { start: startDate, end: endDate },
                    totalEvents: nsEvents.length,
                    totalDurationSeconds: Math.round(totalDuration),
                    firstEventAt: ns.startTime,
                    lastEventAt: ns.endTime,
                    eventBreakdown,
                    events: nsEvents,
                    nightSession: nightSessionMeta
                });
            }
        }

        const firstEvent = events[0] ? (events[0].detectedAt || events[0].createdAt) : null;
        const lastEvent = events.length > 0 ? (events[events.length - 1].detectedAt || events[events.length - 1].createdAt) : null;

        res.json({
            date: targetDateStr,
            range: { start: startDate, end: endDate },
            totalEvents: events.length,
            totalDurationSeconds: Math.round(totalDuration),
            firstEventAt: firstEvent,
            lastEventAt: lastEvent,
            eventBreakdown,
            events
        });
    } catch (error) {
        console.error('Error fetching night session:', error);
        res.status(500).json({ message: 'Error fetching night session', error: error.message });
    }
};

/**
 * Get Comprehensive User Sleep Statistics (combines AudioSession + EinsDream 3.0 NightSession)
 */
export const getSessionStats = async (req, res) => {
    try {
        const filter = {};
        if (req.user.role !== 'admin') {
            filter.userId = req.user.userId;
        } else if (req.query.userId) {
            filter.userId = req.query.userId;
        }

        const [allSessions, nightSessions] = await Promise.all([
            AudioSession.find(filter).sort({ detectedAt: -1, createdAt: -1 }).lean(),
            NightSession.find(filter).sort({ sessionDate: -1, updatedAt: -1 }).limit(60).lean()
        ]);

        const totalEvents = allSessions.length;
        let totalDurationSeconds = 0;
        let totalNightDurationSeconds = 0;
        let totalNightEvents = 0;
        const typeCounts = {};
        const hourlyDistribution = Array.from({ length: 24 }, (_, i) => ({ hour: i, count: 0 }));
        const dailyDistribution = {};

        allSessions.forEach(s => {
            totalDurationSeconds += (s.duration || 15);

            const t = s.eventType || 'unknown';
            typeCounts[t] = (typeCounts[t] || 0) + 1;

            const d = new Date(s.detectedAt || s.createdAt);
            const hour = d.getHours();
            hourlyDistribution[hour].count += 1;

            const dayKey = d.toISOString().slice(0, 10);
            if (!dailyDistribution[dayKey]) {
                dailyDistribution[dayKey] = { date: dayKey, events: 0, duration: 0 };
            }
            dailyDistribution[dayKey].events += 1;
            dailyDistribution[dayKey].duration += (s.duration || 15);
        });

        nightSessions.forEach(ns => {
            const evts = (ns.correlatedEvents && ns.correlatedEvents.length) ? ns.correlatedEvents : (ns.soundEvents || []);
            const durSec = ns.sleepSummary?.durationMinutes
                ? ns.sleepSummary.durationMinutes * 60
                : Math.round((ns.totalDurationMs || 0) / 1000);
            totalNightDurationSeconds += durSec;
            totalNightEvents += evts.length;

            const dayKey = ns.sessionDate;
            if (dayKey) {
                if (!dailyDistribution[dayKey]) {
                    dailyDistribution[dayKey] = { date: dayKey, events: 0, duration: 0, score: null };
                }
                dailyDistribution[dayKey].events += evts.length;
                dailyDistribution[dayKey].duration += durSec;
                if (ns.einsdreamScore?.totalScore !== undefined) {
                    dailyDistribution[dayKey].score = ns.einsdreamScore.totalScore;
                }
            }

            evts.forEach(e => {
                const rawT = e.eventType || e.type || 'unknown';
                const t = rawT === 'speech' ? 'voice' : rawT;
                typeCounts[t] = (typeCounts[t] || 0) + 1;
                const d = e.timestamp ? new Date(e.timestamp) : null;
                if (d && !Number.isNaN(d.getTime())) {
                    hourlyDistribution[d.getHours()].count += 1;
                }
            });
        });

        const recentDays = Object.values(dailyDistribution)
            .sort((a, b) => b.date.localeCompare(a.date))
            .slice(0, 7)
            .reverse();

        const latestNightSession = nightSessions[0] || null;
        const today = new Date();
        const yesterday = new Date(today);
        yesterday.setDate(yesterday.getDate() - 1);
        const yesterdayKey = yesterday.toISOString().slice(0, 10);
        const todayKey = today.toISOString().slice(0, 10);

        const lastNightKey = latestNightSession?.sessionDate
            || (dailyDistribution[yesterdayKey] ? yesterdayKey : todayKey);
        const lastNightData = dailyDistribution[lastNightKey] || { events: 0, duration: 0 };

        const effectiveSeconds = totalNightDurationSeconds > 0 ? totalNightDurationSeconds : totalDurationSeconds;

        res.json({
            totalRecordings: nightSessions.length > 0 ? nightSessions.length : totalEvents,
            totalNights: nightSessions.length,
            totalNightEvents,
            totalAudioClips: totalEvents,
            totalDurationSeconds: Math.round(effectiveSeconds),
            totalHours: +(effectiveSeconds / 3600).toFixed(1),
            byType: typeCounts,
            hourlyDistribution,
            recentDaysTrend: recentDays,
            latestNightDate: latestNightSession?.sessionDate || null,
            lastNight: {
                date: lastNightKey,
                eventsCount: lastNightData.events,
                durationMinutes: Math.round(lastNightData.duration / 60),
                score: latestNightSession?.einsdreamScore?.totalScore ?? null
            },
            provider
        });
    } catch (error) {
        console.error('Error fetching statistics:', error);
        res.status(500).json({ message: 'Error calculating stats', error: error.message });
    }
};

/**
 * Add a comment or note to an audio session event
 */
export const addSessionComment = async (req, res) => {
    try {
        const { id } = req.params;
        const { text } = req.body;

        if (!text || !text.trim()) {
            return res.status(400).json({ message: 'Comment text is required' });
        }

        const updated = await AudioSession.findByIdAndUpdate(
            id,
            {
                $push: {
                    comments: {
                        text: text.trim(),
                        author: req.user?.email || 'User',
                        createdAt: new Date()
                    }
                }
            },
            { new: true, runValidators: false }
        );

        if (!updated) {
            return res.status(404).json({ message: 'Session not found' });
        }

        res.json({
            message: 'Comment added successfully',
            comments: updated.comments || []
        });
    } catch (error) {
        console.error('Error adding comment:', error);
        res.status(500).json({ message: 'Error adding comment', error: error.message });
    }
};

/**
 * Diagnostics Status Endpoint
 */
export const getDiagnosticsStatus = async (req, res) => {
    try {
        const todayStart = new Date();
        todayStart.setHours(0, 0, 0, 0);

        const filter = {};
        if (req.user.role !== 'admin') {
            filter.userId = req.user.userId;
        }

        const [todayEventsCount, latestEvent, totalNightSessions, latestNight] = await Promise.all([
            AudioSession.countDocuments({ ...filter, detectedAt: { $gte: todayStart } }),
            AudioSession.findOne(filter).sort({ detectedAt: -1, createdAt: -1 }).lean(),
            NightSession.countDocuments(filter),
            NightSession.findOne(filter)
                .sort({ updatedAt: -1, sessionDate: -1 })
                .populate('userId', 'email')
                .select('sessionDate userId startTime endTime totalDurationMs sleepSummary.durationMinutes soundEvents einsdreamScore.totalScore updatedAt syncedFromMobile')
                .lean()
        ]);

        const latestNightEvents = latestNight?.soundEvents || [];
        const lastNightEvt = latestNightEvents.length > 0 ? latestNightEvents[latestNightEvents.length - 1] : null;
        const resolvedLatestEvent = latestEvent ? {
            id: latestEvent._id,
            eventType: latestEvent.eventType,
            confidence: latestEvent.confidence,
            detectedAt: latestEvent.detectedAt || latestEvent.createdAt,
            duration: latestEvent.duration
        } : (lastNightEvt ? {
            id: latestNight._id,
            eventType: lastNightEvt.eventType || lastNightEvt.type || 'snore',
            confidence: lastNightEvt.confidence || 90,
            detectedAt: lastNightEvt.timestamp || latestNight.updatedAt,
            duration: lastNightEvt.duration || 4,
            sessionDate: latestNight.sessionDate
        } : null);

        res.json({
            status: 'ONLINE',
            timestamp: new Date().toISOString(),
            storage: {
                provider,
                configured: true,
                bucket: process.env.AWS_S3_BUCKET_NAME || process.env.GCS_BUCKET_NAME || 'local_disk'
            },
            database: {
                connected: mongoose.connection.readyState === 1,
                model: 'EinsDream 3.0 (NightSession + AudioSession)'
            },
            metrics: {
                todayEvents: todayEventsCount,
                totalNightSessions,
                latestNightSession: latestNight ? {
                    sessionDate: latestNight.sessionDate,
                    userEmail: latestNight.userId?.email || null,
                    eventsCount: latestNightEvents.length,
                    durationMinutes: latestNight.sleepSummary?.durationMinutes || Math.round((latestNight.totalDurationMs || 0) / 60000),
                    score: latestNight.einsdreamScore?.totalScore ?? null,
                    syncedAt: latestNight.updatedAt
                } : null,
                latestEvent: resolvedLatestEvent
            }
        });
    } catch (error) {
        console.error('Error getting diagnostics:', error);
        res.status(500).json({ message: 'Error getting diagnostics', error: error.message });
    }
};

/**
 * Delete Audio Session (Supports owner or admin)
 */
export const deleteSession = async (req, res) => {
    try {
        const { id } = req.params;
        if (!mongoose.Types.ObjectId.isValid(id)) {
            return res.status(404).json({ message: 'Session not found' });
        }
        const query = { _id: id };
        if (req.user.role !== 'admin') {
            query.userId = req.user.userId;
        }
        const deleted = await AudioSession.findOneAndDelete(query);
        if (!deleted) {
            return res.status(404).json({ message: 'Session not found' });
        }
        res.json({ success: true, message: 'Session deleted successfully' });
    } catch (error) {
        res.status(500).json({ message: 'Error deleting session', error: error.message });
    }
};

