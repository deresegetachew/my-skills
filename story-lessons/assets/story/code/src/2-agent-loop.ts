import { ask } from "./llm.js";

const board: Record<string, string> = { kit: "Blue tourer, waiting for a brake cable", ana: "Red road bike, ready" };
/** The tool: code reads the board, not the model. */
const jobFor = (name: string): string => board[name.toLowerCase()] ?? "no job under that name";

const job = "To look a job up, reply exactly: LOOK <name>. Otherwise answer the customer.";
let messages = "It's Kit. Is the blue one ready?";
const examples = ["LOOK Kit", "Not yet, Kit. It's waiting for a brake cable."];

// your code runs the loop, and stops it
for (let round = 0; round < 5; round++) {
  const reply = await ask(job, messages, examples[round] ?? "I'll ask Rosa.");
  const look = /^LOOK (\w+)/.exec(reply);
  if (!look) {
    console.log(reply);
    break;
  }
  messages += `\nThe board says: ${jobFor(look[1]!)}`;
}
