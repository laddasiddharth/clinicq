import type { Request } from 'express';
import { AppError } from './errors';

/** A route parameter as a non-empty string (Express 5 types params as string | string[]). */
export function routeParam(req: Request, name: string): string {
  const value: unknown = req.params[name];
  if (typeof value !== 'string' || value.length === 0 || value.length > 100) {
    throw new AppError('VALIDATION_ERROR', 400, `Invalid ${name}`);
  }
  return value;
}
