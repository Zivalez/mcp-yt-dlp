import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
} from "@aws-sdk/client-s3";
import { createReadStream } from "node:fs";
import type { Config } from "./config.ts";
import { ensure } from "./errors.ts";
export class Objects {
  client: S3Client;
  bucket: string;
  constructor(c: Config) {
    this.bucket = c.S3_BUCKET!;
    this.client = new S3Client({
      region: c.S3_REGION,
      endpoint: c.S3_ENDPOINT,
      forcePathStyle: !!c.S3_ENDPOINT,
      maxAttempts: 2,
      requestChecksumCalculation: "WHEN_REQUIRED",
      requestHandler: { connectionTimeout: 5000, requestTimeout: 120000 },
    });
  }
  key(id: string) {
    return { Bucket: this.bucket, Key: "mcp-yt-dlp/" + id };
  }
  async put(id: string, path: string, size: number, signal: AbortSignal) {
    const body = createReadStream(path);
    try {
      await this.client.send(
        new PutObjectCommand({
          ...this.key(id),
          Body: body,
          ContentLength: size,
          ContentType: "application/octet-stream",
        }),
        { abortSignal: signal },
      );
    } finally {
      body.destroy();
    }
  }
  async read(id: string, range?: string) {
    const r = await this.client.send(
      new GetObjectCommand({ ...this.key(id), Range: range }),
    );
    ensure(r.Body, "NOT_FOUND", "Missing object.");
    return r;
  }
  async remove(id: string) {
    await this.client.send(new DeleteObjectCommand(this.key(id)));
  }
}
