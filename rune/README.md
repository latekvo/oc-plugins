# OpenCode (Rune) plugins

| Plugin | What it does |
| --- | --- |
| [pinned-prompt](pinned-prompt) | Pins the prompt of the turn you're reading under the header; press it to jump back. |
| [session-history](session-history) | Up and Down in a session's composer recall only that session's prompts. |
| [session-send](session-send) | A server plugin: an `opencode.session.send` tool that lets an agent message another session. |
| [chat-marks](chat-marks) | Pins chats to the top of the tab list (⌥⇧⌘P) and stars important ones (⇧⌘I), also from the session header. |

![Pinned prompt](assets/pinned-prompt.png)

<img src="assets/session-history.png" alt="Session history" width="370">

## Install

macOS and Linux:

```sh
curl -fsSL https://raw.githubusercontent.com/latekvo/oc-plugins/main/rune/install.sh | sh
```

Pick some with `| sh -s -- pinned-prompt session-history`. Then restart OpenCode (Rune) and enable each plugin when it asks.

session-send works with any OpenCode client, and the OpenCode CLI can install it too:

```sh
opencode plugin add 'git+https://github.com/latekvo/oc-plugins.git#path:rune/session-send'
```

On Windows, copy a Rune plugin's `plugin.toml` and `*.js` to `%APPDATA%\rune-opencode\plugins\<plugin>\`.
