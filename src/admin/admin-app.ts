import { randomBytes } from 'node:crypto';

import rateLimit from '@fastify/rate-limit';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';

import { noopSafeLogger, type SafeLogger } from '../logging.js';
import {
  MAX_BUDGET_MICRO_USD,
  MAX_RATE_MICRO_USD,
  parseUsdToMicroUsd,
} from '../model/gateway-budget.js';
import type { ModelGatewayBudgetSummary, ModelGatewayProfileView } from '../model/gateway-types.js';
import { parseModelPolicyValues } from '../model/model-policy-input.js';
import {
  type AdminAuthenticationResult,
  AdminIdentityConflictError,
  AdminIdentityNotAuthorizedError,
  AdminIdentityNotFoundError,
  type AdminMfaAuthenticationResult,
  type AdminRole,
  type ResolvedAdminSession,
} from '../persistence/postgres-admin-identity.js';
import {
  AdminControlConfigurationError,
  AdminControlConflictError,
  WebsiteImportError,
} from '../persistence/postgres-admin-controls.js';
import { KnowledgePublicationConflictError } from '../persistence/postgres-knowledge-publication.js';
import { LearningConflictError } from '../persistence/postgres-learning-service.js';
import {
  GatewayConfigurationError,
  GatewayEncryptionKeyMissingError,
  GatewayStateTransitionError,
} from '../persistence/postgres-model-gateway.js';
import {
  PolicyIdempotencyConflictError,
  PolicyRecordNotFoundError,
} from '../persistence/postgres-takeover-policy.js';
import {
  PolicyAuthorizationError,
  PolicyOwnerAuthorizationError,
} from '../policy/reviewer-principal.js';
import { renderInsightsPage } from './admin-controls-html.js';
import { registerAdminControlsRoutes } from './admin-controls-routes.js';
import type {
  AdminAccountSummary,
  AdminConsentIdentitySummary,
  AdminOutboundPolicySummary,
  AdminOutboundTemplateSummary,
  AdminPauseStateSummary,
  AdminPrivacyAccessBundle,
  AdminPrivacyLocationSummary,
  AdminPrivacyRequestSummary,
  AdminStaffCreateResult,
  AdminWebsiteSnapshotSummary,
} from './admin-controls-types.js';
import {
  type AdminAuditSummary,
  type AdminEscalationCount,
  type AdminInsightSummary,
  type AdminPolicySummary,
  type AdminProposalDetail,
  type AdminProposalSummary,
  type AdminQuestionSummary,
  renderConfirmationPage,
  renderKnowledgePage,
  renderLoginPage,
  renderMfaPage,
  renderModelPolicyPage,
  renderNewProposalPage,
  renderQuestionsPage,
  renderSafeErrorPage,
  renderSimpleModulePage,
} from './admin-html.js';
import { AdminSecretBytes, AdminSecretText } from './admin-types.js';
import { signAdminAction, verifyAdminAction, type AdminAction } from './admin-action.js';
import { registerOperationsRoutes } from './operations-routes.js';
import type { AdminOperationsPort } from './operations-types.js';

const bodyLimitBytes = 32 * 1024;
class AdminFormError extends Error {}
const sessionCookieName = 'fcd_admin_session';
const csrfCookieName = 'fcd_admin_csrf';
const referenceSchema = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const allRoles = [
  'administrator',
  'knowledge_editor',
  'knowledge_reviewer',
  'support_reviewer',
] as const satisfies readonly AdminRole[];

export interface AdminActor {
  readonly accountRef: string;
  readonly roles: readonly AdminRole[];
  readonly sessionToken: AdminSecretText;
}

export interface AdminIdentityPort {
  readonly beginPasswordAuthentication: (input: unknown) => Promise<AdminAuthenticationResult>;
  readonly completeMfaAuthentication: (input: unknown) => Promise<AdminMfaAuthenticationResult>;
  readonly resolveSession: (input: unknown) => Promise<ResolvedAdminSession | undefined>;
  readonly revokeSession: (input: unknown) => Promise<{ readonly status: 'applied' | 'duplicate' }>;
  readonly validateCsrf: (input: unknown) => Promise<boolean>;
}

export interface AdminDashboardPort {
  readonly answerQuestion: (input: unknown, actor: AdminActor) => Promise<void>;
  readonly createProposal: (input: unknown, actor: AdminActor) => Promise<void>;
  readonly getProposal: (versionRef: string, evaluatedAt?: Date) => Promise<AdminProposalDetail>;
  readonly listAudit: () => Promise<readonly AdminAuditSummary[]>;
  readonly listEscalationCounts: () => Promise<readonly AdminEscalationCount[]>;
  readonly listInsights: () => Promise<readonly AdminInsightSummary[]>;
  readonly listProposals: (
    filter?: AdminProposalFilter,
  ) => Promise<readonly AdminProposalSummary[]>;
  readonly listQuestions: () => Promise<readonly AdminQuestionSummary[]>;
  readonly listGatewayProfiles: () => Promise<readonly ModelGatewayProfileView[]>;
  readonly readActiveGatewayBudgetSummary: (
    evaluatedAt?: Date,
  ) => Promise<ModelGatewayBudgetSummary | undefined>;
  readonly createGatewayProfile: (input: unknown, actor: AdminActor) => Promise<void>;
  readonly testGatewayProfile: (
    input: { readonly gatewayRef: string; readonly requestKey: string; readonly testedAt: Date },
    actor: AdminActor,
  ) => Promise<void>;
  readonly transitionGatewayProfile: (input: unknown, actor: AdminActor) => Promise<void>;
  readonly listModelPolicies: () => Promise<readonly AdminPolicySummary[]>;
  readonly createModelPolicy: (input: unknown, actor: AdminActor) => Promise<void>;
  readonly transitionModelPolicy: (input: unknown, actor: AdminActor) => Promise<void>;
  readonly publishVersion: (input: unknown, actor: AdminActor) => Promise<void>;
  readonly retireVersion: (input: unknown, actor: AdminActor) => Promise<void>;
  readonly reviewVersion: (input: unknown, actor: AdminActor) => Promise<void>;
  readonly rollbackVersion: (input: unknown, actor: AdminActor) => Promise<void>;
  readonly submitVersion: (input: unknown, actor: AdminActor) => Promise<void>;
  readonly dismissQuestion?: (
    input: {
      readonly dismissedAt: Date;
      readonly questionRef: string;
      readonly reasonCode: string;
      readonly requestKey: string;
    },
    actor: AdminActor,
  ) => Promise<void>;
  readonly triggerInsightAggregation?: (
    input: {
      readonly requestKey: string;
      readonly runRef: string;
      readonly windowEndedAt: Date;
      readonly windowStartedAt: Date;
    },
    actor: AdminActor,
  ) => Promise<{
    readonly entryCount: number;
    readonly runRef: string;
    readonly status: 'created' | 'duplicate';
  }>;
  readonly triggerQuestionDigest?: (
    input: {
      readonly digestRef: string;
      readonly effectiveAt: Date;
      readonly requestKey: string;
    },
    actor: AdminActor,
  ) => Promise<{ readonly status: 'created' | 'duplicate' | 'empty' | 'not_due' }>;
  readonly listAccounts?: () => Promise<readonly AdminAccountSummary[]>;
  readonly createStaffAccount?: (
    input: {
      readonly accountRef: string;
      readonly loginName: string;
      readonly password: string;
      readonly roles: readonly AdminRole[];
      readonly requestKey: string;
      readonly createdAt: Date;
    },
    actor: AdminActor,
  ) => Promise<AdminStaffCreateResult>;
  readonly assignStaffRole?: (
    input: {
      readonly targetAccountRef: string;
      readonly role: AdminRole;
      readonly effectiveAt: Date;
      readonly requestKey: string;
    },
    actor: AdminActor,
  ) => Promise<void>;
  readonly revokeStaffRole?: (
    input: {
      readonly targetAccountRef: string;
      readonly role: AdminRole;
      readonly effectiveAt: Date;
      readonly requestKey: string;
    },
    actor: AdminActor,
  ) => Promise<void>;
  readonly revokeStaffSessions?: (
    input: { readonly targetAccountRef: string },
    actor: AdminActor,
  ) => Promise<void>;
  readonly disableStaffAccount?: (
    input: { readonly targetAccountRef: string; readonly requestKey: string },
    actor: AdminActor,
  ) => Promise<void>;
  readonly listPauseStates?: () => Promise<readonly AdminPauseStateSummary[]>;
  readonly pauseConversation?: (
    input: {
      readonly conversationId: string;
      readonly effectiveAt: Date;
      readonly requestKey: string;
    },
    actor: AdminActor,
  ) => Promise<void>;
  readonly resumeConversation?: (
    input: {
      readonly conversationId: string;
      readonly effectiveAt: Date;
      readonly requestKey: string;
    },
    actor: AdminActor,
  ) => Promise<void>;
  readonly listPrivacyRequests?: () => Promise<readonly AdminPrivacyRequestSummary[]>;
  readonly listPrivacyLocations?: (
    requestRef?: string,
  ) => Promise<readonly AdminPrivacyLocationSummary[]>;
  readonly reviewDeletionRequest?: (
    input: {
      readonly decidedAt: Date;
      readonly decision: 'approve' | 'reject';
      readonly reasonCode: 'customer_confirmed' | 'identity_ambiguous' | 'request_withdrawn';
      readonly requestKey: string;
      readonly requestRef: string;
      readonly verificationMethod: 'explicit_confirmation' | 'known_name';
    },
    actor: AdminActor,
  ) => Promise<void>;
  readonly executeDeletionRequest?: (
    input: { readonly executedAt: Date; readonly requestKey: string; readonly requestRef: string },
    actor: AdminActor,
  ) => Promise<void>;
  readonly reviewPrivacyRequest?: (
    input: {
      readonly decidedAt: Date;
      readonly decision: 'approve' | 'reject';
      readonly reasonCode: 'identity_verified' | 'identity_ambiguous' | 'request_withdrawn';
      readonly requestKey: string;
      readonly requestRef: string;
    },
    actor: AdminActor,
  ) => Promise<void>;
  readonly collectPrivacyAccessExport?: (
    input: { readonly collectedAt: Date; readonly requestKey: string; readonly requestRef: string },
    actor: AdminActor,
  ) => Promise<AdminPrivacyAccessBundle>;
  readonly executePrivacyCorrection?: (
    input: {
      readonly executedAt: Date;
      readonly fieldKey: string;
      readonly newValue: string;
      readonly requestKey: string;
      readonly requestRef: string;
    },
    actor: AdminActor,
  ) => Promise<void>;
  readonly attestPrivacyLocation?: (
    input: {
      readonly checkedAt: Date;
      readonly locationCode: string;
      readonly outcomeCode: 'location_complete' | 'location_failed' | 'location_not_applicable';
      readonly requestKey: string;
      readonly requestRef: string;
      readonly state: 'completed' | 'failed' | 'not_applicable';
    },
    actor: AdminActor,
  ) => Promise<void>;
  readonly listConsentIdentities?: () => Promise<readonly AdminConsentIdentitySummary[]>;
  readonly recordReviewerConsent?: (
    input: {
      readonly action: 'grant' | 'revoke';
      readonly category: string;
      readonly channelIdentityId: string;
      readonly requestKey: string;
      readonly sourceAt: Date;
      readonly wording: string;
      readonly wordingVersion: string;
    },
    actor: AdminActor,
  ) => Promise<void>;
  readonly recordMarketingReoptIn?: (
    input: {
      readonly categories: readonly string[];
      readonly channelIdentityId: string;
      readonly effectiveAt: Date;
      readonly requestKey: string;
      readonly verificationMethod: 'known_name' | 'same_channel_context';
      readonly wording: string;
      readonly wordingVersion: string;
    },
    actor: AdminActor,
  ) => Promise<void>;
  readonly listOutboundPolicies?: () => Promise<readonly AdminOutboundPolicySummary[]>;
  readonly createOutboundPolicy?: (
    input: {
      readonly createdAt: Date;
      readonly policyRef: string;
      readonly requestKey: string;
      readonly values: unknown;
    },
    actor: AdminActor,
  ) => Promise<void>;
  readonly transitionOutboundPolicy?: (
    input: {
      readonly action: 'activate' | 'approve' | 'retire' | 'submit';
      readonly effectiveAt: Date;
      readonly policyRef: string;
      readonly requestKey: string;
    },
    actor: AdminActor,
  ) => Promise<void>;
  readonly listOutboundTemplates?: () => Promise<readonly AdminOutboundTemplateSummary[]>;
  readonly createOutboundTemplate?: (
    input: {
      readonly category: AdminOutboundTemplateSummary['category'];
      readonly channelAccountId: string;
      readonly createdAt: Date;
      readonly locale: 'bn_BD' | 'en_US';
      readonly providerTemplateId: string;
      readonly requestKey: string;
      readonly templateName: string;
      readonly templateRef: string;
      readonly templateText: string;
    },
    actor: AdminActor,
  ) => Promise<void>;
  readonly transitionOutboundTemplate?: (
    input: {
      readonly action: 'activate' | 'approve' | 'retire' | 'submit';
      readonly effectiveAt: Date;
      readonly requestKey: string;
      readonly templateRef: string;
      readonly versionNumber: number;
    },
    actor: AdminActor,
  ) => Promise<void>;
  readonly listWebsiteSnapshots?: () => Promise<readonly AdminWebsiteSnapshotSummary[]>;
  readonly importWebsiteSource?: (
    input: {
      readonly fetchedAt: Date;
      readonly label?: string;
      readonly pastedHtmlOrText?: string;
      readonly requestKey: string;
      readonly url: string;
      readonly optionalDraft?: {
        readonly versionRef: string;
        readonly itemKey: string;
        readonly kind: 'business_fact' | 'faq';
        readonly questionEn: string;
        readonly questionBn: string;
        readonly answerEn: string;
        readonly answerBn: string;
      };
    },
    actor: AdminActor,
  ) => Promise<{ readonly sourceRef: string; readonly snapshotRef: string }>;
}

export interface AdminProposalFilter {
  readonly search?: string;
  readonly state?: string;
  readonly page?: number;
}

export interface BuildAdminAppOptions {
  readonly operations?: AdminOperationsPort;
  readonly listLimit?: number;
  readonly actionKey?: AdminSecretBytes;
  readonly actionTtlMilliseconds?: number;
  readonly dashboard: AdminDashboardPort;
  readonly identity: AdminIdentityPort;
  readonly logger?: SafeLogger | undefined;
  readonly nonceSource?: (() => string) | undefined;
  readonly now?: (() => Date) | undefined;
  readonly origin: string;
  readonly referenceSource?: (() => string) | undefined;
  readonly secureCookie: boolean;
}

interface AuthenticatedContext {
  readonly actor: AdminActor;
  readonly csrfToken: string;
  readonly session: ResolvedAdminSession;
  readonly sessionToken: AdminSecretText;
}

function parseCookies(value: string | undefined): Readonly<Record<string, string>> {
  if (value === undefined || value.length > 4096) return {};
  const cookies: Record<string, string> = {};
  for (const part of value.split(';')) {
    const index = part.indexOf('=');
    if (index <= 0) continue;
    const name = part.slice(0, index).trim();
    const rawValue = part.slice(index + 1).trim();
    if (!/^[a-z0-9_]{1,64}$/.test(name) || rawValue.length > 512) continue;
    try {
      cookies[name] = decodeURIComponent(rawValue);
    } catch {
      continue;
    }
  }
  return cookies;
}

function parseForm(body: unknown): Readonly<Record<string, string>> | undefined {
  if (typeof body !== 'string' || Buffer.byteLength(body, 'utf8') > bodyLimitBytes)
    return undefined;
  const result: Record<string, string> = {};
  let count = 0;
  for (const [name, value] of new URLSearchParams(body)) {
    count += 1;
    if (
      count > 32 ||
      !/^[A-Za-z][A-Za-z0-9]{0,63}$/.test(name) ||
      value.length > 5000 ||
      Object.hasOwn(result, name)
    ) {
      return undefined;
    }
    result[name] = value;
  }
  return result;
}

function formValue(
  form: Readonly<Record<string, string>>,
  name: string,
  maximumLength: number,
): string | undefined {
  const value = form[name];
  return value === undefined || value.length === 0 || value.length > maximumLength
    ? undefined
    : value;
}

function formNumber(form: Readonly<Record<string, string>>, name: string): number | undefined {
  const value = formValue(form, name, 32);
  if (value === undefined || !/^(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/u.test(value)) return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function policyValues(form: Readonly<Record<string, string>>) {
  try {
    return parseModelPolicyValues({
      approvedProviderAttempts: formNumber(form, 'approvedProviderAttempts'),
      architectureProviderCeiling: formNumber(form, 'architectureProviderCeiling'),
      concurrentCalls: formNumber(form, 'concurrentCalls'),
      cooldownMs: formNumber(form, 'cooldownMs'),
      faqAmbiguityMargin: formNumber(form, 'faqAmbiguityMargin'),
      faqMinimumSimilarity: formNumber(form, 'faqMinimumSimilarity'),
      globalUtcDayCalls: formNumber(form, 'globalUtcDayCalls'),
      maximumFaqCandidates: formNumber(form, 'maximumFaqCandidates'),
      outputTokens: formNumber(form, 'outputTokens'),
      perContact15MinuteCalls: formNumber(form, 'perContact15MinuteCalls'),
      perContact24HourCalls: formNumber(form, 'perContact24HourCalls'),
      queueCapacity: formNumber(form, 'queueCapacity'),
      totalTimeoutMs: formNumber(form, 'totalTimeoutMs'),
    });
  } catch {
    return undefined;
  }
}

function cookie(name: string, value: string, secure: boolean, httpOnly: boolean): string {
  return `${name}=${encodeURIComponent(value)}; Path=/${httpOnly ? '; HttpOnly' : ''}; SameSite=Strict${secure ? '; Secure' : ''}`;
}

function clearCookie(name: string, secure: boolean, httpOnly: boolean): string {
  return `${name}=; Path=/${httpOnly ? '; HttpOnly' : ''}; SameSite=Strict${secure ? '; Secure' : ''}; Max-Age=0`;
}

function securityHeaders(reply: FastifyReply, nonce?: string): FastifyReply {
  const styleSource = nonce === undefined ? "style-src 'none'" : `style-src 'nonce-${nonce}'`;
  reply.header('cache-control', 'no-store');
  if (nonce !== undefined || !reply.hasHeader('content-security-policy')) {
    reply.header(
      'content-security-policy',
      `default-src 'none'; ${styleSource}; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`,
    );
  }

  return reply
    .header('cross-origin-resource-policy', 'same-origin')
    .header('referrer-policy', 'same-origin')
    .header('x-content-type-options', 'nosniff')
    .header('x-frame-options', 'DENY');
}

function html(reply: FastifyReply, nonce: string, body: string, statusCode = 200) {
  return securityHeaders(reply, nonce).code(statusCode).type('text/html; charset=utf-8').send(body);
}

function redirect(reply: FastifyReply, location: string) {
  return securityHeaders(reply).code(303).header('location', location).send();
}

function hasRole(session: ResolvedAdminSession, required: readonly AdminRole[]): boolean {
  return (
    required.length === 0 ||
    session.roles.includes('administrator') ||
    required.some((role) => session.roles.includes(role))
  );
}

function routeReference(request: FastifyRequest, name = 'versionRef'): string | undefined {
  const params = request.params as Readonly<Record<string, unknown>>;
  const value = params[name];
  return typeof value === 'string' && referenceSchema.test(value) ? value : undefined;
}

function exactOrigin(request: FastifyRequest, origin: string): boolean {
  return request.headers.origin === origin;
}

export function buildAdminApp(options: BuildAdminAppOptions): FastifyInstance {
  const logger = options.logger ?? noopSafeLogger;
  const now = options.now ?? (() => new Date());
  const nonceSource = options.nonceSource ?? (() => randomBytes(18).toString('base64url'));
  const referenceSource =
    options.referenceSource ?? (() => `REQUEST_admin_${randomBytes(18).toString('hex')}`);
  const app = Fastify({ bodyLimit: bodyLimitBytes, exposeHeadRoutes: false, logger: false });
  const actionKey = options.actionKey ?? new AdminSecretBytes(randomBytes(32));
  const actionTtl = options.actionTtlMilliseconds ?? 900_000;
  if (!Number.isSafeInteger(actionTtl) || actionTtl < 60_000 || actionTtl > 3_600_000)
    throw new TypeError('Admin action lifetime is invalid');
  function issueAction(
    context: AuthenticatedContext,
    action: AdminAction['action'],
    reference = referenceSource(),
    priorVersionRef?: string,
    effectiveAt = now(),
  ): string {
    return signAdminAction(
      {
        action,
        reference,
        ...(priorVersionRef === undefined ? {} : { priorVersionRef }),
        requestKey: referenceSource(),
        effectiveAt: effectiveAt.toISOString(),
        expiresAt: now().getTime() + actionTtl,
      },
      context.sessionToken,
      actionKey,
    );
  }
  function readAction(
    context: AuthenticatedContext & { readonly form: Readonly<Record<string, string>> },
    action: AdminAction['action'],
    reference?: string,
  ): AdminAction {
    const token = formValue(context.form, 'actionToken', 4096);
    const parsed =
      token === undefined
        ? undefined
        : verifyAdminAction(token, context.sessionToken, actionKey, now());
    if (parsed?.action !== action || (reference !== undefined && parsed.reference !== reference))
      throw new AdminFormError();
    return parsed;
  }

  app.addContentTypeParser(
    'application/x-www-form-urlencoded',
    { bodyLimit: bodyLimitBytes, parseAs: 'string' },
    (_request, body, done) => {
      done(null, body);
    },
  );

  app.addHook('onSend', async (_request, reply, payload) => {
    securityHeaders(reply);
    return payload;
  });

  app.setNotFoundHandler(async (_request, reply) => {
    const nonce = nonceSource();
    return html(reply, nonce, renderSafeErrorPage(nonce, 404), 404);
  });

  app.setErrorHandler(async (error, request, reply) => {
    if (
      typeof error === 'object' &&
      error !== null &&
      'statusCode' in error &&
      error.statusCode === 429
    ) {
      const nonce = nonceSource();
      return html(reply, nonce, renderSafeErrorPage(nonce, 429), 429);
    }
    if (
      error instanceof PolicyAuthorizationError ||
      error instanceof PolicyOwnerAuthorizationError ||
      error instanceof AdminIdentityNotAuthorizedError
    ) {
      const nonce = nonceSource();
      return html(reply, nonce, renderSafeErrorPage(nonce, 403), 403);
    }
    if (
      error instanceof AdminFormError ||
      error instanceof GatewayConfigurationError ||
      error instanceof GatewayEncryptionKeyMissingError ||
      error instanceof GatewayStateTransitionError ||
      error instanceof AdminControlConfigurationError ||
      error instanceof AdminControlConflictError ||
      error instanceof WebsiteImportError ||
      error instanceof AdminIdentityConflictError ||
      error instanceof AdminIdentityNotFoundError ||
      error instanceof PolicyIdempotencyConflictError ||
      error instanceof PolicyRecordNotFoundError ||
      error instanceof LearningConflictError ||
      error instanceof KnowledgePublicationConflictError
    ) {
      const nonce = nonceSource();
      return html(reply, nonce, renderSafeErrorPage(nonce, 400), 400);
    }
    logger.error('admin_request_failed', { requestId: request.id, statusCode: 500 });
    const nonce = nonceSource();
    return html(reply, nonce, renderSafeErrorPage(nonce, 500), 500);
  });

  async function requireSession(
    request: FastifyRequest,
    reply: FastifyReply,
    requiredRoles: readonly AdminRole[] = allRoles,
  ): Promise<AuthenticatedContext | undefined> {
    const cookies = parseCookies(request.headers.cookie);
    const tokenValue = cookies[sessionCookieName];
    const csrfToken = cookies[csrfCookieName];
    if (tokenValue === undefined || csrfToken === undefined) {
      redirect(reply, '/login');
      return undefined;
    }
    let session: ResolvedAdminSession | undefined;
    try {
      session = await options.identity.resolveSession({
        sessionToken: new AdminSecretText(tokenValue),
      });
    } catch {
      session = undefined;
    }
    if (session === undefined) {
      reply.header('set-cookie', [
        clearCookie(sessionCookieName, options.secureCookie, true),
        clearCookie(csrfCookieName, options.secureCookie, false),
      ]);
      redirect(reply, '/login');
      return undefined;
    }
    if (!hasRole(session, requiredRoles)) {
      const nonce = nonceSource();
      html(reply, nonce, renderSafeErrorPage(nonce, 403), 403);
      return undefined;
    }
    return {
      actor: {
        accountRef: session.accountRef,
        roles: session.roles,
        sessionToken: new AdminSecretText(tokenValue),
      },
      csrfToken,
      session,
      sessionToken: new AdminSecretText(tokenValue),
    };
  }

  async function requireMutation(
    request: FastifyRequest,
    reply: FastifyReply,
    requiredRoles: readonly AdminRole[] = allRoles,
  ): Promise<
    (AuthenticatedContext & { readonly form: Readonly<Record<string, string>> }) | undefined
  > {
    if (!exactOrigin(request, options.origin)) {
      logger.warn('admin_request_rejected', {
        reason: 'invalid_origin',
        requestId: request.id,
        statusCode: 403,
      });
      const nonce = nonceSource();
      html(reply, nonce, renderSafeErrorPage(nonce, 403), 403);
      return undefined;
    }
    const form = parseForm(request.body);
    if (form === undefined) {
      const nonce = nonceSource();
      html(reply, nonce, renderSafeErrorPage(nonce, 400), 400);
      return undefined;
    }
    const context = await requireSession(request, reply, requiredRoles);
    if (context === undefined) return undefined;
    const providedCsrf = formValue(form, 'csrfToken', 512);
    if (providedCsrf === undefined || providedCsrf !== context.csrfToken) {
      const nonce = nonceSource();
      html(reply, nonce, renderSafeErrorPage(nonce, 403), 403);
      return undefined;
    }
    let valid: boolean;
    try {
      valid = await options.identity.validateCsrf({
        csrfToken: new AdminSecretText(providedCsrf),
        expectedOrigin: options.origin,
        requestOrigin: request.headers.origin,
        sessionToken: context.sessionToken,
      });
    } catch {
      valid = false;
    }
    if (!valid) {
      logger.warn('admin_request_rejected', {
        reason: 'csrf_denied',
        requestId: request.id,
        statusCode: 403,
      });
      const nonce = nonceSource();
      html(reply, nonce, renderSafeErrorPage(nonce, 403), 403);
      return undefined;
    }
    return { ...context, form };
  }

  app.get('/', async (_request, reply) => redirect(reply, '/knowledge'));

  async function loginPage(_request: FastifyRequest, reply: FastifyReply) {
    const nonce = nonceSource();
    return html(reply, nonce, renderLoginPage(nonce));
  }

  async function submitLogin(request: FastifyRequest, reply: FastifyReply) {
    if (!exactOrigin(request, options.origin)) {
      const nonce = nonceSource();
      return html(reply, nonce, renderSafeErrorPage(nonce, 403), 403);
    }
    const form = parseForm(request.body);
    const loginName = form === undefined ? undefined : formValue(form, 'loginName', 256);
    const password = form === undefined ? undefined : formValue(form, 'password', 256);
    if (loginName === undefined || password === undefined) {
      const nonce = nonceSource();
      return html(reply, nonce, renderLoginPage(nonce, 'Authentication failed.'), 401);
    }
    let result: AdminAuthenticationResult;
    try {
      result = await options.identity.beginPasswordAuthentication({
        loginName,
        password: new AdminSecretText(password),
      });
    } catch {
      result = { status: 'denied' };
    }
    if (result.status !== 'mfa_required') {
      const nonce = nonceSource();
      return html(reply, nonce, renderLoginPage(nonce, 'Authentication failed.'), 401);
    }
    reply.header('set-cookie', [
      cookie(sessionCookieName, result.sessionToken.reveal(), options.secureCookie, true),
      cookie(csrfCookieName, result.csrfToken.reveal(), options.secureCookie, false),
    ]);
    return redirect(reply, '/mfa');
  }

  app.get('/mfa', async (request, reply) => {
    const cookies = parseCookies(request.headers.cookie);
    const csrfToken = cookies[csrfCookieName];
    if (cookies[sessionCookieName] === undefined || csrfToken === undefined) {
      return redirect(reply, '/login');
    }
    const nonce = nonceSource();
    return html(reply, nonce, renderMfaPage(nonce, csrfToken));
  });

  async function submitMfa(request: FastifyRequest, reply: FastifyReply) {
    if (!exactOrigin(request, options.origin)) {
      const nonce = nonceSource();
      return html(reply, nonce, renderSafeErrorPage(nonce, 403), 403);
    }
    const form = parseForm(request.body);
    const cookies = parseCookies(request.headers.cookie);
    const code = form === undefined ? undefined : formValue(form, 'code', 8);
    const providedCsrf = form === undefined ? undefined : formValue(form, 'csrfToken', 512);
    const cookieCsrf = cookies[csrfCookieName];
    const sessionTokenValue = cookies[sessionCookieName];
    if (
      code === undefined ||
      providedCsrf === undefined ||
      providedCsrf !== cookieCsrf ||
      sessionTokenValue === undefined
    ) {
      const nonce = nonceSource();
      return html(
        reply,
        nonce,
        renderMfaPage(nonce, cookieCsrf ?? '', 'Authentication failed.'),
        401,
      );
    }
    const preauthenticationToken = new AdminSecretText(sessionTokenValue);
    const csrfValid = await options.identity.validateCsrf({
      csrfToken: new AdminSecretText(providedCsrf),
      expectedOrigin: options.origin,
      requestOrigin: request.headers.origin,
      sessionToken: preauthenticationToken,
    });
    if (!csrfValid) {
      const nonce = nonceSource();
      return html(reply, nonce, renderSafeErrorPage(nonce, 403), 403);
    }
    let result: AdminMfaAuthenticationResult;
    try {
      result = await options.identity.completeMfaAuthentication({
        code,
        preauthenticationToken,
      });
    } catch {
      result = { status: 'denied' };
    }
    if (result.status !== 'authenticated') {
      const nonce = nonceSource();
      return html(reply, nonce, renderMfaPage(nonce, cookieCsrf, 'Authentication failed.'), 401);
    }
    reply.header('set-cookie', [
      cookie(sessionCookieName, result.sessionToken.reveal(), options.secureCookie, true),
      cookie(csrfCookieName, result.csrfToken.reveal(), options.secureCookie, false),
    ]);
    return redirect(reply, '/knowledge');
  }

  // The deployed owner-only Unix socket does not supply a client IP. Give each
  // authentication route its own bounded budget without trusting request metadata.
  app.register(rateLimit, { global: false, cache: 1, keyGenerator: () => 'admin' });
  app.after(() => {
    app.get('/login', { config: { rateLimit: { max: 120, timeWindow: 10_000 } } }, loginPage);
    app.post('/login', { config: { rateLimit: { max: 30, timeWindow: 10_000 } } }, submitLogin);
    app.post('/mfa', { config: { rateLimit: { max: 30, timeWindow: 10_000 } } }, submitMfa);
  });

  app.post('/logout', async (request, reply) => {
    const context = await requireMutation(request, reply, []);
    if (context === undefined) return;
    await options.identity.revokeSession({ sessionToken: context.sessionToken });
    reply.header('set-cookie', [
      clearCookie(sessionCookieName, options.secureCookie, true),
      clearCookie(csrfCookieName, options.secureCookie, false),
    ]);
    return redirect(reply, '/login');
  });

  async function knowledgePage(
    request: FastifyRequest,
    reply: FastifyReply,
    selectedVersionRef?: string,
  ) {
    const context = await requireSession(request, reply);
    if (context === undefined) return;
    const query = request.query as Readonly<Record<string, unknown>>;
    const search = typeof query.search === 'string' ? query.search.slice(0, 200) : '';
    const state = typeof query.state === 'string' ? query.state : '';
    const page = query.page === undefined ? 1 : Number(query.page);
    if (!Number.isSafeInteger(page) || page < 1 || page > 10000) throw new AdminFormError();
    const proposals = await options.dashboard.listProposals({ search, state, page });
    const selected =
      selectedVersionRef === undefined
        ? undefined
        : await options.dashboard.getProposal(selectedVersionRef);
    const nonce = nonceSource();
    return html(
      reply,
      nonce,
      renderKnowledgePage({
        csrfToken: context.csrfToken,
        nonce,
        proposals,
        page,
        hasNextPage: proposals.length === (options.listLimit ?? 100),
        search,
        state,
        actionTokens:
          selected === undefined
            ? {}
            : Object.fromEntries(
                (['submit', 'approve', 'reject'] as const).map((action) => [
                  action,
                  issueAction(context, action, selected.versionRef),
                ]),
              ),
        selected,
        session: context.session,
      }),
    );
  }

  app.get('/knowledge', async (request, reply) => knowledgePage(request, reply));
  app.get('/knowledge/new', async (request, reply) => {
    const context = await requireSession(request, reply, ['knowledge_editor']);
    if (context === undefined) return;
    const query = request.query as Readonly<Record<string, unknown>>;
    const replacementRef =
      typeof query.replaces === 'string' && referenceSchema.test(query.replaces)
        ? query.replaces
        : undefined;
    const replacement =
      replacementRef === undefined
        ? undefined
        : await options.dashboard.getProposal(replacementRef);
    const nonce = nonceSource();
    return html(
      reply,
      nonce,
      renderNewProposalPage({
        actionToken: issueAction(
          context,
          'create',
          `VERSION_admin_${randomBytes(18).toString('hex')}`,
          replacementRef,
        ),
        replacement,
        csrfToken: context.csrfToken,
        nonce,
        session: context.session,
      }),
    );
  });
  app.get('/knowledge/:versionRef', async (request, reply) => {
    const versionRef = routeReference(request);
    if (versionRef === undefined) {
      const nonce = nonceSource();
      return html(reply, nonce, renderSafeErrorPage(nonce, 400), 400);
    }
    return knowledgePage(request, reply, versionRef);
  });

  app.post('/knowledge', async (request, reply) => {
    const context = await requireMutation(request, reply, ['knowledge_editor']);
    if (context === undefined) return;
    const action = readAction(context, 'create');
    await options.dashboard.createProposal(
      {
        answerBn: formValue(context.form, 'answerBn', 4000),
        answerEn: formValue(context.form, 'answerEn', 4000),
        createdAt: new Date(action.effectiveAt),
        itemKey: formValue(context.form, 'itemKey', 128),
        kind: formValue(context.form, 'kind', 32),
        questionBn: formValue(context.form, 'questionBn', 1000),
        questionEn: formValue(context.form, 'questionEn', 1000),
        requestKey: action.requestKey,
        sourceLabel: formValue(context.form, 'sourceLabel', 200),
        versionRef: action.reference,
        ...(action.priorVersionRef === undefined
          ? {}
          : { replacesVersionRef: action.priorVersionRef }),
      },
      context.actor,
    );
    return redirect(reply, '/knowledge');
  });

  async function knowledgeMutation(
    request: FastifyRequest,
    reply: FastifyReply,
    action: 'publish' | 'retire' | 'rollback',
  ) {
    const versionRef = routeReference(request);
    const context = await requireMutation(request, reply, ['knowledge_reviewer']);
    if (context === undefined) return;
    if (
      versionRef === undefined ||
      formValue(context.form, 'confirmationVersionRef', 128) !== versionRef
    ) {
      const nonce = nonceSource();
      return html(reply, nonce, renderSafeErrorPage(nonce, 400), 400);
    }
    const confirmed = readAction(context, action, versionRef);
    const input = {
      effectiveAt: new Date(confirmed.effectiveAt),
      requestKey: confirmed.requestKey,
      versionRef,
      ...(confirmed.priorVersionRef === undefined
        ? {}
        : { priorVersionRef: confirmed.priorVersionRef }),
    };
    if (action === 'publish') await options.dashboard.publishVersion(input, context.actor);
    else if (action === 'retire') await options.dashboard.retireVersion(input, context.actor);
    else await options.dashboard.rollbackVersion(input, context.actor);
    return redirect(reply, `/knowledge/${versionRef}`);
  }

  for (const action of ['publish', 'retire', 'rollback'] as const) {
    app.get(`/knowledge/:versionRef/${action}`, async (request, reply) => {
      const versionRef = routeReference(request);
      const context = await requireSession(request, reply, ['knowledge_reviewer']);
      if (context === undefined) return;
      if (versionRef === undefined) {
        const nonce = nonceSource();
        return html(reply, nonce, renderSafeErrorPage(nonce, 400), 400);
      }
      const query = request.query as Readonly<Record<string, unknown>>;
      let effectiveAt = now();
      if (query.effectiveAt !== undefined) {
        if (
          typeof query.effectiveAt !== 'string' ||
          !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(query.effectiveAt)
        )
          throw new AdminFormError();
        effectiveAt = new Date(`${query.effectiveAt}:00.000Z`);
        if (!Number.isFinite(effectiveAt.getTime()) || effectiveAt < now())
          throw new AdminFormError();
      }
      const proposal = await options.dashboard.getProposal(versionRef, effectiveAt);
      const nonce = nonceSource();
      return html(
        reply,
        nonce,
        renderConfirmationPage({
          action,
          actionToken: issueAction(
            context,
            action,
            versionRef,
            proposal.currentVersionRef,
            effectiveAt,
          ),
          effectiveAt,
          csrfToken: context.csrfToken,
          nonce,
          proposal,
          session: context.session,
        }),
      );
    });
    app.post(`/knowledge/:versionRef/${action}`, async (request, reply) =>
      knowledgeMutation(request, reply, action),
    );
  }

  app.post('/knowledge/:versionRef/submit', async (request, reply) => {
    const versionRef = routeReference(request);
    const context = await requireMutation(request, reply, ['knowledge_editor']);
    if (context === undefined) return;
    if (versionRef === undefined) {
      const nonce = nonceSource();
      return html(reply, nonce, renderSafeErrorPage(nonce, 400), 400);
    }
    const action = readAction(context, 'submit', versionRef);
    await options.dashboard.submitVersion(
      { effectiveAt: new Date(action.effectiveAt), requestKey: action.requestKey, versionRef },
      context.actor,
    );
    return redirect(reply, `/knowledge/${versionRef}`);
  });

  app.post('/knowledge/:versionRef/review', async (request, reply) => {
    const versionRef = routeReference(request);
    const context = await requireMutation(request, reply, ['knowledge_reviewer']);
    if (context === undefined) return;
    const action = formValue(context.form, 'action', 16);
    if (versionRef === undefined || (action !== 'approve' && action !== 'reject')) {
      const nonce = nonceSource();
      return html(reply, nonce, renderSafeErrorPage(nonce, 400), 400);
    }
    const confirmed = readAction(context, action, versionRef);
    await options.dashboard.reviewVersion(
      {
        action,
        effectiveAt: new Date(confirmed.effectiveAt),
        requestKey: confirmed.requestKey,
        versionRef,
      },
      context.actor,
    );
    return redirect(reply, `/knowledge/${versionRef}`);
  });

  app.get('/questions', async (request, reply) => {
    const context = await requireSession(request, reply);
    if (context === undefined) return;
    const questions = await options.dashboard.listQuestions();
    const nonce = nonceSource();
    return html(
      reply,
      nonce,
      renderQuestionsPage({
        actionTokens: Object.fromEntries(
          questions.map((question) => [
            question.questionRef,
            issueAction(context, 'answer', question.questionRef),
          ]),
        ),
        dismissTokens: Object.fromEntries(
          questions.map((question) => [
            question.questionRef,
            issueAction(context, 'question_dismiss', question.questionRef),
          ]),
        ),
        csrfToken: context.csrfToken,
        nonce,
        questions,
        session: context.session,
      }),
    );
  });

  app.post('/questions/:questionRef/answers', async (request, reply) => {
    const questionRef = routeReference(request, 'questionRef');
    const context = await requireMutation(request, reply, ['knowledge_editor']);
    if (context === undefined) return;
    const answerText = formValue(context.form, 'answerText', 4000);
    const answerBn = formValue(context.form, 'answerBn', 4000);
    if (questionRef === undefined || answerText === undefined || answerBn === undefined) {
      const nonce = nonceSource();
      return html(reply, nonce, renderSafeErrorPage(nonce, 400), 400);
    }
    const action = readAction(context, 'answer', questionRef);
    await options.dashboard.answerQuestion(
      {
        answerText,
        answerBn,
        answeredAt: new Date(action.effectiveAt),
        questionRef,
        requestKey: action.requestKey,
      },
      context.actor,
    );
    return redirect(reply, '/questions');
  });

  app.get('/insights', async (request, reply) => {
    const context = await requireSession(request, reply);
    if (context === undefined) return;
    const insights = await options.dashboard.listInsights();
    const nonce = nonceSource();
    return html(
      reply,
      nonce,
      renderInsightsPage({
        insights,
        aggregateToken: issueAction(context, 'insights_aggregate'),
        digestToken: issueAction(context, 'insights_digest'),
        csrfToken: context.csrfToken,
        nonce,
        session: context.session,
      }),
    );
  });

  app.get('/policy', async (request, reply) => {
    const context = await requireSession(request, reply, ['administrator']);
    if (context === undefined) return;
    const evaluatedAt = now();
    const [policies, gatewayProfiles, gatewayBudgetSummary] = await Promise.all([
      options.dashboard.listModelPolicies(),
      options.dashboard.listGatewayProfiles(),
      options.dashboard.readActiveGatewayBudgetSummary(evaluatedAt),
    ]);
    const query = request.query as Readonly<Record<string, unknown>>;
    const editGatewayRef =
      typeof query.editGateway === 'string' && referenceSchema.test(query.editGateway)
        ? query.editGateway
        : undefined;
    const editGateway =
      editGatewayRef === undefined
        ? undefined
        : gatewayProfiles.find((profile) => profile.gatewayRef === editGatewayRef);
    const createPolicyRef = `POLICY_admin_${randomBytes(18).toString('hex')}`;
    const createGatewayRef = `GATEWAY_admin_${randomBytes(18).toString('hex')}`;
    const nonce = nonceSource();
    return html(
      reply,
      nonce,
      renderModelPolicyPage({
        actionTokens: Object.fromEntries(
          policies.map((policy) => [
            policy.policyRef,
            Object.fromEntries(
              (['submit', 'approve', 'activate', 'retire'] as const).map((action) => [
                action,
                issueAction(context, `policy_${action}`, policy.policyRef),
              ]),
            ),
          ]),
        ),
        createActionToken: issueAction(context, 'policy_create', createPolicyRef),
        createGatewayActionToken: issueAction(context, 'gateway_create', createGatewayRef),
        createGatewayRef,
        createPolicyRef,
        csrfToken: context.csrfToken,
        ...(editGateway === undefined ? {} : { editGateway }),
        evaluatedAt,
        gatewayActionTokens: Object.fromEntries(
          gatewayProfiles.map((profile) => [
            profile.gatewayRef,
            Object.fromEntries(
              (['test', 'activate', 'retire'] as const).map((action) => [
                action,
                issueAction(context, `gateway_${action}`, profile.gatewayRef),
              ]),
            ),
          ]),
        ),
        ...(gatewayBudgetSummary === undefined ? {} : { gatewayBudgetSummary }),
        gatewayProfiles,
        nonce,
        policies,
        session: context.session,
      }),
    );
  });

  app.post('/policy/gateway', async (request, reply) => {
    const context = await requireMutation(request, reply, ['administrator']);
    if (context === undefined) return;
    const action = readAction(context, 'gateway_create');
    const gatewayKind = formValue(context.form, 'gatewayKind', 32);
    const displayLabel = formValue(context.form, 'displayLabel', 80)?.trim();
    const modelName = formValue(context.form, 'modelName', 128)?.trim();
    const budgetRaw = formValue(context.form, 'budgetUsd', 32);
    const budgetWindowKind = formValue(context.form, 'budgetWindowKind', 16);
    const inputCostRaw = formValue(context.form, 'inputCostPerMillionUsd', 32) ?? '0';
    const outputCostRaw = formValue(context.form, 'outputCostPerMillionUsd', 32) ?? '0';
    const endpointBaseUrl = formValue(context.form, 'endpointBaseUrl', 512)?.trim();
    const rawApiKey = formValue(context.form, 'apiKey', 4096);

    if (
      (gatewayKind !== 'manifest_default' && gatewayKind !== 'openai_compatible') ||
      displayLabel === undefined ||
      modelName === undefined ||
      budgetRaw === undefined ||
      (budgetWindowKind !== 'utc_day' && budgetWindowKind !== 'utc_month')
    ) {
      const nonce = nonceSource();
      return html(reply, nonce, renderSafeErrorPage(nonce, 400), 400);
    }

    let budgetMicroUsd: number;
    let inputCostPerMillionMicroUsd: number;
    let outputCostPerMillionMicroUsd: number;
    try {
      budgetMicroUsd = parseUsdToMicroUsd(budgetRaw, MAX_BUDGET_MICRO_USD);
      inputCostPerMillionMicroUsd = parseUsdToMicroUsd(inputCostRaw, MAX_RATE_MICRO_USD);
      outputCostPerMillionMicroUsd = parseUsdToMicroUsd(outputCostRaw, MAX_RATE_MICRO_USD);
    } catch {
      const nonce = nonceSource();
      return html(reply, nonce, renderSafeErrorPage(nonce, 400), 400);
    }
    if (
      budgetMicroUsd > 0 &&
      inputCostPerMillionMicroUsd === 0 &&
      outputCostPerMillionMicroUsd === 0
    ) {
      const nonce = nonceSource();
      return html(reply, nonce, renderSafeErrorPage(nonce, 400), 400);
    }

    await options.dashboard.createGatewayProfile(
      {
        ...(gatewayKind === 'openai_compatible' && rawApiKey !== undefined
          ? { apiKey: new AdminSecretText(rawApiKey.trim()) }
          : {}),
        budgetMicroUsd,
        budgetWindowKind,
        createdAt: new Date(action.effectiveAt),
        createdByAccountRef: context.actor.accountRef,
        displayLabel,
        ...(gatewayKind === 'openai_compatible' && endpointBaseUrl !== undefined
          ? { endpointBaseUrl }
          : {}),
        gatewayKind,
        gatewayRef: action.reference,
        inputCostPerMillionMicroUsd,
        modelName,
        outputCostPerMillionMicroUsd,
        requestKey: action.requestKey,
      },
      context.actor,
    );
    return redirect(reply, '/policy');
  });

  app.post('/policy/gateway/:gatewayRef/test', async (request, reply) => {
    const context = await requireMutation(request, reply, ['administrator']);
    if (context === undefined) return;
    const gatewayRef = routeReference(request, 'gatewayRef');
    if (gatewayRef === undefined) {
      const nonce = nonceSource();
      return html(reply, nonce, renderSafeErrorPage(nonce, 400), 400);
    }
    const action = readAction(context, 'gateway_test', gatewayRef);
    await options.dashboard.testGatewayProfile(
      {
        gatewayRef,
        requestKey: action.requestKey,
        testedAt: new Date(action.effectiveAt),
      },
      context.actor,
    );
    return redirect(reply, '/policy');
  });

  app.post('/policy/gateway/:gatewayRef/:gatewayAction', async (request, reply) => {
    const context = await requireMutation(request, reply, ['administrator']);
    if (context === undefined) return;
    const gatewayRef = routeReference(request, 'gatewayRef');
    const gatewayAction = routeReference(request, 'gatewayAction');
    if (gatewayRef === undefined || (gatewayAction !== 'activate' && gatewayAction !== 'retire')) {
      const nonce = nonceSource();
      return html(reply, nonce, renderSafeErrorPage(nonce, 400), 400);
    }
    const action = readAction(context, `gateway_${gatewayAction}`, gatewayRef);
    await options.dashboard.transitionGatewayProfile(
      {
        action: gatewayAction,
        effectiveAt: new Date(action.effectiveAt),
        gatewayRef,
        reasonCode: `gateway_${gatewayAction}_reviewed`,
        requestKey: action.requestKey,
        reviewerAccountRef: context.actor.accountRef,
      },
      context.actor,
    );
    return redirect(reply, '/policy');
  });

  app.post('/policy', async (request, reply) => {
    const context = await requireMutation(request, reply, ['administrator']);
    if (context === undefined) return;
    const values = policyValues(context.form);
    if (values === undefined) {
      const nonce = nonceSource();
      return html(reply, nonce, renderSafeErrorPage(nonce, 400), 400);
    }
    const action = readAction(context, 'policy_create');
    await options.dashboard.createModelPolicy(
      {
        createdAt: new Date(action.effectiveAt),
        createdByAccountRef: context.actor.accountRef,
        policyRef: action.reference,
        requestKey: action.requestKey,
        values,
      },
      context.actor,
    );
    return redirect(reply, '/policy');
  });

  app.post('/policy/:policyRef/:policyAction', async (request, reply) => {
    const context = await requireMutation(request, reply, ['administrator']);
    if (context === undefined) return;
    const policyRef = routeReference(request, 'policyRef');
    const policyAction = routeReference(request, 'policyAction');
    if (
      policyRef === undefined ||
      (policyAction !== 'submit' &&
        policyAction !== 'approve' &&
        policyAction !== 'activate' &&
        policyAction !== 'retire')
    ) {
      const nonce = nonceSource();
      return html(reply, nonce, renderSafeErrorPage(nonce, 400), 400);
    }
    const action = readAction(context, `policy_${policyAction}`, policyRef);
    await options.dashboard.transitionModelPolicy(
      {
        action: policyAction,
        effectiveAt: new Date(action.effectiveAt),
        policyRef,
        reasonCode: `${policyAction}_reviewed`,
        requestKey: action.requestKey,
        reviewerAccountRef: context.actor.accountRef,
      },
      context.actor,
    );
    return redirect(reply, '/policy');
  });

  app.get('/escalations', async (request, reply) => {
    const context = await requireSession(request, reply, ['support_reviewer']);
    if (context === undefined) return;
    const counts = await options.dashboard.listEscalationCounts();
    const nonce = nonceSource();
    return html(
      reply,
      nonce,
      renderSimpleModulePage({
        csrfToken: context.csrfToken,
        currentPath: '/escalations',
        description: 'Content-free durable escalation counts by reason and state.',
        nonce,
        rows: counts.map((entry) => ({
          label: entry.reasonCode,
          meta: `${entry.state} · ${String(entry.count)}`,
        })),
        session: context.session,
        title: 'Escalations',
      }),
    );
  });

  app.get('/audit', async (request, reply) => {
    const context = await requireSession(request, reply, ['administrator']);
    if (context === undefined) return;
    const events = await options.dashboard.listAudit();
    const nonce = nonceSource();
    return html(
      reply,
      nonce,
      renderSimpleModulePage({
        csrfToken: context.csrfToken,
        currentPath: '/audit',
        description: 'Append-only bounded action and result history.',
        nonce,
        rows: events.map((event) => ({
          label: event.action,
          meta: `${event.result} · ${event.objectRef ?? 'none'} · ${event.effectiveAt.toISOString()}`,
        })),
        session: context.session,
        title: 'Audit history',
      }),
    );
  });

  registerAdminControlsRoutes(app, {
    dashboard: options.dashboard,
    now,
    requireSession,
    requireMutation,
    issueAction,
    readAction,
    routeReference,
    nonce: nonceSource,
    html,
    redirect,
    invalidForm: () => {
      throw new AdminFormError();
    },
  });

  if (options.operations !== undefined)
    registerOperationsRoutes(app, {
      operations: options.operations,
      requireSession,
      requireMutation,
      issueAction,
      readAction,
      nonce: nonceSource,
      html,
      redirect,
      invalidForm: () => {
        throw new AdminFormError();
      },
    });
  return app;
}
