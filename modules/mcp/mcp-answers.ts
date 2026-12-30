import type { JsonMembers } from "@/modules/shared/json-value";

// The answers of MCP tools that are more than one JSON value (modules/mcp/mcp.ts).

// Several text blocks (read_page: the Markdown, then its facts).
export class Parts {
  constructor(readonly texts: string[]) {}
}
export type Picture = { bytes: Buffer; mime: string };
// A picture, with what it shows as JSON; `more` pictures after it
// (read_file: the pages of a PDF).
export class ToolPicture {
  constructor(
    readonly facts: JsonMembers,
    readonly bytes: Buffer,
    readonly mime: string,
    readonly more: Picture[] = [],
  ) {}
}
