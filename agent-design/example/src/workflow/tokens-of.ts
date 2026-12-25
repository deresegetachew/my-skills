import type { Usage } from "./usage.ts";

export const tokensOf = (usage: Usage): number => usage.input + usage.output;
