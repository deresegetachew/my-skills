import type { Judge } from "./judge.port.ts";

/** A question a person has answered. */
export interface Labelled {
  readonly question: string;
  readonly text: string;
  readonly person: "yes" | "no";
}

/** How often the judge agrees, apart for what people passed and what they failed: a judge that always says yes shows. */
export interface Agreement {
  readonly onYes: number;
  readonly onNo: number;
  readonly differs: readonly Labelled[];
}

/** Fewer say too little: in all, and of each kind. */
const LEAST = 20;
const LEAST_OF_EACH = 5;

/**
 * How often a judge says what a person said, before it is trusted. Read the ones where they differ, mend the question,
 * measure again. An `unknown` counts as a difference.
 */
export async function judgeAgreement(judge: Judge, labelled: readonly Labelled[], signal: AbortSignal): Promise<Agreement> {
  const count = (person: "yes" | "no"): number => labelled.filter((item) => item.person === person).length;
  if (labelled.length < LEAST || count("yes") < LEAST_OF_EACH || count("no") < LEAST_OF_EACH) {
    throw new Error(`Measure a judge on ${LEAST} answers or more, with at least ${LEAST_OF_EACH} yes and ${LEAST_OF_EACH} no`);
  }
  const differs: Labelled[] = [];
  for (const item of labelled) {
    if ((await judge.ask(item.question, item.text, signal)) !== item.person) differs.push(item);
  }
  const share = (person: "yes" | "no"): number =>
    1 - differs.filter((item) => item.person === person).length / count(person);
  return { onYes: share("yes"), onNo: share("no"), differs };
}
