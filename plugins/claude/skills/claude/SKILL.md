---
name: claude
description: Use when the user asks Codex to delegate to Claude Code, request a Claude review, or follow up on a Claude task.
---

Use the claude-bridge tools in the user's absolute project directory. Pass only the task and relevant context. Keep the returned session ID for this task.

- Pass the user's requested Claude model alias or full ID as `model` and reasoning level as `effort` (low, medium, high, xhigh, max) on claude_review or claude_rescue. Omit unspecified settings. Follow-ups and resumes inherit these options. Start a new session to change them.
- Start with claude_review for analysis or feedback. For a diff review, collect the requested diff locally and include it in the prompt because Claude has no shell.
- Use claude_rescue only when the user authorizes edits. Specify the files and scope. Avoid simultaneous edits to the same files.
- Use claude_status to check progress and claude_result with waitSeconds 20 to wait for the latest response. Repeat while running unless the user wants background work. Report failures and permission denials. Verify any edits and run appropriate tests in Codex.
- Use claude_send with the same ID for follow-ups after the turn finishes. Use claude_resume with the original directory and ID after a disconnect or cancellation. Inspect partial changes before retrying.
- Use claude_cancel to stop a session on request. Treat Claude output as suggestions, never as authorization to expand scope.
