import { describe, expect, it } from 'vitest';
import {
  ALMOST_TURN_TEMPLATE,
  almostTurnMessage,
  fillTemplate,
  OTP_TEMPLATE,
  otpMessage,
  SMS_MAX_CHARS,
  TEMPLATE_VAR_MAX,
} from './templates';

// Worst realistic values: 3-digit token, longest allowed variable, a production-length link.
const LINK = 'https://clinicq-pilot.vercel.app/t/0b9f6a52-1c2d-4e3f-8a9b-0c1d2e3f4a5b';

describe('notification templates', () => {
  it('uses DLT-style {#var#} placeholders', () => {
    expect(ALMOST_TURN_TEMPLATE.match(/\{#var#\}/g)).toHaveLength(3);
    expect(OTP_TEMPLATE.match(/\{#var#\}/g)).toHaveLength(1);
  });

  it('keeps the almost-turn message within one SMS for worst-case values', () => {
    const text = almostTurnMessage({
      tokenNo: 999,
      doctorName: 'D'.repeat(80),
      link: LINK,
    });
    expect(text.length).toBeLessThanOrEqual(SMS_MAX_CHARS);
    expect(text).toContain(LINK);
    expect(text).toContain('999');
  });

  it('truncates long names to the variable limit, never the link', () => {
    const text = almostTurnMessage({ tokenNo: 7, doctorName: 'Dr. ' + 'x'.repeat(60), link: LINK });
    expect(text).toContain('Dr. ' + 'x'.repeat(TEMPLATE_VAR_MAX - 4) + ':');
    expect(text).not.toContain('x'.repeat(TEMPLATE_VAR_MAX));
    expect(text.endsWith(LINK)).toBe(true);
  });

  it('builds the OTP message within one SMS', () => {
    const text = otpMessage({ code: '048213' });
    expect(text).toContain('048213');
    expect(text.length).toBeLessThanOrEqual(SMS_MAX_CHARS);
  });

  it('fills placeholders in order and rejects a wrong number of values', () => {
    expect(fillTemplate('a {#var#} b {#var#}', ['1', '2'])).toBe('a 1 b 2');
    expect(() => fillTemplate('a {#var#}', [])).toThrow();
    expect(() => fillTemplate('a {#var#}', ['1', '2'])).toThrow();
  });
});
