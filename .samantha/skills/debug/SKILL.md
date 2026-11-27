---
name: debug
description: Diagnose the current Samantha session when something went wrong. Reads the session transcript and the debug log, and explains what failed.
disable-model-invocation: true
---

# Debug the session

The user hit a problem in this session. Find out what happened and explain it.

## 1. Collect the evidence

- The transcript of the current session is a JSONL file under `.samantha/sessions/`, one file per session, the newest first. Read the tail of it.
- The debug log is `.samantha/Samantha-debug.log`. It only exists after the user runs `/debug` in the session, and it holds the rendered screen plus the agent messages.
- The agent directory is whatever `SAMANTHA_CODING_AGENT_DIR` points at, and by default it is the `.samantha` folder of the project.

Use `bash` with `tail` to read the end of the transcript, and `grep` to search it, rather than reading the whole file.

## 2. Find the failure

Look for, in this order:

- Tool results with `isError` true, and the error text inside them.
- Extension errors: a failed extension is reported at startup and shows up in the transcript as an error entry.
- Permission denials: the message says which rule blocked the call and why.
- A missing or empty tool result, which means the call never ran.
- Model errors: missing credentials, unknown model, provider errors.

Quote the exact error text. Do not paraphrase it.

## 3. Explain and fix

State the cause in one or two sentences, then the concrete fix. If the fix is a configuration change, point at the file and the key: `settings.json` for session settings, `permissions.json` for the rules that blocked a call, and the extension file for anything else.

If the cause is not in the transcript, say what is missing and what would capture it, such as running `/debug` and reproducing the problem.
