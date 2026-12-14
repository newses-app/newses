import { enableAutoUnmount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { withSetup } from '../test/mount.ts';
import { droppedUrl, pastedUrl, useLinkDrops } from './useLinkDrops.ts';

const offer = vi.hoisted(() => vi.fn());
vi.mock('../platform/index.ts', () => ({ shares: { offer } }));

enableAutoUnmount(afterEach);

beforeEach(() => {
  offer.mockReset();
  document.body.innerHTML = '';
});

describe('pastedUrl', () => {
  it('takes text that is one web address', () => {
    expect(pastedUrl('  https://blog.example/post?a=1 \n')).toBe('https://blog.example/post?a=1');
    expect(pastedUrl('HTTP://Blog.example')).toBe('http://blog.example/');
  });

  it('leaves other text alone', () => {
    expect(pastedUrl('Look at https://blog.example/post')).toBeNull();
    expect(pastedUrl('ftp://files.example/x')).toBeNull();
    expect(pastedUrl('')).toBeNull();
  });
});

describe('droppedUrl', () => {
  it('takes the first link of a URI list, skipping comments', () => {
    expect(droppedUrl('# from a tab\r\nhttps://a.example/x\r\nhttps://b.example/')).toBe(
      'https://a.example/x',
    );
    expect(droppedUrl('# only a comment')).toBeNull();
    expect(droppedUrl('mailto:someone@example.com')).toBeNull();
  });
});

/** A paste or drop event as browsers send them, with what they carry. */
function paste(target: EventTarget, text: string) {
  const event = new Event('paste', { bubbles: true, cancelable: true }) as ClipboardEvent;
  Object.defineProperty(event, 'clipboardData', { value: { getData: () => text } });
  target.dispatchEvent(event);
  return event;
}

function drag(type: 'dragstart' | 'dragend' | 'dragover' | 'drop', data: Record<string, string>) {
  const event = new Event(type, { bubbles: true, cancelable: true }) as DragEvent;
  Object.defineProperty(event, 'dataTransfer', {
    value: { types: Object.keys(data), getData: (t: string) => data[t] ?? '', dropEffect: 'none' },
  });
  window.dispatchEvent(event);
  return event;
}

describe('useLinkDrops', () => {
  it('offers an address pasted outside text fields', () => {
    withSetup(useLinkDrops);
    const pasted = paste(document.body, 'https://blog.example/post');
    expect(pasted.defaultPrevented).toBe(true);
    expect(offer).toHaveBeenCalledWith({ url: 'https://blog.example/post', title: null });

    const input = document.body.appendChild(document.createElement('input'));
    expect(paste(input, 'https://blog.example/other').defaultPrevented).toBe(false);
    paste(document.body, 'Not an address');
    expect(offer).toHaveBeenCalledTimes(1);
  });

  it('offers a link dropped from elsewhere, and never navigates to it', () => {
    withSetup(useLinkDrops);
    const link = { 'text/uri-list': 'https://blog.example/post' };
    expect(drag('dragover', link).defaultPrevented).toBe(true);
    expect(drag('drop', link).defaultPrevented).toBe(true);
    expect(offer).toHaveBeenCalledWith({ url: 'https://blog.example/post', title: null });
  });

  it('leaves drags that start in the app, and files, to their own handlers', () => {
    withSetup(useLinkDrops);
    drag('dragstart', {});
    expect(drag('drop', { 'text/uri-list': 'https://blog.example/feed' }).defaultPrevented).toBe(
      false,
    );
    drag('dragend', {});
    expect(
      drag('drop', { 'text/uri-list': 'https://a.example/', Files: '' }).defaultPrevented,
    ).toBe(false);
    expect(offer).not.toHaveBeenCalled();
  });

  it('stops listening once unmounted', () => {
    const { wrapper } = withSetup(useLinkDrops);
    wrapper.unmount();
    paste(document.body, 'https://blog.example/post');
    expect(offer).not.toHaveBeenCalled();
  });
});
