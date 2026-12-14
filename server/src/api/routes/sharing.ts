import {
  emailEntryRequestSchema,
  entrySchema,
  generatedFeedSchema,
  generatedFeedStreamSchema,
  publishedFeedResponseSchema,
  publishPageRequestSchema,
  savePageRequestSchema,
  shareResponseSchema,
} from '@newses/shared';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AccessKeyService } from '../../core/entries/access-keys.ts';
import type { EntryService } from '../../core/entries/entries.ts';
import type { PageService } from '../../core/feeds/page-service.ts';
import type { ArticleMailService } from '../../core/mail/index.ts';
import { requireAuth, requireUser } from '../auth.ts';

const idParams = z.object({ id: z.coerce.number().int() });

/**
 * Share links, the published feed's key, generated feeds, and pages from outside the feeds, saved
 * or published; the public side is in `public.ts`.
 */
export const sharingRoutes: FastifyPluginAsyncZod<{
  entries: EntryService;
  accessKeys: AccessKeyService;
  pages: PageService;
  articleMail: ArticleMailService;
  /** Origin of links and proxied images in mail; null uses each request's origin. */
  publicUrl: string | null;
}> = (app, { entries, accessKeys, pages, articleMail, publicUrl }) => {
  app.addHook('preHandler', requireUser);

  app.put(
    '/entries/:id/share',
    { schema: { params: idParams, response: { 200: shareResponseSchema } } },
    async (request) => ({
      shareId: await entries.share(requireAuth(request).user.id, request.params.id),
    }),
  );

  app.delete('/entries/:id/share', { schema: { params: idParams } }, async (request, reply) => {
    await entries.unshare(requireAuth(request).user.id, request.params.id);
    return reply.code(204).send();
  });

  app.post(
    '/entries/:id/email',
    { schema: { params: idParams, body: emailEntryRequestSchema } },
    async (request, reply) => {
      await articleMail.send(requireAuth(request).user, request.params.id, request.body, {
        appUrl: (publicUrl ?? `${request.protocol}://${request.host}`).replace(/\/+$/, ''),
        acceptLanguage: request.headers['accept-language'],
      });
      return reply.code(204).send();
    },
  );

  app.get('/shares', { schema: { response: { 200: z.array(entrySchema) } } }, async (request) =>
    entries.listShared(requireAuth(request).user.id),
  );

  app.get(
    '/published-feed',
    { schema: { response: { 200: publishedFeedResponseSchema } } },
    async (request) => ({ key: await accessKeys.get(requireAuth(request).user.id, 'published') }),
  );

  app.post(
    '/published-feed/regenerate',
    { schema: { response: { 200: publishedFeedResponseSchema } } },
    async (request) => ({
      key: await accessKeys.regenerate(requireAuth(request).user.id, 'published'),
    }),
  );

  app.get(
    '/generated-feeds',
    { schema: { response: { 200: z.array(generatedFeedSchema) } } },
    async (request) => accessKeys.list(requireAuth(request).user.id),
  );

  app.put(
    '/generated-feeds',
    { schema: { body: generatedFeedStreamSchema, response: { 200: generatedFeedSchema } } },
    async (request) => accessKeys.getForStream(requireAuth(request).user.id, request.body),
  );

  app.post(
    '/generated-feeds/:id/regenerate',
    { schema: { params: idParams, response: { 200: generatedFeedSchema } } },
    async (request) => accessKeys.regenerateFeed(requireAuth(request).user.id, request.params.id),
  );

  app.delete('/generated-feeds/:id', { schema: { params: idParams } }, async (request, reply) => {
    await accessKeys.removeFeed(requireAuth(request).user.id, request.params.id);
    return reply.code(204).send();
  });

  app.delete('/generated-feeds', async (request, reply) => {
    await accessKeys.removeAllFeeds(requireAuth(request).user.id);
    return reply.code(204).send();
  });

  app.post(
    '/published-feed/pages',
    { schema: { body: publishPageRequestSchema, response: { 200: entrySchema } } },
    async (request) => {
      const userId = requireAuth(request).user.id;
      const id = await pages.publish(userId, request.body);
      const { content, fullContent, enclosures, ...entry } = await entries.get(userId, id);
      return entry;
    },
  );

  app.post(
    '/pages',
    { schema: { body: savePageRequestSchema, response: { 200: entrySchema } } },
    async (request) => {
      const userId = requireAuth(request).user.id;
      const id = await pages.save(userId, request.body);
      const { content, fullContent, enclosures, ...entry } = await entries.get(userId, id);
      return entry;
    },
  );

  return Promise.resolve();
};
