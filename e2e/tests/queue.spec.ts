import { expect, test, type APIRequestContext } from '@playwright/test';
import fixture from '../fixture.json' with { type: 'json' };
import { API_URL } from '../playwright.config';

/** The OTP the test notifier "sent" to `phone` (D-48), waiting until it is there. */
async function otpFor(request: APIRequestContext, phone: string): Promise<string> {
  let code: string | undefined;
  await expect
    .poll(async () => {
      const res = await request.get(`${API_URL}/test/outbox`, { params: { to: phone } });
      expect(res.ok()).toBe(true);
      const { messages } = (await res.json()) as { messages: { kind: string; message: string }[] };
      code = messages.findLast((m) => m.kind === 'OTP')?.message.match(/\b\d{6}\b/)?.[0];
      return code;
    })
    .toBeTruthy();
  return code!;
}

test('patient takes a token, reception calls them, the patient sees it live', async ({
  browser,
  request,
}) => {
  // Patient, on a phone.
  const phoneContext = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  const patient = await phoneContext.newPage();
  await patient.goto(`/c/${fixture.clinic.slug}`);
  await patient.getByText(fixture.doctor.name).click();
  await patient.getByLabel('Patient name').fill(fixture.patient.name);
  await patient.getByLabel('Mobile number').fill(fixture.patient.phone);
  await patient.getByRole('button', { name: 'Send code' }).click();

  const code = await otpFor(request, `+91${fixture.patient.phone}`);
  await patient.getByLabel('6-digit code').fill(code);
  await patient.getByRole('button', { name: 'Verify and get my token' }).click();

  await expect(patient).toHaveURL(/\/t\/[0-9a-f-]{36}$/);
  await expect(patient.getByText('Waiting', { exact: true })).toBeVisible();

  // Receptionist, in a second browser (own cookies).
  const deskContext = await browser.newContext();
  const desk = await deskContext.newPage();
  await desk.goto('/login');
  await desk.getByLabel('Email').fill(fixture.reception.email);
  await desk.getByLabel('Password').fill(fixture.reception.password);
  await desk.getByRole('button', { name: 'Log in' }).click();
  await expect(desk).toHaveURL(/\/panel$/);

  await desk.getByRole('button', { name: /Call next \(#1\)/ }).click();

  // The patient's page updates over the socket: no reload.
  await expect(patient.getByText("It's your turn. Please go in.")).toBeVisible();

  await desk.getByRole('button', { name: /^Done/ }).click();
  await expect(patient.getByText('Consultation done. Get well soon.')).toBeVisible();

  await phoneContext.close();
  await deskContext.close();
});
