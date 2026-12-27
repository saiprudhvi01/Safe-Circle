import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Activity,
  ArrowRight,
  Lock,
  Mic,
  Navigation,
  ShieldAlert,
  ShieldCheck,
  UserPlus,
  Users,
} from 'lucide-react';

export const WelcomeFlow: React.FC = () => {
  const navigate = useNavigate();
  const [stage, setStage] = useState<'splash' | 'intro'>('splash');

  useEffect(() => {
    const timer = window.setTimeout(() => setStage('intro'), 2100);
    return () => window.clearTimeout(timer);
  }, []);

  if (stage === 'splash') {
    return (
      <div
        onClick={() => setStage('intro')}
        className="min-h-screen flex flex-col items-center justify-center p-8 text-center cursor-pointer select-none safe-pt safe-pb"
      >
        <div className="relative flex items-center justify-center mb-8">
          <span className="sos-radar-1 absolute w-36 h-36 rounded-full border border-rose-500/45 bg-rose-500/10" />
          <span className="sos-radar-2 absolute w-36 h-36 rounded-full border border-sky-400/35 bg-sky-500/5" />
          <div className="relative w-24 h-24 rounded-3xl bg-gradient-to-br from-rose-500 to-pink-700 flex items-center justify-center shadow-[0_0_55px_rgba(244,63,94,0.5)] border border-rose-200/40">
            <ShieldAlert className="w-12 h-12 text-white" />
          </div>
        </div>
        <h1 className="text-4xl font-extrabold tracking-tight text-white">SafeCircle AI</h1>
        <p className="text-xs font-semibold uppercase tracking-[0.26em] text-sky-400 mt-2">
          Personal Safety &amp; Rapid Response
        </p>
        <p className="text-[11px] text-slate-500 mt-10 animate-pulse">Tap anywhere to continue</p>
      </div>
    );
  }

  const pillars = [
    {
      icon: <Mic className="w-5 h-5 text-rose-400" />,
      title: 'One-Tap & Live Voice SOS',
      desc: 'Continuous Groq Whisper listening catches "Help Me" and "Emergency" automatically with live transcript forwarding.',
    },
    {
      icon: <Activity className="w-5 h-5 text-amber-400" />,
      title: 'Fall Sensor & Signal Fusion',
      desc: '5-second IMU trajectory analysis detects hard falls and shares peak acceleration & stillness telemetry instantly.',
    },
    {
      icon: <Users className="w-5 h-5 text-emerald-400" />,
      title: 'Nearest-Volunteer Dispatch',
      desc: 'Verified responders claim nearby alerts atomically and stream live GPS directly to you and your trusted contacts.',
    },
    {
      icon: <Navigation className="w-5 h-5 text-sky-400" />,
      title: 'Safe Routes & Live Tracking',
      desc: 'Automatic Top 3 nearest police stations & hospitals plus email alerts with /track live links for loved ones.',
    },
  ];

  return (
    <div className="min-h-screen flex flex-col justify-between px-5 py-8 sm:py-12 max-w-2xl mx-auto safe-pt safe-pb">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2.5">
          <div className="w-10 h-10 rounded-2xl bg-gradient-to-br from-rose-500/30 to-pink-600/20 border border-rose-400/40 flex items-center justify-center">
            <ShieldAlert className="w-5 h-5 text-rose-400" />
          </div>
          <div>
            <div className="text-sm font-extrabold text-white">SafeCircle AI</div>
            <div className="text-[10px] uppercase tracking-widest text-sky-400 font-semibold">Our Mission</div>
          </div>
        </div>
        <span className="sc-badge bg-emerald-500/10 text-emerald-300 border border-emerald-400/30">
          <ShieldCheck className="w-3 h-3" /> 24/7 Ready
        </span>
      </div>

      {/* Mission & Pillars */}
      <div className="py-8 space-y-6">
        <div className="space-y-3 text-center sm:text-left">
          <h1 className="text-3xl sm:text-4xl font-extrabold tracking-tight text-white leading-[1.12]">
            Nobody should ever face an emergency alone.
          </h1>
          <p className="text-sm sm:text-base text-slate-400 leading-relaxed">
            SafeCircle AI connects you, your trusted contacts, and nearby verified volunteers in real time — turning
            critical seconds into coordinated action.
          </p>
        </div>

        <div className="grid sm:grid-cols-2 gap-3">
          {pillars.map((p) => (
            <div key={p.title} className="sc-card p-4 space-y-1.5">
              <div className="w-9 h-9 rounded-xl bg-white/[0.05] border border-white/[0.08] flex items-center justify-center">
                {p.icon}
              </div>
              <div className="text-sm font-bold text-white pt-1">{p.title}</div>
              <p className="text-xs text-slate-400 leading-relaxed">{p.desc}</p>
            </div>
          ))}
        </div>
      </div>

      {/* CTA Actions */}
      <div className="space-y-3">
        <button onClick={() => navigate('/auth?mode=register')} className="sc-btn-danger w-full py-3.5 text-base">
          <UserPlus className="w-4 h-4" /> Create Account <ArrowRight className="w-4 h-4" />
        </button>
        <button onClick={() => navigate('/auth?mode=login')} className="sc-btn-ghost w-full py-3.5 text-sm font-bold">
          <Lock className="w-4 h-4" /> I already have an account — Sign In
        </button>
      </div>
    </div>
  );
};
