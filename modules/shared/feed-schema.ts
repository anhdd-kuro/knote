import { z } from "zod";

export const feedSchema = z.object({
  content: z.enum(["full", "compact", "hidden"]),
  showAuthor: z.boolean(),
  columns: z.union([z.literal(1), z.literal(2)]).optional(),
  showDate: z.boolean(),
  showComments: z.boolean(),
});

export type FeedConfig = z.infer<typeof feedSchema>;
