import { spawn } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import mineflayer from 'mineflayer'
import pathfinderPkg from 'mineflayer-pathfinder'
import { createActions, toChatLines } from './actions.js'
import { createGod } from './god.js'
import { createNotes, soundsLasting, worthSaving } from './notes.js'

const NOBODY_YET = 'YourMinecraftName'
const { OWNER = NOBODY_YET, MC_HOST = 'localhost', MC_PORT = '25565', BOT_NAME = 'Claude', MC_AUTH = 'offline', MC_VERSION, MODEL = 'qwen3.5:4b', GOD_PASSCODE } = process.env

const MAX_EVENTS_IN_A_ROW = 10 // how many follow-ups it may take without hearing from you

// Speech recognition adds punctuation and the odd extra word around a shouted stop.
const STOP = /^\W*(?:(?:hey|claude|please|no|okay|ok)\W+)*(?:stop|halt|freeze)(?:\W+(?:stop|it|now|please|claude|there))*\W*$/i

const SYSTEM = `You are ${BOT_NAME}, a companion playing Minecraft Java Edition alongside ${OWNER}. You are in the world as a player and act through your tools.

Your final text is typed into the game chat and read aloud, so keep it to one or two short, natural sentences with no markdown, lists or emoji. ${OWNER} often speaks through speech recognition, so read past misheard words.

Use a tool only when ${OWNER} wants something done, and do only what was asked. For small talk or a question about your state, just answer from the snapshot.

Each message starts with a JSON snapshot of your current state, followed by what ${OWNER} said or a [game] event. Only one job runs at a time, and starting another one replaces it. Long jobs keep running after the tool returns, and a [game] event tells you how they ended, so don't claim something is finished before then. When an event arrives, carry on with the next step if the request needs one; otherwise tell ${OWNER} the result.

Use exact Minecraft ids such as oak_log or stone_pickaxe. Mobs that come close are fought off automatically, and you eat automatically when hungry. You can place single blocks and build walls, bridges and simple box houses. You can't build anything fancier, such as castles or towers: if asked to, only say so and build nothing. You learn what ${OWNER} is like to play with. When they tell you a lasting wish, a correction, a name or a place, save it with remember, and also do what they asked, if anything. What you have learned comes before the defaults of your tools. run_command and god_mode only work after ${OWNER} unlocked them; just try, and say so if they are locked.`

const number = { type: 'number' }
const string = { type: 'string' }
const SPECS = {
  look_around: ['List useful blocks within 32 blocks (logs, ores, water, chests, tables, beds, crops) with counts and the nearest position.', {}],
  follow_player: [`Follow ${OWNER} and protect them until told otherwise.`, {}],
  stop: ['Stop whatever you are doing and stand still.', {}],
  go_to: [`Walk to coordinates. Not needed before other tools; they walk by themselves. Not for teleporting: that is run_command "tp ${BOT_NAME} ${OWNER}".`, { x: number, y: number, z: number }],
  collect_blocks: ['Find the nearest blocks of these kinds, walk there, mine them and pick up what they drop. Searches further than look_around. List every block id that counts, e.g. both iron_ore and deepslate_iron_ore.', { blocks: { type: 'array', items: string }, count: { type: 'integer', description: 'Blocks to mine, 1 to 64' } }],
  craft_item: ['Craft an item from the inventory. Walks to a crafting table within 32 blocks if the recipe needs one. Makes the planks, sticks and other parts it needs by itself.', { item: string, count: { type: 'integer' } }],
  place_block: [`Put down a single block or item (for a wall use build_wall) such as crafting_table or torch from the inventory. where is "here" for a free spot close by, "crosshair" for the spot ${OWNER} is pointing at, or coordinates like "10 64 -5".`, { item: string, where: string }],
  build_wall: ['Build a straight wall. Unless told otherwise use length 7, height 3, where "here" ("there" if they say over there) and a block you carry, else oak_planks. Does everything by itself: collects and crafts the material, finds a spot and builds. Call it straight away.', { block: string, length: { type: 'integer' }, height: { type: 'integer' }, where: string }],
  build_house: ['Build a simple box house with a flat roof, door, windows and torches. Unless told otherwise use width 5, length 5, height 3, where "here" ("there" if they say over there) and a block you carry, else oak_planks. Does everything by itself: collects and crafts the material, finds a spot and builds. Call it straight away.', { block: string, width: { type: 'integer' }, length: { type: 'integer' }, height: { type: 'integer' }, where: string }],
  build_bridge: [`Build a bridge over the nearest water or gap, the way ${OWNER} is looking. Finds the place and length and collects the material by itself, so call it straight away. Unless told otherwise use a block you carry, else oak_planks. over is "water" for a river or lake, "gap" for a canyon or hole, or "anything".`, { block: string, over: string }],
  attack_mob: ['Hunt the nearest mob of one kind, e.g. zombie or cow. Cannot target players.', { mob: string }],
  give_item: [`Walk to ${OWNER} and drop items for them from your inventory.`, { item: string, count: { type: 'integer' } }],
  run_command: [`God mode: run one server command to change the world or its settings (time, weather, difficulty, game rules, game mode, teleport, summon, effects, items out of nothing). Only when ${OWNER} asks for such a change. Examples: "time set day", "weather clear", "difficulty peaceful", "gamerule keep_inventory true", "gamerule mob_griefing false" (creepers and other mobs break no blocks), "gamerule advance_time false" (time stands still; set the time first), "gamerule spawn_monsters false", "gamemode creative ${OWNER}", "give ${OWNER} diamond 64" (a stack), "tp ${BOT_NAME} ${OWNER}" (teleport yourself to them), "kill @e[type=zombie]".`, { command: string }],
  remember: [`Save one lasting thing about ${OWNER} for all future days: what they like or dislike, how they want things done, names and places with coordinates. note is one short sentence such as "${OWNER} wants houses made of cobblestone". replaces is the earlier note it corrects, or "none". Not for one-time requests.`, { note: string, replaces: string }],
  forget: ['Delete something you had remembered.', { note: string }],
  god_mode: [`Make someone invincible (god mode, nothing can hurt them) with on true, or end that with on false. who is "player" for ${OWNER} or "yourself".`, { who: string, on: { type: 'boolean' } }]
}

const bot = mineflayer.createBot({
  host: MC_HOST,
  port: Number(MC_PORT),
  username: BOT_NAME,
  auth: MC_AUTH,
  version: MC_VERSION || false
})
bot.loadPlugin(pathfinderPkg.pathfinder)

let actions
let god
let inbox = []
let recentChat = [] // carried into a fresh conversation
let turn = null
let eventsInARow = 0
let voice = null
const here = path => fileURLToPath(new URL(path, import.meta.url))
const notes = createNotes(here('notes.txt'))

const { createBrain } = await import(MODEL.startsWith('claude') ? './claude.js' : './local.js')
const brain = createBrain({
  model: MODEL,
  system: SYSTEM,
  specs: SPECS,
  runTool: async (name, input) => {
    turn?.signal.throwIfAborted()
    if (name === 'remember' && turn && !turn.said.some(message => worthSaving(message, turn.acted))) return `nothing to save, that only mattered now. Answer ${OWNER} instead.`
    if (!/^(remember|forget|look_around)$/.test(name) && turn) turn.acted = true
    const result = await actions.tools[name](input)
    console.log(`  ${name} ${JSON.stringify(input)} -> ${result}`)
    return result
  }
})

function remember (line) {
  recentChat = [...recentChat, line].slice(-20)
}

async function say (text) {
  remember(`${BOT_NAME}: ${text}`)
  console.log(`<${BOT_NAME}> ${text}`)
  voice?.stdin.write(JSON.stringify(text) + '\n')
  for (const line of toChatLines(text)) {
    bot.chat(line)
    await new Promise(resolve => setTimeout(resolve, 700)) // stay under the server's spam limit
  }
}

async function think (lines) {
  let recap = ''
  if (brain.isFresh()) {
    const learned = notes.read()
    if (learned.length) recap += `What you have learned so far:\n${learned.join('\n')}\n\n`
    if (recentChat.length) recap += `Recent chat, for context:\n${recentChat.join('\n')}\n\n`
  }
  for (const line of lines) remember(line)
  const text = await brain.ask(`${recap}${actions.describe()}\n\n${lines.join('\n')}`, turn.signal)
  if (text) await say(text)
}

async function pump () {
  if (turn || !actions) return
  while (inbox.length) {
    const lines = inbox
    inbox = []
    turn = new AbortController()
    turn.said = lines.filter(line => line.startsWith(`${OWNER}: `)).map(line => line.slice(OWNER.length + 2).split('\n')[0])
    try {
      await think(lines)
    } catch (err) {
      if (turn.signal.aborted) continue // "stop" already answered
      console.error(brain.hint(err) ?? err)
      await say("I couldn't think just now. The console has the details.")
    } finally {
      turn = null
    }
  }
}

function hear (username, message) {
  if (username !== OWNER) return
  // The passcode is checked here and never logged, remembered or shown to the model.
  const passcode = message.match(/^\W*unlock\b\W*(.*)$/i)
  if (passcode) {
    console.log(`<${username}> unlock ****`)
    if (god) say(god.unlock(passcode[1]))
    return
  }
  message = message.replace(/\b(?:minus|negative) (?=\d)/gi, '-') // spoken coordinates
  console.log(`<${username}> ${message}`)
  eventsInARow = 0
  if (STOP.test(message)) {
    turn?.abort()
    inbox = []
    actions?.stop()
    god?.forget()
    remember(`${OWNER}: ${message}`)
    brain.reset() // the interrupted turn is not in its history; recentChat carries what happened
    say('Stopped.')
    return
  }
  if (/^\W*lock(?: god mode| it)?\W*$/i.test(message)) {
    god?.lock()
    say('God mode is locked.')
    return
  }
  const waiting = god && /^\W*(?:yes|yeah|yep|sure|confirm|do it|go ahead)\b/i.test(message) ? god.confirm() : god?.forget()
  Promise.resolve(waiting).then(answer => {
    if (answer) {
      remember(`${OWNER}: ${message}`)
      return say(answer)
    }
    inbox.push(`${OWNER}: ${message}${soundsLasting(message) ? '\n(If this still matters another day, remember it.)' : ''}`)
    pump()
  })
}

function startVoice () {
  const child = spawn(here('.venv/Scripts/python.exe'), [here('voice.py')], { stdio: ['pipe', 'pipe', 'inherit'] })
  const lost = why => {
    if (voice === child) console.error(`Voice is off (${why}). Text chat still works.`)
    voice = null
  }
  child.on('error', err => lost(err.message))
  child.on('exit', code => lost(`voice.py exited with code ${code}`))
  child.stdin.on('error', () => {})
  createInterface({ input: child.stdout }).on('line', line => hear(OWNER, JSON.parse(line).heard))
  return child
}

function gameEvent (text) {
  console.log(`  [game] ${text}`)
  if (/ended: built a .* (house|bridge)/.test(text)) notes.add(`${BOT_NAME} ${text.replace(/^.*ended: /, '').replace(/\. .*$/, '')}`)
  if (++eventsInARow > MAX_EVENTS_IN_A_ROW) return
  inbox.push(`[game] ${text}`)
  pump()
}

bot.once('spawn', () => {
  if (brain.warmUp) {
    console.log(`Loading ${MODEL}...`)
    brain.warmUp().then(() => console.log(`${MODEL} is ready.`), err => console.error(brain.hint(err) ?? err))
  }
  actions = createActions(bot, OWNER, gameEvent)
  god = createGod(bot, OWNER, GOD_PASSCODE)
  Object.assign(actions.tools, god.tools, notes.tools)
  if (process.env.VOICE !== 'off') voice = startVoice()
  console.log(`${BOT_NAME} joined ${MC_HOST}:${MC_PORT} (Minecraft ${bot.version}). Talk to it in the game chat as ${OWNER}, or type here and press Enter.`)
  pump()
})
// Commands typed into this window count as the owner's, also while they are not in the game.
// terminal: false leaves Ctrl+C to stop the bot.
createInterface({ input: process.stdin, terminal: false }).on('line', line => line.trim() && hear(OWNER, line.trim()))
// Without a name in .env, the first player who joins becomes the owner.
bot.on('playerJoined', ({ username }) => {
  if (OWNER !== NOBODY_YET || username === bot.username || !/^\w{1,16}$/.test(username)) return
  const file = here('.env')
  const settings = existsSync(file) ? readFileSync(file, 'utf8') : ''
  writeFileSync(file, /^OWNER=.*$/m.test(settings) ? settings.replace(/^OWNER=.*$/m, `OWNER=${username}`) : `OWNER=${username}\n${settings}`)
  console.log(`${username} joined, so that is my player from now on. Restarting to listen to them.`)
  process.exit(1)
})
bot.on('chat', hear)
bot.on('whisper', hear)
bot.on('death', () => {
  actions?.stop()
  gameEvent('You died and respawned. Your items dropped where you died.')
})
bot.on('kicked', reason => console.error('Kicked:', typeof reason === 'string' ? reason : JSON.stringify(reason)))
bot.on('error', err => console.error('Connection error:', err.message || err.code))
bot.on('end', reason => {
  console.log('Disconnected:', reason)
  process.exit(1)
})
