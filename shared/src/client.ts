import type { z } from 'zod';
import type {
  AppConnection,
  AppPassword,
  changePasswordRequestSchema,
  ConfirmEmailResponse,
  CreateAppPasswordResponse,
  createAppPasswordRequestSchema,
  createUserRequestSchema,
  CurrentSession,
  LoggedInResponse,
  LoginResponse,
  loginRequestSchema,
  loginTwoFactorRequestSchema,
  Session,
  TwoFactorSetup,
  TwoFactorStatus,
  updateUserRequestSchema,
  User,
} from './auth.ts';
import type { ArchivedEntry, ArchiveEntriesQuery, ArchiveEntriesResponse } from './archive.ts';
import type { ErrorParams } from './error-reasons.ts';
import type { Filter, FilterApplyResponse, FilterRequest, FilterTestResponse } from './filters.ts';
import type {
  BulkEntryStateRequest,
  BulkEntryStateResponse,
  Counters,
  EmailEntryRequest,
  Entry,
  EntryContentsResponse,
  EntryListQuery,
  EntryListResponse,
  EntryNoteRequest,
  EntryState,
  EntryStateRequest,
  EntryTagsChange,
  FullTextResponse,
  GeneratedFeed,
  GeneratedFeedStream,
  MarkReadRequest,
  PublishedFeedResponse,
  PublishPageRequest,
  SavePageRequest,
  ShareResponse,
  SyncResponse,
  SyncTokenResponse,
  TagCount,
} from './entries.ts';
import type {
  Category,
  CreateCategoryRequest,
  FeedDebug,
  OpmlImportResult,
  SubscribeRequest,
  SubscribeResponse,
  Subscription,
  UpdateAllCategoriesRequest,
  UpdateCategoryRequest,
  UpdateSubscriptionRequest,
} from './feeds.ts';
import type { CreateLabelRequest, EntryLabelsChange, Label, UpdateLabelRequest } from './labels.ts';
import type { Prefs, UpdatePrefsRequest } from './prefs.ts';
import type { PushSubscriptionRequest } from './push.ts';
import type { CreateThemeRequest, Theme, UpdateThemeRequest } from './themes.ts';
import type {
  AuditPage,
  AuditQuery,
  HostRule,
  OpsAlert,
  OpsHostsResponse,
  OpsJobsResponse,
  OpsSummary,
  OpsUser,
  OpsWindow,
} from './ops.ts';
import type {
  Plugin,
  PluginsResponse,
  PluginTestResult,
  UpdateAccountPluginRequest,
  UpdatePluginRequest,
} from './plugins.ts';
import type { ThirdPartyLicense } from './credits.ts';
import type { ServerInfo } from './server.ts';

export interface ApiClientOptions {
  /**
   * Server origin, e.g. `https://reader.example`; empty for the page's own origin. A function is
   * read on every request, for apps whose server can change.
   */
  baseUrl?: string | (() => string);
  /**
   * Bearer token (desktop and mobile apps), or a function returning the current one (null while
   * signed out). Bearer clients never send cookies; without this option, the session cookie is used.
   */
  token?: string | (() => string | null);
  /** Sent as `X-RSS-Client` (`web`, `desktop`, or `mobile`), for the server's activity statistics. */
  client?: string;
  fetch?: typeof fetch;
}

/** What a client keeps of a refused request to say why; older servers send no `reason`. */
export interface ApiFailure {
  code: string;
  message: string;
  reason?: string | null | undefined;
  params?: ErrorParams | undefined;
}

/** A non-2xx response; `code` is the API's error code (e.g. `unauthenticated`, `not_found`). */
export class ApiError extends Error implements ApiFailure {
  override name = 'ApiError';
  readonly status: number;
  readonly code: string;
  /** Seconds from Retry-After on 429 responses. */
  readonly retryAfterSeconds: number | null;
  /** Finer than `code`, one of `ERROR_REASONS` unless the server is newer than this client. */
  readonly reason: string | null;
  readonly params: ErrorParams;

  constructor(
    status: number,
    code: string,
    message: string,
    retryAfterSeconds: number | null,
    detail: { reason?: string | null; params?: ErrorParams } = {},
  ) {
    super(message);
    this.status = status;
    this.code = code;
    this.retryAfterSeconds = retryAfterSeconds;
    this.reason = detail.reason ?? null;
    this.params = detail.params ?? {};
  }
}

/** The reason and params of an error body; what is malformed counts as not sent. */
function errorDetail(body: { reason?: unknown; params?: unknown }) {
  const { reason, params } = body;
  if (typeof reason !== 'string') return {};
  const valid =
    typeof params === 'object' &&
    params !== null &&
    Object.values(params).every((v) => typeof v === 'string' || typeof v === 'number');
  return valid ? { reason, params: params as ErrorParams } : { reason };
}

type Query = Record<string, string | number | boolean | undefined>;

interface RequestOptions {
  query?: Query | undefined;
  body?: unknown;
  /** Sent as-is with this content type instead of JSON. */
  rawBody?: { data: string; contentType: string };
  /** Return the response text instead of parsing JSON. */
  text?: boolean;
  /** Without the bearer token: a login, which ends whatever session the request carries. */
  anonymous?: boolean;
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** Typed client for `/api/v1`. Remembers the CSRF token from login and session calls. */
export function createApiClient(options: ApiClientOptions = {}) {
  const { baseUrl = '', token: tokenOption } = options;
  const base = () =>
    `${(typeof baseUrl === 'function' ? baseUrl() : baseUrl).replace(/\/$/, '')}/api/v1`;
  const bearer = tokenOption !== undefined;
  const currentToken = () => (typeof tokenOption === 'function' ? tokenOption() : tokenOption);
  const doFetch = options.fetch ?? globalThis.fetch.bind(globalThis);
  let csrfToken: string | null = null;

  async function request<T>(method: string, path: string, opts: RequestOptions = {}): Promise<T> {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(opts.query ?? {}))
      if (value !== undefined) params.set(key, String(value));
    const search = params.size > 0 ? `?${params.toString()}` : '';
    const headers: Record<string, string> = { accept: 'application/json' };
    const token = opts.anonymous ? null : currentToken();
    if (options.client) headers['x-rss-client'] = options.client;
    if (token) headers.authorization = `Bearer ${token}`;
    else if (!bearer && csrfToken && !SAFE_METHODS.has(method)) headers['x-csrf-token'] = csrfToken;
    let body: string | undefined;
    if (opts.rawBody) {
      headers['content-type'] = opts.rawBody.contentType;
      body = opts.rawBody.data;
    } else if (opts.body !== undefined) {
      headers['content-type'] = 'application/json';
      body = JSON.stringify(opts.body);
    }
    const response = await doFetch(`${base()}${path}${search}`, {
      method,
      headers,
      ...(body !== undefined && { body }),
      credentials: bearer ? 'omit' : 'include',
    });
    if (!response.ok) {
      const error = (await response.json().catch(() => ({}))) as {
        error?: string;
        message?: string;
        reason?: unknown;
        params?: unknown;
      };
      const retryAfter = Number(response.headers.get('retry-after'));
      throw new ApiError(
        response.status,
        error.error ?? 'http_error',
        error.message ?? `HTTP ${String(response.status)}`,
        Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : null,
        errorDetail(error),
      );
    }
    if (opts.text) return (await response.text()) as T;
    if (response.status === 202 || response.status === 204) return undefined as T;
    return (await response.json()) as T;
  }

  const id = (value: number) => encodeURIComponent(String(value));

  return {
    /** URL of the server-sent events stream (`counters` events). */
    get eventsUrl() {
      return `${base()}/events`;
    },
    setCsrfToken(token: string | null) {
      csrfToken = token;
    },

    /** Product, build, and API version; needs no session. */
    serverInfo: () => request<ServerInfo>('GET', '/server'),

    /** The server's packages and their licences (API 1.9); 404 from development builds. */
    serverLicenses: () => request<ThirdPartyLicense[]>('GET', '/server/licenses'),

    auth: {
      /** Opens a session, or returns a challenge to finish with `loginTwoFactor`. */
      async login(body: z.input<typeof loginRequestSchema>) {
        const result = await request<LoginResponse>('POST', '/auth/login', {
          body,
          anonymous: true,
        });
        if ('user' in result) csrfToken = result.csrfToken ?? csrfToken;
        return result;
      },
      async loginTwoFactor(body: z.input<typeof loginTwoFactorRequestSchema>) {
        const result = await request<LoggedInResponse>('POST', '/auth/login/2fa', {
          body,
          anonymous: true,
        });
        csrfToken = result.csrfToken ?? csrfToken;
        return result;
      },
      async logout() {
        await request<undefined>('POST', '/auth/logout');
        csrfToken = null;
      },
      async session() {
        const result = await request<CurrentSession>('GET', '/auth/session');
        csrfToken = result.csrfToken;
        return result;
      },
      sessions: () => request<Session[]>('GET', '/auth/sessions'),
      revokeSession: (sessionId: number) =>
        request<undefined>('DELETE', `/auth/sessions/${id(sessionId)}`),
      changePassword: (body: z.input<typeof changePasswordRequestSchema>) =>
        request<undefined>('POST', '/auth/password', { body }),
      appPasswords: {
        list: () => request<AppPassword[]>('GET', '/auth/app-passwords'),
        connection: () => request<AppConnection>('GET', '/auth/app-passwords/connection'),
        create: (body: z.input<typeof createAppPasswordRequestSchema>) =>
          request<CreateAppPasswordResponse>('POST', '/auth/app-passwords', { body }),
        revoke: (appPasswordId: number) =>
          request<undefined>('DELETE', `/auth/app-passwords/${id(appPasswordId)}`),
      },
      twoFactor: {
        status: () => request<TwoFactorStatus>('GET', '/auth/2fa'),
        setup: (password: string) =>
          request<TwoFactorSetup>('POST', '/auth/2fa/setup', { body: { password } }),
        enable: (code: string) =>
          request<{ recoveryCodes: string[] }>('POST', '/auth/2fa/enable', { body: { code } }),
        disable: (password: string, code: string) =>
          request<undefined>('POST', '/auth/2fa/disable', { body: { password, code } }),
        regenerateRecoveryCodes: (code: string) =>
          request<{ recoveryCodes: string[] }>('POST', '/auth/2fa/recovery-codes', {
            body: { code },
          }),
      },
    },

    /** From API 1.14, where `ServerInfo.mail` is set. */
    account: {
      /** Mails a confirmation link to the address, which waits as `pendingEmail`. */
      setEmail: (email: string) => request<User>('PUT', '/account/email', { body: { email } }),
      removeEmail: () => request<undefined>('DELETE', '/account/email'),
      /** The token from the mailed link; needs no session. */
      confirmEmail: (token: string) =>
        request<ConfirmEmailResponse>('POST', '/account/email/confirm', { body: { token } }),
      /**
       * Emails the user a test digest of their unread articles from the last day, with what the
       * plugins on for them add, within a minute (API 1.17).
       */
      testDigest: () => request<undefined>('POST', '/account/digest/test'),
      /** The user's settings of a plugin with user scope (API 1.15). */
      updatePlugin: (pluginId: string, body: UpdateAccountPluginRequest) =>
        request<Plugin>('PATCH', `/account/plugins/${encodeURIComponent(pluginId)}`, { body }),
      /** Removes the user's settings of a plugin and its data for them (API 1.15). */
      removePlugin: (pluginId: string) =>
        request<undefined>('DELETE', `/account/plugins/${encodeURIComponent(pluginId)}`),
      /** Tests a plugin with the user's saved settings (API 1.16, `Plugin.testable`). */
      testPlugin: (pluginId: string) =>
        request<PluginTestResult>('POST', `/account/plugins/${encodeURIComponent(pluginId)}/test`),
      /** Runs one of a plugin's actions with the user's settings (API 1.17, `Plugin.actions`). */
      runAction: (pluginId: string, name: string) =>
        request<PluginTestResult>(
          'POST',
          `/account/plugins/${encodeURIComponent(pluginId)}/actions/${encodeURIComponent(name)}`,
        ),
    },

    /** From API 1.15, where `ServerInfo.plugins` is set (admins may list none installed). */
    plugins: {
      list: () => request<PluginsResponse>('GET', '/plugins'),
    },

    admin: {
      users: () => request<User[]>('GET', '/admin/users'),
      createUser: (body: z.input<typeof createUserRequestSchema>) =>
        request<User>('POST', '/admin/users', { body }),
      updateUser: (userId: number, body: z.input<typeof updateUserRequestSchema>) =>
        request<User>('PATCH', `/admin/users/${id(userId)}`, { body }),
      resetPassword: (userId: number, password: string) =>
        request<undefined>('POST', `/admin/users/${id(userId)}/password`, { body: { password } }),
      deleteUser: (userId: number) => request<undefined>('DELETE', `/admin/users/${id(userId)}`),
      /** Withdraws a user's shared theme from everyone else. */
      unpublishTheme: (themeId: number) =>
        request<undefined>('POST', `/admin/themes/${id(themeId)}/unpublish`),
      resetTwoFactor: (userId: number) =>
        request<undefined>('POST', `/admin/users/${id(userId)}/2fa/reset`),
      ops: {
        summary: () => request<OpsSummary>('GET', '/admin/ops/summary'),
        hosts: (window: OpsWindow = '24h') =>
          request<OpsHostsResponse>('GET', '/admin/ops/hosts', { query: { window } }),
        jobs: (window: OpsWindow = '24h') =>
          request<OpsJobsResponse>('GET', '/admin/ops/jobs', { query: { window } }),
        users: () => request<OpsUser[]>('GET', '/admin/ops/users'),
        alerts: () => request<OpsAlert[]>('GET', '/admin/ops/alerts'),
        audit: (query: AuditQuery = {}) => request<AuditPage>('GET', '/admin/ops/audit', { query }),
      },
      /** API 1.15: a plugin's instance settings and approved hosts. */
      plugins: {
        update: (pluginId: string, body: UpdatePluginRequest) =>
          request<Plugin>('PATCH', `/admin/plugins/${encodeURIComponent(pluginId)}`, { body }),
        /** Removes a plugin's settings, every user's, and its data; installed or not. */
        remove: (pluginId: string) =>
          request<undefined>('DELETE', `/admin/plugins/${encodeURIComponent(pluginId)}`),
        /** Tests a plugin with the instance's saved settings (API 1.16). */
        test: (pluginId: string) =>
          request<PluginTestResult>('POST', `/admin/plugins/${encodeURIComponent(pluginId)}/test`),
        /** Runs one of a plugin's actions with the instance's settings (API 1.17). */
        runAction: (pluginId: string, name: string) =>
          request<PluginTestResult>(
            'POST',
            `/admin/plugins/${encodeURIComponent(pluginId)}/actions/${encodeURIComponent(name)}`,
          ),
      },
      sites: {
        rules: () => request<HostRule[]>('GET', '/admin/sites/rules'),
        setRule: (host: string, minIntervalMinutes: number) =>
          request<HostRule>('PUT', `/admin/sites/rules/${encodeURIComponent(host)}`, {
            body: { minIntervalMinutes },
          }),
        clearRule: (host: string) =>
          request<undefined>('DELETE', `/admin/sites/rules/${encodeURIComponent(host)}`),
      },
    },

    categories: {
      list: () => request<Category[]>('GET', '/categories'),
      create: (body: CreateCategoryRequest) => request<Category>('POST', '/categories', { body }),
      update: (categoryId: number, body: UpdateCategoryRequest) =>
        request<Category>('PATCH', `/categories/${id(categoryId)}`, { body }),
      /** Applies the changes to every category, e.g. to expand or collapse them all. */
      updateAll: (body: UpdateAllCategoriesRequest) =>
        request<undefined>('PATCH', '/categories', { body }),
      delete: (categoryId: number) => request<undefined>('DELETE', `/categories/${id(categoryId)}`),
    },

    subscriptions: {
      list: () => request<Subscription[]>('GET', '/subscriptions'),
      subscribe: (body: SubscribeRequest) =>
        request<SubscribeResponse>('POST', '/subscriptions', { body }),
      update: (subscriptionId: number, body: UpdateSubscriptionRequest) =>
        request<Subscription>('PATCH', `/subscriptions/${id(subscriptionId)}`, { body }),
      unsubscribe: (subscriptionId: number) =>
        request<undefined>('DELETE', `/subscriptions/${id(subscriptionId)}`),
      /** Rejects with `throttled` while the feed's host has asked not to be fetched. */
      refresh: (subscriptionId: number) =>
        request<undefined>('POST', `/subscriptions/${id(subscriptionId)}/refresh`),
      /** Fetches the feed without storing anything; API 1.6. Rejects with `throttled` past the limit. */
      debug: (subscriptionId: number) =>
        request<FeedDebug>('POST', `/subscriptions/${id(subscriptionId)}/debug`),
    },

    opml: {
      import: (xml: string) =>
        request<OpmlImportResult>('POST', '/opml', {
          rawBody: { data: xml, contentType: 'text/x-opml' },
        }),
      export: () => request<string>('GET', '/opml', { text: true }),
    },

    entries: {
      list: (query: EntryListQuery = {}) =>
        request<EntryListResponse>('GET', '/entries', { query: query as Query }),
      get: (entryId: number) => request<Entry>('GET', `/entries/${id(entryId)}`),
      /** With `expect`, flags changed elsewhere since are left; the entry as it now is. */
      update: (entryId: number, body: EntryState | EntryStateRequest) =>
        request<Entry>('PATCH', `/entries/${id(entryId)}`, { body }),
      /** With `expect`, flags changed elsewhere since are left and reported as conflicts. */
      updateMany: (body: BulkEntryStateRequest) =>
        request<BulkEntryStateResponse>('PATCH', '/entries', { body }),
      /**
       * Null or blank text clears the note. With `expected`, a note changed elsewhere since stays
       * and the request fails with `409 conflict` (API 1.2).
       */
      setNote: (
        entryId: number,
        note: EntryNoteRequest['note'],
        expected?: EntryNoteRequest['expected'],
      ) =>
        request<undefined>('PUT', `/entries/${id(entryId)}/note`, {
          body: expected === undefined ? { note } : { note, expected },
        }),
      /** Shares the entry at `/public/share/<shareId>`; the same id while it stays shared. */
      /** The linked page's article, extracted now unless it was before. */
      fullText: (entryId: number) =>
        request<FullTextResponse>('POST', `/entries/${id(entryId)}/full-text`),
      /** Content, enclosures, and proxied image paths of up to 100 entries, for storing offline. */
      contents: (ids: number[]) =>
        request<EntryContentsResponse>('POST', '/entries/contents', { body: { ids } }),
      share: (entryId: number) => request<ShareResponse>('PUT', `/entries/${id(entryId)}/share`),
      unshare: (entryId: number) => request<undefined>('DELETE', `/entries/${id(entryId)}/share`),
      /** Mails the article from the server (API 1.14, where `ServerInfo.mail` is set). */
      email: (entryId: number, body: EmailEntryRequest) =>
        request<undefined>('POST', `/entries/${id(entryId)}/email`, { body }),
      /** Replaces the entry's tags; resolves to them normalised. */
      setTags: (entryId: number, tags: string[]) =>
        request<{ tags: string[] }>('PUT', `/entries/${id(entryId)}/tags`, { body: { tags } }),
      /** Adds and removes tags, keeping the others (API 1.2); resolves to them all, normalised. */
      changeTags: (entryId: number, change: EntryTagsChange) =>
        request<{ tags: string[] }>('PATCH', `/entries/${id(entryId)}/tags`, { body: change }),
      /** Replaces the entry's labels. */
      setLabels: (entryId: number, labelIds: number[]) =>
        request<undefined>('PUT', `/entries/${id(entryId)}/labels`, { body: { labelIds } }),
      /**
       * Adds and removes labels, keeping the others and ignoring labels that no longer exist
       * (API 1.2); resolves to the entry's labels.
       */
      changeLabels: (entryId: number, change: EntryLabelsChange) =>
        request<{ labelIds: number[] }>('PATCH', `/entries/${id(entryId)}/labels`, {
          body: change,
        }),
      markRead: (body: MarkReadRequest) =>
        request<{ updated: number }>('POST', '/entries/mark-read', { body }),
    },

    archive: {
      /** Past articles of the user's feeds, newest first. */
      list: (query: ArchiveEntriesQuery = {}) =>
        request<ArchiveEntriesResponse>('GET', '/archive/entries', { query: query as Query }),
      get: (key: string) =>
        request<ArchivedEntry>('GET', `/archive/entries/${encodeURIComponent(key)}`),
      /** Brings the article back into the user's feed with this state; resolves to the entry. */
      restore: (key: string, body: EntryState) =>
        request<Entry>('POST', `/archive/entries/${encodeURIComponent(key)}/restore`, { body }),
    },

    labels: {
      list: () => request<Label[]>('GET', '/labels'),
      create: (body: CreateLabelRequest) => request<Label>('POST', '/labels', { body }),
      update: (labelId: number, body: UpdateLabelRequest) =>
        request<Label>('PATCH', `/labels/${id(labelId)}`, { body }),
      delete: (labelId: number) => request<undefined>('DELETE', `/labels/${id(labelId)}`),
    },

    filters: {
      list: () => request<Filter[]>('GET', '/filters'),
      create: (body: FilterRequest) => request<Filter>('POST', '/filters', { body }),
      update: (filterId: number, body: FilterRequest) =>
        request<Filter>('PUT', `/filters/${id(filterId)}`, { body }),
      delete: (filterId: number) => request<undefined>('DELETE', `/filters/${id(filterId)}`),
      reorder: (filterIds: number[]) =>
        request<Filter[]>('PUT', '/filters/order', { body: { filterIds } }),
      /** The user's recent entries a filter, saved or not, would match. */
      test: (body: FilterRequest) => request<FilterTestResponse>('POST', '/filters/test', { body }),
      /** Runs a saved filter over existing entries; repeat with the cursor until it is null. */
      apply: (filterId: number, cursor?: string) =>
        request<FilterApplyResponse>('POST', `/filters/${id(filterId)}/apply`, {
          body: cursor === undefined ? {} : { cursor },
        }),
    },

    /** The user's shared entries, newest first. */
    shares: () => request<Entry[]>('GET', '/shares'),

    /** Pages from outside the feeds. */
    pages: {
      /** Saves a page to read later, or updates it and brings it back unread (API 1.21). */
      save: (body: SavePageRequest) => request<Entry>('POST', '/pages', { body }),
    },

    /** The key in the published feed URL, `/public/feeds/<key>`. */
    publishedFeed: {
      get: () => request<PublishedFeedResponse>('GET', '/published-feed'),
      regenerate: () => request<PublishedFeedResponse>('POST', '/published-feed/regenerate'),
      /** Publishes a page from outside the feeds, or updates and republishes it (API 1.5). */
      publish: (body: PublishPageRequest) =>
        request<Entry>('POST', '/published-feed/pages', { body }),
    },

    /**
     * Generated feeds (API 1.20): secret-address RSS of one stream each, at `/public/feeds/<key>`.
     * `get` returns the stream's feed, creating it on first use.
     */
    generatedFeeds: {
      list: () => request<GeneratedFeed[]>('GET', '/generated-feeds'),
      get: (stream: GeneratedFeedStream) =>
        request<GeneratedFeed>('PUT', '/generated-feeds', { body: stream }),
      regenerate: (feedId: number) =>
        request<GeneratedFeed>('POST', `/generated-feeds/${id(feedId)}/regenerate`),
      remove: (feedId: number) => request<undefined>('DELETE', `/generated-feeds/${id(feedId)}`),
      removeAll: () => request<undefined>('DELETE', '/generated-feeds'),
    },

    /** The user's tags with entry counts. */
    tags: () => request<TagCount[]>('GET', '/tags'),

    counters: () => request<Counters>('GET', '/counters'),
    /** Omit `since` for a full sync; call again with `next` while `more` is true. */
    sync: (since?: string, limit?: number) =>
      request<SyncResponse>('GET', '/sync', { query: { since, limit } }),
    /** A token at the present, to follow changes after loading current state from the lists. */
    syncToken: () => request<SyncTokenResponse>('GET', '/sync/token'),

    prefs: {
      get: () => request<Prefs>('GET', '/prefs'),
      update: (body: UpdatePrefsRequest) => request<Prefs>('PATCH', '/prefs', { body }),
    },

    /** Where this session's device receives push messages (API 1.11); it ends with the session. */
    push: {
      subscribe: (body: PushSubscriptionRequest) =>
        request<undefined>('PUT', '/push/subscription', { body }),
      unsubscribe: () => request<undefined>('DELETE', '/push/subscription'),
    },

    /** The user's appearance themes and those others share. */
    themes: {
      list: () => request<Theme[]>('GET', '/themes'),
      create: (body: CreateThemeRequest) => request<Theme>('POST', '/themes', { body }),
      update: (themeId: number, body: UpdateThemeRequest) =>
        request<Theme>('PATCH', `/themes/${id(themeId)}`, { body }),
      delete: (themeId: number) => request<undefined>('DELETE', `/themes/${id(themeId)}`),
    },
  };
}

export type ApiClient = ReturnType<typeof createApiClient>;
