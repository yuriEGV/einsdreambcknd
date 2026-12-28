import React, { useState, useEffect } from 'react';
import * as SecureStore from 'expo-secure-store';
import axios from 'axios';
import { Buffer } from 'buffer';
import LoginScreen from './src/screens/LoginScreen';
import RecordingScreen from './src/screens/RecordingScreen';
import CONFIG from './src/config';

const { API_URL } = CONFIG;

function parseJwtPayload(token) {
    try {
        const parts = String(token || '').split('.');
        if (parts.length !== 3) return null;
        const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
        const padded = b64 + '==='.slice((b64.length + 3) % 4);
        return JSON.parse(Buffer.from(padded, 'base64').toString('utf8'));
    } catch {
        return null;
    }
}

export default function App() {
    const [isAuthenticated, setIsAuthenticated] = useState(false);
    const [token, setToken] = useState(null);
    const [tokenExpired, setTokenExpired] = useState(false);

    useEffect(() => {
        checkToken();
    }, []);

    const checkToken = async () => {
        try {
            const storedToken = await SecureStore.getItemAsync('userToken');
            if (!storedToken) return;

            const payload = parseJwtPayload(storedToken);
            const expMs = payload?.exp ? payload.exp * 1000 : null;
            if (expMs && expMs < Date.now()) {
                // Keep access to local recordings, but flag session so RecordingScreen asks to re-login for sync
                setToken(storedToken);
                setTokenExpired(true);
                setIsAuthenticated(true);
                return;
            }

            setToken(storedToken);
            setTokenExpired(false);
            setIsAuthenticated(true);

            // Silently refresh valid tokens with < 90 days left so the user stays synced long-term
            if (expMs && expMs - Date.now() < 90 * 86400 * 1000) {
                axios.post(`${API_URL}/auth/refresh`, {}, {
                    headers: { Authorization: `Bearer ${storedToken}` },
                    timeout: 8000
                }).then(async (res) => {
                    if (res.data?.token) {
                        await SecureStore.setItemAsync('userToken', res.data.token);
                        setToken(res.data.token);
                    }
                }).catch(() => {});
            }
        } catch (e) {
            console.log('Failed to fetch token', e);
        }
    };

    const handleLogin = async (newToken) => {
        await SecureStore.setItemAsync('userToken', newToken);
        setToken(newToken);
        setTokenExpired(false);
        setIsAuthenticated(true);
    };

    const handleLogout = async () => {
        await SecureStore.deleteItemAsync('userToken');
        setToken(null);
        setTokenExpired(false);
        setIsAuthenticated(false);
    };

    if (!isAuthenticated) {
        return <LoginScreen onLogin={handleLogin} />;
    }

    return (
        <RecordingScreen
            token={token}
            tokenExpiredInitial={tokenExpired}
            onLogout={handleLogout}
        />
    );
}
