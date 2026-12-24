// Runs the conversation on a model served by Ollama on this PC. Nothing leaves the machine.
const URL = 'http://127.0.0.1:11434/api/chat'
const CONTEXT = 8192
const MAX_STEPS = 8
// Results after which there is nothing left to do but wait. Small models don't stop there on their
// own: they carry on and cancel what they just started. A [game] event continues longer requests.
const UNDER_WAY = /has started and is still running|^Following |^Stopped|^Say yes /

/** Small models often send numbers as text or a single value instead of a list. */
export function fitArguments (args, properties) {
  const fitted = {}
  for (const [name, { type }] of Object.entries(properties)) {
    let value = args?.[name]
    if (type === 'array') value = value === undefined ? [] : [].concat(value)
    else if (type === 'boolean') value = value === undefined ? undefined : !/^(false|off|no|0)$/i.test(String(value))
    else if (type === 'integer' || type === 'number') value = Number(value)
    if (value === undefined || value === '' || Number.isNaN(value) || (type === 'array' && !value.length)) throw new Error(`${name} is missing or not a valid ${type}`)
    fitted[name] = value
  }
  return fitted
}

/** Leaves out what isn't meant to be said: thoughts, code blocks and repeated state snapshots. */
export function spoken (text) {
  return text.replace(/<think>[\s\S]*?<\/think>|```[\s\S]*?(?:```|$)|^\s*\{"health".*$/gm, '').trim()
}

export function createBrain ({ model, system, specs, runTool }) {
  if (/cloud$/.test(model)) throw new Error(`${model} runs on Ollama's servers, not on this PC`)
  const tools = Object.entries(specs).map(([name, [description, properties]]) => ({
    type: 'function',
    function: { name, description, parameters: { type: 'object', properties, required: Object.keys(properties) } }
  }))
  let history = []

  async function chat (messages, signal, options) {
    const response = await fetch(URL, {
      method: 'POST',
      signal,
      body: JSON.stringify({ model, messages, tools, stream: false, think: false, keep_alive: '30m', options: { num_ctx: CONTEXT, temperature: 0.2, presence_penalty: 0, ...options } })
    })
    const body = await response.json()
    if (!response.ok) throw new Error(`Ollama: ${body.error}`)
    return body
  }

  return {
    isFresh: () => history.length === 0,
    reset: () => { history = [] },
    /** Loads the model and has it read the instructions, which can take a minute the first time. */
    warmUp: () => chat([{ role: 'system', content: system }, { role: 'user', content: 'hi' }], undefined, { num_predict: 1 }),
    hint: err => err.cause?.code === 'ECONNREFUSED'
      ? 'Ollama is not running. Open it from the Start menu.'
      : /not found/.test(err.message) ? `The model is not downloaded. Run: ollama pull ${model}` : null,

    async ask (content, signal) {
      const messages = [...history, { role: 'user', content }]
      const finish = (text, used) => {
        // Start over before old messages would be cut off silently; index.js sends a recap.
        history = used > CONTEXT * 0.7 ? [] : messages
        return text
      }
      const done = new Set()
      let last
      for (let step = 0; step < MAX_STEPS; step++) {
        const { message, prompt_eval_count: used } = await chat([{ role: 'system', content: system }, ...messages], signal)
        signal.throwIfAborted()
        messages.push(message)
        if (!message.tool_calls?.length) {
          return finish(spoken(message.content), used)
        }
        for (const { function: call } of message.tool_calls) {
          let result
          const key = JSON.stringify([call.name, call.arguments])
          try {
            // A failed call may be retried once something else has changed, a successful one not.
            if (key === last || done.has(key)) throw new Error('you already did exactly this. Tell the player how it went.')
            last = key
            if (!specs[call.name]) throw new Error(`there is no tool called ${call.name}`)
            result = await runTool(call.name, fitArguments(call.arguments, specs[call.name][1]))
            if (!/^failed/.test(result)) done.add(key)
          } catch (err) {
            signal.throwIfAborted()
            result = `Error: ${err.message}`
          }
          if (/^(failed|Error)/.test(result)) result += '. This did not happen. Solve it with another tool, or tell the player it did not work.'
          messages.push({ role: 'tool', tool_name: call.name, content: result })
          if (UNDER_WAY.test(result)) {
            message.tool_calls.length = message.tool_calls.findIndex(c => c.function === call) + 1 // the rest never ran
            const text = /^Say yes /.test(result) ? result : spoken(message.content) || (call.name === 'stop' ? 'Okay.' : 'On it.')
            messages.push({ role: 'assistant', content: text })
            return finish(text, used)
          }
        }
      }
      history = []
      return 'I got stuck on that one. Could you say it another way?'
    }
  }
}
