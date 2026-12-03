import { CreateTokenInput, type IssueTokenResponse } from '@clinicq/shared';
import { Router } from 'express';
import { createRateLimiter, type RateLimitOptions } from '../../middleware/rateLimit';
import { routeParam } from '../../lib/params';
import { issueToken } from '../tokens/tokens.service';

/** Routes patients use without logging in. Mounted at /public. */
export function createPublicRouter(rateLimits: RateLimitOptions = {}) {
  const router = Router();

  const tokenLimiter = createRateLimiter(
    {
      windowMs: 60 * 60 * 1000,
      limit: 10,
      message: 'Too many tokens from this network. Please ask at the reception desk.',
    },
    rateLimits,
  );

  // Take a token by scanning the clinic's QR code (F3). OTP becomes required in Phase 3.
  router.post('/doctors/:doctorId/tokens', tokenLimiter, async (req, res) => {
    const input = CreateTokenInput.parse(req.body);
    const result = await issueToken({
      doctorId: routeParam(req, 'doctorId'),
      patientName: input.patientName,
      patientPhone: input.patientPhone,
      source: 'QR',
    });
    const body: IssueTokenResponse = { token: result.token, existing: result.existing };
    res.status(result.existing ? 200 : 201).json(body);
  });

  return router;
}
