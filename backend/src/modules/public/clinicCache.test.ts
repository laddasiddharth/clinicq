import { describe, expect, it } from 'vitest';
import { ClinicPageCache } from './clinicCache';

describe('ClinicPageCache (D-46)', () => {
  function setup(ttlMs = 30_000) {
    let now = 1_000_000;
    const cache = new ClinicPageCache<string>(ttlMs, () => now);
    return { cache, advance: (ms: number) => (now += ms) };
  }

  it('returns an entry until its time is up, then forgets it', () => {
    const { cache, advance } = setup();
    cache.set('sunrise', 'clinic-1', 'page');
    expect(cache.get('sunrise')).toBe('page');
    advance(29_999);
    expect(cache.get('sunrise')).toBe('page');
    advance(1);
    expect(cache.get('sunrise')).toBeUndefined();
    expect(cache.size).toBe(0);
  });

  it('forgetClinic drops every slug of that clinic only', () => {
    const { cache } = setup();
    cache.set('sunrise', 'clinic-1', 'a');
    cache.set('Sunrise', 'clinic-1', 'b'); // routes match slugs as typed
    cache.set('moon', 'clinic-2', 'c');
    cache.forgetClinic('clinic-1');
    expect(cache.get('sunrise')).toBeUndefined();
    expect(cache.get('Sunrise')).toBeUndefined();
    expect(cache.get('moon')).toBe('c');
  });

  it('drops expired entries when adding, so it never outgrows the clinics in use', () => {
    const { cache, advance } = setup();
    cache.set('a', 'clinic-1', 'a');
    cache.set('b', 'clinic-2', 'b');
    advance(30_000);
    cache.set('c', 'clinic-3', 'c');
    expect(cache.size).toBe(1);
  });

  it('a TTL of 0 turns it off', () => {
    const { cache } = setup(0);
    cache.set('sunrise', 'clinic-1', 'page');
    expect(cache.get('sunrise')).toBeUndefined();
    expect(cache.size).toBe(0);
  });

  it('clear empties it', () => {
    const { cache } = setup();
    cache.set('sunrise', 'clinic-1', 'page');
    cache.clear();
    expect(cache.size).toBe(0);
  });
});
