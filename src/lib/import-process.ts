// Shared by the Next.js server and the standalone Node stock worker.
import { execFile, type ExecFileOptions } from "node:child_process";

// Keep the native PDF renderer within shared hosting thread limits.
export function pdfProcessEnv() {
  return { PATH: process.env.PATH, NODE_ENV: process.env.NODE_ENV, UV_THREADPOOL_SIZE: "2",
    RAYON_NUM_THREADS: "1", TOKIO_WORKER_THREADS: "1" };
}

export function runImportProcess(binary: string, args: string[], options: ExecFileOptions): Promise<string> {
  // Hosting wrappers can drop execFile's custom promisify symbol. Use its callback contract.
  return new Promise((resolve, reject) => {
    execFile(binary, args, { ...options, encoding: "utf8" }, (error, stdout) => {
      if (error) reject(error);
      else resolve(stdout);
    });
  });
}
