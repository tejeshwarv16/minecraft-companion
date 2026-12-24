// Optional: runs the conversation on Claude over the internet (MODEL=claude-opus-5-6 in .env).
import Anthropic from '@anthropic-ai/sdk'
import { betaTool } from '@anthropic-ai/sdk/helpers/beta/json-schema'

const FRESH_START_TOKENS = 60_000 // start a new conversation past this size

export function createBrain ({ model, system, specs, runTool }) {
  const client = new Anthropic({ timeout: 60_000 })
  const tools = Object.entries(specs).map(([name, [description, properties]]) => betaTool({
    name,
    description,
    inputSchema: { type: 'object', properties, required: Object.keys(properties), additionalProperties: false },
    run: input => runTool(name, input)
  }))
  let history = []

  return {
    isFresh: () => history.length === 0,
    reset: () => { history = [] },
    hint (err) {
      if (err instanceof Anthropic.AuthenticationError) return 'Claude rejected the sign-in. Check ANTHROPIC_API_KEY in .env.'
      if (err instanceof Anthropic.RateLimitError) return 'Claude rate limit reached. Try again shortly.'
      if (err instanceof Anthropic.APIError) return `Claude API error ${err.status ?? ''}: ${err.message}`
      if (err instanceof Anthropic.AnthropicError) return `Claude isn't set up yet. Run 'ant auth login' or add ANTHROPIC_API_KEY to .env.\n(${err.message})`
      return null
    },

    async ask (content, signal) {
      const runner = client.beta.messages.toolRunner({
        model,
        max_tokens: 16_000,
        max_iterations: 12,
        output_config: { effort: 'low' }, // quick replies matter more than deep thought here
        cache_control: { type: 'ephemeral' },
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
        system,
        tools,
        messages: [...history, { role: 'user', content }]
      }, { signal })
      const reply = await runner
      signal.throwIfAborted()

      const { input_tokens: fresh, cache_read_input_tokens: read, cache_creation_input_tokens: written } = reply.usage
      const size = fresh + (read ?? 0) + (written ?? 0)
      // Only a finished turn can be continued. Earlier turns are never edited, because Claude's
      // thinking blocks are tied to the exact conversation that produced them.
      history = reply.stop_reason === 'end_turn' && size < FRESH_START_TOKENS ? runner.params.messages : []
      if (reply.stop_reason === 'refusal') return "Sorry, I can't help with that one."
      return reply.content.filter(block => block.type === 'text').map(block => block.text).join(' ').trim()
    }
  }
}
