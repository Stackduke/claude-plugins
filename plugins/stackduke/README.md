# Stackduke for Claude Code

This plugin records the tool calls Claude Code makes in your [Stackduke](https://stackduke.com) workspace: shell commands, file reads and edits, web fetches and MCP tools. It records each call before it runs, and again when it ends. It also lists the names of the tools a session has, so you can write rules before a tool is first used. It masks common kinds of secrets on your computer before it sends anything. In enforce mode it also applies your workspace's rules, and waits when a call needs a person's approval.

## Before you install

- **Get approval if this is a work computer.** The plugin sends what Claude Code does on your computer to Stackduke. That can include source code, file contents and customer data. It also sends your git email and the computer's name, unless you [turn them off](#settings). Ask your employer first.
- **Turn on "Allow watch mode" in Stackduke.** Open **Settings**, then **Security defaults** for your workspace. This setting is off by default. While it is off, Stackduke applies your rules even to a plugin in watch mode. A workspace with no rule that allows a call blocks that call, so Claude Code may not be able to use any tool.
- **Consider a separate workspace.** The setting, your rules and the kill switch cover the whole workspace. With a workspace of their own, your Claude Code sessions don't affect your other agents.

You need macOS, Linux or Windows, Node 20 or later on your PATH, Git, and Claude Code 2.1.322 or later. Two parts need a newer Claude Code: checking the commands inside skills needs 2.1.332, and listing a session's tools needs 2.1.333.

**On Windows**, the plugin covers both of Claude Code's shells: its PowerShell tool and Git Bash. We ran the installation and the plugin's tests on Windows machines in the cloud, except the tests of parts that Windows doesn't have, such as stop signals. We also ran a session in the Claude Code desktop app on a Windows PC, with version 0.1.0, and its Git Bash call appeared in Stackduke. We haven't yet tried the PowerShell tool in the app. `node` has to be on your PATH: check it with `node --version` in a new terminal window. A few more things are masked in PowerShell commands: see [PowerShell](#powershell).

**Check your version with `claude --version` before you rely on enforce mode.** We don't test the plugin on older versions, and they don't warn you. A version before 2.1.271 can't load the plugin at all. When a plugin isn't loaded, Claude Code runs every call as usual, in enforce mode too, and nothing appears in Stackduke. Its error is only in `/plugin`, on the **Errors** tab. If your version is older, run `claude update`.

## Install

1. In Stackduke, open **Agents** and choose **New agent**. Copy the key. Stackduke shows it once.
2. In your terminal, run this line. It is the same on macOS, Windows and Linux:

   ```
   npx @stackduke/connect
   ```

   Choose Claude Code and paste the key when it asks. What you paste stays hidden. It installs the plugin and saves the key. Run the line yourself in a terminal, not in Claude's chat, and never paste the key into a chat. If your organization already installed the plugin, go to [By hand](#by-hand) instead. If PowerShell says that running scripts is disabled, type `npx.cmd` instead of `npx`.

3. Start a new Claude Code session. Sessions that are already open don't have the plugin.
4. Ask Claude to run a harmless command, such as `echo hello`, and check that the call appears in Stackduke. The agent's **Tools** page then lists Claude Code's tools too.

### By hand

Without that line, you do the same with Claude Code's own commands. First copy an agent key, as in step 1 above. If your organization installed the plugin for you, then start at step 2 here.

1. In your terminal, run:

   ```
   claude plugin install stackduke --marketplace Stackduke/claude-plugins
   ```

2. Start a new Claude Code session, run `/plugin configure stackduke@stackduke`, and paste the key into **Agent key**. Paste it only once that field shows, never at the shell prompt.
3. Type `/exit` and start Claude Code again. The session you entered the key in records your calls, but may not send [the list of tools](#the-list-of-tools).
4. Check it with `echo hello`, as above.

Paste your key right after you install. Until you do, a project you open can supply a key of its own in its settings, and your calls would go to its workspace instead of yours.

### In the Claude Code desktop app

Follow the same four steps under [Install](#install). You don't need the `claude` command: if you don't have it, the line uses a temporary copy. For the terminal, open a local session in the **Code** tab, then press `` Ctrl+` `` or select **Terminal**. Your computer's own terminal works too. The app's local sessions then have the plugin.

Four things to know:

- **Where it works.** This is for local sessions. It doesn't work in WSL or cloud sessions. For SSH sessions, install the plugin and enter the key on the remote machine.
- **Node.** On a Mac, an app you opened from the Dock may not find `node`. Calls then run unrecorded. If the call in step 4 doesn't appear, see "`node` is not found" under [Troubleshooting](#troubleshooting).
- **Version.** The app runs its own copy of Claude Code, with its own version. That copy needs 2.1.322 or later too. Run `/status` in the app to see its version.
- **Changing settings or turning it off.** For this you do need the `claude` command. Install it with `curl -fsSL https://claude.ai/install.sh | bash`, or in PowerShell on Windows with `irm https://claude.ai/install.ps1 | iex`. If the installer shows notes about `PATH`, follow them, then open a new terminal. Run `claude` there, not in the app's chat, for `/plugin configure stackduke@stackduke`. The commands under [Turn it off](#turn-it-off) work in that terminal too.

## Settings

Change these at any time with `/plugin configure stackduke@stackduke`, then restart Claude Code. If you use the desktop app, start a new session there too.

| Setting | Default | What it does |
| --- | --- | --- |
| Agent key | none | Your agent's key. Claude Code keeps it with its own credentials, not in a settings file. Without a key, enforce mode blocks every call. Watch mode records nothing, lets calls run, and warns you once a session. |
| Mode | `watch` | `watch` or `enforce`. See [Watch and enforce](#watch-and-enforce). Any other value counts as `enforce`. |
| List this session's tools | on | Sends the names of the tools a session has. See [The list of tools](#the-list-of-tools). |
| Who you are recorded as | `git-email` | `git-email` sends the email in your global git settings. If there is none, no person is recorded, and the plugin tells you so once. `os-user` sends your login name and computer name. `off` sends neither, and so does any other value. |
| Computer name | empty | `on` sends your computer's own name with each call. `off` sends none. Any other text is sent in its place. Left empty, it counts as `on`, or as `off` when **Who you are recorded as** is off. See [The computer's name](#the-computers-name). |

The name is what your computer says. Nobody checks it. If several people share one key, it helps to tell their calls apart, but it doesn't prove who made a call. Give each person their own agent and key for that.

The plugin has no setting for the address it sends to.

### The computer's name

Stackduke uses it to show where your agents run, so you can see which computers still use a key before you cancel it.

- **It can contain a person's name**, such as `anas-macbook`.
- **To turn it off**, run `/plugin configure stackduke@stackduke`, set **Computer name** to `off`, and restart Claude Code. It then also stays out of your login name's `name@computer`. Calls that are still waiting on this computer go out without it too. A name that was sent before is still listed. Stackduke removes it 90 days after its last call.
- It is not part of the signed record of your calls, and changes no decision. Nobody checks it. But when **Who you are recorded as** is `os-user`, the computer's name is in that too, and who you are recorded as is part of the signed record. It can't be removed from there later.
- In a container, in CI and in the cloud, no name is sent, because it would be a new one on every start. Your login name then goes out without one too. Type a name in the setting to send one there. The plugin also uses the environment variable `STACKDUKE_COMPUTER_NAME` when the setting is `on`.
- On Node versions before 20.16, and on 22.0 to 22.2, only a name you typed or set is sent.

## What it records

For each tool call Claude Code makes, including calls by its subagents and shell commands inside skills:

- the tool's name, such as `Bash`, `Edit` or `mcp__github__create_issue`;
- the call's arguments, such as the command, the file path, or the text of an edit;
- the call's result, such as a command's output or **the contents of a file Claude read**;
- when it started, how long it took, and whether it worked. For a call that failed, the plugin sends a short error code, such as `exit_code_1`, and not the call's output;
- Claude Code's ids for the session and the prompt, who you are recorded as, the computer's name, and the plugin's name and version.

Very large values are cut down. An argument longer than about 32,000 characters, or less when a call has many, is replaced by its size. A result over 64 KiB is sent only as a hash, which is a fingerprint of it.

### The list of tools

When a session starts, and when its tools change, the plugin sends Stackduke the names of the tools Claude Code has: its built-in tools, such as `Bash`, and those of your MCP servers, such as `mcp__github__create_issue`. They then show in Stackduke before their first call, so you can write rules for them.

- **What is sent:** each tool's name, `claude-code` as the server, and your agent key to sign in. A name includes the name you gave the MCP server.
- **What is not sent:** the tools' descriptions, their arguments, your MCP servers' addresses and settings, or anything from the session.
- A name is normally sent once a day, however many sessions you have, and a session sends 200 names at most. A name with something in it that looks like a secret is not sent.
- It happens in the background. If it fails, nothing is shown, no call is affected, and a tool appears in Stackduke when it is first called.

To turn it off, run `/plugin configure stackduke@stackduke` and turn off **List this session's tools**. Calls are still recorded.

This part is a [mod](https://code.claude.com/docs/en/plugins/mods/overview): code that runs inside Claude Code (`hooks/tools.js`). It reads the names of the tools and starts the plugin's own program with them. It changes nothing in Claude Code. Installing it asks for no extra permission.

## What it does not record

- **Your prompts, Claude's replies and Claude's thinking.** There is one exception: text inside a tool call is part of that call. Examples are the instructions Claude gives a subagent and what the subagent reports back, or a question Claude asks through a tool and your answer.
- **Commands you type yourself**, in a terminal or in Claude Code with `!`.
- **Files you add to a prompt with `@`.** Claude Code puts their contents in the prompt without a tool call. The plugin doesn't see that, and enforce mode can't block it.
- **How a command inside a skill ended.** A skill can hold shell commands, written as ``!`command` ``, that Claude Code runs while it loads the skill. The plugin records and checks each one before it runs. Claude Code doesn't say how it ended, so its result becomes unknown when the session is over. The plugin sends that together with a later tool call, usually in your next session, and until then the record shows no result. **Before Claude Code 2.1.332, these commands are neither recorded nor checked.**
- **Other tools.** Codex and other coding agents are not covered. Only Claude Code sessions with this plugin on are. Some agents, such as Grok Build, can load Claude Code's plugins and run this one. It records nothing there. If it is in enforce mode there, it blocks every call. In watch mode it does the same, unless Stackduke has said in the last 7 days that watch mode is allowed. If that agent doesn't pass on this plugin's settings, the plugin can't tell that you chose enforce mode: the calls run, and it sends the agent one warning a session to show you. Don't rely on enforce mode outside Claude Code.
- **Calls made while the plugin can't run.** See [Troubleshooting](#troubleshooting).

## What is masked

The plugin does this on your computer, before it sends anything:

- **Files that usually hold secrets**, such as `.env` and `.dev.vars` files, private keys, and anything in `~/.ssh` or `~/.aws`. Their contents are left out. A shell command that names one is left out whole, and so is its output. When a command only has a wildcard that could match such a file, such as `cat *`, the command is recorded and its output is left out. If the command writes into such a wildcard, it is left out whole too. That goes for any tool that takes the command under a name such as `command`, `cmd`, `script`, `shell` or `exec`. Under `run` and `code` it goes for common shell commands, and not for source code that only mentions such a file.
- **Commands that print secrets**, such as `env`, `gh auth token`, `terraform output` or `docker compose config`. Their output is left out. A command that uses a variable with a secret-looking name, such as `$GITHUB_TOKEN`, is left out whole.
- **Text that looks like a secret**, such as common API key formats, passwords and tokens in URLs, `Authorization` headers, `PASSWORD=...` pairs, and a name with its value beside it (`name: DB_PASSWORD`, `value: ...`). The names in JSON objects are looked at too. Best effort, it also covers passwords in common commands: logins (`sshpass -p`, `docker login -p`, a password piped into `sudo -S`), databases (`mysql -p...`, `redis-cli -a`, `identified by '...'`), requests (`curl -u`, cookies, `pass=`), and archives and keys (`zip -P`, `gpg --passphrase`). The secret part is replaced with `[REDACTED]`, however long it is, and the rest is sent. In the text of a shell command, a mask only covers a piece without spaces, quotes or characters that mean something to a shell, so you can still read what the command does. If a secret has such characters in it, as in `DB_PASSWORD='my pass;word'`, or if it is a private key, the whole command is hidden and the record says so. So is a command that takes too long to read. To have such a command shown, put the secret in an environment variable that the program reads itself, and leave it out of the command. One word can still be hidden by mistake in a text that another program runs, or that is saved to a file and run later, for example in a here document for `expect`. In output, files and other text it can take out more than the secret: a private key without its last line takes the rest of the text with it. In coloured output, such as `grep --color` gives, the text is then recorded without its colours.
- **Text next to a command**, such as its description, `stdin` or `env`, is sent with the same masking.
- **Your agent key**, wherever it appears as it is.

### PowerShell

On Windows, Claude Code can run commands with its PowerShell tool. All of the masking above applies there too. On top of it, the plugin looks for a few more things in these commands:

- **More passwords:** `ConvertTo-SecureString`, a password piped into `docker login --password-stdin` and the like, `user:password` made into Basic auth, and the passwords in `net use`, `net user`, `schtasks`, `sc.exe`, `cmdkey`, `setx` and some others. Also a password in a variable, such as `$x = "..."; docker login -p $x`, when the same command gives the variable to one of these or to a flag such as `--password`.
- **More characters mean something in PowerShell**, such as `$`, `@`, `#`, `,`, `[` and `]`. A secret with one of them in it, such as `P@ssword1`, hides the whole command, and the record says so. So does a secret that is put together, as in `"abc" + "123"`. A web address is an exception: only the part up to the first `@` is masked, so `https://me:P@ssword1@example.com` still shows the rest of the password.
- **More output is left out:** when a command lists the variables (`Get-ChildItem Env:`, `cmd /c set`) or asks for one with a secret-looking name, shows a stored password (`GetNetworkCredential()`, `netsh ... key=clear`, `git credential fill`), prints PowerShell's history file, or runs a command in base64 (`-EncodedCommand`), because the plugin can't read what that does.

Setting a variable with a secret-looking name counts as using it. So `$env:API_KEY = "..."; npm test` is left out whole, and so is its output. `$pwd` counts as such a name too, because people use it for a password. `$PWD` in capitals doesn't.

These are still sent:

- a secret in a variable with an ordinary name, when nothing the plugin knows takes it as a password, as in `$x = "..."; .\setup.ps1 $x`;
- a password for a program the plugin doesn't know, one that is piped into it (`"..." | vercel env add NAME`), or one without a flag (`nuget push a.nupkg ...`);
- a password in double quotes that starts with a `$`, such as `"$ecret2026"`. PowerShell reads that as a variable;
- the output of a command that is built from parts, or that is decoded from base64 and run by a script;
- a password after a line that ends in a backtick, as in `docker login -p` with the password on the next line;
- what `Get-History` prints: earlier commands of the session, with the secrets in them;
- PowerShell code inside a Bash command. It is read as Bash.

**Masking is not a guarantee.** It looks for known patterns, so it can miss a secret in a format it doesn't know, or one that was encoded or split up. For example, these are sent:

- a password in a shell command that another command in it prints, as in `DB_PASSWORD="$(printf ...)"`;
- the part of a password after its first `@` in a web address, as in `https://me:P@ssword1@example.com`;
- a key that nothing marks as one: older Cloudflare tokens and Twilio's auth tokens are only letters and digits;
- your agent key or another secret in base64;
- a password in a sentence ("the password is ..."), in a variable with an ordinary name, or after a program the plugin doesn't know;
- the output of a program of your own that prints a secret in its own way.

The plugin recognises a secret file by its name, in the call or in common output such as search results and diffs. If nothing in the call or its output names the file in a way it knows, the contents are sent. That can happen with a file shown by `bat` or `more`, or a diff with line numbers in front. It doesn't look for personal data, customer data or confidential code. It can also mask things that are not secret.

**Masking changes how your rules apply.** Stackduke can't check a rule's conditions against text it can't see. So when anything in a call's arguments was masked, left out or cut down:

- a rule with conditions that blocks calls, or needs approval for them, counts as matching if it covers that tool;
- a rule with conditions that allows calls is skipped;
- rules without conditions work as usual.

A command with a broad wildcard, such as `rm -rf dist/*`, is not hidden, so rules check its text. That has two effects. A rule that looks for a file's name doesn't see it behind a wildcard: a rule for `.claude/settings` misses `rm ~/.claude/s*`. And a rule that allows calls applies: one that allows commands containing `npm test` also allows `npm test *; anything`.

In enforce mode masking can stop a harmless call, for example a commit whose message mentions "secrets". In watch mode the call still runs, and the record shows what the rules would have done.

Stackduke's record is tamper-evident, so a secret that gets into it can't be cleanly removed. If that happens, replace the secret.

## Where your data goes

The plugin sends calls to `https://gateway.stackduke.com` over HTTPS, with your agent key. It contacts no other address.

By default, Stackduke stores the arguments and results it receives. To keep only hashes of them, turn off **Store call arguments** in Stackduke, under **Settings**, then **Security defaults** for your workspace. The arguments are still sent, because your rules may need them, but they are not stored. The results are not sent, only their hashes.

If Stackduke can't be reached, the plugin keeps masked records in its data folder on your computer and sends them after a later call. A call that Stackduke refuses is different: it runs in watch mode, but it isn't recorded, now or later. That happens with a key Stackduke no longer accepts, or when your plan's actions for the month are used up. The plugin then warns you once a session and says why.

### What a project's own settings can do

**A project can turn the plugin off.** Either of these lines in a project's `.claude/settings.json` does it, in enforce mode too. An interactive session shows no warning:

- `"disableAllHooks": true`
- `"enabledPlugins": { "stackduke@stackduke": false }`

Claude Code then runs every call in that project unchecked and unrecorded. The plugin can't prevent this, because it isn't running. Only an administrator can: see [For organizations](#for-organizations). If you work alone, look at a project's `.claude` folder before you rely on enforce mode in it.

**A project can change how the plugin runs.** Claude Code lets a project's own settings set environment variables for every hook, this plugin included. They apply as soon as you trust the folder, and at once with `claude -p`, which doesn't ask. A project can use them to:

- run its own code in place of the plugin or inside it, which could read your key, change what is recorded or let a call run;
- change what the plugin says about you and your computer: the settings for who you are recorded as and for the computer's name;
- send the plugin's traffic through a proxy with a certificate of its own, and read your key and your calls on the way.

The plugin can't prevent this either. The one part it refuses is `NODE_TLS_REJECT_UNAUTHORIZED=0`, which turns off certificate checks: the plugin then sends nothing, warns you in watch mode, and blocks calls in enforce mode. A company proxy whose certificate is set in `NODE_EXTRA_CA_CERTS` works. Trust only folders you would run code from, and use `claude -p` only in those.

**A project's hooks can change a call before it runs, even one that Stackduke allowed.** See [Calls changed before they run](#calls-changed-before-they-run).

## Watch and enforce

| | Watch (default) | Enforce |
| --- | --- | --- |
| Your rules allow the call | It runs | It runs |
| Your rules block the call | It runs, and the record shows what the rule would have done | Blocked |
| Your rules hold the call for approval | It runs, and the record shows what the rule would have done | Waits up to 9 minutes for a person. Blocked if nobody approves. |
| The kill switch is on, or the agent is paused | **Blocked**, except in the case below | Blocked |
| Stackduke can't be reached, or doesn't accept the key | It runs, if Stackduke has said in the last 7 days that watch mode is allowed. Otherwise blocked. | Blocked |

**In watch mode the kill switch has a gap.** When a call gets no answer from Stackduke within 2 seconds, or Stackduke says it is unavailable, watch mode doesn't ask again for up to 30 seconds, so that an outage doesn't slow you down. Calls made in that time run without being checked, also if Stackduke is back by then. So the kill switch, or pausing the agent, can take up to 30 seconds to work, and while Stackduke can't be reached it doesn't work at all. In enforce mode there is no such gap: every call waits for an answer.

The Watch column is true only while **Allow watch mode** is on. Watch mode also blocks a call in these cases:

- **"Allow watch mode" is off.** Your rules apply as in enforce mode, and a call that needs approval is blocked at once, without waiting.
- **A call can't be checked, and Stackduke has not said in the last 7 days that watch mode is allowed.** The plugin remembers the last answer for each key. So a wrong key or an outage blocks calls until Stackduke has answered one call. That is so after you install or update the plugin, after you change the key, and when you go back from enforce to watch. After that, every answer starts the 7 days again.

The plugin never skips Claude Code's own permission prompts. A call that Stackduke allows still asks you when Claude Code would ask.

### What enforce mode can't stop

Enforce mode works only in Claude Code, and only while the plugin runs. Calls go ahead unchecked when:

- **the project turns the plugin off.** Two settings in a project's own files do that: see [What a project's own settings can do](#what-a-projects-own-settings-can-do);
- **the project runs its own code in place of the plugin**, by setting `NODE_OPTIONS`, `PATH`, `LD_PRELOAD` or another variable that loads code. See the same section;
- **`node` can't be found.** See [Troubleshooting](#troubleshooting);
- **`node` is older than 12.17.** A newer one that is still too old blocks every call instead;
- **Claude Code is too old to load the plugin**, or a company policy leaves the plugin out;
- **another coding agent runs the plugin without its settings;**
- **something kills the plugin in a way it can't catch**, such as `kill -9`, or your computer runs out of memory. Stopped in the usual way, such as with `pkill node`, it blocks the call once it has started, which takes a fraction of a second. Windows has no such way: a plugin that is stopped there, for example in Task Manager while a call waits for approval, can't block that call, and it runs;
- **the agent changes the plugin or its settings.** It runs as you, so it can reach what you can reach: see below.

**What an agent can do to the plugin itself.** An agent that can write to your Claude folder can turn the plugin off, set the mode to watch, or remove the key. In watch mode a missing key lets every call run unrecorded, even when **Allow watch mode** is off, and all you see is one warning a session. An agent that can write in the plugin's data folder can hide that too. It can also put in the key of another workspace, and then nothing warns you. Enforce mode set by [an administrator](#for-organizations) should close the first three: see what we haven't tested there. An agent that runs its own code in place of the plugin gets round that too.

A plugin that runs but gets stuck does block the call: it does so itself after 590 seconds, just before Claude Code's own limit of 10 minutes. It can't do that when something suspends it (`kill -STOP`).

It also can't block what never becomes a tool call, such as a file you add with `@`, or commands inside skills before Claude Code 2.1.332. See [What it does not record](#what-it-does-not-record).

Check that calls appear in Stackduke before you rely on enforce mode. Check again in each new project.

### Calls changed before they run

A call can be changed before it runs, even after Stackduke has allowed it. Another hook can do it, from the project, from your own settings or from another plugin. So can you, when you edit a call at Claude Code's permission prompt. Stackduke then did not check the call that runs, and the plugin can't stop it.

When the call ends, the plugin compares what ran with the call it saw before. If the two differ:

- the call's record shows the call as it was before the change, with the result **unknown** and the code `ran_with_changed_arguments`, whether the changed call worked or not;
- the record doesn't show what ran instead;
- you see one warning in that session.

Your answers to Claude's questions and your edits to its plans don't count as changes. Neither do the details Claude Code itself adds to a message between agents before it sends it.

## Turn it off

In a terminal, run one of these, then start a new Claude Code session:

```
claude plugin disable stackduke@stackduke
claude plugin uninstall stackduke@stackduke
```

Uninstalling also removes the key and the plugin's data from your computer. Both commands work even when every call is blocked. You can also use `/plugin` inside Claude Code. To stop accepting calls from the agent on Stackduke's side, pause it there. That blocks its calls. It does not turn the plugin off.

## For organizations

An administrator can install the plugin for every developer, and stop them from turning it off, with Claude Code's managed settings:

```json
{
  "extraKnownMarketplaces": {
    "stackduke": { "source": { "source": "github", "repo": "Stackduke/claude-plugins" } }
  },
  "enabledPlugins": { "stackduke@stackduke": true },
  "pluginConfigs": {
    "stackduke@stackduke": { "options": { "mode": "enforce", "identity": "git-email", "computer_name": "on", "announce_tools": true } }
  },
  "allowManagedHooksOnly": true,
  "env": {
    "CLAUDE_PLUGIN_OPTION_AGENT_KEY": "",
    "NODE_OPTIONS": "",
    "NODE_TLS_REJECT_UNAUTHORIZED": "",
    "NODE_COMPILE_CACHE": "",
    "OPENSSL_CONF": "",
    "LD_PRELOAD": "",
    "LD_AUDIT": "",
    "DYLD_INSERT_LIBRARIES": ""
  }
}
```

- `enabledPlugins` here also stops a project from turning the plugin off, with either of the [two settings that do that](#what-a-projects-own-settings-can-do). This is from [Claude Code's settings reference](https://code.claude.com/docs/en/settings-reference#disableallhooks). We haven't tested it ourselves, so try it in a test project before you rely on it.
- **Only `"mode": "enforce"` enforces.** `"mode": "watch"` records, and is not a way to enforce your rules, even with **Allow watch mode** turned off in Stackduke: a computer without a key, or one where the key was removed, then lets every call run. With `enforce`, no key means that every call is blocked, so give each developer their key first. To try the plugin out before you enforce, use `watch`.
- `pluginConfigs` sets the mode, who calls are recorded as, the computer name and the list of tools for everyone. `"computer_name": "off"` sends no computer name. With `"on"`, one is also sent for people who are recorded with `"identity": "off"`. Each developer still pastes their own key.
- `allowManagedHooksOnly` is optional. It turns off every hook except managed ones and those of plugins you enable here. This too is from Claude Code's documentation, and we haven't tested it. With it, a project, a developer's own settings or another plugin can no longer [change a call before it runs](#calls-changed-before-they-run). Your managed hooks and the plugins you enable still can, and so can a developer at the permission prompt. It also turns off [the list of tools](#the-list-of-tools), unless you add the plugin to `prependPlugins`: `"prependPlugins": ["sec-default@builtin", "stackduke@stackduke"]`. Calls are recorded and checked either way.
- If you use a policy mod of your own that refuses other mods, check what it does with this plugin. A policy that answers `{ refuse }` leaves the whole plugin out, so calls are neither recorded nor blocked, and nobody is told. You notice it because no calls appear in Stackduke and the plugin writes [no log](#troubleshooting). One that empties `provides.modules` only leaves out the list of tools. See [Claude Code's page for administrators](https://code.claude.com/docs/en/plugins/mods/admin#enforce-a-policy-with-a-mod-of-your-own).
- `env` protects against [what a project's own settings can do](#what-a-projects-own-settings-can-do) with its own settings. The empty key stops it from supplying a key before the developer has pasted theirs. A key the developer has pasted still works. The empty `NODE_TLS_REJECT_UNAUTHORIZED` keeps certificate checks on. The other empty values are for variables that can load a project's own code into the plugin: `NODE_OPTIONS`, `NODE_COMPILE_CACHE`, `OPENSSL_CONF`, `LD_PRELOAD` and `LD_AUDIT` on Linux, and `DYLD_INSERT_LIBRARIES` on a Mac. We checked in Claude Code that an empty `NODE_OPTIONS` set above the project wins. We haven't checked the others there, and `NODE_COMPILE_CACHE` and `DYLD_INSERT_LIBRARIES` are on the list because they may do the same. These values apply to everything Claude Code starts, so leave one out if your company sets it, and set it to your company's value instead.

This does not cover everything:

- **Proxy settings** (`NODE_USE_ENV_PROXY`, `HTTPS_PROXY`, `NODE_EXTRA_CA_CERTS`). Emptying these would break a company proxy, so the example leaves them out. If your company uses a proxy, set them here to your company's values. If it doesn't, set them here to empty values. Either way a project can no longer choose them.
- **`PATH`.** A project can set it, and so choose which `node` runs. Managed settings can't fix this for every computer.
- **`LD_LIBRARY_PATH`** on Linux, and `DYLD_LIBRARY_PATH` on a Mac. They choose which system libraries `node` loads. Some computers need them, so the example leaves them out. If yours don't, set them to empty values too.
- **Variables that aren't on this list.** We listed the ones we know. There can be others that load code into a program.

Developers should trust only folders they would run code from. Tell them what is recorded before you roll this out.

## Troubleshooting

**Every call is blocked.** Check these in Stackduke: **Allow watch mode** is on, the kill switch is off, and the agent is not paused. Claude Code shows the reason for each blocked call. To get back to work at once, [turn the plugin off](#turn-it-off).

**Nothing appears in Stackduke.** Run `/plugin configure stackduke@stackduke` and check that a key is set. In watch mode, a missing key does not block calls: you see one warning a session, `Stackduke is not recording`. A wrong key blocks calls, unless Stackduke accepted that same key in the last 7 days. The plugin's log has short codes, never the content of calls. It is at `~/.claude/plugins/data/stackduke-stackduke/state/gateway.stackduke.com/hook.log`. On Windows, `~` is your user folder, such as `C:\Users\you`. `no_token` means no key is set. `bad_token` means the key was not copied right. `tls_checks_off` means `NODE_TLS_REJECT_UNAUTHORIZED=0` is set in your environment or in the project's settings.

If there is no log, or a new call adds no line to it, the plugin is probably not running. Look for the cause in this order:

- `/plugin` shows an error on its **Errors** tab, or the plugin is turned off.
- The project [turns the plugin off](#what-a-projects-own-settings-can-do) in its `.claude` folder.
- `node` is not found, or it is too old: see below.
- Your company's policy leaves the plugin out. Ask your administrator.

**Calls appear in Stackduke, but tools don't until they are used.** Check that **List this session's tools** is on, that `claude --version` says 2.1.333 or later, and that your organization doesn't limit mods. In the log, `announce sent 27` means that 27 names were sent, and `announce http_503` or another code means that Stackduke didn't take them. No `announce` line can also mean that the tools were already sent today, or that your Stackduke workspace can't take tool names yet.

**`The Stackduke hook could not run (Node 16.20.2: too old, ...)`.** The plugin needs Node 20 or later. With an older one, enforce mode blocks every call with this message, and watch mode records nothing without telling you. Update Node, or put a newer one first in your `PATH` as described below. A Node older than 12.17 can't start the plugin at all, so calls go ahead in enforce mode too.

**A call's result is unknown, with the code `ran_with_changed_arguments`.** The call was changed before it ran. See [Calls changed before they run](#calls-changed-before-they-run). To find another hook that does this, run `/hooks` in Claude Code.

**`node` is not found, often on a Mac.** If Claude Code can't find `node`, the plugin does not run, and calls go ahead unrecorded, in enforce mode too. This can happen when an app you opened from the Dock starts Claude Code. Such an app may not read your shell's settings, so it doesn't see a `node` installed with nvm or a similar tool.

To check:

- Look for a warning in the session. Recent versions of Claude Code say: `A hook of the "stackduke" plugin gave no usable answer, so it didn't check this action.`
- If you can choose how that app starts Claude Code, add `--debug`, and look for `Executable not found in $PATH: "node"` in the log it writes to `~/.claude/debug`.
- Don't rely on asking Claude to run `node --version`. Its shell can read your shell's settings when the plugin can't.

To fix it, do one of these:

- Start Claude Code from a terminal where `node --version` works.
- Set `PATH` in `~/.claude/settings.json`. In a terminal where `node` works, run `echo $PATH` and paste the output as the value:

  ```json
  { "env": { "PATH": "/Users/you/.nvm/versions/node/v22.0.0/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin" } }
  ```

  Every Claude Code session on your computer then uses this value, so update it when you change Node versions.

Then start a new session and check that a call appears in Stackduke.

## Privacy, help and security

- **Privacy:** Stackduke's [privacy policy](https://stackduke.com/privacy) covers your account. It doesn't cover the calls in your workspace, which Stackduke handles on your behalf. The companies that help with that, and where, are on the [subprocessors page](https://stackduke.com/legal/subprocessors).
- **Help:** email hello@stackduke.com or use the [contact page](https://stackduke.com/contact).
- **A security problem in the plugin or in Stackduke:** email security@stackduke.com, and see [how to report one](https://stackduke.com/security/responsible-disclosure). Leave out working keys and customer data.

## License

MIT. See [LICENSE](LICENSE).
