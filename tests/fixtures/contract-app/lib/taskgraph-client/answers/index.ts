import type { Answers } from "../recorded.ts";
import getWorkItemEmpty from "./getWorkItem.empty.json";
import getWorkItemError from "./getWorkItem.error.json";
import getWorkItemNormal from "./getWorkItem.normal.json";
import listProjectsEmpty from "./listProjects.empty.json";
import listProjectsError from "./listProjects.error.json";
import listProjectsNormal from "./listProjects.normal.json";
import listWorkItemsEmpty from "./listWorkItems.empty.json";
import listWorkItemsError from "./listWorkItems.error.json";
import listWorkItemsNormal from "./listWorkItems.normal.json";

export const answers: Answers = {
  listProjects: { normal: listProjectsNormal, empty: listProjectsEmpty, error: listProjectsError },
  listWorkItems: { normal: listWorkItemsNormal, empty: listWorkItemsEmpty, error: listWorkItemsError },
  getWorkItem: { normal: getWorkItemNormal, empty: getWorkItemEmpty, error: getWorkItemError },
};
