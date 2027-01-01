// The settings of a vocabulary (#1799, modules/document-model/vocabulary.ts):
// here because the settings of a database hold them
// (modules/shared/database-settings-schema.ts).
import { z } from "zod";
import { OPTION_COLORS } from "./option-colors";
import { DEFAULT_VOCABULARY_STYLE, VOCABULARY_LIMITS, VOCABULARY_STYLES } from "./vocabulary-mark";

export const vocabularySchema = z.object({
  plural: z.boolean().optional(),
  style: z.enum(VOCABULARY_STYLES).default(DEFAULT_VOCABULARY_STYLE),
  // One of the option colours; none: the quiet grey of secondary text.
  color: z.enum(OPTION_COLORS).optional(),
  // A select property whose option colour a term takes instead.
  colorField: z.string().min(1).max(500).optional(),
  // Only marked in these spaces and their sub-spaces (#1879), checked by
  // modules/document-model/vocabulary-spaces.ts; without it in the whole workspace. Empty: the
  // chosen spaces are gone for good, marked nowhere until someone chooses.
  spaces: z.array(z.string().min(1).max(60)).max(VOCABULARY_LIMITS.spaces).optional(),
});
export type VocabularySettings = z.infer<typeof vocabularySchema>;
// As a reader gets them: `spaces` without those they cannot see or that are
// in the trash, `otherSpaces` when there are such.
export type ShownVocabularySettings = VocabularySettings & { otherSpaces?: true };
