import {
  CreateTokenInput,
  FindTokensInput,
  type FindTokensResponse,
  type IssueTokenResponse,
  type PublicClinicResponse,
  type PublicDisplayResponse,
  type TokenView,
} from '@clinicq/shared';
import { Router } from 'express';
import { z } from 'zod';
import { notFound } from '../../lib/errors';
import { createRateLimiter, type RateLimitOptions } from '../../middleware/rateLimit';
import { routeParam } from '../../lib/params';
import { cancelTokenByPatient, issueToken } from '../tokens/tokens.service';
import {
  findTokensForPhone,
  getDisplay,
  getPublicClinicCached,
  getTokenView,
} from './public.service';
import { afterQueueChange } from '../queues/queues.after';
import { canSendOtp, checkOtpTicket, verifiedPhone } from '../otp/otp.service';
import { createOtpRouter } from '../otp/otp.routes';

const TokenId = z.uuid();

/** Routes patients use without logging in. Mounted at /public. */
export function createPublicRouter(
  rateLimits: RateLimitOptions = {},
  { requireOtp }: { requireOtp: boolean },
) {
  const router = Router();
  router.use('/otp', createOtpRouter());

  const tokenLimiter = createRateLimiter(
    {
      name: 'token',
      windowMs: 60 * 60 * 1000,
      limit: 10,
      message: 'Too many tokens from this network. Please ask at the reception desk.',
    },
    rateLimits,
  );

  // Take a token by scanning the clinic's QR code (F3). Needs an OTP ticket when required (3.3).
  router.post('/doctors/:doctorId/tokens', tokenLimiter, async (req, res) => {
    const input = CreateTokenInput.parse(req.body);
    const { phoneVerified } = await checkOtpTicket(input.otpTicket, input.patientPhone, requireOtp);
    const result = await issueToken({
      doctorId: routeParam(req, 'doctorId'),
      patientName: input.patientName,
      patientPhone: input.patientPhone,
      phoneVerified,
      source: 'QR',
      day: input.day,
      lang: input.lang,
    });
    if (!result.existing) afterQueueChange(result.token.queueDayId); // after commit (D-20, D-31)
    const body: IssueTokenResponse = { token: result.token, existing: result.existing };
    res.status(result.existing ? 200 : 201).json(body);
  });

  // Clinic page after scanning the QR: doctors, open now?, how many waiting. Counts only.
  // Cached 30 s per process (D-46).
  router.get('/clinics/:slug', async (req, res) => {
    const body: PublicClinicResponse = {
      ...(await getPublicClinicCached(routeParam(req, 'slug'))),
      otpRequired: requireOtp,
      otpAvailable: canSendOtp(),
    };
    res.json(body);
  });

  // "Find my token" (3.4): always needs a verified phone, even when OTP is optional (D-33).
  router.post('/clinics/:slug/find-tokens', async (req, res) => {
    const { otpTicket } = FindTokensInput.parse(req.body);
    const phone = await verifiedPhone(otpTicket);
    const body: FindTokensResponse = await findTokensForPhone(routeParam(req, 'slug'), phone);
    res.json(body);
  });

  // Waiting-room TV: today's numbers for every active doctor (D-26). Counts and numbers only.
  router.get('/clinics/:slug/display', async (req, res) => {
    const body: PublicDisplayResponse = await getDisplay(routeParam(req, 'slug'));
    res.json(body);
  });

  // A patient's own token. The unguessable UUID is the only credential (D-09).
  router.get('/tokens/:id', async (req, res) => {
    const id = TokenId.safeParse(routeParam(req, 'id'));
    if (!id.success) throw notFound('Token');
    const body: TokenView = await getTokenView(id.data);
    res.json(body);
  });

  // Patient cancels their own token (F10, D-23). Same credential as reading it: the UUID.
  router.delete('/tokens/:id', async (req, res) => {
    const id = TokenId.safeParse(routeParam(req, 'id'));
    if (!id.success) throw notFound('Token');
    const { queueDayId, changed } = await cancelTokenByPatient(id.data);
    if (changed) afterQueueChange(queueDayId); // after commit (D-20, D-31)
    const body: TokenView = await getTokenView(id.data);
    res.json(body);
  });

  return router;
}
