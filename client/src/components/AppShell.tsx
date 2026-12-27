import React, { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Bell, CheckCheck, LogOut, Settings, ShieldAlert, Wifi, WifiOff } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { triggerAlertCue } from '../lib/alerts';
import { apiFetch } from '../lib/api';
import { SettingsModal } from './SettingsModal';
import { formatRelativeTime } from './StatusBadges';

interface AppNotificationItem {
  id: string;
  sosAlertId: string;
  channel: string;
  status: string;
  summary: string;
  readAt: string | null;
  createdAt: string;
}

interface AppShellProps {
  title: string;
  subtitle: string;
  wsConnected: boolean;
  banner?: React.ReactNode;
  bottomNav?: React.ReactNode;
  notificationTick?: number;
  children: React.ReactNode;
}

export const AppShell: React.FC<AppShellProps> = ({
  title,
  subtitle,
  wsConnected,
  banner,
  bottomNav,
  notificationTick = 0,
  children,
}) => {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [notifications, setNotifications] = useState<AppNotificationItem[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);

  const loadNotifications = useCallback(async () => {
    try {
      const res = await apiFetch<{ notifications: AppNotificationItem[]; unreadCount: number }>('/user/notifications');
      setNotifications(res.notifications);
      setUnreadCount(res.unreadCount);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    if (user) loadNotifications();
  }, [user, loadNotifications, notificationTick]);

  const markAllRead = async () => {
    await apiFetch('/user/notifications/read', { method: 'POST', body: JSON.stringify({}) });
    setNotifications((prev) => prev.map((n) => ({ ...n, readAt: n.readAt ?? new Date().toISOString() })));
    setUnreadCount(0);
  };

  const handleLogout = async () => {
    await logout();
    navigate('/auth');
  };

  return (
    <div className="min-h-screen flex flex-col">
      <header className="sticky top-0 z-30 sc-glass-bar border-b safe-pt">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-3">
          <Link
            to={user?.role === 'ADMIN' ? '/admin' : user?.role === 'VOLUNTEER' ? '/volunteer' : '/app'}
            className="flex items-center gap-2.5 min-w-0"
          >
            <div className="w-10 h-10 rounded-2xl bg-gradient-to-br from-rose-500/30 to-pink-600/20 border border-rose-400/40 flex items-center justify-center shadow-lg shadow-rose-500/15 shrink-0">
              <ShieldAlert className="w-5 h-5 text-rose-400" />
            </div>
            <div className="min-w-0">
              <div className="text-sm font-extrabold text-white tracking-tight leading-tight truncate">SafeCircle AI</div>
              <div className="text-[10px] font-semibold uppercase tracking-widest text-sky-400/90">{user?.role}</div>
            </div>
          </Link>

          <div className="flex items-center gap-2 relative shrink-0">
            <div
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[10px] font-bold border ${
                wsConnected
                  ? 'bg-emerald-500/10 border-emerald-400/30 text-emerald-300'
                  : 'bg-amber-500/10 border-amber-400/30 text-amber-300'
              }`}
            >
              {wsConnected ? <Wifi className="w-3 h-3" /> : <WifiOff className="w-3 h-3" />}
              <span className="hidden xs:inline">{wsConnected ? 'Live' : 'Sync'}</span>
            </div>

            {/* In-App Primary Notification Bell + Unread Badge */}
            <button
              onClick={() => {
                setDrawerOpen((o) => !o);
                if (!drawerOpen) loadNotifications();
              }}
              className="relative sc-btn-ghost py-2 px-2.5 rounded-2xl"
              title="In-App Alerts"
            >
              <Bell className="w-4 h-4" />
              {unreadCount > 0 && (
                <span className="absolute -top-1 -right-1 min-w-[18px] h-[18px] px-1 rounded-full bg-rose-500 text-white text-[10px] font-bold flex items-center justify-center shadow-md shadow-rose-500/40">
                  {unreadCount > 99 ? '99+' : unreadCount}
                </span>
              )}
            </button>

            {drawerOpen && (
              <>
                <div className="fixed inset-0 z-40 bg-black/40 backdrop-blur-[2px] md:hidden" onClick={() => setDrawerOpen(false)} />
                <div className="fixed md:absolute left-4 right-4 md:left-auto md:right-0 top-20 md:top-13 md:w-96 max-h-[65vh] md:max-h-[420px] flex flex-col bg-[#0B1220]/95 backdrop-blur-2xl border border-white/10 rounded-3xl shadow-2xl z-50 overflow-hidden">
                  <div className="px-4 py-3.5 border-b border-white/10 flex items-center justify-between">
                    <span className="text-sm font-bold text-white">Alerts ({unreadCount})</span>
                    <div className="flex items-center gap-2.5">
                      <button
                        onClick={() => triggerAlertCue('UPDATE')}
                        className="text-[11px] text-slate-400 hover:text-sky-300 font-medium"
                      >
                        Test Cue
                      </button>
                      {unreadCount > 0 && (
                        <button
                          onClick={markAllRead}
                          className="inline-flex items-center gap-1 text-[11px] text-sky-400 hover:underline font-semibold"
                        >
                          <CheckCheck className="w-3.5 h-3.5" /> Read all
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="overflow-y-auto divide-y divide-white/[0.06]">
                    {notifications.length === 0 ? (
                      <div className="p-8 text-center text-xs text-slate-500">All quiet — no alerts yet.</div>
                    ) : (
                      notifications.map((n) => (
                        <div key={n.id} className={`px-4 py-3.5 text-xs space-y-1 ${n.readAt ? 'opacity-65' : 'bg-rose-500/10'}`}>
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-bold text-rose-300">{n.channel}</span>
                            <span className="text-[10px] text-slate-400">{formatRelativeTime(n.createdAt)}</span>
                          </div>
                          <div className="text-slate-100 leading-snug">{n.summary}</div>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              </>
            )}

            <div className="text-right hidden sm:block pl-1">
              <div className="text-xs font-semibold text-slate-100">{user?.fullName}</div>
              <div className="text-[10px] text-slate-400">{user?.email}</div>
            </div>

            <button onClick={() => setSettingsOpen(true)} title="App Settings (Groq API Key & Server)" className="sc-btn-ghost py-2 px-2.5 rounded-2xl">
              <Settings className="w-4 h-4" />
            </button>

            <button onClick={handleLogout} title="Sign Out" className="sc-btn-ghost py-2 px-2.5 rounded-2xl">
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        </div>
      </header>

      <SettingsModal open={settingsOpen} onClose={() => setSettingsOpen(false)} />

      {banner}

      <main className={`flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 pt-5 space-y-5 ${bottomNav ? 'pb-28 md:pb-8' : 'pb-8'}`}>
        <div>
          <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-white">{title}</h1>
          <p className="text-xs sm:text-sm text-slate-400 mt-0.5">{subtitle}</p>
        </div>
        {children}
      </main>

      {bottomNav}
    </div>
  );
};
