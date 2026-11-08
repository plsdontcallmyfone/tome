# tome-1 evals

The runner lives in `services/api/evals` (it needs the chat loop and tools); results are written here, one JSON
file per run, named by version and time.

Checks per case: every figure in the answer traces to the user's words, the model's own tool inputs or a tool result
(values, not strings; rounding and one step of arithmetic with the user's numbers allowed; it catches 119 of 128
planted fake figures); no em or en dashes; the expected tools were called; drafts have a stop unless refused;
nothing starts from chat. Then a Claude grade from 1 to 5.

| Run | Version | Deterministic | Mean grade | Note |
| --- | --- | --- | --- | --- |
| 2026-11-08 | tome-1.0 | 13/16 after the value-based checker (1/16 with the first, string-only checker) | 4.69 | flags: example settings and "25 bp" |
