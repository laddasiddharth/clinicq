/** "+919876543123" → "98xxxxx123". Empty or redacted values become "—". */
export function maskPhone(phone: string): string {
  const digits = phone.replace(/\D/g, '').slice(-10);
  if (digits.length !== 10) return '—';
  return `${digits.slice(0, 2)}xxxxx${digits.slice(-3)}`;
}
