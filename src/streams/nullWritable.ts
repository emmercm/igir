import stream from 'node:stream';

/**
 * A {@link stream.Writable} that discards everything written to it.
 */
export default class NullWritable extends stream.Writable {
  /**
   * Discard the chunk.
   */
  override _write(
    _chunk: unknown,
    _encoding: BufferEncoding,
    // eslint-disable-next-line unicorn/no-null -- https://github.com/sindresorhus/eslint-plugin-unicorn/issues/4110
    callback: (error?: Error | null) => void,
  ): void {
    callback();
  }
}
