import type { TransformCallback } from 'node:stream';
import stream from 'node:stream';

/**
 * A stream transform to calculate the size of a post-compression file.
 */
export default class CompressedTransform extends stream.Transform {
  private size = 0;

  /**
   * Increment the size and passthrough the data.
   */
  override _transform(
    chunk: Buffer<ArrayBuffer>,
    _encoding: BufferEncoding,
    callback: TransformCallback,
  ): void {
    this.size += chunk.length;

    callback(undefined, chunk);
  }

  getSize(): number {
    return this.size;
  }
}
