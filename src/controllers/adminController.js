import mongoose from 'mongoose';
import User from '../models/User.js';
import LoginLog from '../models/LoginLog.js';
import AudioSession from '../models/AudioSession.js';
import NightSession from '../models/NightSession.js';

export const getUsers = async (req, res) => {
    try {
        const users = await User.find().select('-password').sort({ createdAt: -1 }).lean();
        res.json(users);
    } catch (error) {
        res.status(500).json({ message: 'Error fetching users', error: error.message });
    }
};

export const getLoginLogs = async (req, res) => {
    try {
        const logs = await LoginLog.find()
            .populate('userId', 'email role')
            .sort({ timestamp: -1 })
            .limit(100)
            .lean();
        res.json(logs);
    } catch (error) {
        res.status(500).json({ message: 'Error fetching login logs', error: error.message });
    }
};

export const getAudioSessions = async (req, res) => {
    try {
        const { eventType, limit = 200 } = req.query;
        // Strict per-user privacy: never leak another user's audio sessions
        const filter = { userId: req.user.userId };
        if (eventType && eventType !== 'all') filter.eventType = eventType;

        const sessions = await AudioSession.find(filter)
            .select('-audioBase64')
            .sort({ detectedAt: -1, createdAt: -1 })
            .limit(Number(limit))
            .lean();
        res.json(sessions);
    } catch (error) {
        res.status(500).json({ message: 'Error fetching audio sessions', error: error.message });
    }
};

export const getAdminStats = async (req, res) => {
    try {
        const userId = req.user.userId;
        const ownerFilter = { userId };

        const [totalUsers, totalSessions, totalNightSessions, totalLogs, typeAggregation, nightDocs] = await Promise.all([
            User.countDocuments(),
            AudioSession.countDocuments(ownerFilter),
            NightSession.countDocuments(ownerFilter),
            LoginLog.countDocuments(),
            AudioSession.aggregate([
                { $match: { userId: new mongoose.Types.ObjectId(userId) } },
                { $group: { _id: '$eventType', count: { $sum: 1 }, totalDuration: { $sum: '$duration' } } }
            ]),
            NightSession.find(ownerFilter)
                .sort({ sessionDate: -1, updatedAt: -1 })
                .limit(50)
                .select('sessionDate totalDurationMs sleepSummary.durationMinutes einsdreamScore.totalScore soundEvents.eventType soundEvents.type nightSummary summary sdrSnapshot.pattern updatedAt syncedFromMobile')
                .lean()
        ]);

        const eventBreakdown = {};
        typeAggregation.forEach(item => {
            eventBreakdown[item._id || 'unknown'] = item.count;
        });

        let nightEventsTotal = 0;
        for (const ns of nightDocs) {
            const evts = ns.soundEvents || [];
            nightEventsTotal += evts.length;
            for (const e of evts) {
                const rawType = e.eventType || e.type || 'unknown';
                const k = rawType === 'speech' ? 'voice' : rawType;
                eventBreakdown[k] = (eventBreakdown[k] || 0) + 1;
            }
        }

        const recentNights = nightDocs.slice(0, 10).map((ns) => ({
            _id: ns._id,
            sessionDate: ns.sessionDate,
            durationMinutes: ns.sleepSummary?.durationMinutes || Math.round((ns.totalDurationMs || 0) / 60000),
            eventsCount: ns.soundEvents?.length ?? ns.nightSummary?.totalAudioEvents ?? 0,
            score: ns.einsdreamScore?.totalScore ?? null,
            pattern: ns.sdrSnapshot?.pattern || null,
            syncedFromMobile: !!ns.syncedFromMobile,
            updatedAt: ns.updatedAt
        }));

        res.json({
            usersCount: totalUsers,
            sessionsCount: totalSessions,
            nightSessionsCount: totalNightSessions,
            totalEventsCount: totalSessions + nightEventsTotal,
            logsCount: totalLogs,
            eventBreakdown,
            recentNights
        });
    } catch (error) {
        res.status(500).json({ message: 'Error calculating admin stats', error: error.message });
    }
};

export const deleteAudioSession = async (req, res) => {
    try {
        const { id } = req.params;
        const deleted = await AudioSession.findOneAndDelete({ _id: id, userId: req.user.userId });
        if (!deleted) {
            return res.status(404).json({ message: 'Session not found' });
        }
        res.json({ message: 'Session deleted successfully' });
    } catch (error) {
        res.status(500).json({ message: 'Error deleting session', error: error.message });
    }
};

export const createUser = async (req, res) => {
    try {
        const { email, password, phone, role, services, sensors } = req.body;

        const existingUser = await User.findOne({ email });
        if (existingUser) {
            return res.status(400).json({ message: 'User already exists' });
        }

        const user = new User({
            email,
            password,
            phone,
            role: role || 'user',
            services: services || [],
            sensors: sensors || []
        });

        await user.save();
        res.status(201).json({ message: 'User created successfully', user });
    } catch (error) {
        res.status(500).json({ message: 'Error creating user', error: error.message });
    }
};

export const updateUser = async (req, res) => {
    try {
        const { id } = req.params;
        const updates = req.body;

        const user = await User.findByIdAndUpdate(id, updates, { new: true });
        if (!user) {
            return res.status(404).json({ message: 'User not found' });
        }

        res.json({ message: 'User updated successfully', user });
    } catch (error) {
        res.status(500).json({ message: 'Error updating user', error: error.message });
    }
};
