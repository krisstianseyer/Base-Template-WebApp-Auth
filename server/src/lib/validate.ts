import type { ZodSchema } from 'zod';
import { badRequest } from './errors';

/** Parse and validate input with a zod schema, mapping errors to 400. */
export function parse<T>(schema: ZodSchema<T>, data: unknown): T {
  const result = schema.safeParse(data);
  if (!result.success) {
    throw badRequest('validation_error', 'Validation failed', result.error.flatten());
  }
  return result.data;
}
