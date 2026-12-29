# Stackduke plugins for Claude Code

| Plugin | What it does |
| --- | --- |
| [stackduke](plugins/stackduke/README.md) | Records the tool calls Claude Code makes in your [Stackduke](https://stackduke.com) workspace, and lists the tools it has. It can also apply your workspace's rules before a call runs. |

## Install

You need a Stackduke workspace, macOS or Linux, Node 20 or later, and Claude Code 2.1.322 or later. In Claude Code, run:

```
/plugin marketplace add Stackduke/claude-plugins
/plugin install stackduke@stackduke
```

If you only use the Claude Code desktop app, follow [its own steps](plugins/stackduke/README.md#in-the-claude-code-desktop-app) instead.

**Read [the plugin's README](plugins/stackduke/README.md) before you install it.** It says what is recorded, what is not, and which workspace setting to turn on first. Without that setting, Stackduke can block every call Claude Code makes. If you use a work computer, get your employer's approval first.

## License

MIT. See [LICENSE](LICENSE).
