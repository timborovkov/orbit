import { defineRailway, github, image, project, service, volume } from 'railway/iac';

// Railway reads this file only through `railway config plan` and `railway config apply`,
// never during a deploy. Omitting a service or volume here deletes it on the next apply.
export default defineRailway(() => {
  const region = 'europe-west4-drams3a';
  const repo = github('timborovkov/orbit', { branch: 'main', checkSuites: false });
  // Both app services migrate before deploy; scripts/migrate.ts serialises them with
  // advisory locks, and a collation repair can rebuild every index, hence the long timeout.
  const migrate = ['env NODE_ENV=production bun --bun --no-env-file scripts/migrate.ts'];

  const postgresData = volume('postgres-volume', { region, sizeMB: 50000 });
  const rustfsData = volume('rustfs-volume', { region, sizeMB: 50000 });

  const postgres = service('Postgres', {
    source: image('pgvector/pgvector:pg17'),
    replicas: { [region]: 1 },
    networking: { privateNetworkEndpoint: 'postgres' },
    volumeMounts: { '/var/lib/postgresql/data': postgresData },
  });

  const rustfs = service('RustFS', {
    source: image('rustfs/rustfs:1.0.6'),
    replicas: { [region]: 1 },
    networking: { privateNetworkEndpoint: 'rustfs' },
    volumeMounts: { '/data': rustfsData },
  });

  const web = service('web', {
    source: repo,
    build: { builder: 'DOCKERFILE', dockerfilePath: 'docker/web.Dockerfile' },
    deploy: {
      preDeployCommand: migrate,
      preDeployTimeoutSeconds: 1800,
      healthcheckPath: '/health',
      healthcheckTimeout: 30,
      restartPolicyMaxRetries: 3,
    },
    replicas: { [region]: 1 },
  });

  const worker = service('worker', {
    source: repo,
    build: { builder: 'DOCKERFILE', dockerfilePath: 'docker/worker.Dockerfile' },
    deploy: {
      preDeployCommand: migrate,
      preDeployTimeoutSeconds: 1800,
      restartPolicyMaxRetries: 3,
    },
    replicas: { [region]: 1 },
  });

  // The public landing page: a static Railway Website, served from the edge without a container.
  const site = service('site', {
    source: github('timborovkov/orbit', {
      branch: 'main',
      checkSuites: false,
      rootDirectory: 'site',
    }),
    build: { builder: 'RAILPACK', watchPatterns: ['/site/**'] },
    replicas: { [region]: 1 },
    cdn: { enabled: true },
    domains: ['orbit.timb.dev'],
  });

  return project('Orbit', {
    id: '5406a440-b29a-4c46-aabb-26882a5af4e0',
    // Variables, secrets included, stay in the Railway dashboard.
    variables: { managed: false },
    resources: [postgres, rustfs, web, worker, site, postgresData, rustfsData],
  });
});
