/**
 * Message templates. Written in the DLT format Indian SMS gateways register (`{#var#}` for each
 * variable), so the same text can be registered for MSG91/Fast2SMS later without rewording.
 * Every message must fit one SMS (160 GSM-7 characters) with worst-case values.
 */

export const SMS_MAX_CHARS = 160;
/** Longest value one `{#var#}` may carry (names are cut, links are not). */
export const TEMPLATE_VAR_MAX = 30;

const VAR = '{#var#}';

/** Vars: token number, doctor name, live token link. */
export const ALMOST_TURN_TEMPLATE = `Token ${VAR}, ${VAR}: almost your turn. Please come near the room. ${VAR}`;

/** Vars: 6-digit code. */
export const OTP_TEMPLATE = `${VAR} is your ClinicQ code to take a token. Valid for 5 minutes. Do not share it.`;

/** Put `values` into the template's placeholders, in order. Throws on a count mismatch. */
export function fillTemplate(template: string, values: string[]): string {
  const parts = template.split(VAR);
  if (parts.length - 1 !== values.length) {
    throw new Error(`template has ${parts.length - 1} variables, got ${values.length} values`);
  }
  return parts.reduce((out, part, i) => out + part + (values[i] ?? ''), '');
}

/** Cut a free-text value (a name) to the variable limit. */
const cut = (s: string) => s.trim().slice(0, TEMPLATE_VAR_MAX).trimEnd();

export function almostTurnMessage(v: { tokenNo: number; doctorName: string; link: string }) {
  return fillTemplate(ALMOST_TURN_TEMPLATE, [String(v.tokenNo), cut(v.doctorName), v.link]);
}

export function otpMessage(v: { code: string }) {
  return fillTemplate(OTP_TEMPLATE, [v.code]);
}
