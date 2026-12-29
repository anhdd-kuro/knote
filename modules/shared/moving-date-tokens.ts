// The tokens a date condition holds in place of a calendar date (#1863):
// which there are, and which days "@today+7" means. What they stand for on a
// day is worked out in modules/database-model/moving-dates.ts.
export const MOVING_DATES = [
  "@today",
  "@yesterday",
  "@tomorrow",
  "@week_start",
  "@week_end",
  "@month_start",
  "@month_end",
  "@year_start",
  "@year_end",
] as const;
export const MAX_MOVING_DAYS = 36600;
const OFFSET = /^@today([+-])([1-9]\d{0,4})$/;

// The days of "@today+7" (7) and "@today-7" (-7); null for other values.
export function movingOffset(value: string | number | null | undefined): number | null {
  const match = OFFSET.exec(String(value ?? ""));
  if (!match || Number(match[2]) > MAX_MOVING_DAYS) return null;
  return match[1] === "-" ? -Number(match[2]) : Number(match[2]);
}

export const isMovingDate = (value: string | number | null | undefined): value is string => MOVING_DATES.some((token) => token === value) || movingOffset(value) !== null;
