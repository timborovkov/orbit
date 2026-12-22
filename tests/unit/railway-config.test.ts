import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

import { createRailwayContext, project } from 'railway/iac';

import railwayProgram from '../../.railway/railway';

const migrateCommand = 'env NODE_ENV=production bun --bun --no-env-file scripts/migrate.ts';

type Resource = {
  address: string;
  build?: { builder?: string; dockerfilePath?: string };
  deploy?: { preDeployCommand?: string[]; healthcheckPath?: string };
  volumeAttachments?: Record<string, { mountPath: string }>;
};

async function railwayResources() {
  const context = createRailwayContext({ environment: 'production', command: 'plan' });
  const definition = await railwayProgram(context, project);
  return new Map(
    (definition.resources as Resource[]).map((resource) => [resource.address, resource]),
  );
}

describe('Railway deploy migration config', () => {
  test('web and worker build their Dockerfiles and migrate before deploy', async () => {
    const resources = await railwayResources();
    const web = resources.get('service.web');
    const worker = resources.get('service.worker');
    expect(web?.build).toEqual({ builder: 'DOCKERFILE', dockerfilePath: 'docker/web.Dockerfile' });
    expect(web?.deploy?.preDeployCommand).toEqual([migrateCommand]);
    expect(web?.deploy?.healthcheckPath).toBe('/health');
    expect(worker?.build).toEqual({
      builder: 'DOCKERFILE',
      dockerfilePath: 'docker/worker.Dockerfile',
    });
    expect(worker?.deploy?.preDeployCommand).toEqual([migrateCommand]);
  });

  test('every service and data volume is declared, since an apply deletes omitted ones', async () => {
    const resources = await railwayResources();
    expect([...resources.keys()].sort()).toEqual([
      'service.Postgres',
      'service.RustFS',
      'service.site',
      'service.web',
      'service.worker',
      'volume.postgres-volume',
      'volume.rustfs-volume',
    ]);
    expect(
      resources.get('service.Postgres')?.volumeAttachments?.['postgres-volume']?.mountPath,
    ).toBe('/var/lib/postgresql/data');
    expect(resources.get('service.RustFS')?.volumeAttachments?.['rustfs-volume']?.mountPath).toBe(
      '/data',
    );
  });

  test('runtime images ship migrate script, drizzle SQL, and web start wrapper', () => {
    const webDockerfile = readFileSync('docker/web.Dockerfile', 'utf8');
    const workerDockerfile = readFileSync('docker/worker.Dockerfile', 'utf8');

    expect(webDockerfile).toContain(
      'COPY --chown=bun:bun scripts/migrate.ts scripts/start-web.ts ./scripts/',
    );
    expect(webDockerfile).toContain('COPY --chown=bun:bun apps/web/drizzle ./apps/web/drizzle');
    expect(webDockerfile).toContain(
      'CMD ["bun", "--bun", "--no-env-file", "scripts/start-web.ts"]',
    );

    expect(workerDockerfile).toContain(
      'COPY --chown=bun:bun scripts/migrate.ts ./scripts/migrate.ts',
    );
    expect(workerDockerfile).toContain('COPY --chown=bun:bun apps/web/drizzle ./apps/web/drizzle');
  });

  test('Compose web build differs from Railway only by its Sentry upload inputs', () => {
    const railway = readFileSync('docker/web.Dockerfile', 'utf8');
    const sentry = readFileSync('docker/web.sentry.Dockerfile', 'utf8');
    const compose = readFileSync('docker-compose.yml', 'utf8');
    const sentryInputs = [
      'ARG SENTRY_ORG',
      'ARG SENTRY_PROJECT',
      'RUN --mount=type=secret,id=sentry_auth_token,env=SENTRY_AUTH_TOKEN \\',
      '    bun run --filter @orbit/web build',
    ].join('\n');

    expect(compose).toContain('dockerfile: docker/web.sentry.Dockerfile');
    expect(sentry).toContain(sentryInputs);
    expect(railway).not.toContain('type=secret');
    expect(sentry.replace(sentryInputs, 'RUN bun run --filter @orbit/web build')).toBe(railway);
  });

  test('Full validation web smoke supplies DATABASE_URL for startup migrations', () => {
    const ci = readFileSync('.github/workflows/ci.yml', 'utf8');
    expect(ci).toContain('Smoke test web container');
    expect(ci).toContain('host.docker.internal:5432/orbit_smoke');
    expect(ci).toContain('--add-host=host.docker.internal:host-gateway');
    expect(ci).toContain('-e DATABASE_URL');
  });
});
