import { answers as manifest } from "./answers.ts";
import type { Calls, ContractError } from "./types.ts";

type Result<K extends keyof Calls> = Calls[K] extends (...args: never[]) => Promise<infer R> ? R : never;

export type Case = "normal" | "empty" | "error";

type Answers = {
  [K in keyof Calls]: { normal: Result<K>; empty: Result<K>; error: ContractError };
};

// The contract author's manifest is held to this type again here, so a hand-written type
// that is too loose fails the app's type check.
const answers: Answers = manifest;

// Answers every call from the recorded answers. The normal case unless told otherwise;
// the error case rejects with the recorded ContractError.
export function createRecordedClient(options: { case?: Case } = {}): Calls {
  const which = options.case ?? "normal";
  const client: Record<string, () => Promise<unknown>> = {};
  for (const call of Object.keys(answers) as (keyof Calls)[]) {
    client[call] = () => (which === "error" ? Promise.reject(answers[call].error) : Promise.resolve(answers[call][which]));
  }
  return client as unknown as Calls;
}
