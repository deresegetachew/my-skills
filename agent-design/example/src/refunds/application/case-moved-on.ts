/** Another worker has gone further with this case. This one stops; the case goes on without it. */
export class CaseMovedOn extends Error {
  constructor(readonly caseId: string) {
    super(`Another worker has gone further with case ${caseId}`);
    this.name = "CaseMovedOn";
  }
}
