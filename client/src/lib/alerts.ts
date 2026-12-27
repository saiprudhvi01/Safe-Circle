/**
 * Plays an audible Web Audio alert chime and triggers device vibration when an in-app
 * emergency alert arrives (works with zero external SMS/push gateways).
 */
export function triggerAlertCue(severity: 'SOS' | 'UPDATE' = 'SOS'): void {
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(severity === 'SOS' ? [250, 120, 250, 120, 350] : [140, 80, 140]);
    }
  } catch {
    // Vibration may be blocked by browser policy
  }

  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = severity === 'SOS' ? 'triangle' : 'sine';
    osc.frequency.setValueAtTime(severity === 'SOS' ? 880 : 620, ctx.currentTime);
    if (severity === 'SOS') {
      osc.frequency.setValueAtTime(660, ctx.currentTime + 0.14);
      osc.frequency.setValueAtTime(880, ctx.currentTime + 0.28);
    }
    gain.gain.setValueAtTime(0.08, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.45);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.46);
    osc.onended = () => ctx.close().catch(() => undefined);
  } catch {
    // Audio playback may require prior user gesture
  }
}
