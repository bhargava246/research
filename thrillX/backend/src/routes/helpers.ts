import type { FastifyInstance, FastifyRequest } from 'fastify';
import { ZodError, type ZodTypeAny, type z } from 'zod';
import { HttpError } from '../lib/util.js';

export function parse<S extends ZodTypeAny>(schema: S, data: unknown): z.infer<S> {
  const r = schema.safeParse(data ?? {});
  if (!r.success) throw new HttpError(400, 'Validation failed', r.error.flatten());
  return r.data;
}
export const bodyOf = <S extends ZodTypeAny>(req: FastifyRequest, s: S) => parse(s, req.body);
export const queryOf = <S extends ZodTypeAny>(req: FastifyRequest, s: S) => parse(s, req.query);

export function installErrorHandler(app: FastifyInstance) {
  app.setErrorHandler((err: any, req, reply) => {
    if (err instanceof HttpError) return reply.status(err.status).send({ error: err.message, details: err.details });
    if (err instanceof ZodError) return reply.status(400).send({ error: 'Validation failed', details: err.flatten() });
    if (err.code === 11000) return reply.status(409).send({ error: 'Already exists' });
    if (err.statusCode && err.statusCode < 500) return reply.status(err.statusCode).send({ error: err.message });
    req.log.error(err);
    return reply.status(500).send({ error: 'Internal server error' });
  });
}

import { MAX_BYTES, sniffMime, validateUpload } from '../lib/storage.js';
/** Read a single uploaded file from a multipart request, with size/type validation and magic-byte sniffing. */
export async function readUpload(req: FastifyRequest): Promise<{ buf: Buffer; mime: string; filename: string; fields: Record<string, string> }> {
  const file = await (req as any).file({ limits: { fileSize: MAX_BYTES } });
  if (!file) throw new HttpError(400, 'No file uploaded');
  const buf: Buffer = await file.toBuffer();
  if (file.file.truncated) throw new HttpError(413, 'File too large (max 10 MB)');
  const sniffed = sniffMime(buf);
  const mime = sniffed ?? file.mimetype;
  if (!sniffed) throw new HttpError(415, 'Unrecognised file content. Upload JPG, PNG, WEBP, HEIC or PDF.');
  validateUpload(mime, buf.length);
  const fields: Record<string, string> = {};
  for (const [k, v] of Object.entries(file.fields ?? {})) { const f: any = v; if (f && typeof f.value === 'string') fields[k] = f.value; }
  return { buf, mime, filename: String(file.filename ?? 'file').replace(/[^\w.\- ]/g, '_').slice(0, 100), fields };
}
