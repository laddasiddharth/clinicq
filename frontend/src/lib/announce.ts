'use client';

/**
 * Waiting-room sound (D-27): a chime made with the Web Audio API (no audio file) and a spoken
 * announcement in the page's language when the device has a voice for it, else en-IN (D-47).
 * Browsers block both until the page has had a user gesture, unless the kiosk browser allows
 * autoplay (Chrome: --autoplay-policy=no-user-gesture-required).
 */

let ctx: AudioContext | null = null;

/**
 * Try to start audio. Call on load (works when the browser allows autoplay) and again from a
 * click. Resolves true when sound can play.
 */
export async function unlockAudio(): Promise<boolean> {
  try {
    ctx ??= new AudioContext();
    if (ctx.state !== 'running') {
      // resume() can stay pending without a gesture; don't wait on it forever.
      await Promise.race([ctx.resume(), new Promise((r) => setTimeout(r, 300))]);
    }
    return ctx.state === 'running';
  } catch {
    return false;
  }
}

export function audioUnlocked(): boolean {
  return ctx?.state === 'running';
}

/**
 * Call `cb` once audio starts running after `unlockAudio` gave up waiting: `resume()` from a
 * click can take longer than its 300 ms on a slow or background tab. Returns an unsubscribe.
 */
export function onAudioRunning(cb: () => void): () => void {
  const audio = ctx;
  if (!audio) return () => {};
  const listener = () => {
    if (audio.state === 'running') cb();
  };
  audio.addEventListener('statechange', listener);
  return () => audio.removeEventListener('statechange', listener);
}

/** Two soft tones, ~1.2 s. Does nothing while audio is locked. */
export function chime(): void {
  if (!ctx || ctx.state !== 'running') return;
  const start = ctx.currentTime + 0.05;
  [
    { freq: 880, at: 0 },
    { freq: 660, at: 0.45 },
  ].forEach(({ freq, at }) => {
    const osc = ctx!.createOscillator();
    const gain = ctx!.createGain();
    osc.type = 'sine';
    osc.frequency.value = freq;
    const t = start + at;
    gain.gain.setValueAtTime(0, t);
    gain.gain.linearRampToValueAtTime(0.35, t + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.75);
    osc.connect(gain).connect(ctx!.destination);
    osc.start(t);
    osc.stop(t + 0.8);
  });
}

/** What the TV says for a called token (D-27). Priority tokens show "E", so no number. */
export function announcementText(tokenNo: number, isPriority: boolean, doctorName: string) {
  return isPriority ? `Emergency patient, ${doctorName}` : `Token ${tokenNo}, ${doctorName}`;
}

/**
 * Speak `text` in `lang` (BCP 47, e.g. `te-IN`). English always speaks, with an en-IN voice if
 * the device has one. Other languages speak only when the device has a voice for them; returns
 * false otherwise, so the caller can say it in English instead (D-47). Safe when unsupported.
 */
export function speak(text: string, lang = 'en-IN'): boolean {
  if (typeof speechSynthesis === 'undefined') return false;
  const voice = speechSynthesis.getVoices().find((v) => v.lang.replace('_', '-') === lang);
  if (!voice && !lang.startsWith('en')) return false;
  const u = new SpeechSynthesisUtterance(text);
  u.lang = lang;
  if (voice) u.voice = voice;
  u.rate = 0.9;
  speechSynthesis.speak(u);
  return true;
}
