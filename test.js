import assert from 'node:assert'
import { planCraft, shortestList, toChatLines } from './actions.js'
import { findSite, outline } from './build.js'
import { fitArguments, spoken } from './local.js'

assert.deepEqual(toChatLines('hi there'), ['hi there'])
assert.deepEqual(toChatLines('/op Steve'), ['op Steve'])
assert.deepEqual(toChatLines('ok\n/stop'), ['ok /stop']) // a newline must not start a command
for (const text of ['word '.repeat(200) + '/kill', 'x'.repeat(1000), '/ /'.repeat(300), `${'a'.repeat(240)} /op me`]) {
  for (const line of toChatLines(text)) {
    assert(line.length <= 240 && line.length > 0)
    assert(!line.startsWith('/'), line)
  }
}

const spec = { blocks: { type: 'array' }, count: { type: 'integer' } }
assert.deepEqual(fitArguments({ blocks: 'oak_log', count: '10', extra: 1 }, spec), { blocks: ['oak_log'], count: 10 })
assert.throws(() => fitArguments({ blocks: ['oak_log'] }, spec), /count/)
assert.throws(() => fitArguments(undefined, spec), /blocks/)
const pickaxes = [{ birch_planks: 3, stick: 2 }, { oak_planks: 3, stick: 2 }]
assert.deepEqual(shortestList(pickaxes, { oak_log: 3 }), ['3 oak_planks', '2 stick'])
assert.deepEqual(shortestList(pickaxes, { birch_planks: 4 }), ['2 stick'])
assert.deepEqual(shortestList(pickaxes, { oak_planks: 3, stick: 2 }), [])
assert.equal(shortestList([], {}), undefined)
assert.equal(spoken('```json\n{"health":"20/20"}\n```\nI\'m doing well.'), "I'm doing well.")
assert.equal(spoken('{"health":"20/20","inventory":{}}\nHi!'), 'Hi!')
assert.equal(spoken('<think>hm\nok</think>On it.'), 'On it.')
assert.equal(spoken('Two lines.\nBoth stay.'), 'Two lines.\nBoth stay.')
const book = {
  oak_planks: [{ recipe: 'planks', makes: 4, needs: { oak_log: 1 } }],
  stick: [{ recipe: 'stick', makes: 4, needs: { oak_planks: 2 } }],
  wooden_pickaxe: [{ recipe: 'birch', makes: 1, needs: { birch_planks: 3, stick: 2 } }, { recipe: 'pickaxe', makes: 1, needs: { oak_planks: 3, stick: 2 } }],
  iron_ingot: [{ recipe: 'unpack', makes: 9, needs: { iron_block: 1 } }],
  iron_block: [{ recipe: 'pack', makes: 1, needs: { iron_ingot: 9 } }]
}
const plan = (item, count, have) => planCraft(item, count, have, name => book[name] ?? [])
assert.deepEqual(plan('wooden_pickaxe', 1, { oak_log: 2 }).steps, ['planks', 'stick', 'planks', 'pickaxe'])
assert.deepEqual(plan('wooden_pickaxe', 1, { oak_planks: 3, stick: 2 }), { steps: ['pickaxe'], stock: { oak_planks: 0, stick: 0, wooden_pickaxe: 1 } })
assert.equal(plan('wooden_pickaxe', 1, { oak_log: 1 }), null)
assert.equal(plan('iron_ingot', 1, {}), null) // must not go round in circles
assert.deepEqual(plan('oak_planks', 9, { oak_log: 3 }).steps, ['planks', 'planks', 'planks'])
const flat = (x, y, z) => y < 0 ? 1 : 0
const near = { x: 0, y: 0, z: 0 }
const site = findSite(flat, near, 'house', 5, 5, 3, [near])
assert(!(site.x <= 0 && site.x + 5 > 0 && site.z <= 0 && site.z + 5 > 0), 'not on top of the player')
assert.equal(outline('house', site, 5, 5, 3).length, 16 * 3 - 2 - 3 + 25)
assert.equal(outline('wall', { x: 0, y: 0, z: 0 }, 7, 1, 3).length, 21)
const bumpy = (x, y, z) => y < (x === 1 && z === 1 ? 1 : 0) ? 1 : 0
assert.equal(findSite(bumpy, near, 'house', 5, 5, 3).dig.length, 1) // one bump is dug away
const built = (x, y, z) => y < 0 ? 1 : x > -40 ? 2 : 0
assert.equal(findSite(built, near, 'house', 5, 5, 3), null) // never on someone's build
const { vet, createGod } = await import('./god.js')
assert.deepEqual(vet('/gamerule keepInventory true', 'Boss'), { command: 'gamerule keep_inventory true', risky: false })
assert.equal(vet('gamerule doFireTick false', 'Boss').command, 'gamerule fire_spread_radius_around_player 0')
assert.equal(vet('give @p diamond 5', 'Boss').command, 'give Boss diamond 5')
assert.equal(vet('gamemode creative', 'Boss').command, 'gamemode creative Boss')
for (const bad of ['op Boss', 'stop', 'execute as @a run kill @s', 'minecraft:ban Boss', 'time set day\nstop', '', 'function x']) assert.throws(() => vet(bad, 'Boss'), bad)
for (const risky of ['kill Boss', 'KILL @e', 'fill 0 0 0 9 9 9 air', 'tp @a 0 0 0', 'summon tnt', 'clear Boss', 'gamerule randomTickSpeed 9999']) assert(vet(risky, 'Boss').risky, risky)
const sent = []
const locked = createGod({ on () {}, off () {}, chat: c => sent.push(c), username: 'Claude' }, 'Boss', 'Open 42!')
await assert.rejects(locked.tools.run_command({ command: 'time set day' }), /locked/)
for (let i = 0; i < 5; i++) assert.match(locked.unlock('nope'), /wrong/)
assert.match(locked.unlock('open 42'), /Too many/) // guessing is cut off, even for the right one
const open = createGod({ on () {}, off () {}, chat: c => sent.push(c), username: 'Claude' }, 'Boss', 'Open 42!')
assert.match(open.unlock('Open, 42.'), /unlocked/)
assert.match(await open.tools.run_command({ command: 'kill @e' }), /^Say yes/)
assert.deepEqual(sent, [])
assert.match(createGod({ on () {} }, 'Boss', '').unlock(''), /no passcode/)
const { findCrossing } = await import('./build.js')
const river = (x, y, z) => x >= 5 && x < 12 ? (y < -1 ? 1 : y === -1 ? 3 : 0) : y < 0 ? 1 : 0
const way = findCrossing(river, near, null)
assert.equal(way.length, 7)
assert.equal(way.deck.length, 21)
assert(way.deck.every(([x, y]) => x >= 5 && x < 12 && y === -1))
const ditch = (x, y, z) => x >= -5 && x < -2 ? 0 : river(x, y, z) // closer than the river, but dry
assert(findCrossing(ditch, near, null).deck.every(([x]) => x < 0))
assert(findCrossing(ditch, near, null, true).deck.every(([x]) => x >= 5))
assert.equal(findCrossing((x, y) => y < 0 ? 1 : 0, near, null), null) // nothing to cross
assert.equal(findCrossing((x, y) => x < 5 && y < 0 ? 1 : 0, near, null), null) // no other side
const { createNotes, closest, soundsLasting, worthSaving } = await import('./notes.js')
const { rmSync, mkdtempSync } = await import('node:fs')
const folder = mkdtempSync((await import('node:os')).tmpdir() + '/notes-')
const diary = createNotes(folder + '/notes.txt')
await diary.tools.remember({ note: 'Boss wants houses made of oak_planks', replaces: 'none' })
await diary.tools.remember({ note: 'Boss calls the bot Rocky', replaces: 'none' })
await diary.tools.remember({ note: 'Boss wants houses made of cobblestone', replaces: 'houses made of oak_planks' })
assert.deepEqual(diary.read(), ['Boss calls the bot Rocky', 'Boss wants houses made of cobblestone'])
await diary.tools.forget({ note: 'the bot is called Rocky' })
assert.deepEqual(diary.read(), ['Boss wants houses made of cobblestone'])
await assert.rejects(diary.tools.forget({ note: 'something else entirely' }))
rmSync(folder, { recursive: true })
assert.equal(closest('x', []), -1)
for (const yes of ['From now on use stone.', 'No, I meant birch', 'My base is at 10 64 5', 'I hate sand']) assert(soundsLasting(yes), yes)
for (const no of ['Follow me.', 'Give me 5 cobblestone.', 'How are you doing?']) assert(!soundsLasting(no), no)
assert(!worthSaving('How much health do you have?', false))
assert(!worthSaving('Follow me.', true))
assert(worthSaving('Creepers scare me.', false))
assert(worthSaving('Can you always use stone?', true))
console.log('ok')
