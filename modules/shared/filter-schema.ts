import { z } from "zod";
import { isMovingDate } from "@/modules/database-model/moving-dates";
import { relativeDateNames, isRelativeOperator, validTimeZone } from "./relative-operators";

export const filterOperators = [
  "contains",
  "not_contains",
  "eq",
  "neq",
  "gt",
  "gte",
  "lt",
  "lte",
  "starts_with",
  "ends_with",
  "before",
  "after",
  "on_or_before",
  "on_or_after",
  "empty",
  "notempty",
  "in_relative",
  "not_in_relative",
  "any_of",
  "none_of",
  "all_of",
  "between",
  "checked",
  "unchecked",
  "complete",
  "incomplete",
] as const;

export const multiValueOperators = new Set<string>([
  "any_of",
  "none_of",
  "all_of",
]);

// Comparisons with a point in time or a period.
export const orderedDateOperators = new Set<string>(["before", "after", "on_or_before", "on_or_after", "between"]);

export const filterSchema = z
  .object({
    field: z.string().min(1).max(500),
    op: z.enum(filterOperators),
    value: z
      .string()
      .max(500)
      .describe("Date comparisons also take a moving date, worked out anew every day in `timeZone`: @today, @yesterday, @tomorrow, @today+7, @today-30, @week_start, @week_end, @month_start, @month_end, @year_start, @year_end"),
    timeZone: z
      .string()
      .min(1)
      .max(100)
      .refine(validTimeZone, "Ungültige Zeitzone.")
      .optional(),
    days: z.number().int().min(1).max(36600).optional(),
    values: z.array(z.string().max(500)).max(100).optional(),
    to: z.string().max(500).optional(),
  })
  .superRefine((f, ctx) => {
    if (multiValueOperators.has(f.op) && !f.values?.length)
      ctx.addIssue({
        code: "custom",
        message: "Mindestens einen Wert für den Filter wählen.",
      });
    if (f.op === "between" && (!f.value.trim() || !f.to?.trim()))
      ctx.addIssue({
        code: "custom",
        message: "„Liegt zwischen“ benötigt einen Anfangs- und Endwert.",
      });
    // A token no version knows (#1863). "is" may compare a text.
    if (orderedDateOperators.has(f.op) && [f.value, f.to].some((value) => value?.startsWith("@") && !isMovingDate(value)))
      ctx.addIssue({
        code: "custom",
        message: "Unbekannter beweglicher Datumswert.",
      });
    if (!isRelativeOperator(f.op)) return;
    if (
      !Object.hasOwn(relativeDateNames, f.value) ||
      !f.timeZone ||
      (["past_days", "next_days"].includes(f.value) && f.days === undefined)
    )
      ctx.addIssue({
        code: "custom",
        message:
          "Relativer Datumsfilter benötigt einen gültigen Zeitraum, eine Zeitzone und gegebenenfalls die Anzahl Tage.",
      });
  });
