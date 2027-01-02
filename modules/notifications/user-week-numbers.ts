// The person's "Kalenderwochen" (#1904, modules/shared/week-numbers-pref.ts), kept in
// users.week_numbers (NULL: never chosen, the default, off, applies).
import { one, run } from "@/modules/platform/db";
import type { Identity } from "@/modules/shared/types";
import { weekNumbersOf, weekNumbersSchema } from "@/modules/shared/week-numbers-pref";

export async function userWeekNumbers(userId: string) {
  return weekNumbersOf((await one<{ week_numbers: number | null }>("SELECT week_numbers FROM users WHERE id=?", userId))?.week_numbers);
}
export async function setUserWeekNumbers<T>(user: Identity, input: T) {
  const weekNumbers = weekNumbersSchema.parse(input);
  await run("UPDATE users SET week_numbers=? WHERE id=?", weekNumbers ? 1 : 0, user.id);
  return { weekNumbers };
}
