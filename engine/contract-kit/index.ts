import { answers } from "./answers/index.ts";
import { createClient } from "./client.ts";
import { createRecordedClient } from "./recorded.ts";
import type { Calls } from "./types.ts";

declare const process: { env: Record<string, string | undefined> };

// The one thing a screen imports. The server address is a deploy setting, so going from
// recorded to real changes no file.
const url = process.env.NEXT_PUBLIC_BACKEND_URL;

export const client: Calls = url ? createClient(url) : createRecordedClient(answers);
