import { DeletionError, createDeletion, validId } from './session-delete.js';

export const name = 'local-session-delete';

export const inject = [
  'agentLoop',
  'agents',
  'connection',
  'sessionPersistence',
  'sessions',
  'storageDomain',
  'workspaceRegistry',
];

const PATH = '/api/local-session-delete.confirm';
const MAX_REQUEST_BYTES = 2048;

export async function apply(ctx) {
  const deletion = createDeletion(ctx);
  await deletion.recover();
  ctx.connection.fetch.register({
    path: PATH,
    methods: ['POST'],
    requestBody: 'streaming',
    async fetch(request) {
      const input = await readInput(request);
      if (input?.confirmed !== true || !validId(input.sessionId)) {
        return Response.json({ code: 'invalid' }, { status: 400 });
      }
      try {
        await deletion.remove(input.sessionId);
        return Response.json({ deleted: true });
      } catch (error) {
        if (error instanceof DeletionError) {
          return Response.json({ code: error.code }, { status: error.status });
        }
        ctx.logger.warn('local-session-delete: %s', error);
        return Response.json({ code: 'failed' }, { status: 500 });
      }
    },
  });
}

async function readInput(request) {
  const mediaType = request.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  if (mediaType !== 'application/json' || request.body === null) return;
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_REQUEST_BYTES) {
        await reader.cancel();
        return;
      }
      chunks.push(value);
    }
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, size)));
  } catch {
    return;
  } finally {
    reader.releaseLock();
  }
}
