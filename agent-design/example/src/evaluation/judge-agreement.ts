import type { Judge } from "./judge.port.ts";

/** A question a person has answered. */
export interface Labelled {
  readonly question: string;
  readonly text: string;
  readonly person: "yes" | "no";
}

/**
 * How often a judge says what a person said, before it is trusted: 20 to 50 labelled answers, both yes and no among
 * them. Read the ones where they differ, mend the question, measure again.
 */
export async function judgeAgreement(
  judge: Judge,
  labelled: readonly Labelled[],
  signal: AbortSignal,
): Promise<{ readonly share: number; readonly differs: readonly Labelled[] }> {
  if (labelled.length === 0) throw new Error("No labelled answers to compare with");
  const differs: Labelled[] = [];
  for (const item of labelled) {
    if ((await judge.ask(item.question, item.text, signal)) !== item.person) differs.push(item);
  }
  return { share: 1 - differs.length / labelled.length, differs };
}
