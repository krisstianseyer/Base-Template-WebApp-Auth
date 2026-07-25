import { z, type ZodSchema } from 'zod';
import { badRequest } from './errors';

/** Parse and validate input with a zod schema, mapping errors to 400. */
export function parse<T>(schema: ZodSchema<T>, data: unknown): T {
  const result = schema.safeParse(data);
  if (!result.success) {
    throw badRequest('validation_error', 'Validation failed', result.error.flatten());
  }
  return result.data;
}

/**
 * `:id` route params. Every id in this schema is a uuid, and an unvalidated one
 * reaches Postgres as `invalid input syntax for type uuid` — a 500 for what is
 * really a bad request, trivially triggerable by anyone.
 */
export const idParamSchema = z.object({ id: z.string().uuid() });
