import { createHash } from 'node:crypto';
import {
  type Entry,
  GENERATED_FEED_LENGTH,
  MAX_GENERATED_FEED_LENGTH,
  type Prefs,
  type Stream,
} from '@newses/shared';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AccessKeyService } from '../../core/entries/access-keys.ts';
import type { EntryService } from '../../core/entries/entries.ts';
import { PUBLISHED_FEED_LENGTH, publicFeedXml } from '../../core/entries/published-feed.ts';
import type { ImageProxy } from '../../core/feeds/images.ts';
import type { DigestService } from '../../core/mail/digest-service.ts';
import type { PrefsService } from '../../core/prefs.ts';
import { type MessageKey, ownerLocale, pageLocale, translate } from '../../i18n.ts';
import {
  notFoundPage,
  PUBLIC_PAGE_CSP,
  sharedEntryPage,
  UNSUBSCRIBE_PAGE_CSP,
  unsubscribePage,
} from '../public-page.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface PublicRouteDeps {
  entries: EntryService;
  accessKeys: AccessKeyService;
  prefs: PrefsService;
  images: ImageProxy;
  digest: Pick<DigestService, 'tokenUser' | 'unsubscribe'>;
  /** Origin of public URLs, e.g. `https://reader.example`; null uses the request's. */
  publicUrl: string | null;
}

/**
 * Unauthenticated pages: shared entries, published feeds, and digest unsubscribe links, addressed
 * by unguessable ids or signed tokens.
 */
export const publicRoutes: FastifyPluginAsyncZod<PublicRouteDeps> = (
  app,
  { entries, accessKeys, prefs, images, digest, publicUrl },
) => {
  const origin = (request: FastifyRequest) => publicUrl ?? `${request.protocol}://${request.host}`;

  /** Owners with the image proxy on keep image hosts away from their readers too. */
  function withImages(owner: Prefs, list: Entry[], base: string): Entry[] {
    if (!owner.proxyImages) return list;
    return list.map((e) => (e.content ? { ...e, content: images.rewrite(e.content, base) } : e));
  }

  const html = (reply: FastifyReply, status: number, body: string, csp = PUBLIC_PAGE_CSP) =>
    reply
      .code(status)
      .type('text/html; charset=utf-8')
      .header('content-security-policy', csp)
      .header('referrer-policy', 'no-referrer')
      .header('x-frame-options', 'DENY')
      .header('x-robots-tag', 'noindex')
      .header('cache-control', 'no-cache')
      .header('vary', 'Accept-Language')
      .send(body);

  app.get(
    '/share/:id',
    {
      schema: { params: z.object({ id: z.string().max(100) }), hide: true },
      config: { logSecrets: ['id'] },
    },
    async (request, reply) => {
      const shared = UUID.test(request.params.id)
        ? await entries.getShared(request.params.id)
        : null;
      const accepted = request.headers['accept-language'];
      if (!shared) return html(reply, 404, notFoundPage(pageLocale(accepted)));
      const owner = await prefs.get(shared.userId);
      const { id } = shared.entry;
      const source = (await entries.publicSources(shared.userId, [id])).get(id);
      // Same-origin proxy paths need no origin.
      const [entry] = withImages(owner, [shared.entry], '');
      const locale = pageLocale(accepted, owner.language);
      return html(
        reply,
        200,
        sharedEntryPage({ ...(entry ?? shared.entry), feedTitle: source?.name ?? null }, locale),
      );
    },
  );

  const sourcesOf = (userId: number, list: Entry[]) =>
    entries.publicSources(
      userId,
      list.map((e) => e.id),
    );

  /** The name of a generated feed's stream in `locale`: its own, else the special feed's. */
  function streamName(stream: Stream, title: string | null, locale: string): string {
    if (title) return title;
    if (stream.subscriptionId !== undefined) return translate(locale, 'untitled');
    const key: MessageKey =
      stream.categoryId === 0
        ? 'streamUncategorised'
        : stream.special === 'fresh'
          ? 'streamFresh'
          : stream.special === 'starred'
            ? 'streamStarred'
            : stream.special === 'recentlyRead'
              ? 'streamRecentlyRead'
              : 'streamAll';
    return translate(locale, key);
  }

  app.get(
    '/feeds/:key',
    {
      schema: {
        params: z.object({ key: z.string().max(100) }),
        // Generated feeds only: a search, unread entries only, and how many.
        querystring: z.object({
          q: z.string().trim().min(1).max(500).optional(),
          view: z.enum(['all', 'unread']).default('all'),
          limit: z.coerce
            .number()
            .int()
            .min(1)
            .max(MAX_GENERATED_FEED_LENGTH)
            .default(GENERATED_FEED_LENGTH),
        }),
        hide: true,
      },
      config: { logSecrets: ['key', 'q'] },
    },
    async (request, reply) => {
      const resolved = await accessKeys.resolve(request.params.key);
      void reply.header('x-robots-tag', 'noindex').header('cache-control', 'no-cache');
      if (resolved === null)
        return reply.code(404).type('text/plain; charset=utf-8').send('Not found');
      const base = origin(request);
      const owner = await prefs.get(resolved.userId);
      const locale = ownerLocale(owner.language);
      const self = `${base}/public/feeds/${encodeURIComponent(request.params.key)}`;
      let xml: string;
      if (resolved.purpose === 'published') {
        const list = withImages(
          owner,
          await entries.listPublished(resolved.userId, PUBLISHED_FEED_LENGTH),
          base,
        );
        xml = publicFeedXml(
          list,
          await sourcesOf(resolved.userId, list),
          {
            title: translate(locale, 'publishedTitle'),
            description: translate(locale, 'publishedDescription'),
          },
          { site: `${base}/`, self },
        );
      } else {
        const { q, view, limit } = request.query;
        const { entries: list } = await entries.list(resolved.userId, {
          stream: resolved.stream,
          view,
          order: 'newest',
          q,
          timeZone: owner.timeZone ?? undefined,
          limit,
          content: true,
          withoutCredentialed: true,
        });
        const name = streamName(resolved.stream, resolved.title, locale);
        xml = publicFeedXml(
          withImages(owner, list, base),
          await sourcesOf(resolved.userId, list),
          { title: name, description: translate(locale, 'generatedDescription', { stream: name }) },
          { site: `${base}/`, self },
        );
      }
      // The build date changes on every request, so it is left out of the validator.
      const etag = `W/"${createHash('sha256')
        .update(xml.replace(/<lastBuildDate>[^<]*<\/lastBuildDate>/, ''))
        .digest('base64url')
        .slice(0, 32)}"`;
      void reply.header('etag', etag);
      if (request.headers['if-none-match'] === etag) return reply.code(304).send();
      return reply.type('application/rss+xml; charset=utf-8').send(xml);
    },
  );

  // One-click unsubscribe (RFC 8058) posts `List-Unsubscribe=One-Click` as a form, and the page's
  // button an empty one; the token alone decides.
  app.addContentTypeParser('*', { parseAs: 'string', bodyLimit: 4096 }, (_request, _body, done) => {
    done(null, null);
  });
  const unsubscribe = {
    schema: { params: z.object({ token: z.string().max(200) }), hide: true },
    config: { logSecrets: ['token'] },
  };
  /** The page in the viewer's language, else the digest owner's. */
  async function unsubscribeLocale(request: FastifyRequest, userId: number | null) {
    const owner = userId === null ? null : (await prefs.get(userId)).language;
    return pageLocale(request.headers['accept-language'], owner);
  }

  app.get('/unsubscribe/:token', unsubscribe, async (request, reply) => {
    const { token } = request.params;
    const userId = digest.tokenUser(token);
    const locale = await unsubscribeLocale(request, userId);
    return userId === null
      ? html(reply, 404, unsubscribePage(locale, 'invalid'))
      : html(reply, 200, unsubscribePage(locale, 'ask'), UNSUBSCRIBE_PAGE_CSP);
  });

  app.post('/unsubscribe/:token', unsubscribe, async (request, reply) => {
    const { token } = request.params;
    const userId = digest.tokenUser(token);
    const locale = await unsubscribeLocale(request, userId);
    return (await digest.unsubscribe(token))
      ? html(reply, 200, unsubscribePage(locale, 'done'))
      : html(reply, 404, unsubscribePage(locale, 'invalid'));
  });

  return Promise.resolve();
};

/** TTRSS's `view-mode` values a generated feed has a match for. */
const LEGACY_VIEWS: Record<string, string> = { unread: 'unread', all_articles: 'all' };

/**
 * TTRSS's public URLs, kept working after an import: `public.php?op=rss&key=…` (the published
 * feed, or a generated feed, whose key alone decides; its `q`, `view-mode`, and `limit` carry
 * over) and `public.php?op=share&key=…` (a shared article) redirect to their pages here.
 */
export const legacyPublicRoutes: FastifyPluginAsyncZod = (app) => {
  app.get(
    '/public.php',
    {
      schema: {
        querystring: z.object({
          op: z.string().optional(),
          key: z.string().max(100).optional(),
          q: z.string().max(500).optional(),
          'view-mode': z.string().max(50).optional(),
          limit: z.string().max(10).optional(),
        }),
        hide: true,
      },
      config: { logSecrets: ['key', 'q'] },
    },
    (request, reply) => {
      const { op, key, q, limit } = request.query;
      void reply.header('x-robots-tag', 'noindex');
      if (key && op === 'rss') {
        const params = new URLSearchParams();
        if (q?.trim()) params.set('q', q.trim());
        const view = LEGACY_VIEWS[request.query['view-mode'] ?? ''];
        if (view === 'unread') params.set('view', view);
        const count = Number(limit);
        if (Number.isInteger(count) && count > 0)
          params.set('limit', String(Math.min(count, MAX_GENERATED_FEED_LENGTH)));
        const query = params.size > 0 ? `?${params.toString()}` : '';
        return reply.redirect(`/public/feeds/${encodeURIComponent(key)}${query}`, 301);
      }
      if (key && op === 'share' && UUID.test(key))
        return reply.redirect(`/public/share/${key.toLowerCase()}`, 301);
      return reply.code(404).type('text/plain; charset=utf-8').send('Not found');
    },
  );
  return Promise.resolve();
};
