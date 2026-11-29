import compress from '@fastify/compress';
import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import swagger from '@fastify/swagger';
import { API_VERSION } from '@newses/shared';
import Fastify, { type FastifyBaseLogger } from 'fastify';
import {
  jsonSchemaTransform,
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from 'fastify-type-provider-zod';
import type { AppPasswordService } from '../core/auth/app-passwords.ts';
import type { AuthService } from '../core/auth/auth-service.ts';
import type { SessionService } from '../core/auth/sessions.ts';
import type { TwoFactorService } from '../core/auth/two-factor.ts';
import type { UserService } from '../core/auth/users.ts';
import type { EntryServices } from '../core/entries/index.ts';
import type { FeedServices } from '../core/feeds/index.ts';
import type { MailServices } from '../core/mail/index.ts';
import type { OpsServices } from '../core/ops/index.ts';
import type { PluginTester } from '../core/plugins/catalog.ts';
import type { PluginServices } from '../core/plugins/index.ts';
import type { Realtime } from '../core/ports.ts';
import type { PrefsService } from '../core/prefs.ts';
import type { ThemeService } from '../core/themes.ts';
import { INSECURE_SESSION_COOKIE, registerAuth, SESSION_COOKIE } from './auth.ts';
import { greaderRoutes } from './compat/greader.ts';
import { greaderEndpoints } from './compat/greader-ops.ts';
import { ttrssRoutes } from './compat/ttrss.ts';
import { feedIconRoutes, ttrssConfig, ttrssOps } from './compat/ttrss-ops.ts';
import { telemetryEnabled } from '../telemetry/index.ts';
import { errorHandler } from './errors.ts';
import { registerOpsTracking } from './ops-tracking.ts';
import { adminOpsRoutes } from './routes/admin-ops.ts';
import { adminSiteRoutes } from './routes/admin-sites.ts';
import { adminThemeRoutes } from './routes/admin-themes.ts';
import { accountRoutes } from './routes/account.ts';
import { adminUserRoutes } from './routes/admin-users.ts';
import { pluginRoutes } from './routes/plugins.ts';
import { archiveRoutes } from './routes/archive.ts';
import { authRoutes } from './routes/auth.ts';
import { entryRoutes } from './routes/entries.ts';
import { eventRoutes, type EventStreamOptions, noEventRoutes } from './routes/events.ts';
import { feedRoutes } from './routes/feeds.ts';
import { filterRoutes } from './routes/filters.ts';
import { faviconRoutes } from './routes/favicons.ts';
import { imageRoutes } from './routes/images.ts';
import { labelRoutes } from './routes/labels.ts';
import { tagRoutes } from './routes/tags.ts';
import { prefsRoutes } from './routes/prefs.ts';
import { pushRoutes } from './routes/push.ts';
import { themeRoutes } from './routes/themes.ts';
import { legacyPublicRoutes, publicRoutes } from './routes/public.ts';
import { serverRoutes } from './routes/server.ts';
import { sharingRoutes } from './routes/sharing.ts';
import {
  registerRequestDiagnostics,
  type RequestDiagnosticsOptions,
} from './request-diagnostics.ts';
import { RequestLogController, requestLogger } from './request-log.ts';
import { registerDownloads } from './downloads.ts';
import { registerWeb } from './web.ts';

export type HealthCheck = () => Promise<void>;

/**
 * Origins of the desktop (Electron `app://` scheme) and Android (Capacitor) apps, which call
 * `/api/v1` cross-origin with bearer tokens. No credentials are allowed, so cookie sessions stay
 * same-origin.
 */
export const APP_ORIGINS = ['app://newses', 'https://localhost'];

export interface ApiServices {
  auth: AuthService;
  sessions: SessionService;
  users: UserService;
  twoFactor: TwoFactorService;
  appPasswords: AppPasswordService;
  /** Users' email addresses, and the articles they mail. */
  mail: MailServices;
  feeds: FeedServices;
  entries: EntryServices;
  prefs: PrefsService;
  themes: ThemeService;
  realtime: Realtime;
  ops: OpsServices;
  /** The installed plugins, their settings and storage, and their tests. */
  plugins: PluginServices & { tester?: PluginTester };
}

export interface AppDeps {
  logger: FastifyBaseLogger;
  /** Each check throws when its dependency is unavailable. */
  healthChecks: Record<string, HealthCheck>;
  /** Fastify `trustProxy`: true for any proxy, a hop count, or comma-separated addresses/CIDRs. */
  trustProxy?: boolean | number | string;
  services?: ApiServices;
  /** Event stream settings (tests override timings); false where streams cannot be held open. */
  events?: Omit<EventStreamOptions, 'realtime'> | false;
  /** Server build reported to apps; defaults to `dev`. */
  version?: string;
  /** What the operator calls this server, reported to apps; null or omitted for none. */
  instanceName?: string | null;
  /** Where users get the server's source, reported to apps; null or omitted for none. */
  sourceUrl?: string | null;
  /** A UnifiedPush distributor `GET /server` suggests to the apps; null or omitted for none. */
  pushDistributorUrl?: string | null;
  /** Origin of public links (published feeds); null or omitted uses each request's origin. */
  publicUrl?: string | null;
  /** Log every compatibility-API call, credentials redacted. */
  compatTrace?: boolean;
  /** Directory of the built web app to serve at `/`; omitted when the SPA is hosted elsewhere. */
  webDir?: string | null;
  /** Directory of the apps' downloads to serve at `/downloads/`; omitted for none. */
  downloadsDir?: string | null;
  /** Logging of slow and abandoned requests; defaults to 2 s without a state snapshot. */
  diagnostics?: Partial<RequestDiagnosticsOptions>;
  /** Trace requests; defaults to on when OpenTelemetry export is configured. */
  tracing?: boolean;
}

/** A hop count trusts that many proxies in front of the server, nearest first. */
const trustProxy = (trust: boolean | number | string) =>
  typeof trust === 'number' ? (_address: string, hop: number) => hop < trust : trust;

/** Builds the HTTP app without listening, so it can be mounted by listen() or a Lambda adapter. */
export function buildApp(deps: AppDeps) {
  const app = Fastify({
    loggerInstance: requestLogger(deps.logger),
    logController: new RequestLogController(),
    // Proxied image paths carry the encoded image URL.
    routerOptions: { maxParamLength: 8192 },
    trustProxy: trustProxy(deps.trustProxy ?? false),
  }).withTypeProvider<ZodTypeProvider>();
  // First, so every route is traced.
  if (deps.tracing ?? telemetryEnabled())
    void app.register(
      import('../telemetry/fastify.ts').then((m) => ({ default: m.fastifyTracing() })),
    );
  app.decorate('audit', deps.services?.ops.audit ?? null);
  registerOpsTracking(app, deps.services?.ops.recorder ?? null);
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  app.setErrorHandler(errorHandler);
  registerRequestDiagnostics(app, { slowMs: 2000, ...deps.diagnostics });
  app.addHook('onSend', (request, reply, payload, done) => {
    void reply.header('x-content-type-options', 'nosniff');
    // Reverse proxies and CloudFront may add it too; the app does not rely on them.
    if (request.protocol === 'https') {
      void reply.header('strict-transport-security', 'max-age=31536000');
    }
    // API responses carry per-user data; routes that may be cached set their own cache-control.
    if (request.url.startsWith('/api/') && !reply.hasHeader('cache-control')) {
      void reply.header('cache-control', 'no-store');
    }
    done(null, payload);
  });

  app.get('/healthz', async (_request, reply) => {
    const results = await Promise.all(
      Object.entries(deps.healthChecks).map(async ([name, check]) => {
        try {
          await check();
          return [name, 'ok'] as const;
        } catch (err) {
          app.log.warn({ err, check: name }, 'Health check failed');
          return [name, 'error'] as const;
        }
      }),
    );
    const healthy = results.every(([, status]) => status === 'ok');
    return reply
      .code(healthy ? 200 : 503)
      .send({ status: healthy ? 'ok' : 'error', checks: Object.fromEntries(results) });
  });

  const services = deps.services;
  if (services) {
    void app.register(cookie);
    void app.register(swagger, {
      openapi: {
        info: {
          title: 'Newses API',
          version: `${String(API_VERSION.major)}.${String(API_VERSION.minor)}`,
          description:
            'The native API. Its schemas are the rules every input is checked against; length limits hold for the compatibility APIs and OPML import too.',
        },
        components: {
          securitySchemes: {
            cookie: {
              type: 'apiKey',
              in: 'cookie',
              name: SESSION_COOKIE,
              description: `\`${INSECURE_SESSION_COOKIE}\` when the server is reached over plain HTTP`,
            },
            bearer: { type: 'http', scheme: 'bearer' },
          },
        },
        security: [{ cookie: [] }, { bearer: [] }],
      },
      // Only `/api/v1` is described by schemas; the other routes would show as empty operations.
      transform: (data) =>
        data.url.startsWith('/api/v1/')
          ? jsonSchemaTransform(data)
          : { schema: { hide: true }, url: data.url },
    });
    void app.register(
      async (api) => {
        // Before auth, so the apps can read its errors too.
        await api.register(cors, {
          origin: APP_ORIGINS,
          methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'],
          allowedHeaders: ['authorization', 'content-type', 'x-rss-client'],
          exposedHeaders: ['retry-after'],
          maxAge: 86400,
        });
        // JSON over 1 KB, in Brotli (at quality 4, as 11 costs too much CPU) or gzip; event
        // streams and images are left as they are. CloudFront forwards Accept-Encoding here, as
        // its API behaviour does not cache (and so does not compress) itself.
        await api.register(compress, { encodings: ['br', 'gzip'], threshold: 1024 });
        registerAuth(api, services.sessions);
        api.get('/openapi.json', { schema: { hide: true } }, () => app.swagger());
        await api.register(serverRoutes, {
          version: deps.version ?? 'dev',
          name: deps.instanceName ?? null,
          source: deps.sourceUrl ?? null,
          pushKey: services.feeds.push.publicKey,
          pushDistributor: deps.pushDistributorUrl ?? null,
          mail: services.mail.account.enabled,
          digest: services.mail.digest.enabled,
          plugins: services.plugins.catalog.list().length > 0,
        });
        await api.register(authRoutes, {
          ...services,
          iconTokens: services.feeds.iconTokens,
          publicUrl: deps.publicUrl ?? null,
        });
        await api.register(accountRoutes, {
          email: services.mail.account,
          digest: services.mail.digest,
          limits: services.feeds.rateLimits,
          publicUrl: deps.publicUrl ?? null,
        });
        await api.register(adminUserRoutes, services);
        await api.register(adminOpsRoutes, { ops: services.ops });
        await api.register(adminThemeRoutes, { themes: services.themes });
        await api.register(adminSiteRoutes, { hostRules: services.feeds.hostRules });
        await api.register(pluginRoutes, {
          plugins: services.plugins,
          limits: services.feeds.rateLimits,
          digest: services.mail.digest,
          prefs: services.prefs,
        });
        await api.register(feedRoutes, services.feeds);
        await api.register(entryRoutes, {
          ...services.entries,
          prefs: services.prefs,
          images: services.feeds.images,
          fullText: services.feeds.fullText,
          updater: services.feeds.updater,
        });
        await api.register(archiveRoutes, {
          archive: services.entries.archive,
          prefs: services.prefs,
          images: services.feeds.images,
        });
        await api.register(labelRoutes, { labels: services.entries.labels });
        await api.register(filterRoutes, {
          filters: services.entries.filters,
          entries: services.entries.entries,
        });
        await api.register(tagRoutes, { tags: services.entries.tags });
        await api.register(sharingRoutes, {
          ...services.entries,
          publishedPages: services.feeds.publishedPages,
          articleMail: services.mail.articles,
          publicUrl: deps.publicUrl ?? null,
        });
        await api.register(imageRoutes, { images: services.feeds.images });
        await api.register(prefsRoutes, {
          prefs: services.prefs,
          updater: services.feeds.updater,
          digest: services.mail.digest,
        });
        await api.register(themeRoutes, { themes: services.themes });
        await api.register(pushRoutes, { push: services.feeds.push });
        if (deps.events === false) await api.register(noEventRoutes);
        else await api.register(eventRoutes, { realtime: services.realtime, ...deps.events });
      },
      { prefix: '/api/v1' },
    );
    void app.register(publicRoutes, {
      prefix: '/public',
      entries: services.entries.entries,
      accessKeys: services.entries.accessKeys,
      prefs: services.prefs,
      images: services.feeds.images,
      digest: services.mail.digest,
      publicUrl: deps.publicUrl ?? null,
    });
    void app.register(legacyPublicRoutes);
    void app.register(faviconRoutes, { favicons: services.feeds.favicons });
    const compat = {
      services: { auth: services.auth, sessions: services.sessions },
      options: { trace: deps.compatTrace ?? false },
    };
    const ttrssDeps = { entries: services.entries, feeds: services.feeds, prefs: services.prefs };
    void app.register(ttrssRoutes, {
      ...compat,
      ops: ttrssOps(ttrssDeps),
      loginConfig: ttrssConfig(ttrssDeps),
    });
    void app.register(feedIconRoutes, ttrssDeps);
    const greader = {
      ...compat,
      endpoints: greaderEndpoints({ ...ttrssDeps, publicUrl: deps.publicUrl ?? null }),
    };
    void app.register(greaderRoutes, greader);
    void app.register(greaderRoutes, { ...greader, prefix: '/api/greader.php' });
  }

  if (deps.downloadsDir) registerDownloads(app, deps.downloadsDir);
  if (deps.webDir) registerWeb(app, deps.webDir);

  return app;
}
