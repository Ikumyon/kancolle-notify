import * as v from 'valibot';

export const API_ERROR_CODES = {
  UNAUTHORIZED: 'unauthorized',
  FORBIDDEN: 'forbidden',
  NOT_FOUND: 'not_found',
  CONFLICT: 'conflict',
  PAYLOAD_TOO_LARGE: 'payload_too_large',
  PROTOCOL_MISMATCH: 'protocol_mismatch',
  INVALID_REQUEST: 'invalid_request',
  INVALID_BATCH: 'invalid_batch',
  INTERNAL_ERROR: 'internal_error',
} as const;

export const ApiErrorDetailSchema = v.object({
  code: v.pipe(v.string(), v.minLength(1)),
  message: v.pipe(v.string(), v.minLength(1)),
  retryable: v.optional(v.boolean()),
  details: v.optional(v.unknown()),
});
export type ApiErrorDetail = v.InferOutput<typeof ApiErrorDetailSchema>;

export const ApiErrorResponseSchema = v.object({
  error: ApiErrorDetailSchema,
});
export type ApiErrorResponse = v.InferOutput<typeof ApiErrorResponseSchema>;
