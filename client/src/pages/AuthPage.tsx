import React, { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowLeft, CheckCircle2, Lock, Radio, Server, Settings, ShieldAlert, UserPlus, WifiOff } from 'lucide-react';
import { SettingsModal } from '../components/SettingsModal';
import { useAuth } from '../context/AuthContext';
import { apiFetch, checkServerHealth, getApiBase, getCustomServerUrl, setCustomServerUrl } from '../lib/api';

export const AuthPage: React.FC = () => {
  const { login, register } = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();

  const [mode, setMode] = useState<'login' | 'register'>(
    searchParams.get('mode') === 'register' ? 'register' : 'login'
  );
  const [role, setRole] = useState<'USER' | 'VOLUNTEER' | 'ADMIN'>('USER');
  const [hasAdmin, setHasAdmin] = useState(true);
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [fullName, setFullName] = useState('');
  const [phone, setPhone] = useState('');
  const [cancelPin, setCancelPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const defaultOrigin = getCustomServerUrl() || (getApiBase().startsWith('http') ? new URL(getApiBase()).origin : '');
  const [showServerCfg, setShowServerCfg] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [serverUrlInput, setServerUrlInput] = useState(defaultOrigin);
  const [serverStatus, setServerStatus] = useState<{ state: 'checking' | 'online' | 'offline'; detail: string }>({
    state: 'checking',
    detail: 'Checking server...',
  });

  const pingServer = useCallback(async () => {
    setServerStatus({ state: 'checking', detail: 'Connecting to cloud server...' });
    const wakeHint = window.setTimeout(() => {
      setServerStatus((prev) =>
        prev.state === 'checking'
          ? { state: 'checking', detail: 'Waking up Render server (~30s)...' }
          : prev
      );
    }, 3500);
    const res = await checkServerHealth();
    window.clearTimeout(wakeHint);
    if (res.ok) {
      setServerStatus({ state: 'online', detail: `Server Online · ${res.latencyMs ?? 1}ms` });
      apiFetch<{ hasAdmin: boolean }>('/auth/setup-status')
        .then((s) => setHasAdmin(s.hasAdmin))
        .catch(() => undefined);
    } else {
      setServerStatus({
        state: 'offline',
        detail: `Unreachable (${res.error ?? 'Network error'})`,
      });
    }
  }, []);

  useEffect(() => {
    pingServer();
  }, [pingServer]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (mode === 'register' && password.length < 8) {
      setError('Password must be at least 8 characters long.');
      return;
    }

    setSubmitting(true);
    try {
      if (mode === 'login') {
        const res = await login(identifier, password);
        if (res.user.role === 'ADMIN') navigate('/admin');
        else if (res.user.role === 'VOLUNTEER') navigate('/volunteer');
        else navigate('/app');
      } else {
        const u = await register({
          fullName,
          email: identifier,
          phone,
          password,
          role: role as 'USER' | 'VOLUNTEER',
          cancelPin: role === 'USER' && cancelPin ? cancelPin : undefined,
        });
        if (u.role === 'ADMIN') navigate('/admin');
        else if (u.role === 'VOLUNTEER') navigate('/volunteer');
        else navigate('/app');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed.');
      pingServer();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen flex flex-col lg:flex-row safe-pt safe-pb">
      {/* Hero Brand Section — compact & sleek on mobile, spacious on desktop */}
      <div className="lg:w-[50%] px-6 pt-8 pb-4 lg:p-14 flex flex-col justify-between lg:border-r lg:border-white/[0.06]">
        <div className="flex items-center justify-between gap-3">
          <Link to="/welcome" className="flex items-center gap-3 group">
            <div className="w-11 h-11 rounded-2xl bg-gradient-to-br from-rose-500/30 to-pink-600/20 border border-rose-400/40 flex items-center justify-center shadow-lg shadow-rose-500/20">
              <ShieldAlert className="w-6 h-6 text-rose-400" />
            </div>
            <div>
              <div className="font-extrabold text-lg tracking-tight text-white flex items-center gap-1.5">
                SafeCircle AI <ArrowLeft className="w-3.5 h-3.5 text-slate-500 group-hover:text-sky-400 transition" />
              </div>
              <div className="text-[10px] font-semibold uppercase tracking-[0.18em] text-sky-400/90">Personal Safety OS</div>
            </div>
          </Link>

          {/* Live Server Connectivity Pill */}
          <button
            type="button"
            onClick={() => setShowServerCfg((v) => !v)}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[11px] font-semibold border transition ${
              serverStatus.state === 'online'
                ? 'bg-emerald-500/10 border-emerald-400/30 text-emerald-300'
                : serverStatus.state === 'offline'
                  ? 'bg-rose-500/15 border-rose-400/40 text-rose-300'
                  : 'bg-white/[0.05] border-white/10 text-slate-300'
            }`}
          >
            {serverStatus.state === 'online' ? (
              <CheckCircle2 className="w-3.5 h-3.5" />
            ) : serverStatus.state === 'offline' ? (
              <WifiOff className="w-3.5 h-3.5" />
            ) : (
              <Server className="w-3.5 h-3.5 animate-pulse" />
            )}
            <span className="max-w-[140px] truncate">{serverStatus.state === 'online' ? 'Online' : serverStatus.state === 'offline' ? 'Offline' : 'Checking'}</span>
          </button>
        </div>

        <div className="pt-6 pb-2 lg:py-12 space-y-4 lg:space-y-6 max-w-xl">
          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-white/[0.05] border border-white/10 text-sky-300 text-[11px] font-semibold">
            <Radio className="w-3 h-3 text-rose-400 animate-pulse" />
            Groq Voice AI · Live Dispatch · Safe Routing
          </div>
          <h1 className="text-3xl lg:text-5xl font-extrabold tracking-tight text-white leading-[1.12]">
            Safety that listens, verifies &amp; dispatches in seconds.
          </h1>
          <p className="hidden sm:block text-slate-400 text-sm lg:text-base leading-relaxed">
            One-Tap &amp; continuous Voice SOS, live nearby police &amp; hospital discovery, nearest-volunteer
            dispatch with atomic claim locking, and real-time email alerts with live tracking links.
          </p>

          <div className="hidden lg:grid sm:grid-cols-3 gap-3 pt-2">
            {[
              { label: 'Live Voice SOS', desc: 'Groq Whisper + Fusion' },
              { label: 'Nearest Dispatch', desc: 'Live GPS & Claim Lock' },
              { label: 'Email + In-App', desc: 'Instant Live Alerts' },
            ].map((item) => (
              <div key={item.label} className="bg-white/[0.04] border border-white/[0.08] rounded-2xl p-3.5">
                <div className="text-sm font-bold text-slate-100">{item.label}</div>
                <div className="text-xs text-slate-400 mt-1">{item.desc}</div>
              </div>
            ))}
          </div>
        </div>

        <div className="hidden lg:block text-xs text-slate-500 border-t border-white/[0.06] pt-5">
          {serverStatus.detail}
        </div>
      </div>

      {/* Right / Mobile Auth Card */}
      <div className="flex-1 flex items-start lg:items-center justify-center px-5 py-4 lg:p-12">
        <div className="w-full max-w-md space-y-4">
          {showServerCfg && (
            <div className="sc-card p-4 space-y-2.5 border-sky-400/30">
              <div className="flex items-center justify-between text-xs">
                <span className="font-bold text-white flex items-center gap-1.5">
                  <Server className="w-3.5 h-3.5 text-sky-400" /> Backend Server URL
                </span>
                <span className={serverStatus.state === 'online' ? 'text-emerald-300' : 'text-rose-300'}>
                  {serverStatus.detail}
                </span>
              </div>
              <div className="flex gap-2">
                <input
                  className="sc-input text-xs py-2"
                  placeholder="https://your-url.trycloudflare.com"
                  value={serverUrlInput}
                  onChange={(e) => setServerUrlInput(e.target.value)}
                />
                <button
                  type="button"
                  className="sc-btn-primary text-xs py-2 px-4 shrink-0"
                  onClick={() => {
                    setCustomServerUrl(serverUrlInput);
                    pingServer();
                  }}
                >
                  Save
                </button>
              </div>
              <p className="text-[11px] text-slate-400">
                Use an HTTPS public tunnel URL if friends are on mobile data or a different Wi-Fi network.
              </p>
            </div>
          )}

          <div className="sc-card p-5 sm:p-7 space-y-5">
            <div className="grid grid-cols-2 bg-black/30 p-1.5 rounded-2xl border border-white/[0.08]">
              <button
                type="button"
                onClick={() => {
                  setMode('login');
                  setError(null);
                }}
                className={`py-2.5 rounded-xl text-sm font-bold transition ${
                  mode === 'login' ? 'bg-white/10 text-white shadow' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <Lock className="w-3.5 h-3.5 inline mr-1.5" /> Sign In
              </button>
              <button
                type="button"
                onClick={() => {
                  setMode('register');
                  setError(null);
                }}
                className={`py-2.5 rounded-xl text-sm font-bold transition ${
                  mode === 'register' ? 'bg-white/10 text-white shadow' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <UserPlus className="w-3.5 h-3.5 inline mr-1.5" /> Register
              </button>
            </div>

            {serverStatus.state === 'offline' && (
              <button
                type="button"
                onClick={() => setShowServerCfg(true)}
                className="w-full text-left text-xs text-amber-200 bg-amber-500/10 border border-amber-400/30 rounded-2xl p-3 flex items-center justify-between gap-2"
              >
                <span>Cannot reach server right now. Tap to update Server URL.</span>
                <span className="font-bold text-amber-300 shrink-0">Fix →</span>
              </button>
            )}

            <form onSubmit={handleSubmit} className="space-y-3.5">
              {mode === 'register' && (
                <>
                  <div>
                    <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-400 mb-1.5">
                      Account Type
                    </label>
                    <div className={`grid ${!hasAdmin ? 'grid-cols-3' : 'grid-cols-2'} gap-2`}>
                      {(['USER', 'VOLUNTEER', ...(!hasAdmin ? ['ADMIN'] : [])] as Array<'USER' | 'VOLUNTEER' | 'ADMIN'>).map((r) => (
                        <button
                          key={r}
                          type="button"
                          onClick={() => setRole(r)}
                          className={`py-2.5 rounded-2xl text-xs font-bold border transition ${
                            role === r
                              ? 'bg-sky-500/20 border-sky-400/60 text-sky-200 shadow-inner'
                              : 'bg-white/[0.03] border-white/[0.08] text-slate-400'
                          }`}
                        >
                          {r === 'USER' ? 'User' : r === 'VOLUNTEER' ? 'Volunteer' : 'Admin'}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-400 mb-1">Full Name</label>
                    <input className="sc-input" required value={fullName} onChange={(e) => setFullName(e.target.value)} placeholder="Your full name" />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-400 mb-1">Phone Number</label>
                    <input className="sc-input" required type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="+919876543210" />
                  </div>
                </>
              )}

              <div>
                <label className="block text-xs font-medium text-slate-400 mb-1">
                  {mode === 'login' ? 'Email or Phone' : 'Email Address'}
                </label>
                <input
                  className="sc-input"
                  required
                  type={mode === 'register' ? 'email' : 'text'}
                  autoCapitalize="none"
                  autoCorrect="off"
                  value={identifier}
                  onChange={(e) => setIdentifier(e.target.value)}
                  placeholder="you@example.com"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-400 mb-1">
                  Password {mode === 'register' && <span className="text-slate-500">(min 8 chars)</span>}
                </label>
                <input
                  className="sc-input"
                  type="password"
                  required
                  minLength={mode === 'register' ? 8 : 1}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                />
              </div>

              {mode === 'register' && role === 'USER' && (
                <div>
                  <label className="block text-xs font-medium text-slate-400 mb-1">Optional Cancel PIN (4–6 digits)</label>
                  <input
                    className="sc-input font-mono tracking-widest"
                    inputMode="numeric"
                    maxLength={6}
                    value={cancelPin}
                    onChange={(e) => setCancelPin(e.target.value.replace(/\D/g, ''))}
                    placeholder="••••"
                  />
                </div>
              )}

              {error && (
                <div className="text-xs text-rose-200 bg-rose-500/15 border border-rose-400/40 rounded-2xl p-3 leading-relaxed">
                  {error}
                </div>
              )}

              <button disabled={submitting} type="submit" className="sc-btn-danger w-full py-3.5 text-base">
                {submitting ? 'Connecting...' : mode === 'login' ? 'Sign In' : 'Create Account'}
              </button>
            </form>

            <div className="flex items-center justify-center gap-4 pt-1">
              <button
                type="button"
                onClick={() => setSettingsOpen(true)}
                className="inline-flex items-center gap-1.5 text-xs font-semibold text-sky-400 hover:text-sky-300"
              >
                <Settings className="w-3.5 h-3.5" /> Settings (Groq API Key &amp; Server)
              </button>
            </div>
          </div>
        </div>
      </div>

      <SettingsModal open={settingsOpen} onClose={() => { setSettingsOpen(false); pingServer(); }} />
    </div>
  );
};
