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

  it('allows the test notifier only with NODE_ENV=test (D-48)', () => {
    expect(EnvSchema.safeParse({ ...base, NODE_ENV: 'test', NOTIFIER: 'test' }).success).toBe(true);
    for (const NODE_ENV of ['development', 'production']) {
      const res = EnvSchema.safeParse({ ...base, NODE_ENV, NOTIFIER: 'test' });
      expect(res.success).toBe(false);
      expect(JSON.stringify(res.error?.issues)).toContain('NODE_ENV=test');
    }
  });

  it('refuses msg91 until it is implemented', () => {
    const res = EnvSchema.safeParse({ ...base, NOTIFIER: 'msg91' });
    expect(res.success).toBe(false);
    expect(JSON.stringify(res.error?.issues)).toContain('not implemented');
  });
});

describe('env OTP settings (3.3, D-32)', () => {
  const prod = {
    ...base,
    NODE_ENV: 'production',
    OTP_PEPPER: 'p'.repeat(32),
    OTP_TICKET_SECRET: 't'.repeat(32),
  };

  it('requires OTP in production and not elsewhere, unless set', () => {
    expect(EnvSchema.parse(prod).REQUIRE_OTP).toBe(true);
    expect(EnvSchema.parse(base).REQUIRE_OTP).toBe(false);
    expect(EnvSchema.parse({ ...prod, REQUIRE_OTP: 'false' }).REQUIRE_OTP).toBe(false);
    expect(EnvSchema.parse({ ...base, REQUIRE_OTP: 'true' }).REQUIRE_OTP).toBe(true);
  });

  it('needs a pepper and a ticket secret in production', () => {
    expect(EnvSchema.safeParse({ ...prod, OTP_PEPPER: undefined }).success).toBe(false);
    expect(EnvSchema.safeParse({ ...prod, OTP_TICKET_SECRET: 'short' }).success).toBe(false);
    expect(EnvSchema.safeParse(base).success).toBe(true);
  });

  it('refuses Telegram with required OTP in production: codes must reach the phone', () => {
    const res = EnvSchema.safeParse({ ...prod, NOTIFIER: 'telegram', TELEGRAM_BOT_TOKEN: '1:a' });
    expect(res.success).toBe(false);
    expect(
      EnvSchema.safeParse({
        ...prod,
        NOTIFIER: 'telegram',
        TELEGRAM_BOT_TOKEN: '1:a',
        REQUIRE_OTP: 'false',
      }).success,
    ).toBe(true);
  });
});

describe('env demo reset (5.5, D-49)', () => {
  it('is off unless DEMO_RESET=true', () => {
    expect(EnvSchema.parse(base).DEMO_RESET).toBe(false);
    expect(EnvSchema.parse({ ...base, DEMO_RESET: 'true' }).DEMO_RESET).toBe(true);
  });
});
