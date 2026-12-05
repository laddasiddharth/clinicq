import { OtpSendInput, OtpVerifyInput } from '@clinicq/shared';
import { Router } from 'express';
import { sendOtp, verifyOtp } from './otp.service';

/** Phone verification (Phase 3.3). Mounted at /public/otp. Limits are DB counts (D-12). */
export function createOtpRouter() {
  const router = Router();

  router.post('/send', async (req, res) => {
    const { phone } = OtpSendInput.parse(req.body);
    res.status(202).json(await sendOtp(phone, req.ip));
  });

  router.post('/verify', async (req, res) => {
    const { requestId, code } = OtpVerifyInput.parse(req.body);
    res.json(await verifyOtp(requestId, code));
  });

  return router;
}
