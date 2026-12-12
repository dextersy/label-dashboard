declare module 'archiver' {
  import { Transform } from 'stream';

  interface EntryData {
    name: string;
    date?: Date | string;
    mode?: number;
    prefix?: string;
    stats?: object;
  }

  interface ZipOptions {
    zlib?: {
      level?: number;
      [key: string]: unknown;
    };
    store?: boolean;
    [key: string]: unknown;
  }

  class Archiver extends Transform {
    constructor(options?: ZipOptions);
    pipe<T extends NodeJS.WritableStream>(destination: T, options?: { end?: boolean }): T;
    append(source: NodeJS.ReadableStream | Buffer | string, data: EntryData): this;
    file(filepath: string, data: EntryData): this;
    directory(dirpath: string, destpath: string | false, data?: EntryData | ((entry: EntryData) => EntryData)): this;
    glob(pattern: string, options?: object, data?: EntryData): this;
    finalize(): Promise<void>;
    pointer(): number;
    on(event: 'error', listener: (err: Error) => void): this;
    on(event: 'warning', listener: (err: Error) => void): this;
    on(event: 'entry', listener: (entry: EntryData) => void): this;
    on(event: 'progress', listener: (progress: { entries: { total: number; processed: number }; fs: { totalBytes: number; processedBytes: number } }) => void): this;
    on(event: string, listener: (...args: unknown[]) => void): this;
  }

  export class ZipArchive extends Archiver {
    constructor(options?: ZipOptions);
  }

  export class TarArchive extends Archiver {
    constructor(options?: ZipOptions);
  }

  export class JsonArchive extends Archiver {
    constructor(options?: ZipOptions);
  }

  export { Archiver };
}
