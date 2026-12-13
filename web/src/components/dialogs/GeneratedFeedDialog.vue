<script setup lang="ts">
import type { GeneratedFeed } from '@newses/shared';
import { mdiOpenInNew } from '@mdi/js';
import { useQuery, useQueryClient } from '@tanstack/vue-query';
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { api } from '../../api.ts';
import { useErrorText } from '../../composables/useErrorText.ts';
import { useReturnFocus } from '../../composables/useReturnFocus.ts';
import { findGeneratedFeed, GENERATED_FEEDS_KEY, generatedFeedUrl } from '../../lib/sharing.ts';
import { useUiStore } from '../../stores/ui.ts';
import CopyField from '../sharing/CopyField.vue';

const ui = useUiStore();
const { t } = useI18n();
const errorText = useErrorText();
const queryClient = useQueryClient();

const open = computed({
  get: () => ui.generatedFeed !== null,
  set: (value) => {
    if (!value) ui.generatedFeed = null;
  },
});
const restoreFocus = useReturnFocus(() => open.value);
const feeds = useQuery({
  queryKey: GENERATED_FEEDS_KEY,
  queryFn: () => api.generatedFeeds.list(),
  enabled: open,
});
const feed = computed(() =>
  ui.generatedFeed ? findGeneratedFeed(feeds.data.value, ui.generatedFeed.stream) : undefined,
);
/** Whether the address includes the search in effect. */
const withSearch = ref(false);
watch(open, () => {
  withSearch.value = false;
});
const url = computed(() =>
  feed.value
    ? generatedFeedUrl(feed.value.key, withSearch.value ? ui.generatedFeed?.q : null)
    : null,
);
const busy = ref(false);

/** Puts `changed` in the cached list in place of the feed with its id, or removes `removed`. */
function store(changed: GeneratedFeed | null, removed?: number) {
  queryClient.setQueryData<GeneratedFeed[]>(GENERATED_FEEDS_KEY, (list = []) => {
    const others = list.filter((f) => f.id !== (changed?.id ?? removed));
    return changed ? [...others, changed] : others;
  });
}

async function run(work: () => Promise<void>) {
  busy.value = true;
  try {
    await work();
  } catch (error) {
    ui.notify(errorText(error), true);
  } finally {
    busy.value = false;
  }
}

const create = () =>
  run(async () => {
    const request = ui.generatedFeed;
    if (request) store(await api.generatedFeeds.get(request.stream));
  });

async function regenerate() {
  const current = feed.value;
  if (!current) return;
  const confirmed = await ui.confirm(
    t('sharing.regenerate'),
    t('sharing.regenerateConfirm'),
    t('sharing.regenerate'),
  );
  if (confirmed)
    await run(async () => {
      store(await api.generatedFeeds.regenerate(current.id));
      ui.notify(t('sharing.regenerated'));
    });
}

const stop = () =>
  run(async () => {
    const current = feed.value;
    if (!current) return;
    await api.generatedFeeds.remove(current.id);
    store(null, current.id);
    ui.notify(t('generatedFeeds.stopped'));
  });
</script>

<template>
  <v-dialog v-model="open" max-width="560" @after-leave="restoreFocus">
    <v-card v-if="ui.generatedFeed" :title="t('generatedFeeds.title')">
      <template #subtitle
        ><bdi>{{ ui.generatedFeed.title }}</bdi></template
      >
      <v-card-text>
        <v-skeleton-loader v-if="feeds.isPending.value" type="text" />
        <template v-else-if="url">
          <CopyField :value="url" :label="t('sharing.feedUrl')" />
          <v-checkbox
            v-if="ui.generatedFeed.q"
            v-model="withSearch"
            class="mt-2"
            density="compact"
            hide-details
          >
            <template #label>
              <span
                >{{ t('generatedFeeds.includeSearch') }}
                <bdi class="font-weight-medium">{{ ui.generatedFeed.q }}</bdi></span
              >
            </template>
          </v-checkbox>
          <p class="text-body-small text-medium-emphasis mt-2">{{ t('generatedFeeds.hint') }}</p>
        </template>
        <p v-else class="text-body-medium">{{ t('generatedFeeds.none') }}</p>
      </v-card-text>
      <v-card-actions class="flex-wrap">
        <template v-if="url">
          <v-btn color="error" :disabled="busy" @click="stop">{{ t('sharing.revoke') }}</v-btn>
          <v-btn :disabled="busy" @click="regenerate">{{ t('sharing.regenerate') }}</v-btn>
          <v-btn
            :href="url"
            target="_blank"
            rel="noopener noreferrer"
            :append-icon="mdiOpenInNew"
            >{{ t('sharing.open') }}</v-btn
          >
        </template>
        <v-spacer />
        <v-btn @click="open = false">{{ t('common.close') }}</v-btn>
        <v-btn
          v-if="!url && !feeds.isPending.value"
          color="primary"
          variant="flat"
          :loading="busy"
          @click="create"
        >
          {{ t('generatedFeeds.create') }}
        </v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>
</template>
