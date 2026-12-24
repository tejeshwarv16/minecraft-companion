// Server commands, only after the owner gave the passcode. The model never sees the passcode, and
// what it may run is decided here, not by the model.
const ALLOWED = new Set(['time', 'weather', 'gamerule', 'difficulty', 'gamemode', 'defaultgamemode', 'give', 'clear', 'effect', 'enchant', 'xp', 'experience', 'tp', 'teleport', 'spawnpoint', 'setworldspawn', 'worldborder', 'summon', 'setblock', 'fill', 'kill', 'locate'])
// These can't be undone or hit more than was meant, so the owner has to say yes first.
const RISKY = /^(kill|clear|fill|worldborder (?!get)|gamerule (random_tick_speed|max_))|@[aen]\b|\b(tnt|wither|ender_dragon|warden|lava|fire|end_crystal|lightning_bolt)\b/
// Rules whose names changed by more than their spelling in Minecraft 1.21.11.
const RENAMED = {
  do_daylight_cycle: 'advance_time', do_weather_cycle: 'advance_weather', do_mob_spawning: 'spawn_mobs', do_mob_loot: 'mob_drops',
  do_tile_drops: 'block_drops', do_entity_drops: 'entity_drops', do_insomnia: 'spawn_phantoms', do_immediate_respawn: 'immediate_respawn',
  do_patrol_spawning: 'spawn_patrols', do_trader_spawning: 'spawn_wandering_traders', do_warden_spawning: 'spawn_wardens',
  do_limited_crafting: 'limited_crafting', do_vines_spread: 'spread_vines', natural_regeneration: 'natural_health_regeneration',
  do_fire_tick: 'fire_spread_radius_around_player'
}
const GOD_EFFECTS = ['resistance infinite 4', 'fire_resistance infinite 0', 'regeneration infinite 1', 'saturation infinite 0']

const plain = text => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '') // speech recognition adds capitals and punctuation

/** The command as it will be sent and whether it needs a yes. Throws if it isn't allowed. */
export function vet (text, owner) {
  let command = String(text).trim().replace(/^\/+\s*/, '').replace(/^minecraft:/i, '')
  if (!command || command.length > 250 || /[\u0000-\u001f\u007f§]/.test(command)) throw new Error('that is not a single valid command')
  const name = command.split(' ')[0].toLowerCase()
  if (!ALLOWED.has(name)) throw new Error(`the command ${name} is not allowed. Allowed: ${[...ALLOWED].join(', ')}`)
  command = (name + command.slice(name.length)).replace(/@p\b/g, owner) // the nearest player to the bot is the bot
  if (/^(gamemode \w+|spawnpoint)$/.test(command)) command += ` ${owner}` // without a name these change the bot
  const rule = command.match(/^gamerule (?:minecraft:)?(\w+)(.*)$/)
  if (rule) {
    const snake = rule[1].replace(/[A-Z]/g, c => `_${c.toLowerCase()}`)
    const now = RENAMED[snake] ?? snake
    const value = now.startsWith('fire_spread') ? rule[2].replace('false', '0').replace('true', '128') : rule[2]
    command = `gamerule ${now}${value}`
  }
  return { command, risky: RISKY.test(command) }
}

export function createGod (bot, owner, passcode = '') {
  const secret = plain(passcode)
  let unlocked = false
  let wrong = 0
  let blockedUntil = 0
  let pending = null

  function requireUnlocked () {
    if (secret.length < 4) throw new Error('god mode has no passcode yet. It is set as GOD_PASSCODE in the .env file, at least 4 letters or digits')
    if (!unlocked) throw new Error(`god mode is locked. Tell ${owner} to type unlock and their passcode in the bot's window`)
  }

  async function send (command) {
    const answers = []
    const listen = message => {
      const { translate = '', color } = message.json ?? {}
      if (color === 'red' || /^commands\./.test(translate)) answers.push({ bad: color === 'red', text: message.toString() })
    }
    bot.on('message', listen)
    try {
      bot.chat(`/${command}`)
      const patience = command.startsWith('locate') ? 100 : 20
      for (let i = 0; i < patience && !answers.length; i++) await new Promise(resolve => setTimeout(resolve, 100))
    } finally {
      bot.off('message', listen)
    }
    if (!answers.length) throw new Error('the server gave no answer, so it is unclear whether that worked')
    if (answers[0].bad) throw new Error(`the server refused "${command}": ${answers[0].text}`)
    return answers[0].text
  }

  const lock = () => { unlocked = false; pending = null }
  bot.on('playerLeft', player => { if (player.username === owner) lock() })

  return {
    lock,
    forget: () => { pending = null },
    /** Returns what to tell the owner. */
    unlock (attempt) {
      if (secret.length < 4) return 'There is no passcode yet. Set GOD_PASSCODE in the .env file, at least 4 letters or digits, and restart me.'
      if (Date.now() < blockedUntil) return 'Too many wrong passcodes. Try again in five minutes.'
      if (plain(attempt) !== secret) {
        if (++wrong % 5 === 0) blockedUntil = Date.now() + 5 * 60000
        return 'That passcode is wrong.'
      }
      wrong = 0
      unlocked = true
      return 'God mode is unlocked. Say lock to end it.'
    },
    /** Runs the command that was waiting for a yes, if there is one. */
    async confirm () {
      const waiting = pending
      pending = null
      if (!waiting || Date.now() > waiting.until) return null
      return send(waiting.command).catch(err => `That failed: ${err.message}`)
    },
    tools: {
      async run_command ({ command: text }) {
        requireUnlocked()
        const { command, risky } = vet(text, owner)
        if (!risky) return `done: ${await send(command)}`
        pending = { command, until: Date.now() + 60000 }
        return `Say yes and I'll run this: ${command}`
      },
      async god_mode ({ who, on }) {
        requireUnlocked()
        const target = /^(you|yourself|self|bot|claude)$/i.test(who) || who === bot.username ? bot.username : owner
        for (const effect of GOD_EFFECTS) await send(on ? `effect give ${target} ${effect} true` : `effect clear ${target} ${effect.split(' ')[0]}`)
        return `done: ${target} ${on ? 'can no longer be hurt, until death or until this is turned off' : 'can be hurt again'}`
      }
    }
  }
}
