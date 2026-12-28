import mongoose from 'mongoose';

const correlatedEventSchema = new mongoose.Schema({
    timestamp: {
        type: Date,
        required: true
    },
    eventNumber: {
        type: Number
    },
    offsetMs: {
        type: Number,
        default: 0
    },
    timeLabel: {
        type: String
    },
    peakDb: {
        type: Number
    },
    duration: {
        type: Number,
        default: 5
    },
    audioUrl: {
        type: String
    },
    audioSessionId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'AudioSession'
    },
    eventType: {
        type: String,
        enum: [
            'noise',
            'snore',
            'cough',
            'voice',
            'breathing',
            'irregular_breathing',
            'movement',
            'auto-agent',
            'unknown'
        ],
        default: 'unknown'
    },
    intensityDb: {
        type: Number,
        default: 55
    },
    // Contextual physiological variations around event window (+- 60s)
    hrBaseline: {
        type: Number
    },
    hrPeak: {
        type: Number
    },
    hrDelta: {
        type: Number
    },
    respBaseline: {
        type: Number
    },
    respPeak: {
        type: Number
    },
    oxygenSaturation: {
        type: Number
    },
    sleepStage: {
        type: String,
        enum: ['awake', 'light', 'deep', 'rem', 'unknown'],
        default: 'unknown'
    },
    correlationLabel: {
        type: String
    },
    notes: {
        type: String
    },
    // Confianza del DETECTOR en la detección (0-1), no probabilidad de despertar ni de enfermedad
    confidence: {
        type: Number
    }
}, { _id: true });

const nightSessionSchema = new mongoose.Schema({
    userId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User',
        required: true,
        index: true
    },
    sessionId: {
        type: String,
        index: true
    },
    sessionDate: {
        type: String, // YYYY-MM-DD
        required: true,
        index: true
    },
    startTime: {
        type: Date,
        required: true
    },
    endTime: {
        type: Date,
        required: true
    },
    totalDurationMs: {
        type: Number,
        default: 0
    },
    status: {
        type: String,
        enum: ['in_progress', 'completed'],
        default: 'completed'
    },
    healthSource: {
        type: String,
        enum: ['health_connect', 'apple_health', 'standalone_acoustic', 'manual', 'none'],
        default: 'standalone_acoustic'
    },
    // Sleep Stage intervals and metrics
    sleepSummary: {
        durationMinutes: { type: Number, default: 0 },
        deepSleepMinutes: { type: Number, default: 0 },
        lightSleepMinutes: { type: Number, default: 0 },
        remSleepMinutes: { type: Number, default: 0 },
        awakeMinutes: { type: Number, default: 0 },
        sleepEfficiency: { type: Number },
        efficiencyPercent: { type: Number },
        deepSleepPercent: { type: Number },
        snoreCount: { type: Number },
        coughCount: { type: Number },
        stages: [{
            stage: { type: String, enum: ['awake', 'light', 'deep', 'rem', 'unknown'] },
            startTime: Date,
            endTime: Date
        }]
    },
    // Health metrics time series samples
    heartRateSeries: [{
        timestamp: { type: Date, required: true },
        bpm: { type: Number, required: true }
    }],
    respiratoryRateSeries: [{
        timestamp: { type: Date, required: true },
        rpm: { type: Number, required: true }
    }],
    oxygenSaturationSeries: [{
        timestamp: { type: Date, required: true },
        percentage: { type: Number, required: true }
    }],
    // Associated Audio Sessions (Clips)
    audioEvents: [{
        type: mongoose.Schema.Types.ObjectId,
        ref: 'AudioSession'
    }],
    // Correlated Events produced by the Night Engine
    correlatedEvents: [correlatedEventSchema],
    // Overall Night Evaluation
    nightSummary: {
        avgHeartRate: Number,
        minHeartRate: Number,
        maxHeartRate: Number,
        avgRespiratoryRate: Number,
        avgOxygenSaturation: Number,
        totalAudioEvents: { type: Number, default: 0 },
        totalSnoreEvents: { type: Number, default: 0 },
        totalCoughEvents: { type: Number, default: 0 },
        evaluationNote: String
    },
    // Einsdream Score Engine (3 Health Pillars)
    einsdreamScore: {
        totalScore: { type: Number, default: 0 }, // 0 - 100
        regularityScore: { type: Number, default: 0 }, // 40% weighting
        durationScore: { type: Number, default: 0 }, // 30% weighting
        qualityScore: { type: Number, default: 0 }, // 30% weighting
        regularidadScore: { type: Number },
        duracionScore: { type: Number },
        calidadScore: { type: Number },
        grade: { type: String },
        description: { type: String },
        ratingStars: { type: Number, default: 3 }, // 1 - 5 stars
        deficitMinutes: { type: Number, default: 0 }, // +/- min vs target
        irregularityMinutes: { type: Number, default: 0 } // schedule deviation
    },
    // 6+ Rest Dimensions Balance (0 - 100)
    dimensions: {
        duration: { type: Number, default: 0 },
        deepSleep: { type: Number, default: 0 },
        regularity: { type: Number, default: 0 },
        efficiency: { type: Number, default: 0 },
        cardioRecovery: { type: Number, default: 0 },
        cardioStability: { type: Number },
        oxygenContinuity: { type: Number },
        acousticPeace: { type: Number, default: 0 },
        remSleep: { type: Number, default: 0 },
        quality: { type: Number }
    },
    // Advanced Cardiovascular Monitoring
    cardiovascular: {
        avgHeartRate: Number,
        minHeartRate: Number,
        maxHeartRate: Number,
        hrvSdann: Number, // Heart Rate Variability (ms)
        hrvGain: Number, // HRV gain at waking vs nadir (%)
        recoveryLevel: { type: String, enum: ['Excelente', 'Óptima', 'Moderada', 'Baja'], default: 'Óptima' }
    },
    // Snoring & Acoustic Peace Metrics
    snoreMetrics: {
        snorePercentage: { type: Number, default: 0 },
        totalSnoreMinutes: { type: Number, default: 0 },
        snoreDurationMinutes: { type: Number, default: 0 },
        totalSnoreEvents: { type: Number, default: 0 },
        snoreEventsCount: { type: Number, default: 0 },
        coughEventsCount: { type: Number, default: 0 },
        peakSnoreDb: { type: Number, default: 0 },
        maxDb: { type: Number, default: 0 },
        irregularityIndex: { type: Number, default: 0 }
    },
    quality: { type: String },
    sleepBreakdown: { type: mongoose.Schema.Types.Mixed },
    isDualSession: { type: Boolean, default: false },
    pairRole: { type: String },
    pairData: { type: mongoose.Schema.Types.Mixed },
    // Privacy Pause Segments (time intervals where recording was muted for user privacy)
    pauseSegments: [{
        pausedAt: { type: Date },
        resumedAt: { type: Date },
        durationMs: { type: Number, default: 0 }
    }],
    pauseIntervals: [{
        startMs: { type: Number },
        endMs: { type: Number },
        durationMs: { type: Number }
    }],
    soundEvents: [{
        eventNumber: { type: Number },
        offsetMs: { type: Number },
        timeLabel: { type: String },
        type: { type: String },
        eventType: { type: String },
        peakDb: { type: Number },
        intensityDb: { type: Number },
        duration: { type: Number },
        confidence: { type: Number },
        timestamp: { type: Date }
    }],
    summary: {
        snoreCount: { type: Number, default: 0 },
        coughCount: { type: Number, default: 0 },
        totalPausedMinutes: { type: Number, default: 0 }
    },
    syncedFromMobile: {
        type: Boolean,
        default: false
    },
    // Huso horario del dispositivo (minutos respecto de UTC, ej. Chile verano = -180)
    tzOffsetMin: { type: Number },
    // MN-SDR-001 §7.3: valoración subjetiva al despertar, almacenada separada de las mediciones instrumentales
    subjective: {
        restfulness: { type: Number, min: 1, max: 5 },
        restfulnessScore: { type: Number, min: 1, max: 5 },
        perceivedQualityScore: { type: Number, min: 1, max: 5 },
        perceivedSleepLatencyMin: { type: Number, min: 0, max: 240 },
        rememberedAwakeningsCount: { type: Number, min: 0, max: 50 },
        daytimeSleepiness: { type: Number, min: 1, max: 5 },
        energy: { type: Number, min: 1, max: 5 },
        perceivedInterruptions: { type: Number, min: 0, max: 5 },
        notes: { type: String, maxlength: 500 },
        submittedAt: { type: Date }
    },
    // MN-SDR-001 §11: versión del algoritmo que generó los indicadores al sincronizar
    sdrSnapshot: { type: mongoose.Schema.Types.Mixed },
    createdAt: {
        type: Date,
        default: Date.now
    },
    updatedAt: {
        type: Date,
        default: Date.now
    }
});

nightSessionSchema.index({ userId: 1, sessionDate: -1 });
// NOTE: no TTL here. A hard 5-day TTL used to delete synced nights from the web platform while
// they still existed on the phone. Optional retention is applied via DATA_RETENTION_DAYS
// (see src/server.js -> ensureRetentionIndexes). Default: keep data.
nightSessionSchema.index({ createdAt: 1 });

export default mongoose.model('NightSession', nightSessionSchema);
