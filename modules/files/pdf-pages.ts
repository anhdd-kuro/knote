// Pages of a PDF as text or as pictures for an assistant (read_file,
// modules/mcp/mcp-read-file.ts, #1932), in a child process per job
// (modules/platform/workers/pdf-pages-child.mjs). The job ends with the process: after
// its time (PDF_PAGES_TIMEOUT_MS), beyond its memory (on Linux the resident
// memory is checked while it works), or when it is done. The child gets
// the path of the file and none of the server's environment (tokens and
// passwords are there). Two at a time, a few more wait, beyond that the
// server is busy (503).
import { fork, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { errorMessage } from "@/modules/platform/error-message";
import { HttpError } from "@/modules/platform/http-error";
import { workerDir } from "./pdf-text";

export const PDF_PAGES_TIMEOUT_MS = 60_000;
const MEMORY_BYTES = 1024 * 1024 * 1024;
const WATCH_MS = 200;
const RUNNING = 2,
  WAITING = 8;

const pdfText = z.object({
  total: z.int().nonnegative(),
  pages: z.array(z.object({ page: z.int().positive(), text: z.string(), cut: z.boolean().optional() })),
});
const pdfPictures = z.object({
  total: z.int().nonnegative(),
  pages: z.array(z.object({ page: z.int().positive(), width: z.int().positive(), height: z.int().positive(), bytes: z.instanceof(Uint8Array) })),
});
export type PdfText = z.infer<typeof pdfText>;
export type PdfPictures = z.infer<typeof pdfPictures>;
type Job = { path: string; from: number; count: number } & ({ kind: "text"; maxChars: number } | { kind: "pictures"; width: number });
const childFailure = z.strictObject({ error: z.enum(["password", "broken", "canvas", "limit"]) });

const holder: typeof globalThis & { flowplanPdfPages?: { running: number; waiting: (() => void)[] } } = globalThis;
const slots = () => (holder.flowplanPdfPages ??= { running: 0, waiting: [] });
async function inSlot<T>(work: () => Promise<T>): Promise<T> {
  const s = slots();
  if (s.running < RUNNING) s.running++;
  else {
    if (s.waiting.length >= WAITING) throw new HttpError(503, "Der Server ist gerade ausgelastet. Bitte versuche es gleich noch einmal.");
    // The slot is handed over by the one that ends.
    await new Promise<void>((resolve) => s.waiting.push(resolve));
  }
  try {
    return await work();
  } finally {
    const next = s.waiting.shift();
    if (next) next();
    else s.running--;
  }
}

function residentBytes(pid: number | undefined) {
  try {
    return Number(/^VmRSS:\s+(\d+) kB/m.exec(readFileSync(`/proc/${pid}/status`, "utf8"))?.[1] ?? 0) * 1024;
  } catch {
    return 0;
  }
}
const REASONS = {
  password: [422, "Diese PDF-Datei ist mit einem Passwort geschützt und lässt sich nicht lesen."],
  broken: [422, "Diese PDF-Datei lässt sich nicht lesen; sie ist vielleicht beschädigt."],
  canvas: [501, "Dieser Server kann keine PDF-Seiten als Bild zeichnen. Lies die Datei als Text."],
  limit: [422, "Diese PDF-Seiten sind zu aufwendig. Lies weniger Seiten auf einmal oder die Datei als Text."],
} satisfies Record<string, [number, string]>;
const failure = (reason: keyof typeof REASONS) => new HttpError(...REASONS[reason]);

async function inChild<T extends PdfText | PdfPictures>(job: Job, timeoutMs: number, schema: z.ZodType<T>): Promise<T> {
  const success = z.strictObject({ value: schema });
  const script = join(workerDir(), "pdf-pages-child.mjs");
  if (!existsSync(script)) throw failure("canvas");
  return await inSlot(
    () =>
      new Promise<T>((resolve, reject) => {
        // Guarded like in modules/import-export/typst-pdf.ts: Turbopack fails the build on a
        // fork() of a computed path otherwise.
        let child: ChildProcess;
        try {
          child = fork(/* turbopackIgnore: true */ script, [], {
            serialization: "advanced",
            execArgv: ["--max-old-space-size=512"],
            env: { NODE_ENV: process.env.NODE_ENV, PATH: process.env.PATH },
            stdio: ["ignore", "ignore", "ignore", "ipc"],
          });
        } catch (error) {
          console.error("PDF pages: no child process:", errorMessage(error));
          reject(failure("canvas"));
          return;
        }
        let over = false;
        const end = (done: () => void) => {
          if (over) return;
          over = true;
          clearTimeout(timer);
          clearInterval(watch);
          child.kill("SIGKILL");
          done();
        };
        const timer = setTimeout(() => end(() => reject(failure("limit"))), timeoutMs);
        const watch = setInterval(() => {
          if (residentBytes(child.pid) > MEMORY_BYTES) end(() => reject(failure("limit")));
        }, WATCH_MS);
        child.on("message", (message) => end(() => {
          const result = success.safeParse(message);
          if (!result.success) {
            reject(failure(childFailure.safeParse(message).data?.error ?? "broken"));
            return;
          }
          const { value } = result.data;
          const expected = Math.max(0, Math.min(job.count, value.total - job.from + 1));
          if (value.pages.length > expected || (expected > 0 && !value.pages.length) ||
              (job.kind === "pictures" && value.pages.length !== expected) ||
              value.pages.some((page, i) => page.page !== job.from + i)) {
            reject(failure("broken"));
            return;
          }
          resolve(value);
        }));
        child.on("error", () => end(() => reject(failure("broken"))));
        child.on("exit", () => end(() => reject(failure("broken"))));
        child.send(job, (error) => {
          if (error) end(() => reject(failure("broken")));
        });
      }),
  );
}
export const pdfPagesText = (path: string, from: number, count: number, maxChars: number) => inChild({ kind: "text", path, from, count, maxChars }, PDF_PAGES_TIMEOUT_MS, pdfText);
export const pdfPagesPictures = (path: string, from: number, count: number, width: number, timeoutMs = PDF_PAGES_TIMEOUT_MS) =>
  inChild({ kind: "pictures", path, from, count, width }, timeoutMs, pdfPictures);
