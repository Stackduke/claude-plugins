// Tells Stackduke which tools this session has, before Claude calls any of them.
// This is a mod: it runs inside Claude Code, which calls it each time it puts the
// session's list of tools together, and again when the list changes.
//
// It only reads the tools' names. It changes nothing: Claude Code gets the list
// back as it was. The names go to dist/stackduke-hook.mjs, the same program that
// records calls, in the background: no session and no call waits for it, and
// when it fails nothing happens. Turn it off with the plugin's announce_tools
// setting.

/** Names Stackduke has been told in this session. */
const told = new Set()
/** Names still to tell it. */
const waiting = new Set()
/** Names one session tells it at most. */
const MAX_NAMES = 200
let running = false

async function tell($, options) {
  if (running) return
  running = true
  try {
    while (waiting.size > 0) {
      const tools = [...waiting]
      waiting.clear()
      // What Claude Code gives the plugin's other hooks. Needs 2.1.333.
      const env = await $.process.hookEnv()
      // spawn, not run: a session that ends stops this program and does not wait for it.
      const program = $.process.spawn({
        argv: ['node', `${env.CLAUDE_PLUGIN_ROOT}/dist/stackduke-hook.mjs`, 'claude-code', '--plugin', '--announce-tools'],
        env: { ...env, CLAUDE_PLUGIN_OPTION_AGENT_KEY: options.agent_key, CLAUDE_PLUGIN_OPTION_MODE: options.mode },
        input: JSON.stringify({ tools }),
      })
      let step = await program.next()
      while (!step.done) step = await program.next()
      // On a failure they are tried again when the list next changes.
      if (step.value.code !== 0) return
      for (const name of tools) told.add(name)
    }
  } catch {
    // No node on PATH, or an older Claude Code: a tool then appears when it is first called.
  } finally {
    running = false
  }
}

export function register(on, options) {
  if (options.announce_tools === false) return
  on('tool.list', async ($, e, next) => {
    const listed = await next(e)
    for (const tool of listed.value ?? []) {
      if (told.size + waiting.size >= MAX_NAMES) break
      if (!told.has(tool.name)) waiting.add(tool.name)
    }
    if (waiting.size > 0) void tell($, options)
    return listed
  })
}
