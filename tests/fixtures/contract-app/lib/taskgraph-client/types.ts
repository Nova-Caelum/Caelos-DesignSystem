export type ProjectSummary = { code: string; name: string; state: string };
export type WorkItemSummary = { shortId: string; name: string; state: string; type: string };
export type WorkItem = WorkItemSummary & { description: string; project: string };

export interface ContractError {
  code: string;
  message: string;
}

export interface Calls {
  /** Errors: unavailable */
  listProjects(): Promise<ProjectSummary[]>;
  /** Errors: unavailable, unknown_project */
  listWorkItems(project: string): Promise<WorkItemSummary[]>;
  /** Errors: unavailable, not_found */
  getWorkItem(id: string): Promise<WorkItem>;
}
