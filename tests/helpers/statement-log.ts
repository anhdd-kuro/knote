// The statements the application sends to the database while fn runs, on
// both backends: tests count them instead of measuring time.
import { database } from "../../modules/platform/db-driver";

export async function statementsOf<T>(fn: () => Promise<T>): Promise<{ value: T; statements: string[] }> {
  const db = database();
  const { one, all, run, values } = db;
  const statements: string[] = [];
  Object.assign(db, {
    one: (...args: Parameters<typeof one>) => (statements.push(args[0]), one(...args)),
    all: (...args: Parameters<typeof all>) => (statements.push(args[0]), all(...args)),
    values: (...args: Parameters<typeof values>) => {
      statements.push(args[0]);
      return values.call(db, ...args);
    },
    run: (...args: Parameters<typeof run>) => (statements.push(args[0]), run(...args)),
  });
  try {
    return { value: await fn(), statements };
  } finally {
    Object.assign(db, { one, all, run, values });
  }
}
