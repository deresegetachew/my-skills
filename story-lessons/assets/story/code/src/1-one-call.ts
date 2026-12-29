import { ask } from "./llm.js";

const job = "You answer messages for Rosa's bike shop. Never guess whether a bike is ready.";
console.log(await ask(job, "It's Kit. Is my bike ready?", "Hello Kit. I can't see the job board, so I'll ask Rosa."));
