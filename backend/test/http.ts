import type { Express } from 'express';
import request from 'supertest';
import { TEST_PASSWORD } from './factories';

/** A Supertest agent logged in as the given staff email (factories use TEST_PASSWORD). */
export async function loginAs(app: Express, email: string) {
  const agent = request.agent(app);
  const res = await agent.post('/auth/login').send({ email, password: TEST_PASSWORD });
  if (res.status !== 200) throw new Error(`login failed for ${email}: ${res.status}`);
  return agent;
}

/** A distinct valid Indian mobile number per index: +9190000000NN. */
export const phone = (i: number) => `90000${String(i).padStart(5, '0')}`;
