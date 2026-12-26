import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DuckDBInstance } from '@duckdb/node-api';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { archiveRow, describeArchiveReader } from '../test/archive-reader-contract.ts';
import { DuckDbArchiveReader } from './duckdb-archive-reader.ts';
import { LocalBlobStore } from './local-blob-store.ts';
import { ParquetArchiveWriter } from './parquet-archive-writer.ts';

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'archive-'));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const setup = () => {
  const blobs = new LocalBlobStore(root);
  return { reader: new DuckDbArchiveReader(root, blobs), writer: new ParquetArchiveWriter(blobs) };
};

describeArchiveReader('DuckDbArchiveReader', setup);

describe('DuckDbArchiveReader compaction', () => {
  const files = async (month: string) =>
    (await readdir(join(root, 'archive/entries', `month=${month}`))).sort();

  it('merges each finished month with several files into one, keeping the latest copies', async () => {
    const { reader, writer } = setup();
    const thisMonth = new Date();
    await writer.write([archiveRow({ guid: 'old', title: 'v1' })]);
    await writer.write([archiveRow({ guid: 'old', title: 'v2', archivedAt: new Date() })]);
    await writer.write([archiveRow({ guid: 'other' })]);
    await writer.write([archiveRow({ guid: 'now-1', sortAt: thisMonth })]);
    await writer.write([archiveRow({ guid: 'now-2', sortAt: thisMonth })]);
    const current = thisMonth.toISOString().slice(0, 7);
    expect(await files('2024-05')).toHaveLength(3);

    expect(await reader.compact(Date.now() + 60_000)).toBe(1);
    expect(await files('2024-05')).toHaveLength(1);
    expect(await files(current)).toHaveLength(2);
    // The metadata of the deleted files went with them.
    expect(await readdir(join(root, '.meta/archive/entries/month=2024-05'))).toHaveLength(1);
    const query = { feedUrls: ['https://a.example/feed'], terms: [], after: null, limit: 10 };
    const rows = await reader.list(query);
    expect(rows.map((r) => [r.guid, r.title])).toEqual([
      ['now-2', null],
      ['now-1', null],
      ['other', null],
      ['old', 'v2'],
    ]);
    expect(await reader.get('2024-05', 'https://a.example/feed', 'old')).toMatchObject({
      title: 'v2',
    });
    expect(await reader.compact(Date.now() + 60_000)).toBe(0);
  });

  it('stops at the deadline', async () => {
    const { reader, writer } = setup();
    await writer.write([archiveRow({ guid: 'a' })]);
    await writer.write([archiveRow({ guid: 'b' })]);
    expect(await reader.compact(Date.now() - 1)).toBe(0);
    expect(await files('2024-05')).toHaveLength(2);
  });
});

describe('DuckDbArchiveReader with files written before comments links', () => {
  const FEED = 'https://a.example/feed';
  const month = () => join(root, 'archive/entries/month=2024-05');

  /** Rewrites the month's files as they were written before the column. */
  async function dropColumn() {
    const connection = await (await DuckDBInstance.create()).connect();
    try {
      for (const name of await readdir(month())) {
        const file = join(month(), name);
        await connection.run(`CREATE OR REPLACE TABLE old AS
          SELECT * EXCLUDE comments_url FROM read_parquet('${file}', hive_partitioning = false)`);
        await connection.run(`COPY old TO '${file}' (FORMAT parquet)`);
      }
    } finally {
      connection.closeSync();
    }
  }

  it('lists, gets, and merges them, then keeps the links of newer ones', async () => {
    const { reader, writer } = setup();
    await writer.write([archiveRow({ guid: 'a', title: 'A' })]);
    await writer.write([archiveRow({ guid: 'b', title: 'B' })]);
    await dropColumn();
    const query = { feedUrls: [FEED], terms: [], after: null, limit: 10 };
    const links = async () =>
      (await reader.list(query)).map((row) => [row.guid, row.commentsUrl]).sort();

    expect(await links()).toEqual([
      ['a', null],
      ['b', null],
    ]);
    expect(await reader.get('2024-05', FEED, 'a')).toMatchObject({ title: 'A', commentsUrl: null });
    expect(await reader.compact(Date.now() + 60_000)).toBe(1);
    expect(await readdir(month())).toHaveLength(1);

    await dropColumn();
    const commentsUrl = 'https://talk.example/c';
    await writer.write([archiveRow({ guid: 'c', commentsUrl })]);
    const mixed = [
      ['a', null],
      ['b', null],
      ['c', commentsUrl],
    ];
    expect(await links()).toEqual(mixed);
    expect(await reader.compact(Date.now() + 60_000)).toBe(1);
    expect(await links()).toEqual(mixed);
  });
});
