import { Worker, parentPort, workerData } from "node:worker_threads";
import { download } from "./runner.ts";
import { Fault, fault } from "./errors.ts";
if (parentPort) {
  const port = parentPort,
    controller = new AbortController();
  port.once("message", () => controller.abort());
  const { rt, input, dir, cookies } = workerData;
  download(
    rt,
    input,
    dir,
    controller.signal,
    (progress) => port.postMessage({ progress }),
    cookies,
  )
    .then(
      (result) => port.postMessage({ result }),
      (e) => {
        const { code, message, retryable } = fault(e);
        port.postMessage({ code, message, retryable });
      },
    )
    .finally(() => port.close());
}
export const threaded: typeof download = (
  rt,
  input,
  dir,
  signal,
  progress,
  cookies,
) =>
  new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const thread = new Worker(new URL("./worker.ts", import.meta.url), {
      workerData: { rt, input, dir, cookies },
      execArgv: [],
    });
    const abort = () => thread.postMessage("abort");
    signal.addEventListener("abort", abort, { once: true });
    thread.on("message", (m) => {
      if (m.progress) progress(m.progress);
      else if (m.result) resolve(m.result);
      else reject(new Fault(m.code, m.message, m.retryable));
    });
    thread.on("error", () =>
      reject(new Fault("WORKER_FAILED", "Worker failed.")),
    );
    thread.once("exit", () => {
      signal.removeEventListener("abort", abort);
      reject(new Fault("WORKER_FAILED", "Worker stopped."));
    });
  });
