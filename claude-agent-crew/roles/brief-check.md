# Brief: brief-check

**Check:** the brief at <path>, before a builder is started on it. You do not build anything.
**Read:** the brief; every file, design file and issue it names; the project's lessons file.
**Look for:**
- premises that are false in the code or the design as they are now (a file that moved, a value the design does not
  have, behaviour described that the code does not show);
- values in the brief that disagree with the design file or with an issue's settled decisions;
- decisions the brief leaves open without marking them open;
- a "done when" that cannot fail, or a check nobody can run;
- states the brief forgets: empty, error, loading, a long name, real data shapes, the narrow screen;
- work that is larger than one pull request of about 300 changed lines, and where to split it;
- anything the lessons file already warns about.
**Stop when:** each item above is answered or marked not applicable. Do not rewrite the brief.
**Report:** `Status:` line; then the findings, most serious first, each with the brief's line and the file that
shows it is wrong; then `Ready to start: yes / no`.
