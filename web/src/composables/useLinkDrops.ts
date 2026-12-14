import { onBeforeUnmount, onMounted } from 'vue';
import { shares } from '../platform/index.ts';
import { firstUrl } from '../platform/share.ts';

/** Whether the event happened where text is typed, which keeps its own paste. */
function inEditable(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || target.closest('input, textarea, select') !== null;
}

/** The pasted text's web address, when the text is just one address. */
export function pastedUrl(text: string): string | null {
  const trimmed = text.trim();
  if (!/^https?:\/\/\S+$/iu.test(trimmed)) return null;
  return firstUrl(trimmed);
}

/** The dropped link's web address, from a `text/uri-list` (comments skipped). */
export function droppedUrl(uriList: string): string | null {
  const first = uriList
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .find((line) => line && !line.startsWith('#'));
  return first ? firstUrl(first) : null;
}

const carriesLink = (event: DragEvent) =>
  event.dataTransfer?.types.includes('text/uri-list') === true &&
  !event.dataTransfer.types.includes('Files');

/**
 * A web address pasted outside a text field, or a link dragged in from another app or tab, is
 * offered like a page shared to the app (to save, subscribe to, or publish). Drags that start in
 * the app, and drops a component handles, are left alone; the window never navigates to a link.
 */
export function useLinkDrops() {
  let draggingInside = false;

  function onPaste(event: ClipboardEvent) {
    if (event.defaultPrevented || inEditable(event.target)) return;
    const url = pastedUrl(event.clipboardData?.getData('text/plain') ?? '');
    if (!url) return;
    event.preventDefault();
    shares.offer({ url, title: null });
  }

  function onDragStart() {
    draggingInside = true;
  }

  function onDragEnd() {
    draggingInside = false;
  }

  function onDragOver(event: DragEvent) {
    if (draggingInside || event.defaultPrevented || !carriesLink(event)) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
  }

  function onDrop(event: DragEvent) {
    if (draggingInside || event.defaultPrevented || !carriesLink(event)) return;
    event.preventDefault();
    const url = droppedUrl(event.dataTransfer?.getData('text/uri-list') ?? '');
    if (url) shares.offer({ url, title: null });
  }

  onMounted(() => {
    window.addEventListener('paste', onPaste);
    window.addEventListener('dragstart', onDragStart);
    window.addEventListener('dragend', onDragEnd);
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('drop', onDrop);
  });
  onBeforeUnmount(() => {
    window.removeEventListener('paste', onPaste);
    window.removeEventListener('dragstart', onDragStart);
    window.removeEventListener('dragend', onDragEnd);
    window.removeEventListener('dragover', onDragOver);
    window.removeEventListener('drop', onDrop);
  });
}
