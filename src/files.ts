import { join, dirname, resolve, parse, basename } from "node:path";
import {
  lstat,
  realpath,
  mkdir,
  readdir,
  unlink,
  rmdir,
  statfs,
} from "node:fs/promises";
import { ensure, Fault } from "./errors.ts";
export const jobName =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export function jobPath(root: string, id: string) {
  ensure(jobName.test(id), "INVALID_JOB", "Invalid job identifier.");
  return join(root, id);
}
export async function storage(base: string) {
  const parent = resolve(base);
  ensure(
    parent !== parse(parent).root && parent !== process.cwd(),
    "INVALID_DIRECTORY",
    "Choose a dedicated downloads directory.",
  );
  const root = join(parent, "managed-v2");
  await mkdir(root, { recursive: true, mode: 0o700 });
  ensure(
    !(await lstat(root)).isSymbolicLink() && (await realpath(root)) === root,
    "INVALID_DIRECTORY",
    "Use a direct path for the downloads directory.",
  );
  for (const db of [
    "jobs.sqlite",
    "jobs.sqlite-wal",
    "jobs.sqlite-shm",
    "jobs.sqlite-journal",
    "worker.sqlite",
    "worker.sqlite-journal",
  ]) {
    const st = await lstat(join(root, db)).catch((e: NodeJS.ErrnoException) => {
      if (e.code !== "ENOENT") throw e;
    });
    ensure(
      !st || (st.isFile() && st.nlink === 1),
      "INVALID_DIRECTORY",
      "Unsafe database path.",
    );
  }
  return root;
}
export async function checkSpace(root: string, min: number) {
  const { bavail, bsize } = await statfs(root);
  ensure(bavail * bsize >= min, "DISK_FULL", "Insufficient free disk space.");
}
export async function finalFile(dir: string, output: string) {
  const paths = output.trim().split(/\r?\n/);
  const path = resolve(paths[0]);
  ensure(
    paths.length === 1 &&
      dirname(path) === dir &&
      /^media\.(jpg|json|mp4|webm|mkv|m4a|mp3|ogg|mov|avi|flv|opus|aac|wav|m4v|ts)$/i.test(
        basename(path),
      ),
    "INVALID_OUTPUT",
    "Expected exactly one final media file.",
  );
  const st = await lstat(path).catch(() => null);
  ensure(
    st &&
      st.isFile() &&
      st.size > 0 &&
      st.nlink === 1 &&
      (await realpath(path)) === path,
    "INVALID_OUTPUT",
    "Missing or invalid output file.",
  );
  return { path, size: st.size, name: basename(path) };
}
// The caller must provide a job from the database. Never enumerate a shared volume.
export async function discardJob(root: string, id: string) {
  const dir = jobPath(root, id);
  const st = await lstat(dir).catch((e: NodeJS.ErrnoException) => {
    if (e.code !== "ENOENT") throw e;
  });
  if (!st) return;
  if (!st.isDirectory() || st.isSymbolicLink() || (await realpath(dir)) !== dir)
    throw new Fault("INVALID_DIRECTORY", "Unsafe job directory.");
  for (const name of await readdir(dir)) {
    if (/^(?:media(?:[.][\w-]+)+|cookies\.txt)$/.test(name))
      await unlink(join(dir, name));
  }
  try {
    await rmdir(dir);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOTEMPTY") throw e;
  }
}
