import type { Calls, ContractError } from "./types.ts";
import getWorkItemEmpty from "./answers/getWorkItem.empty.json";
import getWorkItemError from "./answers/getWorkItem.error.json";
import getWorkItemNormal from "./answers/getWorkItem.normal.json";
import listProjectsEmpty from "./answers/listProjects.empty.json";
import listProjectsError from "./answers/listProjects.error.json";
import listProjectsNormal from "./answers/listProjects.normal.json";
import listWorkItemsEmpty from "./answers/listWorkItems.empty.json";
import listWorkItemsError from "./answers/listWorkItems.error.json";
import listWorkItemsNormal from "./answers/listWorkItems.normal.json";

type Result<K extends keyof Calls> = Calls[K] extends (...args: never[]) => Promise<infer R> ? R : never;
type Answers = { [K in keyof Calls]: { normal: Result<K>; empty: Result<K>; error: ContractError } };

export const answers: Answers = {
  listProjects: { normal: listProjectsNormal, empty: listProjectsEmpty, error: listProjectsError },
  listWorkItems: { normal: listWorkItemsNormal, empty: listWorkItemsEmpty, error: listWorkItemsError },
  getWorkItem: { normal: getWorkItemNormal, empty: getWorkItemEmpty, error: getWorkItemError },
};
