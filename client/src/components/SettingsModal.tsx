import React, { useState } from 'react';
import { CheckCircle2, Eye, EyeOff, KeyRound, Server, Trash2, X, XCircle } from 'lucide-react';
import {
  apiFetch,
  checkServerHealth,
  getApiBase,
  getCustomGroqKey,
  getCustomGroqModel,
  getCustomServerUrl,
  setCustomGroqKey,
  setCustomGroqModel,
  setCustomServerUrl,
} from '../lib/api';

interface SettingsModalProps {
  open: boolean;
  onClose: () => void;
}

export const SettingsModal: React.FC<SettingsModalProps> = ({ open, onClose }) => {
  const [groqKey, setGroqKey] = useState(getCustomGroqKey());
  const [groqModel, setGroqModel] = useState(getCustomGroqModel());
  const [showKey, setShowKey] = useState(false);
  const [serverUrl, setServerUrl] = useState(
    getCustomServerUrl() || (getApiBase().startsWith('http') ? new URL(getApiBase()).origin : '')
  );
  const [statusMsg, setStatusMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [checking, setChecking] = useState(false);

  if (!open) return null;

  const handleSave = () => {
    setCustomGroqKey(groqKey);
    setCustomGroqModel(groqModel);
    setCustomServerUrl(serverUrl);
    setStatusMsg({ ok: true, text: 'Saved locally on this device.' });
  };

  const handleClearKey = () => {
    setGroqKey('');
    setCustomGroqKey('');
    setStatusMsg({ ok: true, text: 'Cleared device Groq API key (server default will be used if set).' });
  };

  const handleVerifyGroq = async () => {
    if (!groqKey.trim()) {
      setStatusMsg({ ok: false, text: 'Enter your Groq API key (starts with gsk_...) first.' });
      return;
    }
    setChecking(true);
    setStatusMsg(null);
    try {
      setCustomGroqKey(groqKey);
      const res = await apiFetch<{ ok: boolean; models: string[]; error?: string }>('/ai/groq/verify', {
        method: 'POST',
        body: JSON.stringify({ apiKey: groqKey.trim() }),
      });
      if (res.ok) {
        setStatusMsg({ ok: true, text: `Groq key valid! ${res.models.length} models available.` });
      } else {
        setStatusMsg({ ok: false, text: res.error || 'Key verification failed.' });
      }
    } catch (err) {
      setStatusMsg({ ok: false, text: err instanceof Error ? err.message : 'Unable to verify key.' });
    } finally {
      setChecking(false);
    }
  };

  const handleTestServer = async () => {
    setChecking(true);
    setStatusMsg(null);
    setCustomServerUrl(serverUrl);
    const res = await checkServerHealth(serverUrl || undefined);
    setChecking(false);
    setStatusMsg(
      res.ok
        ? { ok: true, text: `Server online (${res.latencyMs ?? 1}ms)` }
        : { ok: false, text: `Server unreachable: ${res.error}` }
    );
  };

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center p-4">
      <div className="fixed inset-0 bg-black/70 backdrop-blur-sm" onClick={onClose} />
      <div className="relative z-10 w-full max-w-md sc-card p-6 space-y-5 border-white/15">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-lg font-extrabold text-white">App Settings</h2>
            <p className="text-xs text-slate-400">Stored privately on this phone only.</p>
          </div>
          <button onClick={onClose} className="sc-btn-ghost p-2 rounded-xl" aria-label="Close settings">
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Groq API Key */}
        <div className="space-y-2.5">
          <label className="text-xs font-bold uppercase tracking-wider text-sky-300 flex items-center gap-1.5">
            <KeyRound className="w-3.5 h-3.5" /> Your Groq API Key
          </label>
          <div className="flex gap-2">
            <input
              type={showKey ? 'text' : 'password'}
              className="sc-input font-mono text-xs"
              placeholder="gsk_..."
              autoCapitalize="none"
              autoCorrect="off"
              value={groqKey}
              onChange={(e) => setGroqKey(e.target.value)}
            />
            <button
              type="button"
              onClick={() => setShowKey((s) => !s)}
              className="sc-btn-ghost px-3"
              title={showKey ? 'Hide key' : 'Show key'}
            >
              {showKey ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
            </button>
          </div>

          <div className="flex items-center gap-2">
            <select
              className="sc-input text-xs py-2 flex-1"
              value={groqModel}
              onChange={(e) => setGroqModel(e.target.value)}
            >
              <option value="openai/gpt-oss-20b">openai/gpt-oss-20b (Fast)</option>
              <option value="openai/gpt-oss-120b">openai/gpt-oss-120b (Max)</option>
              <option value="qwen/qwen3.8-27b">qwen/qwen3.8-27b</option>
            </select>
            <button disabled={checking} onClick={handleVerifyGroq} className="sc-btn-ghost text-xs py-2 px-3 shrink-0">
              Verify Key
            </button>
            {groqKey && (
              <button onClick={handleClearKey} className="sc-btn-ghost p-2 text-rose-400" title="Clear key">
                <Trash2 className="w-4 h-4" />
              </button>
            )}
          </div>
          <p className="text-[11px] text-slate-500">
            Powers Groq Whisper live voice transcription, distress classification, route advisories, and incident briefings.
          </p>
        </div>

        {/* Backend Server URL */}
        <div className="space-y-2 border-t border-white/[0.08] pt-4">
          <label className="text-xs font-bold uppercase tracking-wider text-slate-300 flex items-center gap-1.5">
            <Server className="w-3.5 h-3.5 text-emerald-400" /> Backend Server URL
          </label>
          <div className="flex gap-2">
            <input
              className="sc-input text-xs font-mono"
              placeholder="https://safecircle-ai.onrender.com"
              autoCapitalize="none"
              autoCorrect="off"
              value={serverUrl}
              onChange={(e) => setServerUrl(e.target.value)}
            />
            <button disabled={checking} onClick={handleTestServer} className="sc-btn-ghost text-xs py-2 px-3 shrink-0">
              Ping
            </button>
          </div>
        </div>

        {statusMsg && (
          <div
            className={`text-xs rounded-2xl p-3 flex items-center gap-2 border ${
              statusMsg.ok
                ? 'bg-emerald-500/10 border-emerald-400/30 text-emerald-200'
                : 'bg-rose-500/10 border-rose-400/30 text-rose-200'
            }`}
          >
            {statusMsg.ok ? <CheckCircle2 className="w-4 h-4 shrink-0" /> : <XCircle className="w-4 h-4 shrink-0" />}
            <span>{statusMsg.text}</span>
          </div>
        )}

        <div className="flex gap-2 pt-1">
          <button onClick={handleSave} className="sc-btn-primary flex-1">
            Save Settings
          </button>
          <button onClick={onClose} className="sc-btn-ghost px-5">
            Done
          </button>
        </div>
      </div>
    </div>
  );
};
