// Sends beep / vibrate / shock commands to PiShock through its web API (https://apidocs.pishock.com).
// Safety: every command is capped by the PiShock settings (max shock intensity, max duration, time between
// shocks), on top of any limits set on the share code itself at pishock.com.
import type { Config } from './config.js';
import type { LogEntry } from './lovense.js';

export type PiShockMode = 'off' | 'beep' | 'vibrate' | 'shock';
export interface PiShockRule { mode: PiShockMode; intensity: number; duration: number }
export interface PiShockCommand { op: 0 | 1 | 2; mode: Exclude<PiShockMode, 'off'>; intensity: number; duration: number }

const OP = { shock: 0, vibrate: 1, beep: 2 } as const;
const API = 'https://do.pishock.com/api/apioperate';
const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, Math.round(Number(n) || 0)));

/**
 * The command for one event after scaling and all caps, or null when there is nothing to send.
 * `scale` is the event's size (0-15, damage: 5% of your health per step); 10 = the configured intensity.
 */
export function pishockCommand(cfg: Config['pishock'], rule: PiShockRule, scale: number | null): PiShockCommand | null {
  if (!rule || rule.mode === 'off' || !(rule.mode in OP)) return null;
  let intensity = Number(rule.intensity) || 0;
  if (scale !== null) intensity = intensity * Math.min(scale, 15) / 10;
  const cap = rule.mode === 'shock' ? cfg.maxShockIntensity : cfg.maxVibrateIntensity;
  intensity = clamp(intensity, 1, Math.min(100, cap));
  const duration = clamp(rule.duration, 1, Math.min(15, cfg.maxSeconds));
  if (rule.mode === 'shock' && cfg.maxShockIntensity < 1) return null;
  return { op: OP[rule.mode], mode: rule.mode, intensity, duration };
}

export class PiShock {
  lastError = '';
  lastOk = 0;
  private lastShock = 0;
  private busyUntil = 0;
  constructor(private getConfig: () => Config, private log: LogEntry[]) {}

  get ready() { const p = this.getConfig().pishock; return p.enabled && !!p.username && !!p.apikey && codes(p.shareCodes).length > 0; }
  get status() {
    const p = this.getConfig().pishock;
    if (!p.enabled) return 'off';
    if (!this.ready) return 'fill in username, API key and share code';
    return this.lastError || (this.lastOk ? 'OK' : 'ready (not used yet)');
  }

  /** Sends a command to every share code. Returns a short reason when it was skipped. */
  async send(cmd: PiShockCommand, label: string): Promise<string | null> {
    const cfg = this.getConfig();
    const p = cfg.pishock;
    if (!cfg.enabled || !this.ready) return 'PiShock is off or not set up';
    const now = Date.now();
    if (now < this.busyUntil) return this.skip(label, 'skipped: the last PiShock command is still running');
    if (cmd.mode === 'shock' && now - this.lastShock < p.secondsBetweenShocks * 1000) return this.skip(label, `skipped: less than ${p.secondsBetweenShocks}s since the last shock`);
    if (cmd.mode === 'shock') this.lastShock = now;
    this.busyUntil = now + cmd.duration * 1000;
    const results = await Promise.all(codes(p.shareCodes).map((code) => this.post(p, code, cmd)));
    const bad = results.filter((r) => r !== 'Operation Succeeded.');
    const what = `${cmd.mode}${cmd.mode === 'beep' ? '' : ' ' + cmd.intensity + '%'} for ${cmd.duration}s`;
    if (bad.length) { this.lastError = bad[0]; this.record(label, `PiShock ${what}: ${bad.join(' / ')}`, false); }
    else { this.lastError = ''; this.lastOk = Date.now(); this.record(label, `PiShock ${what}`, true); }
    return null;
  }

  private async post(p: Config['pishock'], code: string, cmd: PiShockCommand): Promise<string> {
    const body: Record<string, string> = { Username: p.username, Apikey: p.apikey, Code: code, Name: p.name || 'WoW LovenseLink', Op: String(cmd.op), Duration: String(cmd.duration) };
    if (cmd.mode !== 'beep') body.Intensity = String(cmd.intensity);
    try {
      const res = await fetch(API, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(8000) });
      const text = (await res.text()).trim();
      return res.ok ? text : `HTTP ${res.status} ${text}`.trim();
    } catch (e) { return `could not reach PiShock (${(e as Error).message})`; }
  }

  private skip(label: string, detail: string) { this.record(label, detail, true); return detail; }
  private record(label: string, detail: string, ok: boolean) {
    this.log.unshift({ ts: Date.now(), label, detail, ok });
    this.log.length = Math.min(this.log.length, 60);
    console.log(`[pishock] ${label}: ${detail}`);
  }
}

const codes = (s: string) => String(s || '').split(/[\s,]+/).map((c) => c.trim()).filter(Boolean);
