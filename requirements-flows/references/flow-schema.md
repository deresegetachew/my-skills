# Flow file format

Write ONE JSON file per area: an array of flow objects. Plain English, short sentences, sentence case. No secrets.

```json
{
  "id": "auth-sign-up",                 // kebab-case, unique
  "group": "Sign up and sign in",       // the area (given in your brief)
  "title": "Sign up with an email code",
  "who": "New owner",                    // the person
  "trigger": "Taps Build my guide on the home page",
  "journeys": ["J3.1", "J3.2"],          // step ids from the journeys document that this flow covers
  "summary": "Two or three sentences: what happens end to end.",
  "sequence": "sequenceDiagram\n  autonumber\n  actor O as Owner\n  participant S as Studio\n  participant A as API\n  ...",
  "flow": "flowchart TD\n  A[Start] --> B{Code right?}\n  ...",   // decisions and branches; optional for trivial flows
  "steps": [ { "n": 1, "text": "Studio POSTs /v1/auth/code with the email", "ref": "apps/api/src/auth/...ts:42" } ],
  "cases": [
    {
      "step": 1,                          // which numbered sequence step
      "case": "The email provider times out",
      "now": "What the code does today, checked in the code",
      "status": "handled" | "gap" | "question",
      "ref": "file:line or test name that proves it (handled), or where the gap is",
      "test": "name of the test that covers it, or empty",
      "fix": "for gap: the smallest fix. for question: the decision the owner must make",
      "issue": 123,                       // the issue filed for a gap or question (added after triage)
      "severity": "high" | "medium" | "low" // gaps only: high = money, data loss or leak, stuck with no way out
    }
  ]
}
```

Rules
- Mermaid: `sequenceDiagram` with `autonumber` so arrows are numbered; steps[].n matches those numbers.
  Keep labels short; no semicolons, no quotes, no parentheses or braces inside message text (they break Mermaid).
  Use `alt`/`opt`/`par` blocks for branches. Participants: the person, Studio/Player/Web/Admin, API, Postgres, pg-boss queue,
  outbox, Worker (Cloudflare), Stripe, email (SES), S3, model API, as they really appear.
- For every step, ask: fails, times out, sent twice, arrives out of order, process crashes right after, user leaves or presses
  Back, two tabs, wrong or expired input, rate limit, other account's ids (tenancy), very large input, offline, slow.
  Keep the cases that are real for that step. Aim for 6-15 cases per flow.
- "now" must come from reading the code (cite file:line). If you could not verify, status "question" and say so.
- status gap = something can go wrong and nothing handles it (lost email, stuck state, wrong data, leak).
- In review mode do not edit any repo file. In define mode, "now" is the decided rule and "ref" is empty.
