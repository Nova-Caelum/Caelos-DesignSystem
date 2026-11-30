# Contract kit

`recorded.ts` and `index.ts` are copied unchanged into every backend contract folder. The contract author writes the rest. `answers.ts`, beside `types.ts`, is the one file that ties the answers to their types.

`answers.ts` imports `./types.ts` and the answer files only, never `recorded.ts` or `index.ts`, so it type-checks before the kit is copied in. Copy these lines, then add one import per answer file and one entry per call:

```ts
import type { Calls, ContractError } from "./types.ts";
import listProjectsNormal from "./answers/listProjects.normal.json"; // one per <call>.<case>.json

type Result<K extends keyof Calls> = Calls[K] extends (...args: never[]) => Promise<infer R> ? R : never;
type Answers = { [K in keyof Calls]: { normal: Result<K>; empty: Result<K>; error: ContractError } };

export const answers: Answers = {
  listProjects: { normal: listProjectsNormal, empty: listProjectsEmpty, error: listProjectsError },
};
```

`types.ts` exports `interface Calls` (every method returns a `Promise`) and `interface ContractError { code: string; message: string }`. After the copy, `recorded.ts` assigns `answers` to the kit's own copy of the type, so a type written too loosely fails there.
