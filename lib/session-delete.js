import {
  lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, writeFile,
} from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';

export class DeletionError extends Error {
  constructor(code, status = 409, options) {
    super(code, options);
    this.code = code;
    this.status = status;
  }
}

export function validId(id) {
  return typeof id === 'string' && id.length > 0 && id.length <= 256 &&
    id !== '.' && id !== '..' && !/[\u0000-\u001f/\\]/.test(id);
}

export function createDeletion(ctx) {
  const persistence = ctx.sessionPersistence;
  const registry = ctx.workspaceRegistry;
  const root = typeof persistence.root === 'string' ? resolve(persistence.root) : null;
  const quarantine = root === null ? null : join(root, '.dsh-local-session-delete');
  const operations = new Map();
  const disposers = trackAgentHandles(ctx);

  ctx.on('workspace/session-unarchiving', ({ sessionId }) => {
    if (operations.has(sessionId)) throw new DeletionError('busy');
  });

  function remove(id) {
    const current = operations.get(id);
    if (current) return current;
    const operation = Promise.resolve().then(() => deleteSession(id)).finally(() => operations.delete(id));
    operations.set(id, operation);
    return operation;
  }

  async function deleteSession(id) {
    if (root === null || typeof persistence.findLog !== 'function' ||
        typeof persistence.readGenerationHeader !== 'function' ||
        typeof persistence.acquireLease !== 'function') {
      throw new DeletionError('storage');
    }

    const live = ctx.sessions.get(id);
    const agent = ctx.agents.get(id);
    const dispose = agent === undefined ? undefined : disposers.get(agent);
    if (live !== undefined && (agent?.session !== live || dispose === undefined)) {
      throw new DeletionError('open');
    }

    const selected = await persistence.findLog(id);
    const pending = !selected && live !== undefined && persistence.hasPendingSession?.(id) === true;
    if (!selected && !pending) throw new DeletionError('missing', 404);
    let dir;
    let metadata;
    if (selected) {
      dir = await verifiedSessionDirectory(root, selected.sourcePath);
      metadata = await persistence.readGenerationHeader(selected, id);
      if (metadata?.header.id !== id || (live && live.header.createdAt !== metadata.header.createdAt)) {
        throw new DeletionError('storage');
      }
    }

    const archived = registry.archivedSessionIds.includes(id);
    const pinIndex = registry.pinnedSessionIds.indexOf(id);
    const activity = await ctx.waterfall('workspace/session-activity', { sessionId: id }, () => Promise.resolve([]));
    if (activity.length) throw new DeletionError('active');

    if (!archived) {
      try {
        await registry.archiveSession(id);
      } catch (error) {
        if (error?.name === 'WorkspaceActiveSessionError') throw new DeletionError('active');
        throw error;
      }
    }

    let committed = false;
    let operationDir;
    let operationLease;
    let sessionLease;
    try {
      if (dispose && ctx.agents.get(id) === agent) await dispose();
      assertClosed(id);

      const latest = await persistence.findLog(id);
      if (!latest) {
        if (!pending) throw new DeletionError('storage');
        committed = true;
        await cleanupMetadata(id);
        return;
      }
      if (pending) {
        dir = await verifiedSessionDirectory(root, latest.sourcePath);
        metadata = await persistence.readGenerationHeader(latest, id);
        if (metadata?.header.id !== id || live.header.createdAt !== metadata.header.createdAt) {
          throw new DeletionError('storage');
        }
      }

      sessionLease = await takeLease(persistence, id, dir);
      assertClosed(id);

      const confirmed = await persistence.findLog(id);
      if (!confirmed || await verifiedSessionDirectory(root, confirmed.sourcePath) !== dir ||
          (await persistence.readGenerationHeader(confirmed, id))?.header.createdAt !== metadata.header.createdAt) {
        throw new DeletionError('storage');
      }

      await mkdir(quarantine, { mode: 0o700 }).catch((error) => {
        if (error.code !== 'EEXIST') throw error;
      });
      await checkedDirectory(quarantine, root);
      operationDir = await mkdtemp(join(quarantine, 'delete-'));
      operationLease = await takeLease(persistence, id, operationDir);
      await writeFile(join(operationDir, 'session.json'), JSON.stringify({ id }), { flag: 'wx', mode: 0o600, flush: true });
      await rename(dir, join(operationDir, 'data'));
      evictPersistenceCaches(persistence, id, confirmed.sourcePath);
      committed = true;
      await finish(id, operationDir);
    } catch (error) {
      if (committed) {
        ctx.logger.warn('local-session-delete: pending deletion for %s: %s', id, error);
        throw new DeletionError('pending', 500, { cause: error });
      }
      if (!archived) await updateFlags(id, pinIndex);
      throw error;
    } finally {
      try {
        await sessionLease?.release();
      } finally {
        await operationLease?.release();
        if (operationDir && !await statIfPresent(join(operationDir, 'data'))) {
          await rm(operationDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
        }
      }
    }
  }

  function assertClosed(id) {
    if (ctx.sessions.get(id) || ctx.agents.get(id)) throw new DeletionError('open');
  }

  function updateFlags(id, restorePinAt = -1) {
    return registry.enqueueOperation(async () => {
      const state = registry.requireState();
      const archivedSessionIds = state.archivedSessionIds.filter((value) => value !== id);
      const pinnedSessionIds = state.pinnedSessionIds.filter((value) => value !== id);
      if (restorePinAt >= 0) pinnedSessionIds.splice(restorePinAt, 0, id);
      await registry.setState({ ...state, archivedSessionIds, pinnedSessionIds });
    });
  }

  async function cleanupMetadata(id) {
    evictPersistenceCaches(persistence, id);
    await ctx.storageDomain.get('session_projcache')?.table('sessions').delete(id);
    for (const workspace of registry.list()) {
      if (workspace.record.sessionIds.includes(id)) await workspace.detachSession(id);
    }
    await updateFlags(id);
    evictInMemorySessionIndexes(ctx, registry, id);
    ctx.emit('api-session/removed', id);
  }

  async function finish(id, directory) {
    assertClosed(id);
    if (await persistence.findLog(id)) throw new DeletionError('storage');
    const data = join(directory, 'data');
    await checkedDirectory(data, directory);
    await cleanupMetadata(id);
    await rm(data, { recursive: true, force: false, maxRetries: 5, retryDelay: 50 });
  }

  async function recover() {
    if (quarantine === null) return;
    try {
      if (!await statIfPresent(quarantine)) return;
      await checkedDirectory(root);
      await checkedDirectory(quarantine, root);
      for (const entry of await readdir(quarantine, { withFileTypes: true })) {
        if (!entry.isDirectory() || !/^delete-[A-Za-z0-9]{6}$/.test(entry.name)) continue;
        const directory = join(quarantine, entry.name);
        try {
          await checkedDirectory(directory, quarantine);
          if (!await statIfPresent(join(directory, 'data'))) continue;
          const record = join(directory, 'session.json');
          const info = await lstat(record);
          if (!info.isFile() || info.size > 2048) continue;
          const { id } = JSON.parse(await readFile(record, 'utf8'));
          if (!validId(id)) continue;
          const lease = await takeLease(persistence, id, directory);
          try {
            await finish(id, directory);
          } finally {
            await lease.release();
          }
          await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
        } catch (error) {
          ctx.logger.warn('local-session-delete: could not resume a pending deletion: %s', error);
        }
      }
    } catch (error) {
      ctx.logger.warn('local-session-delete: could not scan for pending deletions: %s', error);
    }
  }

  return { remove, recover };
}

function trackAgentHandles(ctx) {
  const handles = new WeakMap();
  // Session controller discards the AgentHandle disposer after create/resume.
  // In 0.3.0-rc.4, agentLoop registers a plain { createAgent, resume, createFromData }
  // factory object on ctx.agents, so wrapping those methods retains every live disposer.
  const factory = ctx.agents.requireFactory().target;
  const candidateMethods = ['createAgent', 'resume', 'createFromData'];
  const targetMethods = candidateMethods.filter((key) => typeof factory[key] === 'function');
  if (targetMethods.length === 0 && typeof factory.initializeAgent === 'function') {
    targetMethods.push('initializeAgent');
  }
  if (targetMethods.length === 0) return handles;

  const originals = targetMethods.map((key) => ({
    key,
    fn: factory[key],
    descriptor: Object.getOwnPropertyDescriptor(factory, key),
  }));

  ctx.effect(() => {
    const wrappers = new Map();
    for (const { key, fn } of originals) {
      async function track(...args) {
        const result = await Reflect.apply(fn, this, args);
        if (result?.agent && typeof result.dispose === 'function') {
          handles.set(result.agent, result.dispose);
        }
        return result;
      }
      wrappers.set(key, track);
      factory[key] = track;
    }
    return () => {
      for (const { key, descriptor } of originals) {
        if (factory[key] !== wrappers.get(key)) continue;
        if (descriptor) Object.defineProperty(factory, key, descriptor);
        else delete factory[key];
      }
    };
  }, 'local-session-delete: track agent handles');
  return handles;
}

function evictPersistenceCaches(persistence, id, sourcePath) {
  persistence.coldLogMemo?.delete(id);
  if (sourcePath !== undefined) persistence.listedHeaders?.delete(sourcePath);
  const preparation = persistence.migrationPreparations?.get(id);
  if (preparation !== undefined) {
    persistence.migrationPreparations.delete(id);
    try {
      preparation.controller?.abort();
    } catch {
      // Best-effort abort for an obsolete historical migration preparation.
    }
  }
}

function evictInMemorySessionIndexes(ctx, registry, id) {
  registry.headers?.delete(id);
  registry.sessionPaths?.delete(id);
  registry.missingSessionPaths?.delete(id);
  registry.invalidSessionPaths?.delete(id);
  ctx.get('sessionStatus')?.records?.delete(id);
}

async function takeLease(persistence, id, dir) {
  try {
    return await persistence.acquireLease(id, undefined, dir);
  } catch (error) {
    if (error?.name === 'SessionAlreadyOwnedError') throw new DeletionError('open', 409, { cause: error });
    throw error;
  }
}

async function verifiedSessionDirectory(root, artifact) {
  const dir = dirname(artifact);
  const project = dirname(dir);
  if (dirname(project) !== root || project === root || !isAbsolute(artifact)) {
    throw new DeletionError('storage');
  }
  await checkedDirectory(root);
  await checkedDirectory(project, root);
  await checkedDirectory(dir, project);
  if (!(await lstat(artifact)).isFile()) throw new DeletionError('storage');
  return dir;
}

async function checkedDirectory(path, parent) {
  if (!(await lstat(path)).isDirectory()) throw new DeletionError('storage');
  if (parent && dirname(await realpath(path)) !== await realpath(parent)) {
    throw new DeletionError('storage');
  }
}

async function statIfPresent(path) {
  try {
    return await lstat(path);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}
