import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { apiFetch, clearTokens, flushOfflineQueue, getAccessToken, getRefreshToken, setTokens } from '../lib/api';
import type { Role, UserProfile, VolunteerSummary } from '../lib/types';

interface AuthContextValue {
  user: UserProfile | null;
  volunteerProfile: VolunteerSummary | null;
  loading: boolean;
  login: (identifier: string, password: string) => Promise<{ user: UserProfile; volunteerProfile: VolunteerSummary | null }>;
  register: (payload: {
    fullName: string;
    email: string;
    phone: string;
    password: string;
    role: 'USER' | 'VOLUNTEER';
    cancelPin?: string;
  }) => Promise<UserProfile>;
  logout: () => Promise<void>;
  refreshSession: () => Promise<void>;
  hasRole: (...roles: Role[]) => boolean;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<UserProfile | null>(null);
  const [volunteerProfile, setVolunteerProfile] = useState<VolunteerSummary | null>(null);
  const [loading, setLoading] = useState(true);

  const refreshSession = useCallback(async () => {
    if (!getAccessToken() && !getRefreshToken()) {
      setUser(null);
      setVolunteerProfile(null);
      setLoading(false);
      return;
    }
    try {
      const data = await apiFetch<{ user: UserProfile; volunteerProfile: VolunteerSummary | null }>('/auth/me');
      setUser(data.user);
      setVolunteerProfile(data.volunteerProfile ?? null);
    } catch {
      clearTokens();
      setUser(null);
      setVolunteerProfile(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refreshSession();
    const onOnline = () => {
      flushOfflineQueue().catch(() => undefined);
    };
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
  }, [refreshSession]);

  const login = async (identifier: string, password: string) => {
    const data = await apiFetch<{
      user: UserProfile;
      volunteerProfile: VolunteerSummary | null;
      accessToken: string;
      refreshToken: string;
    }>('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ identifier, password }),
    });
    setTokens(data.accessToken, data.refreshToken);
    setUser(data.user);
    setVolunteerProfile(data.volunteerProfile ?? null);
    return { user: data.user, volunteerProfile: data.volunteerProfile ?? null };
  };

  const register = async (payload: {
    fullName: string;
    email: string;
    phone: string;
    password: string;
    role: 'USER' | 'VOLUNTEER';
    cancelPin?: string;
  }) => {
    const data = await apiFetch<{
      user: UserProfile;
      accessToken: string;
      refreshToken: string;
    }>('/auth/register', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    setTokens(data.accessToken, data.refreshToken);
    setUser(data.user);
    if (payload.role === 'VOLUNTEER') {
      setVolunteerProfile({ verificationStatus: 'UNSUBMITTED', availability: 'OFFLINE', serviceTypes: [] });
    } else {
      setVolunteerProfile(null);
    }
    return data.user;
  };

  const logout = async () => {
    const refreshToken = getRefreshToken();
    try {
      await apiFetch('/auth/logout', { method: 'POST', body: JSON.stringify({ refreshToken }) });
    } catch {
      // ignore logout network errors
    }
    clearTokens();
    setUser(null);
    setVolunteerProfile(null);
  };

  const hasRole = (...roles: Role[]) => Boolean(user && roles.includes(user.role));

  return (
    <AuthContext.Provider value={{ user, volunteerProfile, loading, login, register, logout, refreshSession, hasRole }}>
      {children}
    </AuthContext.Provider>
  );
};

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
