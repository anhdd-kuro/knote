import { createInterface } from "node:readline";

const { run } = await import("../../modules/platform/db");
await import("../../modules/api/data-steps");

export type SqlRequest = { statements: [string, ...(string | number | null)[]][] };
export type SqlMessage = { ready?: true; done?: true; error?: string };
const say = (message: SqlMessage) => process.stdout.write(`${JSON.stringify(message)}\n`);
await run("UPDATE users SET name=name WHERE id=?", "");
say({ ready: true });

for await (const line of createInterface({ input: process.stdin })) {
  const { statements }: SqlRequest = JSON.parse(line);
  try {
    for (const [sql, ...params] of statements) await run(sql, ...params);
    say({ done: true });
  } catch (error) {
    say({ error: String(error) });
  }
}
process.exit(0);
