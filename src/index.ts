/*
 * Copyright 2024 Zinc Labs Inc.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import { Transform, TransformCallback } from "stream";
import { StringDecoder } from "string_decoder";
import * as url from "url";

/**
 * Options for the basic auth
 */
interface AuthOptions {
  /**
   * Your OpenObserve username
   */
  username: string;

  /**
   * Your OpenObserve password
   */
  password: string;
}

/**
 * Configuration options for the OpenObserve transport
 */
interface TransportOptions {
  /**
   * The OpenObserve server URL to send the logs to
   */
  url: string;

  /**
   * The organization to send the logs to
   */
  organization: string;

  /**
   * The stream to send the logs to
   */
  streamName: string;

  /**
   * The authentication options for the OpenObserve server
   */
  auth: AuthOptions;

  /**
   * The number of logs to buffer before sending them in a single request to the OpenObserve server
   * @default 100
   */
  batchSize?: number;

  /**
   * The time, in milliseconds, to wait before sending the buffered logs to the OpenObserve server
   * @default 5 minutes
   */
  timeThreshold?: number;

  /**
   * If true, don't log success messages when sending logs to OpenObserve
   * @default false
   */
  silentSuccess?: boolean;

  /**
   * If true, don't log error messages when sending logs to OpenObserve
   * @default false
   */
  silentError?: boolean;
}

/**
 * One stream's entry in the `status` array of an OpenObserve `_multi` response
 */
interface StreamStatus {
  name?: string;
  successful?: number;
  failed?: number;
  error?: string;
}

// pino writes its own `time` right after the level, ahead of any field the app logs as `time`.
// Only an epoch (10 to 19 digits) or RFC 3339 is taken: OpenObserve drops a record it can't place.
const PINO_TIME =
  /^\{"[^"\\]+":(?:\d+|"[^"\\]*"),"time":(\d{10,19}(?:\.\d+)?(?=[,}])|"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})")/;

// pino gives the worker ~10 s at exit, too short to drain a backlog `batchSize` lines at a time.
// Well under OpenObserve's default request limit (ZO_PAYLOAD_LIMIT, 200 MB).
const MAX_BATCH_BYTES = 5 * 1024 * 1024;
// Batches can land out of order; only lines without pino's `time` (so no `_timestamp`) show it.
const DRAIN_CONCURRENCY = 4;
// Just inside pino's ~10 s exit window, so a stalled drain is cut off and reported, not killed.
const DRAIN_DEADLINE_MS = 9000;
const REQUEST_TIMEOUT_MS = 30000;
const RETRY_DELAY_MS = 500;

/**
 * Adds `_timestamp` from pino's `time`, so OpenObserve keeps the time a log was written
 * rather than the time its batch arrived. Any other line is sent unchanged.
 */
function withTimestamp(line: string): string {
  const match = PINO_TIME.exec(line);
  if (!match || line.includes('"_timestamp":')) {
    return line;
  }
  return `{"_timestamp":${match[1]},${line.slice(1)}`;
}

/**
 * The streams in an OpenObserve response that rejected records. OpenObserve answers 200
 * when only some records fail, and reports them here.
 */
function rejectedStreams(result: unknown): StreamStatus[] {
  const status = (result as { status?: unknown } | null)?.status;
  return Array.isArray(status)
    ? status.filter((s: StreamStatus) => (s?.failed ?? 0) > 0)
    : [];
}

/**
 * The parsed JSON body, or the raw text when it isn't JSON (an empty 2xx from a proxy, say).
 */
function parseBody(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

export class OpenobserveTransport extends Transform {
  private options: TransportOptions;
  private logs: string[];
  private pending: string;
  private decoder: StringDecoder;
  private timer: NodeJS.Timeout | null;
  private apiCallInProgress: boolean;
  private sending: Promise<void> | null;
  private ending: boolean;
  private maxBatchBytes: number;
  private drainDeadline: number;
  private requests: Set<AbortController>;
  private onBeforeExit: () => void;
  private apiUrl: string;

  constructor(options: TransportOptions) {
    super({ objectMode: true });

    const defaultOptions: Partial<TransportOptions> = {
      batchSize: 100,
      timeThreshold: 5 * 60 * 1000,
      silentSuccess: false,
      silentError: false,
    };

    this.options = { ...defaultOptions, ...options } as TransportOptions;

    if (
      !this.options.url ||
      !this.options.organization ||
      !this.options.streamName
    ) {
      throw new Error(
        "OpenObserve Pino: Missing required options: url, organization, or streamName"
      );
    }

    this.logs = [];
    this.pending = "";
    this.decoder = new StringDecoder("utf8");
    this.timer = null;
    this.apiCallInProgress = false;
    this.sending = null;
    this.ending = false;
    this.maxBatchBytes = MAX_BATCH_BYTES;
    this.drainDeadline = Infinity;
    this.requests = new Set();

    this.onBeforeExit = () => {
      if (this.logs.length > 0 && !this.apiCallInProgress) {
        this.sendLogs();
      }
    };
    process.on("beforeExit", this.onBeforeExit);

    // nothing is ever pushed, but the readable side must end for `close`, which pino awaits at exit
    this.resume();

    this.apiUrl = this.createApiUrl();
  }

  private createApiUrl(): string {
    const { url: baseUrl, organization, streamName } = this.options;
    const parsedUrl = url.parse(baseUrl);
    const path = parsedUrl.pathname
      ? parsedUrl.pathname.endsWith("/")
        ? parsedUrl.pathname.slice(0, -1)
        : parsedUrl.pathname
      : "";
    return `${parsedUrl.protocol}//${parsedUrl.host}${path}/api/${organization}/${streamName}/_multi`;
  }

  _transform(
    chunk: unknown,
    encoding: BufferEncoding,
    callback: TransformCallback
  ): void {
    if (typeof chunk !== "string" && !Buffer.isBuffer(chunk)) {
      // a whole record, so it must not join a partial line still waiting for its end
      const line: string | undefined = JSON.stringify(chunk);
      if (line !== undefined) this.logs.push(line);
      this.scheduleSendLogs();
      callback();
      return;
    }
    const text = typeof chunk === "string" ? chunk : this.decoder.write(chunk);
    // pino's worker can end a chunk partway through a line: hold the tail until the rest arrives
    const lines = (this.pending + text).split("\n");
    this.pending = lines.pop()!;
    for (const line of lines) {
      if (line.trim()) this.logs.push(line);
    }
    this.scheduleSendLogs();
    callback();
  }

  _flush(callback: TransformCallback): void {
    this.ending = true;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    const rest = this.pending + this.decoder.end();
    this.pending = "";
    if (rest.trim()) this.logs.push(rest);
    this.drain().then(() => callback(), callback);
  }

  _destroy(error: Error | null, callback: (error: Error | null) => void): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    process.off("beforeExit", this.onBeforeExit);
    this.requests.forEach((request) => request.abort());
    callback(error);
  }

  private async drain(): Promise<void> {
    this.drainDeadline = Date.now() + DRAIN_DEADLINE_MS;
    const cutoff = setTimeout(() => this.requests.forEach((request) => request.abort()), DRAIN_DEADLINE_MS);
    const worker = async () => {
      while (this.logs.length > 0 && Date.now() < this.drainDeadline) await this.post(this.takeBatch());
    };
    await Promise.all([this.sending, ...Array.from({ length: DRAIN_CONCURRENCY }, worker)]);
    clearTimeout(cutoff);
    if (this.logs.length > 0) {
      if (!this.options.silentError)
        console.error("Failed to send logs:", this.logs.length, "still buffered at the exit deadline");
      this.logs = [];
    }
  }

  private scheduleSendLogs(): void {
    if (this.ending || this.destroyed) return;
    const { batchSize, timeThreshold } = this.options;
    if (this.logs.length >= batchSize! && !this.apiCallInProgress) {
      this.sendLogs();
    } else if (!this.timer && this.logs.length > 0) {
      // later logs must not reset it: re-arming on every log held a steady stream back until batchSize
      this.timer = setTimeout(() => {
        this.timer = null;
        this.sendLogs();
      }, timeThreshold);
    }
  }

  private sendLogs(): Promise<void> {
    if (this.logs.length === 0 || this.apiCallInProgress) {
      return Promise.resolve();
    }

    this.apiCallInProgress = true;
    this.sending = this.post(this.takeBatch()).finally(() => {
      this.apiCallInProgress = false;
      this.sending = null;
      this.scheduleSendLogs();
    });
    return this.sending;
  }

  private takeBatch(): string[] {
    const count = this.ending ? this.logs.length : Math.min(this.options.batchSize!, this.logs.length);
    const batch: string[] = [];
    let bytes = 0;
    while (batch.length < count) {
      // measured after `_timestamp` is added, as that is what goes over the wire
      const line = withTimestamp(this.logs[batch.length]);
      bytes += Buffer.byteLength(line) + 1;
      if (batch.length > 0 && bytes > this.maxBatchBytes) break;
      batch.push(line);
    }
    this.logs.splice(0, batch.length);
    return batch;
  }

  private async post(lines: string[], attempt = 1): Promise<void> {
    const { silentSuccess, silentError } = this.options;
    const bulkLogs = lines.join("\n") + "\n";
    // the cutoff only aborts requests already in flight, so a 413 half or retry must check too
    if (Date.now() >= this.drainDeadline) {
      if (!silentError) console.error("Failed to send logs:", lines.length, "not sent before the exit deadline");
      return;
    }
    let reply: { response: Response; text: string };
    try {
      reply = await this.request(bulkLogs);
    } catch (error) {
      // an aborted request may already be stored, so only a failed connection is retried
      const aborted = error instanceof Error && error.name === "AbortError";
      if ((aborted || !(await this.retried(lines, attempt))) && !silentError)
        console.error("Failed to send logs:", error);
      return;
    }
    const { response, text } = reply;

    if (response.status === 413 && lines.length > 1) {
      // a proxy caps the body below ours: halve until it fits, and keep later batches under it
      this.maxBatchBytes = Math.min(this.maxBatchBytes, Math.floor(Buffer.byteLength(bulkLogs) / 2));
      const half = Math.ceil(lines.length / 2);
      await this.post(lines.slice(0, half));
      await this.post(lines.slice(half));
      return;
    }

    if (!response.ok) {
      // 503 means the batch was not taken; other 5xx may follow a stored batch
      if (response.status === 503 && (await this.retried(lines, attempt))) return;
      if (!silentError)
        console.error(
          "Failed to send logs:",
          response.status,
          response.statusText
        );
      return;
    }

    const result = parseBody(text);
    const rejected = rejectedStreams(result);
    if (rejected.length > 0) {
      if (!silentError)
        console.error("OpenObserve rejected some logs:", rejected);
    } else if (!silentSuccess) {
      console.log("successful: ", result === "" ? `${response.status} ${response.statusText}` : result);
    }
  }

  private async request(body: string): Promise<{ response: Response; text: string }> {
    const { auth } = this.options;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    this.requests.add(controller);
    try {
      const response = await fetch(this.apiUrl, {
        method: "POST",
        headers: {
          Authorization: `Basic ${Buffer.from(
            `${auth.username}:${auth.password}`
          ).toString("base64")}`,
          "Content-Type": "application/json",
        },
        body,
        signal: controller.signal,
      });
      return { response, text: await response.text() };
    } finally {
      clearTimeout(timeout);
      this.requests.delete(controller);
    }
  }

  /**
   * Sends a batch once more after a failed connection or 503, unless that would run past the exit deadline.
   */
  private async retried(lines: string[], attempt: number): Promise<boolean> {
    if (attempt > 1 || this.destroyed || Date.now() + RETRY_DELAY_MS >= this.drainDeadline) return false;
    await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
    await this.post(lines, attempt + 1);
    return true;
  }
}

export default (opts: TransportOptions) => new OpenobserveTransport(opts);
