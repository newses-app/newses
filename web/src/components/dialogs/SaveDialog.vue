<script setup lang="ts">
import { MAX_NOTE_LENGTH, MAX_PAGE_TITLE_LENGTH } from '@newses/shared/client';
import { useQueryClient } from '@tanstack/vue-query';
import { ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { api } from '../../api.ts';
import { useErrorText } from '../../composables/useErrorText.ts';
import { COUNTERS_KEY } from '../../composables/useCounters.ts';
import { ENTRIES_KEY } from '../../composables/useEntries.ts';
import { useOnlineOnly } from '../../composables/useOnlineOnly.ts';
import { useReturnFocus } from '../../composables/useReturnFocus.ts';
import { useUiStore } from '../../stores/ui.ts';

const ui = useUiStore();
const { t } = useI18n();
const errorText = useErrorText();
const queryClient = useQueryClient();
const { online, whenOnline } = useOnlineOnly();

const url = ref('');
const title = ref('');
const note = ref('');
const publish = ref(false);
const busy = ref(false);
const error = ref<string | null>(null);
const restoreFocus = useReturnFocus(() => ui.saveOpen);
let closeWindow = false;

// Opening starts afresh, or with a page shared to the app, also while open.
watch(
  () => [ui.saveOpen, ui.saveDraft] as const,
  ([open, draft], previous) => {
    if (!open || (previous?.[0] && !draft)) return;
    url.value = draft?.url ?? '';
    title.value = draft?.title ?? '';
    note.value = draft?.note ?? '';
    publish.value = false;
    closeWindow = draft?.closeWindow ?? false;
    ui.saveDraft = null;
    error.value = null;
  },
  { immediate: true },
);

async function save() {
  if (!url.value.trim()) return;
  busy.value = true;
  error.value = null;
  try {
    const entry = await api.pages.save({
      url: url.value.trim(),
      title: title.value.trim() || null,
      note: note.value.trim() || null,
      publish: publish.value,
    });
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: [ENTRIES_KEY] }),
      queryClient.invalidateQueries({ queryKey: COUNTERS_KEY }),
    ]);
    ui.saveOpen = false;
    ui.notify(t('save.done', { title: entry.title ?? entry.link ?? '' }));
    if (closeWindow) window.close();
  } catch (err) {
    error.value = errorText(err);
  } finally {
    busy.value = false;
  }
}

const submit = whenOnline(save);
</script>

<template>
  <v-dialog v-model="ui.saveOpen" max-width="560" @after-leave="restoreFocus">
    <v-card :title="t('save.title')">
      <v-form @submit.prevent="submit">
        <v-card-text>
          <p class="text-body-medium text-medium-emphasis mb-4">{{ t('save.hint') }}</p>
          <v-text-field
            v-model="url"
            :label="t('save.url')"
            dir="ltr"
            autofocus
            type="url"
            inputmode="url"
          />
          <v-text-field
            v-model="title"
            class="mt-2"
            :label="t('save.pageTitle')"
            dir="auto"
            :hint="t('save.pageTitleHint')"
            persistent-hint
            :maxlength="MAX_PAGE_TITLE_LENGTH"
          />
          <v-textarea
            v-model="note"
            class="mt-4"
            :label="t('save.note')"
            dir="auto"
            auto-grow
            rows="2"
            :maxlength="MAX_NOTE_LENGTH"
          />
          <v-checkbox
            v-model="publish"
            class="mt-2"
            :label="t('save.publish')"
            :hint="t('save.publishHint')"
            persistent-hint
          />
          <v-alert v-if="error" type="error" variant="tonal" density="compact" class="mt-4">
            {{ error }}
          </v-alert>
        </v-card-text>
        <v-card-actions>
          <v-spacer />
          <v-btn @click="ui.saveOpen = false">{{ t('common.cancel') }}</v-btn>
          <v-btn
            type="submit"
            color="primary"
            variant="flat"
            :loading="busy"
            :disabled="!url.trim()"
            :aria-disabled="!online"
          >
            {{ t('save.submit') }}
          </v-btn>
        </v-card-actions>
      </v-form>
    </v-card>
  </v-dialog>
</template>
