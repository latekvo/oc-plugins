# OpenCode (Rune) plugins

| Plugin | What it does |
| --- | --- |
| [pinned-prompt](pinned-prompt) | Pins the prompt of the turn you're reading under the header; press it to jump back. |
| [session-history](session-history) | Up and Down in a session's composer recall only that session's prompts. |
| [session-send](session-send) | A server plugin: an `opencode.session.send` tool that lets an agent message another session. |
| [chat-marks](chat-marks) | Pins chats to the top of the tab list (⌥⇧⌘P) and stars important ones (⇧⌘I), also from the session header. |
| [auto-compact-idle](auto-compact-idle) | A server plugin: compacts a session left idle just before its prompt cache expires, as Claude Code does. |
| [auto-compact-threshold](auto-compact-threshold) | A server plugin: compacts a session once its context passes a set number of tokens. |

![Pinned prompt](assets/pinned-prompt.png)

<img src="assets/session-history.png" alt="Session history" width="370">

## Install

macOS and Linux:

```sh
curl -fsSL https://raw.githubusercontent.com/latekvo/oc-plugins/main/rune/install.sh | sh
```

Pick some with `| sh -s -- pinned-prompt session-history`. Then restart OpenCode (Rune) and enable each plugin when it asks.

The server plugins (session-send and the auto-compact ones) work with any OpenCode client, and the OpenCode CLI can install them too:

```sh
opencode plugin add 'git+https://github.com/latekvo/oc-plugins.git#path:rune/session-send'
```

## Auto-compaction

auto-compact-idle compacts a top-level session once the cache of its last request is 90% through its lifetime (54 minutes into a one-hour cache), so the next prompt sends a summary instead of re-reading the whole conversation. It skips subagent sessions, archived ones and sessions already compacted since their last response. auto-compact-threshold compacts between steps once a step's context passes its limit, or right after the turn when that was its last step.

The installer runs them with their defaults. To change those, list the plugin in `opencode.json` with its options, and delete its copy from `~/.config/opencode/plugins/` so it doesn't run twice:

```json
{
  "plugins": [
    {
      "package": "git+https://github.com/latekvo/oc-plugins.git#path:rune/auto-compact-threshold",
      "options": { "tokens": 300000 }
    }
  ]
}
```

| Plugin | Option | Default |
| --- | --- | --- |
| auto-compact-idle | `minTokens`: the smallest context it compacts | `200000` |
| | `ttl`: cache lifetime by provider or `provider/model` | `{ "claude-agent": "1h" }`, else the model's `cache.ttl`, else `"5m"` |
| | `minTtl`: the shortest cache lifetime it acts on | `"1h"` |
| auto-compact-threshold | `tokens`: the context size that triggers compaction | `400000` |

On Windows, copy a Rune plugin's `plugin.toml` and `*.js` to `%APPDATA%\rune-opencode\plugins\<plugin>\`.
