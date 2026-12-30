# Stackduke plugins for Claude Code

| Plugin | What it does |
| --- | --- |
| [stackduke](plugins/stackduke/README.md) | Records the tool calls Claude Code makes in your [Stackduke](https://stackduke.com) workspace, and lists the tools it has. It can also apply your workspace's rules before a call runs. |

## Install

You need a Stackduke workspace, macOS, Linux or Windows, Node 20 or later, Git, and Claude Code 2.1.322 or later. In your terminal, run this line, also if you only use the desktop app:

```
npx @stackduke/connect
```

It asks for your agent key, installs the plugin and saves the key. If you prefer Claude Code's own commands, follow [the steps by hand](plugins/stackduke/README.md#by-hand).

**Read [the plugin's README](plugins/stackduke/README.md) before you install it.** It says what is recorded, what is not, and which workspace setting to turn on first. Without that setting, Stackduke can block every call Claude Code makes. If you use a work computer, get your employer's approval first.

## License

MIT. See [LICENSE](LICENSE).
