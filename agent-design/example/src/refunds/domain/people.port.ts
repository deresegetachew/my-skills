/** Hands a case to a person. */
export interface People {
  /** Safe to call again for the same case: it is handed over once. */
  handOver(caseId: string, why: string): Promise<void>;
}
