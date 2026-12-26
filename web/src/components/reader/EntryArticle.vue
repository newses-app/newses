<script setup lang="ts">
import type { Entry, EntryState } from '@newses/shared';
import { commentsLink } from '@newses/shared/client';
import {
  mdiCommentTextMultipleOutline,
  mdiBookmarkRemoveOutline,
  mdiEmailFastOutline,
  mdiEmailMarkAsUnread,
  mdiEmailOpenOutline,
  mdiLinkVariant,
  mdiLabelOutline,
  mdiNoteEditOutline,
  mdiNotePlusOutline,
  mdiNoteTextOutline,
  mdiOpenInNew,
  mdiScoreboardOutline,
  mdiShareVariant,
  mdiShareVariantOutline,
  mdiStar,
  mdiStarOutline,
  mdiTagOutline,
  mdiTextBoxOutline,
} from '@mdi/js';
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { api } from '../../api.ts';
import { useErrorText } from '../../composables/useErrorText.ts';
import { useSubscriptions } from '../../composables/useFeeds.ts';
import { useLabels } from '../../composables/useLabels.ts';
import { usePrefs } from '../../composables/usePrefs.ts';
import { useOnlineOnly } from '../../composables/useOnlineOnly.ts';
import { useStoredImages } from '../../composables/useStoredImages.ts';
import { withLazyImages } from '../../lib/article-html.ts';
import { formatDateTime, safeUrl } from '../../lib/format.ts';
import { resolveContentUrls } from '../../lib/native-urls.ts';
import { withStoredImages } from '../../lib/offline-content.ts';
import { connectivity } from '../../offline/connectivity.ts';
import { isHighScore } from '../../lib/score.ts';
import { labelKey, streamPath, tagKey } from '../../lib/streams.ts';
import { appServer } from '../../platform/index.ts';
import { useUiStore } from '../../stores/ui.ts';
import JitterText from '../JitterText.vue';
import LabelChip from '../labels/LabelChip.vue';
import EntryEnclosures from './EntryEnclosures.vue';
import FeedIcon from './FeedIcon.vue';
import ScoreBadge from './ScoreBadge.vue';

const props = defineProps<{ entry: Entry }>();
const emit = defineEmits<{ change: [state: EntryState]; select: [] }>();
const { t, n, locale } = useI18n();
const errorText = useErrorText();
const { prefs } = usePrefs();
const high = computed(() => isHighScore(props.entry.score, prefs.value.scoreHighlightAbove));
const ui = useUiStore();
const allLabels = useLabels();
const labels = computed(() =>
  (allLabels.data.value ?? []).filter((label) => props.entry.labels.includes(label.id)),
);

const date = computed(() =>
  formatDateTime(props.entry.publishedAt ?? props.entry.sortAt, locale.value),
);
const title = computed(() => props.entry.title ?? t('entries.untitled'));
const link = computed(() => safeUrl(props.entry.link));
const comments = computed(() => commentsLink(props.entry));
const lang = computed(() => props.entry.lang ?? undefined);

// Full text: shown first for subscriptions opted in to it, else on request.
const subscriptions = useSubscriptions();
const optedIn = computed(
  () =>
    subscriptions.data.value?.find((s) => s.id === props.entry.subscriptionId)?.fullText ?? false,
);
const fetched = ref<string | null>(null);
/** The reader's choice for this article; null follows the subscription. */
const choice = ref<'full' | 'original' | null>(null);
const extracting = ref(false);
const fullContent = computed(() => fetched.value ?? props.entry.fullContent ?? null);
const showFull = computed(
  () =>
    !!fullContent.value && (choice.value === 'full' || (choice.value === null && optedIn.value)),
);
// Images stored on the device show without the network, online too; the HTML waits a moment for
// them, so the browser does not ask for images it has. Without a connection, the others are left out.
const { images: storedImages, ready: imagesReady } = useStoredImages(() => props.entry.id);
const shownHtml = computed(() => (showFull.value ? fullContent.value : props.entry.content));
const content = computed(() => {
  const html = shownHtml.value;
  const storedOnly = connectivity.value !== 'online';
  return (
    html &&
    withLazyImages(
      resolveContentUrls(withStoredImages(html, storedImages.value, storedOnly), appServer()),
    )
  );
});
/** Offline, an article whose text was not downloaded shows its excerpt and says so. */
const notStored = computed(
  () => !content.value && props.entry.content === null && connectivity.value !== 'online',
);
watch(
  () => props.entry.id,
  () => {
    fetched.value = null;
    choice.value = null;
  },
);

const { online, whenOnline } = useOnlineOnly();
const share = whenOnline(() => {
  ui.shareEntry = props.entry;
});
/** Full text stored with the article shows offline too; extracting it needs the server. */
const email = whenOnline(() => {
  ui.emailEntry = props.entry;
});
const extractFullText = whenOnline(() => toggleFullText());

async function toggleFullText() {
  if (showFull.value) {
    choice.value = 'original';
    return;
  }
  if (!fullContent.value) {
    extracting.value = true;
    try {
      fetched.value = (await api.entries.fullText(props.entry.id)).content;
    } catch (error) {
      ui.notify(errorText(error), true);
      return;
    } finally {
      extracting.value = false;
    }
  }
  choice.value = 'full';
}
</script>

<template>
  <article class="entry-article">
    <header class="mb-4">
      <h2 class="entry-heading text-headline-small mt-0 mb-1" tabindex="-1" dir="auto" :lang>
        <a
          v-if="link"
          :href="link"
          target="_blank"
          rel="noopener noreferrer"
          class="entry-title"
          @click="emit('select')"
          ><JitterText :text="title"
        /></a>
        <span v-else><JitterText :text="title" /></span>
      </h2>
      <div class="text-body-medium text-medium-emphasis">
        <span v-if="entry.feedTitle">
          <FeedIcon :subscription-id="entry.subscriptionId" class="me-1" /><bdi>{{
            entry.feedTitle
          }}</bdi>
        </span>
        <span v-if="entry.author">
          · <bdi>{{ entry.author }}</bdi></span
        >
        <span>
          · <time :datetime="entry.publishedAt ?? entry.sortAt">{{ date }}</time></span
        >
        <template v-if="entry.score !== 0">
          · <ScoreBadge :score="entry.score" :high="high" />
        </template>
      </div>
      <ul v-if="labels.length" class="entry-chips mt-2" :aria-label="t('labels.title')">
        <li v-for="label in labels" :key="label.id">
          <LabelChip :label="label" :to="`/${labelKey(label.id)}`" />
        </li>
      </ul>
      <ul v-if="entry.tags.length" class="entry-chips mt-2" :aria-label="t('tags.title')">
        <li v-for="tag in entry.tags" :key="tag">
          <v-chip
            :to="streamPath(tagKey(tag))"
            :prepend-icon="mdiTagOutline"
            size="small"
            variant="outlined"
            ><bdi>{{ tag }}</bdi></v-chip
          >
        </li>
      </ul>
      <div class="mt-2 d-flex flex-wrap ga-1">
        <v-btn
          size="small"
          :prepend-icon="entry.starred ? mdiStar : mdiStarOutline"
          :color="entry.starred ? 'star' : undefined"
          :aria-pressed="entry.starred"
          @click="emit('change', { starred: !entry.starred })"
        >
          {{ entry.starred ? t('entries.unstar') : t('entries.star') }}
        </v-btn>
        <v-btn
          size="small"
          :prepend-icon="entry.published ? mdiShareVariant : mdiShareVariantOutline"
          :aria-pressed="entry.published"
          @click="emit('change', { published: !entry.published })"
        >
          {{ entry.published ? t('entries.unpublish') : t('entries.publish') }}
        </v-btn>
        <v-btn
          v-if="entry.saved"
          size="small"
          :prepend-icon="mdiBookmarkRemoveOutline"
          @click="emit('change', { saved: false, unread: false })"
        >
          {{ t('entries.unsave') }}
        </v-btn>
        <v-btn
          size="small"
          :prepend-icon="entry.unread ? mdiEmailOpenOutline : mdiEmailMarkAsUnread"
          @click="emit('change', { unread: !entry.unread })"
        >
          {{ entry.unread ? t('entries.markRead') : t('entries.markUnread') }}
        </v-btn>
        <v-btn size="small" :prepend-icon="mdiLabelOutline" @click="ui.labelsEntry = entry">
          {{ t('labels.title') }}
        </v-btn>
        <v-btn size="small" :prepend-icon="mdiTagOutline" @click="ui.tagsEntry = entry">
          {{ t('tags.title') }}
        </v-btn>
        <v-btn
          size="small"
          :prepend-icon="mdiLinkVariant"
          :color="entry.shareId ? 'primary' : undefined"
          :aria-disabled="!online"
          @click="share"
        >
          {{ entry.shareId ? t('sharing.shared') : t('sharing.share') }}
        </v-btn>
        <v-btn
          size="small"
          :prepend-icon="mdiEmailFastOutline"
          :aria-disabled="!online"
          @click="email"
        >
          {{ t('email.emailArticle') }}
        </v-btn>
        <v-btn size="small" :prepend-icon="mdiScoreboardOutline" @click="ui.scoreEntry = entry">
          {{
            entry.score === 0
              ? t('entries.setScore')
              : t('entries.scoreValue', { n: n(entry.score) })
          }}
        </v-btn>
        <v-btn
          size="small"
          :prepend-icon="entry.note ? mdiNoteEditOutline : mdiNotePlusOutline"
          @click="ui.noteEntry = entry"
        >
          {{ entry.note ? t('entries.editNote') : t('entries.addNote') }}
        </v-btn>
        <v-btn
          v-if="link"
          size="small"
          :prepend-icon="mdiTextBoxOutline"
          :loading="extracting"
          :aria-pressed="showFull"
          :aria-disabled="!online && !fullContent"
          @click="fullContent ? toggleFullText() : extractFullText()"
        >
          {{ t('entries.fullText') }}
        </v-btn>
        <v-btn
          v-if="link"
          size="small"
          :prepend-icon="mdiOpenInNew"
          :href="link"
          target="_blank"
          rel="noopener noreferrer"
        >
          {{ t('entries.openOriginal') }}
        </v-btn>
        <v-btn
          v-if="comments"
          size="small"
          :prepend-icon="mdiCommentTextMultipleOutline"
          :href="comments"
          target="_blank"
          rel="noopener noreferrer"
        >
          {{ t('entries.comments') }}
        </v-btn>
      </div>
    </header>
    <v-alert
      v-if="entry.note"
      :icon="mdiNoteTextOutline"
      :title="t('entries.note')"
      variant="tonal"
      density="compact"
      class="entry-note mb-4"
    >
      <div dir="auto">{{ entry.note }}</div>
    </v-alert>
    <p v-if="showFull" class="text-body-small text-medium-emphasis mb-2" data-full-text>
      {{ t('entries.fullTextShown') }}
    </p>
    <v-skeleton-loader v-if="entry.content === undefined || !imagesReady" type="paragraph@3" />
    <!-- Content is sanitised by the server against an allow-list before storage. -->
    <!-- eslint-disable-next-line vue/no-v-html -->
    <div v-else-if="content" class="article-content" dir="auto" :lang v-html="content" />
    <p v-else-if="entry.excerpt" class="text-medium-emphasis" dir="auto" :lang>
      {{ entry.excerpt }}
    </p>
    <p v-else class="text-medium-emphasis">{{ t('entries.noContent') }}</p>
    <p v-if="notStored" class="text-body-small text-medium-emphasis">
      {{ t('offline.notStored') }}
    </p>
    <EntryEnclosures
      :enclosures="entry.enclosures ?? []"
      :content="shownHtml"
      :stored="storedImages"
    />
  </article>
</template>

<style scoped>
.entry-title {
  color: inherit;
  text-decoration: none;
}
.entry-title:hover,
.entry-title:focus-visible {
  text-decoration: underline;
}
.entry-heading:focus {
  outline: none;
}
.entry-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  padding: 0;
  list-style: none;
}
.entry-heading {
  font-family: var(--article-font, inherit);
}
.entry-note {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
</style>
