import { describe, expect, it } from 'vitest';
import {
  CreateTokenInput,
  LoginInput,
  maskPhone,
  normalizeName,
  normalizePhone,
  WalkInInput,
} from './index';

describe('normalizePhone', () => {
  it.each([
    ['9876543210', '+919876543210'],
    ['98765 43210', '+919876543210'],
    ['+91-98765-43210', '+919876543210'],
    ['09876543210', '+919876543210'],
    ['919876543210', '+919876543210'],
  ])('%s → %s', (input, expected) => expect(normalizePhone(input)).toBe(expected));

  it.each(['12345', '5876543210', '98765432101', '', 'abcdefghij'])('rejects "%s"', (input) =>
    expect(normalizePhone(input)).toBeNull(),
  );
});

describe('maskPhone', () => {
  it('masks the middle digits', () => expect(maskPhone('+919876543123')).toBe('98xxxxx123'));
  it('handles empty and redacted values', () => {
    expect(maskPhone('')).toBe('—');
    expect(maskPhone('redacted')).toBe('—');
  });
});

describe('schemas', () => {
  const base = () => ({ patientName: 'Ravi', patientPhone: '9876543210' });
  it('CreateTokenInput normalizes name and phone', () => {
    const parsed = CreateTokenInput.parse({
      patientName: '  Ravi   Kumar ',
      patientPhone: '98765 43210',
    });
    expect(parsed).toEqual({
      patientName: 'Ravi Kumar',
      patientPhone: '+919876543210',
      day: 'today',
      lang: 'en', // D-47
    });
    expect(CreateTokenInput.safeParse({ ...base(), lang: 'fr' }).success).toBe(false);
  });

  it('CreateTokenInput rejects a bad phone', () => {
    const result = CreateTokenInput.safeParse({ patientName: 'Ravi', patientPhone: '123' });
    expect(result.success).toBe(false);
  });

  it('WalkInInput defaults isPriority and allows no phone', () => {
    expect(WalkInInput.parse({ patientName: 'Sita' })).toEqual({
      patientName: 'Sita',
      isPriority: false,
    });
  });

  it('LoginInput lowercases email', () => {
    expect(LoginInput.parse({ email: ' Owner@Demo.TEST ', password: 'x' }).email).toBe(
      'owner@demo.test',
    );
  });

  it('normalizeName', () => expect(normalizeName('  RAVI  kumar ')).toBe('ravi kumar'));
});
