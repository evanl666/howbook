---
name: howbook
description: Show the user how this coding-agent session built what it built, as a HowBook walkthrough (a diagram that plays step by step, then a book they can question line by line, each claim linked to the session step or code line). Use when the user types /howbook, or asks to explain, replay or learn how you (the agent) built something in this session.
license: MIT
allowed-tools: Bash(howbook *) Bash(npx -y howbook*)
---

# HowBook: how this session built it

Turn the session you are in into a HowBook walkthrough that the user reads in their browser: the plan, the forks taken, the bugs hit and how they were fixed, drawn as a diagram that plays, then a book they can ask questions on. It runs on this computer, with the model CLI the user is already signed in to.

## Run it

From the project folder, run exactly one command. Pass whatever the user wrote after `/howbook` as the focus, in quotes; leave it out when they wrote nothing.

```bash
howbook session current "<focus>" --detach
```

If `howbook` is not installed, run the same thing through npx:

```bash
npx -y howbook@latest session current "<focus>" --detach
```

- `current` finds this session from the environment your agent sets; it falls back to the newest session started in this folder.
- `--detach` leaves HowBook running in the background and returns at once. It prints a `http://localhost:…` link and opens it.
- HowBook writes to `~/.howbook`, listens on `127.0.0.1:4477` and calls the user's model CLI. If your sandbox blocks any of that (for example Codex with no network or a read-only folder), run the same command again with escalated permissions, asking the user to approve.

Other things the user may want instead:

| They ask for | Run |
|---|---|
| the previous session in this folder | `howbook session latest "<focus>" --detach` |
| how this whole repository works | `howbook repo . "<focus>" --detach` |
| how something works, researched on the web | `howbook "<question>" --detach` |

## Then

Reply in one or two short lines: the link it printed, and that the walkthrough is being written there (the first diagram takes about a minute; the user can press Ask on any step). Do not wait for it, poll it, or retell the session yourself.
