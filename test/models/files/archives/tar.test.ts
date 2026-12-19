import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

import * as tar from 'tar';

import Temp from '../../../../src/globals/temp.js';
import Tar from '../../../../src/models/files/archives/tar.js';
import FileChecksums, { ChecksumBitmask } from '../../../../src/models/files/fileChecksums.js';
import FsUtil from '../../../../src/utils/fsUtil.js';
import isFileOpen from '../../../utils/isFileOpen.js';

const FIZZBUZZ_TAR_GZ = path.join('test', 'fixtures', 'roms', 'tar', 'fizzbuzz.tar.gz');

describe('getArchiveEntries', () => {
  it('should reject rather than hang, and close the archive, when hashing an entry fails', async () => {
    // Failing part-way through an entry's body must not leave the reader waiting for it to be read
    vi.spyOn(FileChecksums, 'hashStream').mockRejectedValue(new Error('hash failed'));
    const tempDir = await FsUtil.mkdtemp(Temp.getTempDir());
    // A copy, so that no other test reading the fixture at the same time holds it open
    const tarFilePath = path.join(tempDir, path.basename(FIZZBUZZ_TAR_GZ));
    try {
      await FsUtil.copyFile(FIZZBUZZ_TAR_GZ, tarFilePath);

      await expect(new Tar(tarFilePath).getArchiveEntries(ChecksumBitmask.CRC32)).rejects.toThrow(
        'hash failed',
      );

      await expect(isFileOpen(tarFilePath)).resolves.toEqual(false);
    } finally {
      vi.restoreAllMocks();
      await FsUtil.rm(tempDir, { recursive: true, force: true });
    }
  });

  it('should close the archive when every entry is read successfully', async () => {
    const tempDir = await FsUtil.mkdtemp(Temp.getTempDir());
    // A copy, so that no other test reading the fixture at the same time holds it open
    const tarFilePath = path.join(tempDir, path.basename(FIZZBUZZ_TAR_GZ));
    try {
      await FsUtil.copyFile(FIZZBUZZ_TAR_GZ, tarFilePath);

      const entries = await new Tar(tarFilePath).getArchiveEntries(ChecksumBitmask.CRC32);

      expect(entries).toHaveLength(1);
      await expect(isFileOpen(tarFilePath)).resolves.toEqual(false);
    } finally {
      await FsUtil.rm(tempDir, { recursive: true, force: true });
    }
  });

  it('should reject rather than crash, and close the archive, on a truncated gzipped tar', async () => {
    // Build a valid gzip stream, then chop off the end to simulate a corrupt/incomplete download.
    // The resulting fatal zlib error must reject rather than crash the whole process.
    const validGzip = zlib.gzipSync(Buffer.alloc(64 * 1024));
    const truncatedGzip = validGzip.subarray(0, -8);
    const tempDir = await FsUtil.mkdtemp(Temp.getTempDir());
    const tarFilePath = path.join(tempDir, 'truncated.tar.gz');
    try {
      await FsUtil.writeFile(tarFilePath, truncatedGzip);

      await expect(new Tar(tarFilePath).getArchiveEntries(ChecksumBitmask.CRC32)).rejects.toThrow();

      await expect(isFileOpen(tarFilePath)).resolves.toEqual(false);
    } finally {
      await FsUtil.rm(tempDir, { recursive: true, force: true });
    }
  });
});

describe('extractEntryToFile', () => {
  it('should reject, and close the archive, when no entry matches the path', async () => {
    const tempDir = await FsUtil.mkdtemp(Temp.getTempDir());
    // A copy, so that no other test reading the fixture at the same time holds it open
    const tarFilePath = path.join(tempDir, path.basename(FIZZBUZZ_TAR_GZ));
    const extractedFilePath = path.join(tempDir, 'extracted.nes');
    try {
      await FsUtil.copyFile(FIZZBUZZ_TAR_GZ, tarFilePath);

      await expect(
        new Tar(tarFilePath).extractEntryToFile(
          { entryPath: 'nonexistent.nes' },
          extractedFilePath,
        ),
      ).rejects.toThrow('nonexistent.nes: not found in archive');

      await expect(FsUtil.exists(extractedFilePath)).resolves.toEqual(false);
      await expect(isFileOpen(tarFilePath)).resolves.toEqual(false);
    } finally {
      await FsUtil.rm(tempDir, { recursive: true, force: true });
    }
  });

  it('should close the archive when the extracted file fails to open', async () => {
    const tempDir = await FsUtil.mkdtemp(Temp.getTempDir());
    const tarFilePath = path.join(tempDir, 'game.tar');
    // The directory of the extracted file doesn't exist, so the file never does either
    const extractedFilePath = path.join(tempDir, 'nonexistent', 'extracted.nes');
    try {
      await tar.create({ file: tarFilePath }, [
        new tar.WriteEntry({ path: 'game.nes' }, 'contents'),
      ]);

      await expect(
        new Tar(tarFilePath).extractEntryToFile({ entryPath: 'game.nes' }, extractedFilePath),
      ).rejects.toThrow('ENOENT');

      await expect(isFileOpen(tarFilePath)).resolves.toEqual(false);
    } finally {
      await FsUtil.rm(tempDir, { recursive: true, force: true });
    }
  });

  it('should close every file when the progress callback throws', async () => {
    const tempDir = await FsUtil.mkdtemp(Temp.getTempDir());
    const tarFilePath = path.join(tempDir, 'game.tar');
    const extractedFilePath = path.join(tempDir, 'extracted.nes');
    try {
      await tar.create({ file: tarFilePath }, [
        new tar.WriteEntry({ path: 'game.nes' }, 'contents'),
      ]);

      await expect(
        new Tar(tarFilePath).extractEntryToFile(
          { entryPath: 'game.nes' },
          extractedFilePath,
          () => {
            throw new Error('callback failed');
          },
        ),
      ).rejects.toThrow('callback failed');

      await expect(
        Promise.all([isFileOpen(tarFilePath), isFileOpen(extractedFilePath)]),
      ).resolves.toEqual([false, false]);
    } finally {
      await FsUtil.rm(tempDir, { recursive: true, force: true });
    }
  });

  it('should close every file when the archive ends part-way through the entry', async () => {
    const tempDir = await FsUtil.mkdtemp(Temp.getTempDir());
    const tarFilePath = path.join(tempDir, 'truncated.tar');
    const extractedFilePath = path.join(tempDir, 'extracted.nes');
    try {
      const bodySize = 1024;
      await tar.create({ file: tarFilePath }, [
        new tar.WriteEntry({ path: 'game.nes' }, Buffer.alloc(bodySize)),
      ]);
      // Keep the entry's 512-byte header and only half of its body
      await fs.promises.truncate(tarFilePath, 512 + bodySize / 2);

      await expect(
        new Tar(tarFilePath).extractEntryToFile({ entryPath: 'game.nes' }, extractedFilePath),
      ).rejects.toThrow();

      await expect(
        Promise.all([isFileOpen(tarFilePath), isFileOpen(extractedFilePath)]),
      ).resolves.toEqual([false, false]);
    } finally {
      await FsUtil.rm(tempDir, { recursive: true, force: true });
    }
  });

  it('should extract only the first entry when the path appears more than once', async () => {
    const tempDir = await FsUtil.mkdtemp(Temp.getTempDir());
    const tarFilePath = path.join(tempDir, 'duplicates.tar');
    const extractedFilePath = path.join(tempDir, 'extracted.nes');
    try {
      await tar.create({ file: tarFilePath }, [
        new tar.WriteEntry({ path: 'game.nes' }, 'first'),
        new tar.WriteEntry({ path: 'other.nes' }, 'other'),
        new tar.WriteEntry({ path: 'game.nes' }, 'second'),
      ]);

      await new Tar(tarFilePath).extractEntryToFile({ entryPath: 'game.nes' }, extractedFilePath);

      await expect(FsUtil.readFile(extractedFilePath)).resolves.toEqual(Buffer.from('first'));
      await expect(
        Promise.all([isFileOpen(tarFilePath), isFileOpen(extractedFilePath)]),
      ).resolves.toEqual([false, false]);
    } finally {
      await FsUtil.rm(tempDir, { recursive: true, force: true });
    }
  });

  it('should not apply the mode stored in the archive', async () => {
    const tempDir = await FsUtil.mkdtemp(Temp.getTempDir());
    const tarFilePath = path.join(tempDir, 'readonly.tar');
    const extractedFilePath = path.join(tempDir, 'extracted.nes');
    try {
      await tar.create({ file: tarFilePath }, [
        new tar.WriteEntry({ path: 'game.nes', mode: 0o444 }, 'contents'),
      ]);

      await new Tar(tarFilePath).extractEntryToFile({ entryPath: 'game.nes' }, extractedFilePath);

      // A file that igir can't overwrite or remove later would break cleaning and re-runs
      await expect(FsUtil.isWritable(extractedFilePath)).resolves.toEqual(true);
    } finally {
      await FsUtil.rm(tempDir, { recursive: true, force: true });
    }
  });

  it('should report progress up to the size of the entry', async () => {
    const tempDir = await FsUtil.mkdtemp(Temp.getTempDir());
    const extractedFilePath = path.join(tempDir, 'extracted.nes');
    try {
      const tarFile = new Tar(FIZZBUZZ_TAR_GZ);
      const archiveEntries = await tarFile.getArchiveEntries(ChecksumBitmask.NONE);
      expect(archiveEntries).toHaveLength(1);
      const archiveEntry = archiveEntries.at(0);
      if (archiveEntry === undefined) {
        throw new Error('expected an archive entry');
      }
      const progresses: number[] = [];

      await tarFile.extractEntryToFile(archiveEntry, extractedFilePath, (progress) => {
        progresses.push(progress);
      });

      expect(progresses.at(-1)).toEqual(archiveEntry.getSize());
      await expect(FsUtil.size(extractedFilePath)).resolves.toEqual(archiveEntry.getSize());
    } finally {
      await FsUtil.rm(tempDir, { recursive: true, force: true });
    }
  });
});
