import fs from 'node:fs';
import path from 'node:path';
import stream from 'node:stream';

import * as tar from 'tar';

import Defaults from '../../../globals/defaults.js';
import FsReadTransform, { type FsReadCallback } from '../../../streams/fsReadTransform.js';
import FileChecksums from '../fileChecksums.js';
import type { ArchiveEntryRef } from './archive.js';
import Archive from './archive.js';
import ArchiveEntry from './archiveEntry.js';

/**
 * A tar (or gzipped tar) archive.
 */
export default class Tar extends Archive {
  /**
   * Construct a new {@link Tar} archive for the given file path.
   */
  protected new(filePath: string): Archive {
    return new Tar(filePath);
  }

  static getExtensions(): string[] {
    return ['.tar', '.tar.gz', '.tgz', '.tpz', '.ova'];
  }

  /**
   * Returns true: tar archives support extraction.
   */
  canExtract(): boolean {
    return true;
  }

  /**
   * Returns true: tar archives store entry paths.
   */
  hasMeaningfulEntryPaths(): boolean {
    return true;
  }

  getExtensions(): string[] {
    return Tar.getExtensions();
  }

  override getExtension(): string {
    for (const ext of Tar.getExtensions()) {
      if (this.getFilePath().toLowerCase().endsWith(ext)) {
        return ext;
      }
    }
    return path.parse(this.getFilePath()).ext;
  }

  async getArchiveEntries(
    checksumBitmask: number,
    callback?: FsReadCallback,
  ): Promise<ArchiveEntry<this>[]> {
    const archiveEntries: ArchiveEntry<this>[] = [];

    // WARN(cemmer): entries in tar archives don't have headers, the entire file has to be read to
    // calculate the CRCs, so the CRC32 is always recalculated regardless of shouldForceChecksumCalculation
    // TODO(cemmer): callback() with the sum of uncompressed file sizes
    let overallProgress = 0;

    // Note: entries are read sequentially, and an entry's body is skipped once onEntry() returns, so
    // each body has to be fully hashed before then. list() releases its reader (and the file handle
    // and decompressor) whether onEntry() finishes or throws.
    await tar.list({
      file: this.getFilePath(),
      maxReadSize: Defaults.FILE_READING_CHUNK_SIZE,
      // Reject a damaged archive, or a file that isn't a tar at all
      strict: true,
      // ROM archives are trusted input that can legitimately be very compressible
      maxDecompressionRatio: Infinity,
      onEntry: async (entry): Promise<void> => {
        let lastProgress = 0;
        const checksums = await FileChecksums.hashStream(
          stream.Readable.from(entry.body, { objectMode: false }),
          checksumBitmask,
          (progress) => {
            overallProgress = overallProgress - lastProgress + progress;
            if (callback) {
              callback(overallProgress);
            }
            lastProgress = progress;
          },
        );

        archiveEntries.push(
          await ArchiveEntry.entryOf(
            {
              archive: this,
              entryPath: entry.path,
              size: entry.size,
              ...checksums,
            },
            checksumBitmask,
          ),
        );
      },
    });

    return archiveEntries;
  }

  /**
   * Extract the requested entry from the tar archive to the given file path. If the archive holds
   * more than one entry with that path, then the first one is extracted.
   */
  async extractEntryToFile(
    { entryPath }: ArchiveEntryRef,
    extractedFilePath: string,
    callback?: FsReadCallback,
  ): Promise<void> {
    const tarEntryPath = entryPath.replaceAll('\\', '/');
    let isExtracted = false;

    await tar.list(
      {
        file: this.getFilePath(),
        maxReadSize: Defaults.FILE_READING_CHUNK_SIZE,
        // Also rejects when no entry matches the path listed below
        strict: true,
        // ROM archives are trusted input that can legitimately be very compressible
        maxDecompressionRatio: Infinity,
        // Only the first entry with the exact path
        filter: (pathInArchive) => !isExtracted && pathInArchive === tarEntryPath,
        onEntry: async (entry): Promise<void> => {
          isExtracted = true;
          const readable = stream.Readable.from(entry.body, { objectMode: false });
          if (callback) {
            await stream.promises.pipeline(
              readable,
              new FsReadTransform(callback),
              fs.createWriteStream(extractedFilePath),
            );
          } else {
            await stream.promises.pipeline(readable, fs.createWriteStream(extractedFilePath));
          }
        },
      },
      [tarEntryPath],
    );
  }
}
