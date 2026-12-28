import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import NightSession from '../src/models/NightSession.js';
import AudioSession from '../src/models/AudioSession.js';

test('NightSession y AudioSession no tienen TTL fijo de 5 días que borre los datos sincronizados', () => {
    const nightIndexes = NightSession.schema.indexes();
    const audioIndexes = AudioSession.schema.indexes();
    for (const [fields, opts] of [...nightIndexes, ...audioIndexes]) {
        if (fields.createdAt) {
            assert.equal(opts.expireAfterSeconds, undefined, 'createdAt no debe expirar automáticamente en 5 días');
        }
    }
});

test('NightSession conserva los campos enviados desde el móvil (score, snoreMetrics, sleepSummary, dual y subjetiva)', () => {
    const doc = new NightSession({
        userId: '65f000000000000000000001',
        sessionDate: '2026-10-28',
        startTime: new Date('2026-10-28T21:15:00Z'),
        endTime: new Date('2026-10-29T06:02:00Z'),
        totalDurationMs: 16320000,
        einsdreamScore: {
            totalScore: 59,
            regularityScore: 21,
            regularidadScore: 21,
            durationScore: 72,
            duracionScore: 72,
            qualityScore: 98,
            calidadScore: 98,
            grade: 'Insuficiente'
        },
        dimensions: {
            duration: 72,
            regularity: 21,
            quality: 98,
            cardioStability: 89,
            oxygenContinuity: 94
        },
        snoreMetrics: {
            totalSnoreEvents: 6,
            snoreEventsCount: 6,
            snoreDurationMinutes: 15,
            peakSnoreDb: 62,
            maxDb: 62
        },
        sleepSummary: {
            durationMinutes: 272,
            efficiencyPercent: 92,
            sleepEfficiency: 92
        },
        isDualSession: true,
        pairRole: 'left',
        quality: 'Insuficiente',
        subjective: {
            restfulness: 4,
            perceivedQualityScore: 4,
            perceivedSleepLatencyMin: 15,
            rememberedAwakeningsCount: 1,
            notes: 'Bien'
        }
    });

    assert.equal(doc.einsdreamScore.regularidadScore, 21);
    assert.equal(doc.einsdreamScore.grade, 'Insuficiente');
    assert.equal(doc.dimensions.quality, 98);
    assert.equal(doc.snoreMetrics.totalSnoreEvents, 6);
    assert.equal(doc.snoreMetrics.peakSnoreDb, 62);
    assert.equal(doc.sleepSummary.efficiencyPercent, 92);
    assert.equal(doc.isDualSession, true);
    assert.equal(doc.quality, 'Insuficiente');
    assert.equal(doc.subjective.perceivedQualityScore, 4);
});

test('privacidad estricta: ningún controlador de sueño o audio omite userId según role=admin', () => {
    for (const file of ['nightSessionController.js', 'uploadController.js', 'adminController.js']) {
        const src = fs.readFileSync(path.join(process.cwd(), 'src', 'controllers', file), 'utf8');
        assert.equal(src.includes("role !== 'admin'"), false, `${file} no debe saltar filtro de usuario para admin`);
        assert.equal(src.includes("role === 'admin'"), false, `${file} no debe exponer datos de otros usuarios a admin`);
    }
});
