# Changelog

## 1.0.2

Connection fixes.

- A chat streams again after you reconnect. Before, a revoked or disconnected editor got no more replies until the panel was reloaded.
- **Disconnect** closes the open streams and cancels a pairing that is waiting. **Connect** no longer pairs again when the editor is already connected.
- Connecting in one panel or window connects the others that wait for it.
- Pairing survives a rate limit or a short server error, and an older attempt or a settings change no longer hides the code.
- The panel recovers by itself while DevAgentForce is still starting, and reconnects at once when the window gets focus.
- Finds DevAgentForce when it starts on another port, ignores other programs on its port, and gives up on a server that never answers.
- The status bar shows offline when the editor is not accepted or the stream is down.
- Checks which DevAgentForce it works with. When DevAgentForce is older than this extension needs (2.0.278), or DevAgentForce needs a newer extension or editor API, a notification and the panel say which one to update, with **Update extension** / **Download DevAgentForce** and **Retry**. A newer DevAgentForce that still serves this editor API keeps working.
- Task keys are named after the first message (`VSC-DAF-C-FIX-LOGIN-1`). Needs a DevAgentForce with the same change; older ones ignore it.

## 0.1.0 — unreleased

First version.

- Chat panel in the secondary side bar, and chats in editor tabs.
- Finds DevAgentForce on this machine and starts it when you open the chat or send a message.
- Connect by approving a code in DevAgentForce. The token is kept in VS Code's secret storage.
- Binds the chat to the repository of the open folder. Handles subfolders, several folders, unknown folders, hosted-only repositories and folders without Git.
- Live text, Markdown, commands, tool calls, reasoning, changed files, errors and turn totals.
- Stop, follow-up messages during a turn, reconnects that resume from the last item.
- Open file, selection, `@` file search, pasted and dropped images, **Add to DevAgentForce Chat**.
- Model and rotation profile picker. Pro-only options show a lock and a short explanation.
