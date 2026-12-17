# MCP server: a script workspace

Issue #3411. Epic #3173.

## Goal and scope

A client that can run a script does a loop of calls, a long listing and a long series in
a script. The numbers and the loop then do not pass through the model.

In scope:

- A folder that the server writes at each start: a Python package with one function for
  each tool, and the reference resources as files.
- Three new sentences in the server instructions, and a new place for four sentences that
  were there.

Out of scope:

- A tool that leaves. The 39 tools stay, with their descriptions, hints and refusals.
- A sandbox. The script runs in the client's own shell. The proposal for a sandbox is
  "MCP sandbox proposal" in Notion: https://app.notion.com/p/4399ab42b13580e59e23ecbf88fd8f15
- A shorter tool list. Its measurement is below, and its proposal is "MCP tool cut
  proposal" in Notion: https://app.notion.com/p/4399ab42b13581188244f5ca070c4d58
- The expression language. The ticket ENG-8645, "MCP: fixes for constraints", holds that
  work (owner, 2026-12-17).

## What the measurements showed

### Method

- **The agent.** Claude Code 2.1.312 with no person present, on `claude-opus-5-5`. It
  loaded no user setting, no plugin and no `CLAUDE.md`. It had the MCP server and a shell.
- **The tasks.** The 9 tasks of #3411, and 2 larger tasks: T10 reads 350,400 numbers, and
  T11 does 5 solves in a row. T7, T8, T10 and T11 are the 4 large tasks. T7 writes a
  custom constraint, and is the one task that writes an expression.
- **The runs.** 3 runs of each task in each arm, on 17 December 2026: 165 runs. They
  cost 24.52 USD.
- **The grade.** A script compared each answer with a reference answer from PyPSA, or
  with the state the server held after the run.
- **Each server ran on a storage root made for the test.**

| Arm | The server |
|---|---|
| N | `main` at `b9da84616`: 39 tools, no workspace. |
| F | This change, and three resources that describe the expression language: 39 tools and the workspace. |
| M | The workspace, a list of 13 tools, and instructions of 441 words. A measurement only. |
| S | The workspace, a list of 2 tools (`show_chart`, `show_map`), and instructions of 406 words. A measurement only. |

The 13 tools of arm M are the 12 that an agent with all 39 called on the 7 small tasks
on 16 December, and `show_map`.

A fifth arm, E, ran this change before the `export_series` sentence moved (finding 6).
The tables leave it out.

**The expression resources of arms F, M and S are not part of this change.** They left it
after the runs, with the sentence of the instructions that named them. So the tables
give T7 apart from the 10 tasks that write no expression. No run measured the change
without those resources.

### Results

Each arm gave the right answer in every run. No arm wrote a version id in a reply.

| Sum over the runs of the 10 tasks that write no expression | N | F | M | S |
|---|---|---|---|---|
| The 7 small tasks: input tokens | 1,108,000 | 1,045,000 | 986,000 | 1,358,000 |
| The 7 small tasks: model seconds | 229 | 237 | 238 | 364 |
| T8, T10 and T11: input tokens | 1,061,000 | 613,000 | 624,000 | 728,000 |
| T8, T10 and T11: model seconds | 168 | 181 | 210 | 185 |
| Turns | 218 | 184 | 175 | 186 |
| Refusals | 4 | 3 | 9 | 6 |
| The largest context of one run, in tokens | 28,095 | 18,632 | 18,916 | 23,610 |

Model seconds count the time in the model only, so they leave out every wait on the
server. No measure here includes the time of a solve.

| Large task | Input tokens, thousands (N / F) | Turns (N / F) | Model seconds (N / F) | Refusals in 3 runs (N / F) |
|---|---|---|---|---|
| T8 Each page of a listing | 69 / 34 | 4 / 4 | 7 / 10 | 0 / 1 |
| T10 The peak of 40 loads over 8,760 hours | 67 / 72 | 6 / 6 | 14 / 20 | 0 / 1 |
| T11 Five solves in a row | 172 / 92 | 21 / 8 | 33 / 28 | 1 / 0 |
| T7 A custom constraint, with the expression resources | 534 / 145 | 25 / 10 | 62 / 19 | 34 / 0 |

Each figure of this table but the refusals is the median of 3 runs.

### Findings

1. **The workspace cuts the input tokens and the turns of a large task, and not the time
   in the model.** On T8, T10 and T11, arm F used 42% fewer input tokens than arm N, and
   57 turns against 94. It used 8% more model seconds: the agent writes a script. The
   small tasks are equal: 6% fewer tokens and 3% more model seconds.
2. **An agent with all 39 tools uses a tool for a small task and a script for a large
   one.** In arm F, no run of a small task ran a script. Each run of T8, T10 and T11 did.
3. **A shorter tool list gave no gain in this client, and the list of 2 tools cost
   time.** Arm S took 59% more model seconds than arm N on the small tasks: the agent
   read a docstring and wrote a script for one call. Arm M was equal to arm N on the small
   tasks. Claude Code defers the tools, so an agent does not pay for the whole list.
4. **The gain of T7 came from the examples of the expression language, not from the
   workspace.** Arm N had 34 refusals in 3 runs, and arm F had none: the agent read the
   examples one time and used tools only. That gain is not part of this change. It is a
   finding for ENG-8645 and #3410.
5. **Claude Code gives a model the first 4,096 characters of the server instructions.**
   An agent that quoted the end of the text it saw stopped at character 4,096. With the
   folders of the test, the text is 8,474 characters on `main` and 8,921 with this
   change.
6. **A sentence past the 4,096 characters changes nothing in Claude Code.** With the
   `export_series` sentence past that point, arm E read T10 through 122 to 252 calls of
   `read_input_series` in a script. With the sentence before it, arms N and F made one
   `export_series` call.
7. **The change gives T10 nothing.** `main` with a shell already reads a long series
   through `export_series`: 67,000 input tokens and 14 model seconds, against 72,000 and
   20 in arm F.

### Limits

- One model and one client.
- 3 runs of each cell do not show a small difference.
- No person checked the reference answers.
- No view was drawn, so T9 graded the numbers only.
- Arms M and S ran on a branch that is not part of this change.
- Arms F, M and S held the expression resources, which this change does not hold.

## Decisions

### The folder

- The server writes `<storage root>/mcp-workspace` at each start (owner, 2026-12-17).
- The server makes the folder beside its place and then swaps it, so a script never
  imports half a package.
- The write runs on a thread that the server does not wait for. The first read of a
  framework's solve methods takes 1.7 seconds.
- A write that fails logs a warning. The tools work without the folder.
- The folder holds 62 files and 331 KB for one framework.

### The package

- `conductor` holds one module for each tool. The server makes each from the tool
  registry, so a new tool is a new function with no more work.
- A function takes the tool's arguments as keywords and returns the tool's answer as a
  dict. Its docstring is the tool's description and arguments.
- A function calls `tools/call` on the same `/api/mcp`. So each refusal, each warning and
  each limit of a tool holds for a script. The change adds no endpoint and no permission.
- A refusal raises `conductor.ToolRefusedError` with the server's reason.
- When a script ends, the package prints each warning and each `*_detail` that the
  server gave. A script that prints one number cannot lose a warning.
- The package uses the standard library only, on Python 3.9 or later. The Python that
  macOS holds is 3.9.
- The package finds the server in this order: the `CONDUCTOR_MCP_URL` variable, the URL
  of MCP's own port, the record that the desktop server writes when it listens, and the
  address in the config.

### The reference files

- `docs` holds each framework's guide, solve methods, constraint vocabulary and component
  types, as the resources give them. A JSON file is indented, so `grep` answers a part.
- The standard types of a component type are not files. They stay resources.

### The instructions

- Three sentences name the workspace. They are 447 characters with the folders of the
  test.
- Claude Code shows 4,096 characters, so the new sentences move 447 characters out of an
  agent's view.
- These sentences stay in view, with no change to their words: the `export_series`
  sentence, the rule for a version's name, the rule that no reply holds a version id, and
  the rule to tell the user before a discard (owner, 2026-12-17).
- The 4,096 characters now end inside the list of the tools that edit, and the sentence
  on `expected_version_id` is past them. The tool descriptions and a refusal say both.
- A test holds the sentences in the first 4,096 characters.

### The tool list

The 39 tools stay (owner, 2026-12-17: keep the full list if a shorter one costs anything).

## D1 to D14

The package calls the tools, so each behaviour that the server gives is the same for a
script: the refusals, the warnings, `dual_detail`, the version guard and the limits. The
behaviours that only the instructions give are the three rules above. The measurement
found no version id in a reply in 165 runs. Arm F ran with those rules in their new place.

## Tests

- `libs/tz_ps_http/tests/test_mcp_workspace.py`: the package holds each tool with its
  description and arguments; the package parses as Python 3.9; a script calls a server on
  a real port through the package; the docs equal the resources; the order in which the
  package finds the server; the notes; a failed write only warns; the first 4,096
  characters of the instructions.

## What this part leaves to a later part

1. **The instructions past 4,096 characters.** 54% of the text does not reach a model in
   Claude Code: the solve and results guidance, the chart and map rules and the import
   warnings. The instructions of arms M and S fit in 2,768 characters.
2. **A shorter tool list.** It needs a client that can run a script, so it cannot be the
   default. The measurement found no gain in Claude Code.
3. **A sandbox,** and with it scripts for a client that has no shell.
4. **A read of a version's series as Parquet files.** A script reads a long series through
   `export_series` now.
5. **The Docker image.** The folder is in the storage root, so a client outside the
   container reads it only when that root is a mounted folder.
6. **A hosted Conductor.** The folder and the loopback URL do not move to a host. The
   Notion proposal says what does.
7. **The expression language, for ENG-8645.** Two facts from this work:
   - `contracts/grammar/cases.json` as an examples resource took T7 from 34 refusals to
     none.
   - That file holds 36 words of PyPSA and Calliope, such as `p_nom` and `TechNode`. So
     `tests/test_framework_leaks.py` fails a copy of it in `tz_ps_expressions`, which is
     a shared package.

## Sources

- Sutton, "The Bitter Lesson", 13 March 2019.
  http://www.incompleteideas.net/IncIdeas/BitterLesson.html
- Qu, "We removed 80% of our agent's tools", Vercel, 22 December 2025.
  https://vercel.com/blog/we-removed-80-percent-of-our-agents-tools
- Zeng et al., "Freehand: The Bitter Lesson Comes to Agent Harnesses", and its project
  page. https://microsoft.github.io/FreeHand/
- Anthropic, "Code execution with MCP", 4 November 2025.
  https://www.anthropic.com/engineering/code-execution-with-mcp
