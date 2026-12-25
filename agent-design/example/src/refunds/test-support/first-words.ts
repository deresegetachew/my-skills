import type { ModelRequest } from "../../agent/model.port.ts";

/** What the model was asked first: the task, with the message in it. */
export const firstWords = ({ messages }: ModelRequest): string => {
  const first = messages[0];
  return first && "text" in first ? first.text : "";
};
