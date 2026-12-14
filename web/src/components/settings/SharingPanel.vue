<script setup lang="ts">
import type { Entry, GeneratedFeed } from '@newses/shared';
import {
  mdiBookmarkOutline,
  mdiContentCopy,
  mdiLinkOff,
  mdiOpenInNew,
  mdiPlus,
  mdiRefresh,
} from '@mdi/js';
import { GENERATED_FEEDS_API_MINOR } from '@newses/shared/client';
import { useQuery, useQueryClient } from '@tanstack/vue-query';
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { api } from '../../api.ts';
import { useErrorText } from '../../composables/useErrorText.ts';
import { SHARES_KEY, useEntryActions } from '../../composables/useEntries.ts';
import { useSavingPages } from '../../composables/useSavingPages.ts';
import { bookmarklets } from '../../lib/intents.ts';
import {
  GENERATED_FEEDS_KEY,
  generatedFeedUrl,
  publishedFeedUrl,
  shareUrl,
} from '../../lib/sharing.ts';
import { supportsApiMinor } from '../../lib/server-url.ts';
import { serverOrigin } from '../../platform/index.ts';
import { useUiStore } from '../../stores/ui.ts';
import CopyField from '../sharing/CopyField.vue';

const PUBLISHED_FEED_KEY = ['published-feed'] as const;

const { t } = useI18n();
const errorText = useErrorText();
const ui = useUiStore();
const queryClient = useQueryClient();
const actions = useEntryActions();
const feed = useQuery({ queryKey: PUBLISHED_FEED_KEY, queryFn: () => api.publishedFeed.get() });
const shares = useQuery({ queryKey: SHARES_KEY, queryFn: () => api.shares() });
const serverInfo = useQuery({
  queryKey: ['server-info'],
  queryFn: () => api.serverInfo(),
  staleTime: Infinity,
});
/** Servers before generated feeds have none to list. */
const generatedSupported = computed(() => {
  const info = serverInfo.data.value;
  return !!info && supportsApiMinor(info, GENERATED_FEEDS_API_MINOR);
});
const generated = useQuery({
  queryKey: GENERATED_FEEDS_KEY,
  queryFn: () => api.generatedFeeds.list(),
  enabled: generatedSupported,
});
const feedUrl = computed(() => (feed.data.value ? publishedFeedUrl(feed.data.value.key) : ''));
const busy = ref(false);
const saving = useSavingPages();
const marks = computed(() => {
  const code = bookmarklets(serverOrigin());
  return [
    ...(saving.value ? [{ name: t('sharing.saveBookmarklet'), code: code.save }] : []),
    { name: t('sharing.publishBookmarklet'), code: code.publish },
    { name: t('sharing.subscribeBookmarklet'), code: code.subscribe },
  ];
});

async function run(work: () => Promise<unknown>, done?: string) {
  busy.value = true;
  try {
    await work();
    if (done) ui.notify(done);
  } catch (error) {
    ui.notify(errorText(error), true);
  } finally {
    busy.value = false;
  }
}

async function regenerate() {
  const confirmed = await ui.confirm(
    t('sharing.regenerate'),
    t('sharing.regenerateConfirm'),
    t('sharing.regenerate'),
  );
  if (confirmed)
    await run(async () => {
      queryClient.setQueryData(PUBLISHED_FEED_KEY, await api.publishedFeed.regenerate());
    }, t('sharing.regenerated'));
}

const revoke = (entry: Entry) => run(() => actions.unshare(entry), t('sharing.revoked'));

/** A generated feed's stream as the reader names it. */
function feedName(feed: GeneratedFeed): string {
  if (feed.title) return feed.title;
  if (feed.stream.categoryId === 0) return t('tree.uncategorised');
  switch (feed.stream.special) {
    case 'fresh':
      return t('special.fresh');
    case 'starred':
      return t('special.starred');
    case 'recentlyRead':
      return t('special.read');
    default:
      return t('special.all');
  }
}

async function copyFeed(feed: GeneratedFeed) {
  try {
    await navigator.clipboard.writeText(generatedFeedUrl(feed.key));
    ui.notify(t('sharing.copied'));
  } catch {
    ui.notify(t('sharing.copyFailed'), true);
  }
}

async function regenerateFeed(feed: GeneratedFeed) {
  const confirmed = await ui.confirm(
    t('sharing.regenerate'),
    t('sharing.regenerateConfirm'),
    t('sharing.regenerate'),
  );
  if (confirmed)
    await run(async () => {
      const next = await api.generatedFeeds.regenerate(feed.id);
      queryClient.setQueryData<GeneratedFeed[]>(GENERATED_FEEDS_KEY, (list = []) =>
        list.map((f) => (f.id === next.id ? next : f)),
      );
    }, t('sharing.regenerated'));
}

const stopFeed = (feed: GeneratedFeed) =>
  run(async () => {
    await api.generatedFeeds.remove(feed.id);
    queryClient.setQueryData<GeneratedFeed[]>(GENERATED_FEEDS_KEY, (list = []) =>
      list.filter((f) => f.id !== feed.id),
    );
  }, t('generatedFeeds.stopped'));

async function stopAllFeeds() {
  const confirmed = await ui.confirm(
    t('generatedFeeds.stopAll'),
    t('generatedFeeds.stopAllConfirm'),
    t('generatedFeeds.stopAll'),
  );
  if (confirmed)
    await run(async () => {
      await api.generatedFeeds.removeAll();
      queryClient.setQueryData<GeneratedFeed[]>(GENERATED_FEEDS_KEY, []);
    }, t('generatedFeeds.stoppedAll'));
}
</script>

<template>
  <section class="mb-8">
    <h2 class="text-title-large mb-2">{{ t('sharing.publishedFeed') }}</h2>
    <p class="text-body-medium mb-4">{{ t('sharing.publishedFeedHint') }}</p>
    <v-skeleton-loader v-if="!feed.data.value" type="text" />
    <CopyField v-else :value="feedUrl" :label="t('sharing.feedUrl')" />
    <v-btn
      class="mt-4"
      variant="tonal"
      :prepend-icon="mdiRefresh"
      :disabled="busy"
      @click="regenerate"
    >
      {{ t('sharing.regenerate') }}
    </v-btn>
  </section>
  <section v-if="generatedSupported" class="mb-8">
    <h2 class="text-title-large mb-2">{{ t('generatedFeeds.section') }}</h2>
    <p class="text-body-medium mb-4">{{ t('generatedFeeds.sectionHint') }}</p>
    <v-skeleton-loader v-if="generated.isPending.value" type="text" />
    <p v-else-if="!generated.data.value?.length" class="text-body-medium text-medium-emphasis">
      {{ t('generatedFeeds.empty') }}
    </p>
    <template v-else>
      <v-list density="compact">
        <v-list-item v-for="item in generated.data.value" :key="item.id">
          <template #title
            ><bdi>{{ feedName(item) }}</bdi></template
          >
          <template #append>
            <v-btn
              :icon="mdiContentCopy"
              size="small"
              :aria-label="t('sharing.copyNamed', { name: feedName(item) })"
              @click="copyFeed(item)"
            />
            <v-btn
              :icon="mdiOpenInNew"
              size="small"
              :href="generatedFeedUrl(item.key)"
              target="_blank"
              rel="noopener noreferrer"
              :aria-label="t('generatedFeeds.openNamed', { name: feedName(item) })"
            />
            <v-btn
              :icon="mdiRefresh"
              size="small"
              :disabled="busy"
              :aria-label="t('generatedFeeds.regenerateNamed', { name: feedName(item) })"
              @click="regenerateFeed(item)"
            />
            <v-btn
              :icon="mdiLinkOff"
              size="small"
              :disabled="busy"
              :aria-label="t('generatedFeeds.stopNamed', { name: feedName(item) })"
              @click="stopFeed(item)"
            />
          </template>
        </v-list-item>
      </v-list>
      <v-btn class="mt-2" variant="tonal" color="error" :disabled="busy" @click="stopAllFeeds">
        {{ t('generatedFeeds.stopAll') }}
      </v-btn>
    </template>
  </section>
  <section class="mb-8">
    <h2 class="text-title-large mb-2">{{ t('sharing.publishPage') }}</h2>
    <p class="text-body-medium mb-4">{{ t('sharing.publishPageHint') }}</p>
    <v-btn variant="tonal" :prepend-icon="mdiPlus" @click="ui.publishOpen = true">
      {{ t('sharing.publishPage') }}
    </v-btn>
  </section>
  <section class="mb-8">
    <h2 class="text-title-large mb-2">{{ t('sharing.bookmarklets') }}</h2>
    <p class="text-body-medium mb-4">
      {{ t(saving ? 'sharing.bookmarkletsSaveHint' : 'sharing.bookmarkletsHint') }}
    </p>
    <div v-for="mark in marks" :key="mark.name" class="mb-4">
      <!-- Dragged to the bookmarks bar; the app's CSP would block running it here. -->
      <v-btn
        class="mb-2"
        variant="outlined"
        :prepend-icon="mdiBookmarkOutline"
        :href="mark.code"
        draggable="true"
        @click.prevent="ui.notify(t('sharing.dragHint'))"
      >
        {{ mark.name }}
      </v-btn>
      <CopyField :value="mark.code" :label="t('sharing.bookmarkletCode', { name: mark.name })" />
    </div>
  </section>
  <section>
    <h2 class="text-title-large mb-2">{{ t('sharing.sharedArticles') }}</h2>
    <p v-if="shares.data.value?.length === 0" class="text-body-medium text-medium-emphasis">
      {{ t('sharing.noShares') }}
    </p>
    <v-list v-else density="compact">
      <v-list-item v-for="entry in shares.data.value" :key="entry.id">
        <template #title
          ><bdi>{{ entry.title ?? t('entries.untitled') }}</bdi></template
        >
        <template #subtitle
          ><bdi>{{ entry.feedTitle }}</bdi></template
        >
        <template #append>
          <v-btn
            :icon="mdiOpenInNew"
            size="small"
            :href="shareUrl(entry.shareId ?? '')"
            target="_blank"
            rel="noopener noreferrer"
            :aria-label="t('sharing.openNamed', { title: entry.title ?? t('entries.untitled') })"
          />
          <v-btn
            :icon="mdiLinkOff"
            size="small"
            :disabled="busy"
            :aria-label="t('sharing.revokeNamed', { title: entry.title ?? t('entries.untitled') })"
            @click="revoke(entry)"
          />
        </template>
      </v-list-item>
    </v-list>
  </section>
</template>
