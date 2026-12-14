import type { Entry, GeneratedFeedStream } from '@newses/shared';
import { defineStore } from 'pinia';
import { ref } from 'vue';
import type { SharedLink } from '../platform/share.ts';

/** What the publish dialog opens with (a page shared to the app). */
export interface PublishDraft {
  url: string;
  title?: string | null;
  text?: string | null;
  /** Close the window once published (a bookmarklet opened it). */
  closeWindow?: boolean;
}

/** What the save dialog opens with (a page shared to the app). */
export interface SaveDraft {
  url: string;
  title?: string | null;
  note?: string | null;
  /** Close the window once saved (a bookmarklet opened it). */
  closeWindow?: boolean;
}

/** What the generated feed dialog opens for. */
export interface GeneratedFeedRequest {
  stream: GeneratedFeedStream;
  /** The stream's name, as the reader shows it. */
  title: string;
  /** The search in effect, which the address may include. */
  q: string | null;
}

export interface ConfirmRequest {
  title: string;
  text: string;
  action: string;
  resolve: (confirmed: boolean) => void;
}

/** Cross-component UI state: drawer, dialogs, notices. */
export const useUiStore = defineStore('ui', () => {
  /** Null lets the drawer follow the screen size. */
  const drawer = ref<boolean | null>(null);
  const helpOpen = ref(false);
  const subscribeOpen = ref(false);
  /** Fills in the subscribe dialog's address when it opens (a URL shared to the app). */
  const subscribeUrl = ref<string | null>(null);
  /** A page shared to the app, offered to save, subscribe to, or publish. */
  const sharedLink = ref<SharedLink | null>(null);
  const saveOpen = ref(false);
  /** Fills in the save dialog when it opens. */
  const saveDraft = ref<SaveDraft | null>(null);
  const publishOpen = ref(false);
  /** Fills in the publish dialog when it opens. */
  const publishDraft = ref<PublishDraft | null>(null);
  const editSubscriptionId = ref<number | null>(null);
  /** The subscription whose feed the debugger fetches. */
  const debugSubscriptionId = ref<number | null>(null);
  /** The entry whose note is being edited. */
  const noteEntry = ref<Entry | null>(null);
  /** The entry whose score is being set. */
  const scoreEntry = ref<Entry | null>(null);
  /** The entry whose labels are being chosen. */
  const labelsEntry = ref<Entry | null>(null);
  /** The entry whose tags are being edited. */
  const tagsEntry = ref<Entry | null>(null);
  const tagPickerOpen = ref(false);
  /** The entry whose share link is shown. */
  const shareEntry = ref<Entry | null>(null);
  /** The entry being emailed. */
  const emailEntry = ref<Entry | null>(null);
  /** The stream whose generated feed is shown, with its name and the search in effect. */
  const generatedFeed = ref<GeneratedFeedRequest | null>(null);
  const notice = ref<{ text: string; error: boolean } | null>(null);
  const confirmRequest = ref<ConfirmRequest | null>(null);

  function notify(text: string, error = false) {
    notice.value = { text, error };
  }

  function confirm(title: string, text: string, action: string): Promise<boolean> {
    confirmRequest.value?.resolve(false);
    return new Promise((resolve) => {
      confirmRequest.value = {
        title,
        text,
        action,
        resolve: (confirmed) => {
          confirmRequest.value = null;
          resolve(confirmed);
        },
      };
    });
  }

  return {
    drawer,
    helpOpen,
    subscribeOpen,
    subscribeUrl,
    sharedLink,
    saveOpen,
    saveDraft,
    publishOpen,
    publishDraft,
    editSubscriptionId,
    debugSubscriptionId,
    noteEntry,
    scoreEntry,
    labelsEntry,
    tagsEntry,
    tagPickerOpen,
    shareEntry,
    emailEntry,
    generatedFeed,
    notice,
    confirmRequest,
    notify,
    confirm,
  };
});
