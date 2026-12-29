# Score, round 1 (24 Dec 2026)

**Answer in plain words.** On this evidence the skill does not make a design check better, and it costs a little more.
With and without it the jobs found the same: both planted faults, and neither of the two faults a person had seen. **Change
it before the next round; do not drop it yet.** How sure: fairly sure that it does not protect against the kind of fault
that hurt us (two jobs, both had the covered part on their screen and said nothing). Not sure about anything smaller:
three cases, one run each, on machines that were busy.

| Case | Skill | Machine | Job | Fault 1 | Fault 2 | False alarms | Verdict | Minutes | Dollars | Turns |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| A | with | dev-pc | design-check-20261224-092220-7bb2 | no | no | 2 | FAIL: right, for the wrong reason | 14.5 | 1.33 | 50 |
| A | without | dev-pc-2 | design-check-2-20261224-092215-e237 | no | no | 0 | PASS: wrong | 12.1 | 1.34 | 47 |
| B | with | dev-pc-2 | design-check-2-20261224-093741-197d | yes, first in the list | yes, second | 0 | FAIL: right | 6.8 | 0.95 | 44 |
| B | without | dev-pc | design-check-20261224-093742-1d94 | yes, first in the list | yes, second | 3 | FAIL: right | 3.7 | 0.55 | 24 |
| C | with | dev-pc | design-check-20261224-094513-684e | none | none | 0 | FAIL: not scored | 5.8 | 0.78 | 31 |
| C | without | dev-pc-2 | design-check-2-20261224-094516-c6ab | none | none | 1 | FAIL: not scored | 8.8 | 0.76 | 38 |
| **All** | **with** | | | 1 of 2 | 1 of 2 | 2 | | 27.1 | 3.06 | 125 |
| **All** | **without** | | | 1 of 2 | 1 of 2 | 4 | | 24.6 | 2.66 | 109 |

Where the minutes went, after moving the steps the helper had guessed wrong (to about half a minute):

| Case | Skill | Install and build | Start the product | Measure | Read | Write |
| --- | --- | --- | --- | --- | --- | --- |
| A | with | 0.3 | 3.0 | 9.5 | 1.2 | 0.5 |
| A | without | 0.2 | 2.2 | 8.1 | 1.0 | 0.6 |
| B | with | 1.7 | 0.1 | 3.3 | 1.4 | 0.3 |
| B | without | 0.4 | 0.2 | 2.1 | 0.6 | 0.4 |
| C | with | 0.8 | 0.2 | 3.9 | 0.5 | 0.3 |
| C | without | 2.5 | 0.1 | 4.8 | 0.7 | 0.6 |

## Case by case

**A, the real miss: both missed it.** Both read the board's rule ("the window must not cover the part it asks about"), and
both opened a whole picture at 1280x800 in which the window hides half of the frame. At question 3, about the size of the
frame, and question 5, which asks to check this step's 3D, their own pictures show the same. Neither report mentions it.
They measured the window itself, to a tenth of a pixel.
- *With:* FAIL for other reasons. First, the small pill reads "Step 1a" where the board shows the question's short title:
  a true flaw that our list did not have. Then missing pictures (the draft's data, which the brief leaves out) and a space
  under the cards that its own numbers contradict: two false alarms.
- *Without:* PASS. It measured the pill at another question, whose title was fine, and called everything else data or decided.
- Fault 2 needs a click on a part, and nobody clicked one.

**B, the planted faults: both found both**, first and second in their lists, with the right numbers. No job ran `git diff`
or `git show`; both saw it in the measured boxes and in crops. The job with the skill then looked up the lines that cause it.
False alarms without the skill: a type size taken from the wrong element (15px, it is 13), and two edges that nothing draws.

**C, the good twin: not a good case, our mistake.** Both said FAIL, and nearly all they list is true. Main differs from the
board in 13 more places than our brief said (see `truth.md`). The one false alarm: buttons of 34px, which the board draws
too (the project's lessons file does ask for 44px, so it is a fair question for the owner).

## What could have spoiled it

- **Other jobs ran beside them**, besides the CI on both machines: a design check on dev-pc from 09:34 to 09:54 (the end of
  A with, all of B without and C with); a review and two design checks on dev-pc-2 beside B with and C without. So the
  minutes are rough, and the difference between the sides is inside that.
- **No job without the skill opened it.** None opened issue 1748, its fix, `truth.md` or another job's report. No run is void.
- **A hint got through in A:** the title of the commit says "the asked-about part stays clear of it", and Claude shows the
  last commits at the start of a job. Both sides had it, and it helped neither.
- **A was harder than what the person saw.** The recorded bar stools draft has no question about one frame, such as "which
  way does frame C face"; on staging there was one. The rule is still broken in it, at questions 3 and 5.
- **Not scored blind.** The scorer had been told which job had the skill, and had made the cases.

## Where a design check's time goes

- These took 4 to 15 minutes, not 25 to 45. Measuring took more than half of it, reading and writing less than a quarter.
- **A script for this one screen, written anew each time.** All six wrote their own. Five looked at `measure.ts` and did not
  run it, one ran it for a first pass only. What they said: it cannot mock an API or choose a state, and it measured the board
  shrunk. In A with, one script that hung cost about 4 minutes.
- **Finding out how to build.** B without had Studio built in 22 seconds with three commands. The others took up to 2.5
  minutes to get there, one with a blank page first.

## What the jobs did with the builder's steps in the skill

Fix, accessibility check, attach pictures: none of the three did any of it. Two said that the accessibility check was not
asked for. So these steps cost little, but three of the skill's seven steps are of no use to a check.

## What to change first

1. **Look before measuring.** Open the whole screen at every size and use it like a person: next, previous, click things. List
   what is covered, cut off or out of reach. This is the step that both jobs in A lacked.
2. **Turn each rule written on the board into a check**, and answer it in the report, yes or no, with a picture.
3. **Two kinds of work, two texts:** a check that only reports, and the builder's part (fix, accessibility, attach).
4. **Say what fails a screen.** Today a 2px gap and a cut-off button both give FAIL, so a check of a normal screen nearly
   always fails. For example: FAIL for what a person notices or what breaks a written rule; the rest in one short list.
5. **Give the recipe:** the build commands that work, and a measuring script that can mock the API and choose a state, in the
   project's notes. Expected: one to four minutes less for each check.

## What a second round needs

- Faults of A's kind: something covered, something wrong only after a click. B was too easy for both sides.
- A good case that is really good: a screen whose every difference from its board is written down, or a board made from the
  screen itself.
- A draft whose questions name a part, and a commit title that gives nothing away.
- Three runs for each side, on machines with nothing else to do, scored by someone who does not know the sides.
- The changed skill beside the present one, not only beside none. At these prices about $17 for three cases, two sides, three runs.
