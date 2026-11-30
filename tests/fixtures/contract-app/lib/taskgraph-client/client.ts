import type { Calls } from "./types.ts";

// Stand-in for the real client, which is written later by someone else.
export function createClient(_url: string): Calls {
  throw new Error("the real client is not written yet");
}
