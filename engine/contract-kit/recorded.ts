import type { Calls, ContractError } from "./types.ts";

type Result<K extends keyof Calls> = Calls[K] extends (...args: never[]) => Promise<infer R> ? R : never;

export type Case = "normal" | "empty" | "error";

// One entry per call. Each answer file is assigned to its call's result type in answers/index.ts,
// so a wrong shape fails the app's type check.
export type Answers = {
  [K in keyof Calls]: { normal: Result<K>; empty: Result<K>; error: ContractError };
};

// Answers every call from the recorded answers. The normal case unless told otherwise;
// the error case rejects with the recorded ContractError.
export function createRecordedClient(answers: Answers, options: { case?: Case } = {}): Calls {
  const which = options.case ?? "normal";
  const client: Record<string, () => Promise<unknown>> = {};
  for (const call of Object.keys(answers) as (keyof Calls)[]) {
    client[call] = () => (which === "error" ? Promise.reject(answers[call].error) : Promise.resolve(answers[call][which]));
  }
  return client as unknown as Calls;
}
