import { describe, expect, it } from 'vitest';
import { EnvSchema } from './env';

const base = {
  DATABASE_URL: 'postgresql://x:y@localhost:5432/db',
  JWT_SECRET: 'x'.repeat(32),
};

describe('env notifier settings (D-30)', () => {
  it('defaults to the console notifier', () => {
    expect(EnvSchema.parse(base).NOTIFIER).toBe('console');
  });

  it('requires a bot token for telegram', () => {
    expect(EnvSchema.safeParse({ ...base, NOTIFIER: 'telegram' }).success).toBe(false);
    expect(
      EnvSchema.safeParse({ ...base, NOTIFIER: 'telegram', TELEGRAM_BOT_TOKEN: '123:abc' }).success,
    ).toBe(true);
  });

  it('refuses msg91 until it is implemented', () => {
    const res = EnvSchema.safeParse({ ...base, NOTIFIER: 'msg91' });
    expect(res.success).toBe(false);
    expect(JSON.stringify(res.error?.issues)).toContain('not implemented');
  });
});
