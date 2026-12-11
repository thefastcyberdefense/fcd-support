// Authored, fresh-cluster fixtures only. Never reads an existing environment.
import { randomBytes } from 'node:crypto';
import { lstat, mkdir, realpath, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const syntheticSchemaRevision = '000021';
const roles = [
  'webhook',
  'admin',
  'reply',
  'outbound',
  'notification',
  'maintenance',
  'health',
  'backup',
  'verify_backup',
  'checkpoint',
  'archive_reader',
  'migrator',
] as const;
const resourceRoles = [
  'webhook',
  'admin',
  'reply',
  'outbound',
  'notification',
  'maintenance',
  'health',
  'backup',
  'verify_backup',
  'checkpoint',
  'migrate',
  'restore',
] as const;
const secret = () => `synthetic_${randomBytes(24).toString('hex')}`;
function serialize(values: Readonly<Record<string, string>>): string {
  return Object.entries(values)
    .map(([key, value]) => `${key}=${value}\n`)
    .join('');
}

export async function writeRuntimeHostFixture(
  root: string,
  project: string,
  revision: string,
  profile: 'standard' | 'ci-recovery' | 'v1-enabled' = 'standard',
): Promise<void> {
  try {
    const validProfiles: readonly string[] = ['standard', 'ci-recovery', 'v1-enabled'];
    if (
      !validProfiles.includes(profile) ||
      !isAbsolute(root) ||
      resolve(root) !== root ||
      basename(root) !== project ||
      !/^fcd-support-host-test-[a-z0-9-]{1,32}$/u.test(project) ||
      !/^[a-f0-9]{40}$/u.test(revision)
    )
      throw new Error('invalid');
    const parent = dirname(root);
    if ((await realpath(parent)) !== parent || !(await lstat(parent)).isDirectory())
      throw new Error('invalid');
    await mkdir(root, { mode: 0o700 });
    const put = async (path: string, value: string) => {
      const target = join(root, path);
      await mkdir(dirname(target), { recursive: true, mode: 0o700 });
      await writeFile(target, value, { mode: 0o600, flag: 'wx' });
    };
    for (const directory of ['config', 'secrets', 'state', 'socket', 'logs'])
      await mkdir(join(root, directory), { mode: 0o700 });
    const resources = Object.fromEntries(
      resourceRoles.map((role) => [role, { cpus: 0.5, memoryMiB: 512, pids: 128, tmpfsMiB: 64 }]),
    );
    const common = {
      MODEL_EXECUTION_ENABLED: 'false',
      OUTBOUND_EXECUTION_ENABLED: 'false',
      N8N_EXECUTION_ENABLED: 'false',
      OPS_POLL_MS: '1000',
      OPS_BATCH_SIZE: '5',
      OPS_LEASE_MS: '60000',
      OPS_MAX_CALL_MS: '20000',
      OPS_SHUTDOWN_GRACE_MS: '5000',
      OPS_STOP_GRACE_MS: '30000',
      OPS_HEALTH_STALE_MS: '60000',
      OPS_HOST_CPUS: '4',
      OPS_HOST_MEMORY_MIB: '8192',
      OPS_RESOURCE_LIMITS_JSON: JSON.stringify(resources),
      OPS_RESOURCE_BOUNDS_JSON: JSON.stringify({
        minimum: { cpus: 0.05, memoryMiB: 32, pids: 16, tmpfsMiB: 1 },
        maximum: { cpus: 2, memoryMiB: 2048, pids: 512, tmpfsMiB: 128 },
      }),
      BACKUP_DAILY_RETENTION: '45',
      BACKUP_MONTHLY_RETENTION: '6',
      BACKUP_CALENDAR: '*-*-* 02:00:00 UTC',
      MAINTENANCE_CALENDAR: '*-*-* *:00/5:00 UTC',
      OPS_SCHEMA_REVISION: syntheticSchemaRevision,
    };
    await put('config/common.env', serialize(common));
    for (const role of resourceRoles.filter((role) => role !== 'migrate'))
      await put(`config/${role.replaceAll('_', '-')}.env`, '# Authored synthetic host fixture\n');
    await put('config/migrate.env', '# Authored synthetic host fixture\n');
    const archive = { BACKUP_ARCHIVE_DIRECTORY: '/var/lib/fcd-support/backups' };
    const temporary = { BACKUP_TMPFS_DIRECTORY: '/run/fcd-support' };
    const checkpointBounds = {
      CHECKPOINT_MAX_ROWS: '1000',
      CHECKPOINT_MAX_PAYLOAD_BYTES: '1048576',
    };
    const checkpoint = {
      CHECKPOINT_ARCHIVE_DIRECTORY: '/var/lib/fcd-support/backups',
      ...checkpointBounds,
    };
    for (const [role, settings] of Object.entries({
      backup: { ...archive, ...temporary },
      'verify-backup': archive,
      checkpoint,
      restore: {
        ...checkpointBounds,
        CHECKPOINT_MAX_AGE_MS:
          profile === 'ci-recovery' || profile === 'v1-enabled' ? '600000' : '60000',
        RESTORE_BATCH_LIMIT: '10',
        RESTORE_MAX_BATCHES: '100',
        PROMOTION_HOST_CHECK_TIMEOUT_MS: common.OPS_MAX_CALL_MS,
      },
    }))
      await writeFile(join(root, `config/${role}.env`), serialize(settings), { mode: 0o600 });
    const outboundBounds = {
      global1Minute: 10,
      globalUtcDay: 100,
      leaseMs: 30000,
      maximumDefiniteRetries: 1,
      messengerAccount1Minute: 10,
      perContact15Minute: 2,
      perContact24Hour: 5,
      providerTimeoutMs: 1000,
      retryBaseMs: 100,
      retryMaximumMs: 1000,
      whatsappAccount1Minute: 10,
      workerBatchSize: 5,
    };
    // Replace only known role files in this newly authored synthetic fixture.
    await writeFile(
      join(root, 'config/reply.env'),
      serialize({
        REPLY_FAQ_POLICY_JSON: JSON.stringify({
          ambiguityMargin: 0.1,
          minimumSimilarity: 0.8,
          maximumCandidates: 10,
        }),
        REPLY_OUTBOUND_BOUNDS_JSON: JSON.stringify(outboundBounds),
      }),
      { mode: 0o600 },
    );
    await writeFile(
      join(root, 'config/maintenance.env'),
      serialize({
        REPLY_OUTBOUND_BOUNDS_JSON: JSON.stringify(outboundBounds),
        OPS_LEARNING_WINDOW_MS: '86400000',
        OPS_LEARNING_POLICY_JSON: JSON.stringify({
          minimumGroupCount: 3,
          digestIntervalMilliseconds: 259200000,
          maximumQuestionsPerDigest: 5,
          questionCooldownMilliseconds: 604800000,
          maximumDigestAppearances: 2,
          maximumObservationsPerRun: 1000,
        }),
      }),
      { mode: 0o600 },
    );
    const passwords = Object.fromEntries(roles.map((role) => [role, secret()])) as Record<
      (typeof roles)[number],
      string
    >;
    const owner = secret(),
      restoredOwner = secret();
    const uri = (user: string, password: string, host = 'postgres') =>
      `postgresql://${user}:${password}@${host}:5432/fcd_support_test`;
    const roleUri = (role: (typeof roles)[number], host = 'postgres') =>
      uri(`fcd_synthetic_${role}`, passwords[role], host);
    const keyring = JSON.stringify({
      activeVersion: 'synthetic_v1',
      keys: [{ version: 'synthetic_v1', keyBase64url: randomBytes(32).toString('base64url') }],
    });
    const files: Record<string, string> = {
      'postgres/postgres-password': owner,
      'bootstrap/bootstrap-database': uri('postgres', owner),
      'webhook/webhook-database': roleUri('webhook'),
      'webhook/meta-app-secret': secret(),
      'webhook/meta-verify-token': secret(),
      'webhook/webhook-keyring': keyring,
      'admin/admin-database': roleUri('admin'),
      'admin/admin-session': randomBytes(32).toString('base64url'),
      'admin/admin-mfa': randomBytes(32).toString('base64url'),
      'admin/admin-keyring': keyring,
      'reply/reply-database': roleUri('reply'),
      'reply/reply-keyring': keyring,
      'outbound/outbound-database': roleUri('outbound'),
      'outbound/outbound-keyring': keyring,
      'notification/notification-database': roleUri('notification'),
      'maintenance/maintenance-database': roleUri('maintenance'),
      'maintenance/maintenance-keyring': keyring,
      'health/health-database': roleUri('health'),
      'backup/backup-database': roleUri('backup'),
      'backup/recovery-hmac': secret(),
      'verify-backup/verify-database': roleUri('verify_backup'),
      'checkpoint/checkpoint-database': roleUri('checkpoint'),
      'migrate/migrate-database': roleUri('migrator'),
      'restore/restore-postgres-password': restoredOwner,
      'restore/restore-database': uri('postgres', restoredOwner, 'fcd-support-restore-postgres'),
      'restore/restore-archive-database': roleUri('archive_reader', 'fcd-support-source-postgres'),
      'restore/restore-checkpoint-database': roleUri('checkpoint', 'fcd-support-source-postgres'),
      'restore/restore-migrator-database': roleUri('migrator', 'fcd-support-restore-postgres'),
      'restore/restore-keyring': keyring,
      ...(profile === 'v1-enabled'
        ? {
            'reply/manifest-key': secret(),
            'outbound/meta-page-token': secret(),
            'outbound/meta-whatsapp-token': secret(),
            'outbound/meta-page-id': 'synthetic_page_id',
            'outbound/meta-phone-id': 'synthetic_phone_id',
          }
        : {}),
    };
    if (profile === 'v1-enabled') {
      await put(
        'config/model.env',
        serialize({
          MANIFEST_BASE_URL: 'http://manifest:2099/v1',
          MANIFEST_MODEL: 'auto',
          MANIFEST_TIMEOUT_MS: '10000',
          MANIFEST_MAX_RESPONSE_BYTES: '65536',
          MANIFEST_MAX_OUTPUT_TOKENS: '512',
          MANIFEST_DELETION_RETENTION_APPROVED: 'true',
          MANIFEST_LIMITS_WITHIN_DEPLOYMENT_CEILINGS: 'true',
          MANIFEST_PRIVATE_ROUTE_VERIFIED: 'true',
          MANIFEST_PROVIDER_ALLOWLIST_APPROVED: 'true',
          MANIFEST_RECORDING_DISABLED: 'true',
          MODEL_ARCHITECTURE_PROVIDER_CEILING: '1',
          MODEL_APPROVED_PROVIDER_ATTEMPTS: '1',
          MODEL_COOLDOWN_MS: '0',
          MODEL_MAX_CALLS_PER_CONTACT_15_MINUTES: '5',
          MODEL_MAX_CALLS_PER_CONTACT_24_HOURS: '20',
          MODEL_MAX_CALLS_PER_UTC_DAY: '50',
          MODEL_MAX_CONCURRENT_CALLS: '2',
          MODEL_MAX_CONTEXT_ITEMS: '6',
          MODEL_MAX_INPUT_CODE_POINTS: '4000',
          MODEL_MAX_OUTPUT_TOKENS: '512',
          MODEL_MAX_QUEUE_DEPTH: '4',
          MODEL_MAX_RESPONSE_BYTES: '65536',
          MODEL_TOTAL_TIMEOUT_MS: '15000',
        }),
      );
      await writeFile(
        join(root, 'config/reply.env'),
        serialize({
          REPLY_MANIFEST_ATTESTATION_JSON: JSON.stringify({
            verified: true,
            operationalLimits: {
              concurrentCalls: 2,
              cooldownMs: 0,
              globalUtcDayCalls: 50,
              outputTokens: 512,
              perContact15MinuteCalls: 5,
              perContact24HourCalls: 20,
              providerAttempts: 1,
              queueCapacity: 4,
              totalTimeoutMs: 15000,
            },
          }),
        }),
        { flag: 'a', mode: 0o600 },
      );
      await writeFile(
        join(root, 'config/outbound.env'),
        serialize({
          REPLY_OUTBOUND_BOUNDS_JSON: JSON.stringify(outboundBounds),
          META_OUTBOUND_TIMEOUT_MS: '10000',
          META_OUTBOUND_MAX_RESPONSE_BYTES: '65536',
          META_GRAPH_API_VERSION: 'v25.0',
          OUTBOUND_ALLOW_LOOPBACK_FAKE: 'false',
          OUTBOUND_META_BASE_URL: 'https://graph.facebook.com',
          OUTBOUND_MAX_GLOBAL_1_MINUTE: String(outboundBounds.global1Minute),
          OUTBOUND_MAX_GLOBAL_UTC_DAY: String(outboundBounds.globalUtcDay),
          OUTBOUND_MAX_LEASE_MS: String(outboundBounds.leaseMs),
          OUTBOUND_MAX_DEFINITE_RETRIES: String(outboundBounds.maximumDefiniteRetries),
          OUTBOUND_MAX_MESSENGER_ACCOUNT_1_MINUTE: String(outboundBounds.messengerAccount1Minute),
          OUTBOUND_MAX_PER_CONTACT_15_MINUTE: String(outboundBounds.perContact15Minute),
          OUTBOUND_MAX_PER_CONTACT_24_HOUR: String(outboundBounds.perContact24Hour),
          OUTBOUND_MAX_PROVIDER_TIMEOUT_MS: String(outboundBounds.providerTimeoutMs),
          OUTBOUND_MAX_RESPONSE_BYTES: '65536',
          OUTBOUND_MAX_WHATSAPP_ACCOUNT_1_MINUTE: String(outboundBounds.whatsappAccount1Minute),
          OUTBOUND_MAX_WORKER_BATCH_SIZE: String(outboundBounds.workerBatchSize),
          OUTBOUND_MIN_RETRY_BASE_MS: String(outboundBounds.retryBaseMs),
          OUTBOUND_MIN_RETRY_MAXIMUM_MS: String(outboundBounds.retryMaximumMs),
        }),
        { mode: 0o600 },
      );
    }
    for (const role of roles)
      files[`bootstrap/passwords/bootstrap-${role.replaceAll('_', '-')}-password`] =
        passwords[role];
    for (const [path, value] of Object.entries(files)) await put(`secrets/${path}`, value);
    // Real age keys are generated later by the pinned offline operations image.
    await mkdir(join(root, 'secrets/verify-backup'), { recursive: true, mode: 0o700 });
    await put('state/deployment.lock', '');
    const restoreProject = project.replace(
      'fcd-support-host-test-',
      'fcd-support-restore-host-test-',
    );
    const settings: Record<string, string> = {
      FCD_SUPPORT_REVISION: revision,
      FCD_SCHEMA_REVISION: syntheticSchemaRevision,
      FCD_RUNTIME_PROJECT: project,
      FCD_RESTORE_PROJECT: restoreProject,
      FCD_POSTGRES_VOLUME: `${project}-postgres`,
      FCD_RESTORE_VOLUME: `${restoreProject}-data`,
      FCD_BACKUP_VOLUME: `${project}-backups`,
      FCD_SUPPORT_IMAGE: `${project}-application:${revision}`,
      FCD_OPERATIONS_IMAGE: `${project}-operations:${revision}`,
      FCD_POSTGRES_IMAGE: `${project}-postgres:${revision}`,
      FCD_CONFIG_ROOT: join(root, 'config'),
      FCD_SECRET_ROOT: join(root, 'secrets'),
      FCD_STATE_ROOT: join(root, 'state'),
      FCD_ADMIN_SOCKET_ROOT: join(root, 'socket'),
      FCD_POSTGRES_DB: 'fcd_support_test',
      FCD_DATABASE_SCHEMA: 'public',
      FCD_DATABASE_ROLE_PREFIX: 'fcd_synthetic',
      FCD_INGRESS_NETWORK: `${project}-ingress`,
      FCD_NOTIFICATION_NETWORK: `${project}-notification`,
      FCD_ADMIN_BROWSER_PORT: '13004',
      FCD_ADMIN_ORIGIN: 'http://127.0.0.1:13004',
      FCD_COMMAND_TIMEOUT_SECONDS: '180',
      FCD_READY_TIMEOUT_SECONDS: '120',
      FCD_STOP_GRACE_MS: '30000',
      FCD_HEALTH_INTERVAL_MS: '2000',
      FCD_HEALTH_TIMEOUT_MS: '1000',
      FCD_HEALTH_RETRIES: '30',
      FCD_HEALTH_START_MS: '5000',
      ...(profile === 'v1-enabled'
        ? {
            FCD_MODEL_NETWORK: `${project}-model`,
            FCD_BACKUP_CALENDAR: '*-*-* 02:00:00 UTC',
            FCD_MAINTENANCE_CALENDAR: '*-*-* *:00/5:00 UTC',
            FCD_HEALTH_CALENDAR: '*-*-* *:*:00 UTC',
            FCD_MAINTENANCE_SLOT_SECONDS: '300',
            FCD_TIMER_TIMEOUT_SECONDS: '900',
            FCD_TIMER_MEMORY_MIB: '256',
            FCD_TIMER_TASKS_MAX: '128',
            FCD_TIMER_CPUS: '1',
            FCD_TIMER_ACCURACY_SECONDS: '1',
            FCD_TIMER_RANDOMIZED_DELAY_SECONDS: '0',
          }
        : {}),
    };
    for (const role of [...resourceRoles, 'postgres']) {
      const prefix = `FCD_${role.toUpperCase()}`;
      settings[`${prefix}_CPUS`] = '0.5';
      settings[`${prefix}_MEMORY_MIB`] = '512';
      settings[`${prefix}_PIDS`] = '128';
      settings[`${prefix}_TMPFS_MIB`] = '64';
    }
    await put('config/operations.env', serialize(settings));
  } catch {
    throw new Error('synthetic_host_fixture_invalid');
  }
}

if (
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  const [root, project, revision, profile = 'standard'] = process.argv.slice(2);
  if (
    (process.argv.length !== 5 && process.argv.length !== 6) ||
    root === undefined ||
    project === undefined ||
    revision === undefined ||
    (profile !== 'standard' && profile !== 'ci-recovery' && profile !== 'v1-enabled')
  )
    throw new Error('synthetic_host_fixture_invalid');
  await writeRuntimeHostFixture(root, project, revision, profile);
}
