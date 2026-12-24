import pathfinderPkg from 'mineflayer-pathfinder'
import { Vec3 } from 'vec3'
import { findCrossing, findSite, FREE, furniture, LIQUID, NATURAL as GROUND, OTHER, outline } from './build.js'
const { Movements, goals } = pathfinderPkg

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, Math.round(Number(n)) || lo))

// Blocks the bot may break to reach something. Anything else (planks, glass, chests...) is
// treated as somebody's build and left alone.
const NATURAL = /^(dirt|grass_block|coarse_dirt|podzol|mud|clay|sand|red_sand|gravel|stone|granite|diorite|andesite|tuff|calcite|deepslate|netherrack|snow|snow_block|short_grass|tall_grass|grass|fern|large_fern|vine|.*_leaves)$/
// Creepers explode next to the player; the others are neutral until hit.
const NEVER_PICK_A_FIGHT = new Set(['creeper', 'enderman', 'zombified_piglin'])
const BAD_FOOD = new Set(['rotten_flesh', 'spider_eye', 'poisonous_potato', 'pufferfish', 'chicken', 'suspicious_stew', 'chorus_fruit', 'golden_apple', 'enchanted_golden_apple'])
// Placing something here simply replaces it.
const REPLACEABLE = /^(air|cave_air|void_air|water|lava|short_grass|tall_grass|fern|large_fern|dead_bush|seagrass|tall_seagrass|vine|snow|leaf_litter|short_dry_grass|tall_dry_grass)$/
// Below, the four sides, above: which neighbour to place against.
const NEIGHBOURS = [[0, -1, 0], [0, 0, -1], [0, 0, 1], [-1, 0, 0], [1, 0, 0], [0, 1, 0]].map(([x, y, z]) => new Vec3(x, y, z))
const FACES = [[0, -1, 0], [0, 1, 0], [0, 0, -1], [0, 0, 1], [-1, 0, 0], [1, 0, 0]].map(([x, y, z]) => new Vec3(x, y, z))
const LANDMARKS = /(_log|_ore|^crafting_table|^furnace|^chest|_bed|^water|^lava|^wheat|^carrots|^potatoes|^ancient_debris)$/

/** What is missing for the recipe that is closest to done. Of equals, the one using a wood already carried. */
export function shortestList (recipes, have) {
  const options = recipes.map(needs => {
    const missing = Object.entries(needs).map(([name, n]) => [name, n - (have[name] ?? 0)]).filter(([, n]) => n > 0)
    const familiar = missing.some(([name]) => Object.keys(have).some(h => h.startsWith(name.split('_')[0] + '_')))
    return { missing, rank: missing.reduce((sum, [, n]) => sum + n, 0) - (familiar ? 0.5 : 0) }
  })
  return options.sort((a, b) => a.rank - b.rank)[0]?.missing.map(([name, n]) => `${n} ${name}`)
}

/**
 * The crafts needed to make `count` more of an item, including the planks, sticks and so on
 * on the way there, or null if what is carried isn't enough.
 */
export function planCraft (item, count, have, recipesOf, trail = []) {
  if (trail.length > 3 || trail.includes(item)) return null
  next: for (const { recipe, makes, needs } of recipesOf(item)) {
    let stock = { ...have }
    const steps = []
    for (let made = 0; made < count; made += makes) {
      // Making one ingredient can use up another, so look again after each.
      for (let tries = 0; ; tries++) {
        const lacking = Object.keys(needs).find(name => (stock[name] ?? 0) < needs[name])
        if (!lacking) break
        const part = tries < 8 && planCraft(lacking, needs[lacking] - (stock[lacking] ?? 0), stock, recipesOf, [...trail, item])
        if (!part) continue next
        steps.push(...part.steps)
        stock = part.stock
      }
      for (const name in needs) stock[name] -= needs[name]
      stock[item] = (stock[item] ?? 0) + makes
      steps.push(recipe)
    }
    return { steps, stock }
  }
  return null
}

/** Split a reply into chat-sized lines that can never run as a server command. */
export function toChatLines (text, max = 240) {
  const words = text.replace(/[\u0000-\u001f\u007f§]+/g, ' ').split(' ').filter(Boolean)
    .flatMap(w => w.match(new RegExp(`.{1,${max}}`, 'gu')))
  const lines = []
  for (const word of words) {
    const last = lines.at(-1)
    if (last !== undefined && last.length + 1 + word.length <= max) lines[lines.length - 1] = `${last} ${word}`
    else lines.push(word)
  }
  return lines.map(line => line.replace(/^[/\s]+/, '')).filter(Boolean)
}

/**
 * Everything the bot can physically do. Needs a spawned bot with the pathfinder plugin.
 * onFinished(text) is called when a job that outlived its tool call ends.
 */
export function createActions (bot, owner, onFinished) {
  let job = null
  let following = false
  let reflexBusy = false
  const unreachable = new Set()

  const walking = new Movements(bot)
  walking.canDig = false
  walking.allow1by1towers = false
  walking.scafoldingBlocks = []
  const gathering = new Movements(bot)
  gathering.scafoldingBlocks = []
  for (const block of bot.registry.blocksArray) {
    if (!NATURAL.test(block.name)) gathering.blocksCantBreak.add(block.id)
  }
  // The pathfinder only knows gates, so teach it wooden doors and close them again behind the bot.
  const isDoor = block => /_door$/.test(block?.name) && block.name !== 'iron_door'
  for (const moves of [walking, gathering]) {
    moves.canOpenDoors = true
    const getBlock = moves.getBlock
    moves.getBlock = function (...args) {
      const block = getBlock.apply(this, args)
      if (isDoor(block)) {
        const { open, half } = block.getProperties()
        block.physical = false
        block.openable = half === 'lower' && !open
        block.safe = !block.openable
      }
      return block
    }
  }
  // It also aims at the door itself. Aim at the middle of the gap beside the open door instead.
  bot.on('path_update', ({ path }) => {
    for (const step of path) {
      const block = bot.blockAt(new Vec3(step.x, step.y + 0.1, step.z).floored())
      if (!isDoor(block) || !block.getProperties().open || !block.shapes[0]) continue
      const [x1, , z1, x2, , z2] = block.shapes[0]
      const middle = (from, to) => to - from > 0.5 ? 0.5 : from > 0.5 ? from / 2 : (to + 1) / 2
      step.x = block.position.x + middle(x1, x2)
      step.y = block.position.y - (block.getProperties().half === 'upper' ? 1 : 0)
      step.z = block.position.z + middle(z1, z2)
    }
  })
  let openedDoor = null
  const activateBlock = bot.activateBlock
  bot.activateBlock = async (block, ...rest) => {
    await activateBlock(block, ...rest)
    if (!isDoor(block)) return
    openedDoor = { pos: block.position, middle: block.position.offset(0.5, 0, 0.5), from: bot.entity.position.clone(), at: Date.now() }
    await sleep(200) // the path is planned anew right away and must see the open door
  }
  async function closeDoor () {
    const mine = openedDoor
    const { pos, middle, from, at } = mine
    const here = bot.entity.position
    const away = here.distanceTo(middle)
    // Through means on the other side of the door than where it was opened.
    const through = (here.x - middle.x) * (from.x - middle.x) + (here.z - middle.z) * (from.z - middle.z) < 0
    if (away < 0.8 || (!through && Date.now() - at < 5000)) return
    const inTheWay = Object.values(bot.entities).some(e => e !== bot.entity && e.position.distanceTo(middle) < 0.8)
    if (inTheWay && away < 4) return
    openedDoor = null
    const isOpen = () => isDoor(bot.blockAt(pos)) && bot.blockAt(pos).getProperties().open
    if (away > 4.5 || !isOpen()) return
    await activateBlock(bot.blockAt(pos)).catch(() => {})
    await sleep(300)
    if (isOpen()) openedDoor ??= mine // that click got lost, so try again
  }
  bot.pathfinder.setMovements(walking)

  const ownerEntity = () => bot.players[owner]?.entity
  const distance = entity => bot.entity.position.distanceTo(entity.position)
  const isHostile = e => e.type === 'hostile' || e.kind === 'Hostile mobs'

  function requireOwner () {
    const entity = ownerEntity()
    if (!bot.players[owner]) throw new Error(`${owner} is not in the game right now, so this has to wait`)
    if (!entity) throw new Error(`${owner} is out of sight. Ask for their coordinates and use go_to.`)
    return entity
  }

  function resumeFollowing () {
    const entity = following && ownerEntity()
    if (entity) bot.pathfinder.setGoal(new goals.GoalFollow(entity, 2), true)
  }

  function stop () {
    if (job) job.cancelled = true
    job = null
    following = false
    bot.pathfinder.setGoal(null)
    bot.pathfinder.setMovements(walking)
    bot.stopDigging()
    careful(false)
  }

  // One job at a time. Quick ones answer directly; longer ones report through onFinished.
  async function run (name, work) {
    stop()
    const mine = job = { name, cancelled: false }
    const check = () => { if (mine.cancelled) throw new Error('stopped') }
    const done = work(check)
      .catch(err => `failed: ${err.message}`)
      .finally(() => {
        if (job !== mine) return
        job = null
        bot.pathfinder.setMovements(walking)
        careful(false)
      })
    const quick = await Promise.race([done, sleep(3000)])
    if (quick !== undefined) return quick
    done.then(result => { if (!mine.cancelled) onFinished(`${name} ended: ${result}`) })
    return `${name} has started and is still running. A [game] message will tell you how it ends.`
  }

  async function equipBest (pattern) {
    const tiers = ['netherite', 'diamond', 'iron', 'copper', 'stone', 'golden', 'wooden']
    const rank = item => tiers.findIndex(tier => item.name.startsWith(tier))
    const best = bot.inventory.items().filter(i => pattern.test(i.name)).sort((a, b) => rank(a) - rank(b))[0]
    if (best) await bot.equip(best, 'hand')
  }

  async function fight (target, check, ms) {
    await equipBest(/_sword$/)
    bot.pathfinder.setGoal(new goals.GoalFollow(target, 2), true)
    const deadline = Date.now() + ms
    try {
      while (target.isValid && Date.now() < deadline) {
        check()
        if (distance(target) < 3.5) {
          await bot.lookAt(target.position.offset(0, target.height * 0.8, 0), true)
          bot.attack(target)
        }
        await sleep(650) // sword cooldown
      }
    } finally {
      bot.pathfinder.setGoal(null)
    }
    return !target.isValid
  }

  const solid = pos => bot.blockAt(pos)?.boundingBox === 'block'
  const free = pos => REPLACEABLE.test(bot.blockAt(pos)?.name)

  /** The closest free spot on the ground beside someone, not where anybody stands. */
  function spotBeside (entity, unwanted = () => false) {
    const from = entity.position.floored()
    const taken = Object.values(bot.entities).filter(e => e.name !== 'item').map(e => e.position.floored())
    const spots = []
    for (let x = -3; x <= 3; x++) {
      for (let z = -3; z <= 3; z++) for (const y of [0, -1, 1]) spots.push(from.offset(x, y, z))
    }
    return spots.sort((a, b) => a.distanceTo(from) - b.distanceTo(from)).find(pos =>
      free(pos) && !unwanted(pos) && !/water|lava/.test(bot.blockAt(pos).name) && solid(pos.offset(0, -1, 0)) &&
      !taken.some(t => t.x === pos.x && t.z === pos.z))
  }

  /** Turns "here", "crosshair" or "x y z" into a free spot and the block to place against. */
  function findSpot (where) {
    const numbers = String(where).match(/-?\d+(\.\d+)?/g)
    const pointing = /cross|\bthere\b/i.test(where)
    if (pointing && ownerEntity()) {
      const { position, yaw, pitch } = ownerEntity()
      const view = new Vec3(-Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch))
      const seen = bot.world.raycast(position.offset(0, 1.62, 0), view, 32)
      if (!seen) throw new Error(`${owner} isn't looking at a block within 32 blocks`)
      return { spot: seen.position.plus(FACES[seen.face]), against: seen }
    }
    let spot
    if (numbers?.length === 3) spot = new Vec3(...numbers.map(Number)).floored()
    else if (pointing || /\bhere\b/i.test(where)) spot = spotBeside(ownerEntity() ?? bot.entity)
    else throw new Error('where must be "here", "crosshair" or coordinates like "10 64 -5"')
    if (!spot) throw new Error('there is no free spot here')
    if (!bot.blockAt(spot)) throw new Error('that is too far away. Use go_to first.')
    const side = NEIGHBOURS.find(n => solid(spot.plus(n)))
    if (!side) throw new Error('nothing is next to that spot to place it against')
    return { spot, against: bot.blockAt(spot.plus(side)) }
  }

  /** Crafts count more of an item from what is carried. Returns what went wrong halfway, if anything. */
  async function make (item, count, check) {
    const nameOf = id => bot.registry.items[id].name
    const recipesOf = name => bot.recipesAll(bot.registry.itemsByName[name].id, null, true).map(recipe => ({
      recipe,
      makes: recipe.result.count,
      needs: Object.fromEntries(recipe.delta.filter(d => d.count < 0).map(d => [nameOf(d.id), -d.count]))
    }))
    const plan = planCraft(item, count, inventory(), recipesOf)
    if (!plan) {
      const batches = r => Math.ceil(count / r.makes)
      const short = shortestList(recipesOf(item).map(r => Object.fromEntries(Object.entries(r.needs).map(([name, n]) => [name, n * batches(r)]))), inventory())
      throw new Error(short ? `missing ${short.join(' and ')}` : `${item} can't be crafted`)
    }
    const table = bot.findBlock({ matching: bot.registry.blocksByName.crafting_table.id, maxDistance: 32 })
    if (plan.steps.some(recipe => recipe.requiresTable)) {
      if (!table) throw new Error(`${item} needs a crafting table and none is within 32 blocks. Craft one if you have none, then place_block it.`)
      const { x, y, z } = table.position
      await bot.pathfinder.goto(new goals.GoalNear(x, y, z, 2))
    }
    for (const recipe of plan.steps) {
      check()
      let problem
      await bot.craft(recipe, 1, recipe.requiresTable ? table : undefined).catch(err => { problem = err.message })
      if (problem) return problem
      // bot.craft returns before the server confirms its last click. Starting another craft
      // right away works from an outdated inventory and hangs.
      await sleep(400)
    }
  }

  const carried = item => bot.inventory.items().find(i => i.name === item)

  /** Crafts until `total` of an item are carried, collecting `source` and setting up a table as needed. */
  async function supply (item, total, source, amount, check, unwanted) {
    const short = () => total - (inventory()[item] ?? 0)
    // Several rounds, because now and then a drop lands out of reach.
    for (let round = 0; short() > 0; round++) {
      const problem = await make(item, short(), check).catch(err => { check(); return err.message })
      if (short() <= 0) return
      if (/needs a crafting table/.test(problem)) {
        await supply('crafting_table', 1, source, () => 1, check)
        const spot = spotBeside(bot.entity, unwanted)
        if (!spot) throw new Error('no room for a crafting table')
        await putDown('crafting_table', spot, bot.blockAt(spot.offset(0, -1, 0)), check)
        continue
      }
      // Only from nature: glass or bricks lying around belong to somebody.
      const { mined, reason } = !source || !(NATURAL.test(source) || /_log$|_ore$/.test(source))
        ? { mined: 0, reason: 'I can only fetch wood, stone and earth myself' }
        : await gather([source], Math.max(1, amount(short())), check)
      if (!mined || round > 6) throw new Error(`${short()} ${item} are still missing. Tried to collect ${source ?? 'wood'}: ${reason}`)
    }
  }

  /** Like goto, but gives up instead of waiting forever for a spot it can't hold, such as in water. */
  async function walkTo (goal) {
    const timer = setTimeout(() => bot.pathfinder.goal === goal && bot.pathfinder.setGoal(null), 20000)
    await bot.pathfinder.goto(goal).finally(() => clearTimeout(timer))
  }

  async function putDown (item, spot, against, check) {
    await walkTo(new goals.GoalPlaceBlock(spot, bot.world, { range: 4, LOS: false }))
    check()
    bot.pathfinder.setGoal(null)
    if (bot.heldItem?.name !== item) await bot.equip(carried(item), 'hand')
    const opens = !NATURAL.test(against.name) && against.name !== item // clicking a chest or table would open it
    if (opens) {
      bot.setControlState('sneak', true)
      await bot.waitForTicks(3)
    }
    try {
      await bot.placeBlock(against, spot.minus(against.position))
    } finally {
      if (opens) bot.setControlState('sneak', false)
    }
  }

  async function gather (names, wanted, check) {
    const unknown = names.filter(name => !bot.registry.blocksByName[name])
    if (unknown.length) throw new Error(`no such block in this version: ${unknown.join(', ')}`)
    const ids = names.map(name => bot.registry.blocksByName[name].id)
    const skipped = new Set()
    let mined = 0
    let reason = `no more within 48 blocks`
    bot.pathfinder.setMovements(gathering)
    while (mined < wanted) {
      check()
      // ponytail: only looks up between blocks, not on the walk there or in other jobs
      const threat = findThreat()
      if (threat) {
        await fightOff(threat, check)
        continue
      }
      const pos = bot.findBlocks({ matching: ids, maxDistance: 48, count: 64 }).find(p => !skipped.has(`${p}`))
      if (!pos) break
      const block = bot.blockAt(pos)
      const tool = bot.pathfinder.bestHarvestTool(block)
      if (block.harvestTools && !block.harvestTools[tool?.type]) {
        reason = `${block.name} needs a better tool than anything in the inventory`
        break
      }
      try {
        await bot.pathfinder.goto(new goals.GoalLookAtBlock(pos, bot.world))
        check()
        if (tool) await bot.equip(tool, 'hand')
        await bot.dig(bot.blockAt(pos))
        mined++
      } catch (err) {
        check()
        skipped.add(`${pos}`)
        continue
      }
      await pickUpDrops(check)
    }
    bot.pathfinder.setMovements(walking)
    return { mined, reason }
  }

  // Trees, water and anything somebody made stay as they are.
  function terrain (x, y, z) {
    const name = bot.blockAt(new Vec3(x, y, z), false)?.name
    if (!name || /water|lava/.test(name)) return OTHER
    return REPLACEABLE.test(name) ? FREE : NATURAL.test(name) ? GROUND : OTHER
  }

  function planBuilding (kind, item, width, length, height, where) {
    const person = ownerEntity()
    let near = (person ?? bot.entity).position
    if (/\d/.test(where)) near = findSpot(where).spot
    else if (person && /cross|\bthere\b/i.test(where)) near = findSpot(where).spot
    else if (person && kind === 'wall') near = near.offset(-Math.sin(person.yaw) * 3, 0, -Math.cos(person.yaw) * 3)
    near = near.floored()
    const people = Object.values(bot.players).map(p => p.entity).filter(e => e && e !== bot.entity).map(e => e.position.floored())
    // A wall goes across the player's view.
    const facingX = person && Math.abs(Math.sin(person.yaw)) > Math.abs(Math.cos(person.yaw))
    const shapes = kind === 'house' ? [[width, length]] : !person ? [[length, 1], [1, length]] : [facingX ? [1, length] : [length, 1]]
    const [best] = shapes.map(([w, l]) => ({ w, l, site: findSite(terrain, near, kind, w, l, height, people) }))
      .filter(s => s.site).sort((a, b) => a.site.score - b.site.score)
    if (!best) throw new Error('there is no open, fairly flat spot big enough within 16 blocks. Move somewhere more open first.')
    const { site, w, l } = best
    const cells = [...site.fill, ...outline(kind, site, w, l, height)].map(c => new Vec3(...c))
    const keep = kind === 'house' ? site.dig : site.dig.filter(d => cells.some(c => c.equals(new Vec3(...d))))
    const facing = site.door ? `, with the entrance facing ${site.door.side}` : ''
    return {
      site,
      w,
      l,
      dig: keep.map(c => new Vec3(...c)),
      cells,
      summary: `built a ${item} ${kind}, ${kind === 'house' ? `${w} by ${l}` : `${length} long`} and ${height} high, at ${site.x} ${site.y} ${site.z}${facing}`
    }
  }

  function planBridge (item, over) {
    const person = ownerEntity()
    const near = (person ?? bot.entity).position.floored()
    const view = person && [-Math.sin(person.yaw), -Math.cos(person.yaw)]
    const ahead = view && (Math.abs(view[0]) > Math.abs(view[1]) ? [Math.sign(view[0]), 0] : [0, Math.sign(view[1])])
    const seen = new Map()
    const look = (x, y, z) => {
      const key = `${x} ${y} ${z}`
      if (!seen.has(key)) seen.set(key, /^(water|seagrass|tall_seagrass|kelp|kelp_plant|bubble_column)$/.test(bot.blockAt(new Vec3(x, y, z), false)?.name) ? LIQUID : terrain(x, y, z))
      return seen.get(key)
    }
    const wet = /water|river|lake|sea|ocean/i.test(over)
    const way = findCrossing(look, near, ahead, wet)
    if (!way) throw new Error(`there is no ${wet ? 'water' : 'water or gap'} of 2 to 40 blocks with solid ground on both sides within 20 blocks. Go to the bank first.`)
    return {
      site: {},
      bank: new Vec3(...way.from).offset(0, 1, 0),
      dig: way.dig.map(c => new Vec3(...c)),
      cells: way.deck.map(c => new Vec3(...c)),
      summary: `built a ${item} bridge, ${way.length} long and 3 wide, from ${way.from.join(' ')} to ${way.to.join(' ')}`
    }
  }

  let unfinished = null // so that the same request after "stop" or running out carries on

  // Over a drop, no jumping down or across.
  function careful (on) {
    walking.maxDropDown = on ? 1 : 4
    walking.allowParkour = !on
    walking.infiniteLiquidDropdownDistance = !on
    walking.liquidCost = on ? 50 : 1
  }

  const build = (kind, item, width, length, height, where) => run(`build_${kind}`, async check => {
    if (!bot.registry.blocksByName[item]) item = bot.inventory.items().find(i => i.name.endsWith(`_${item}`))?.name ?? item
    const type = bot.registry.blocksByName[item]
    if (!type || !bot.registry.itemsByName[item]) throw new Error(`no such block in this version: ${item}`)
    const shapes = bot.registry.blockCollisionShapes?.shapes[[].concat(bot.registry.blockCollisionShapes.blocks[item])[0]]
    if (/sand$|gravel$|_powder$/.test(item) || JSON.stringify(shapes) !== '[[0,0,0,1,1,1]]') throw new Error(`${item} can't be used to build with. Use a full block such as oak_planks or cobblestone.`)
    const key = [kind, item, width, length, height, kind === 'bridge' && where].join()
    if (unfinished?.key !== key) unfinished = { key, ...(kind === 'bridge' ? planBridge(item, where) : planBuilding(kind, item, width, length, height, where)) }
    const work = unfinished
    const missing = () => work.cells.filter(c => bot.blockAt(c)?.name !== item)
    work.todo = missing()

    const wood = item.match(/^(.*)_planks$/)?.[1]
    const source = wood ? `${wood}_log` : item === 'cobblestone' ? 'stone' : item
    const amount = short => wood ? Math.ceil(short / 4) - (inventory()[source] ?? 0) : short
    await supply(item, work.todo.length, source, amount, check).catch(err => { throw new Error(`this needs ${work.todo.length} ${item} and ${err.message}`) })

    if (work.bank) {
      await bot.pathfinder.goto(new goals.GoalNear(work.bank.x, work.bank.y, work.bank.z, 1))
      check()
      careful(true)
    }
    const clear = async pos => {
      check()
      const block = bot.blockAt(pos)
      if (REPLACEABLE.test(block.name)) return
      await walkTo(new goals.GoalLookAtBlock(pos, bot.world))
      check()
      const tool = bot.pathfinder.bestHarvestTool(block)
      if (tool) await bot.equip(tool, 'hand')
      await bot.dig(block)
    }
    // A bridge is cleared from its own deck, not by swimming to the other side.
    if (!work.bank) for (const pos of work.dig) await clear(pos)

    let failures = 0
    while (work.todo.length) {
      check()
      const threat = findThreat()
      if (threat) {
        await fightOff(threat, check)
        continue
      }
      // Lowest layer first, then whatever is closest and has something to hold on to.
      const ready = work.todo.filter(c => NEIGHBOURS.some(n => solid(c.plus(n))))
      const lowest = Math.min(...ready.map(c => c.y))
      const next = ready.filter(c => c.y === lowest).sort((a, b) => a.distanceTo(bot.entity.position) - b.distanceTo(bot.entity.position))[Math.min(failures, ready.filter(c => c.y === lowest).length - 1)]
      try {
        if (!next) throw new Error('nothing to place the next block against')
        if (work.bank) for (const pos of work.dig.filter(d => d.x === next.x && d.z === next.z)) await clear(pos)
        const side = NEIGHBOURS.find(n => solid(next.plus(n)))
        await putDown(item, next, bot.blockAt(next.plus(side)), check)
        work.todo = work.todo.filter(c => c !== next)
        failures = 0
        if (!work.todo.length) {
          await sleep(600) // the server may still take a block back
          work.todo = missing()
        }
      } catch (err) {
        check()
        if (++failures > 6) throw new Error(`got stuck with ${work.todo.length} blocks to go: ${err.message}`)
        await sleep(500)
      }
    }
    if (work.bank) for (const pos of work.dig) await clear(pos)
    careful(false)
    const extras = work.site.door ? await furnish(work, item, check) : ''
    unfinished = null
    return work.summary + extras
  })

  /** Puts in windows, torches and the door. What can't be had is left out and said so. */
  async function furnish ({ site, w, l }, item, check) {
    const { door, y } = site
    const { windows, torches } = furniture(site, w, l)
    const outside = new Vec3(door.x + door.ox, y, door.z + door.oz)
    const inTheHouse = p => p.x >= site.x - 1 && p.x <= site.x + w && p.z >= site.z - 1 && p.z <= site.z + l
    const goOutside = () => bot.pathfinder.goto(new goals.GoalBlock(outside.x, outside.y, outside.z))
    await goOutside().catch(check)

    const logs = bot.registry.blocksArray.filter(b => /_log$/.test(b.name) && !/^stripped/.test(b.name)).map(b => b.id)
    const wood = [item, ...bot.inventory.items().map(i => i.name), bot.findBlock({ matching: logs, maxDistance: 48 })?.name]
      .map(name => name?.match(/^(.*)_(planks|log)$/)?.[1]).find(name => bot.registry.itemsByName[`${name}_door`])
    const wooden = kind => { if (wood) return `${wood}_${kind}`; throw new Error('no wood nearby') }
    const get = (name, count) => supply(name, count, wood && `${wood}_log`, () => 2, check, inTheHouse)
    const having = (pattern, count) => Object.entries(inventory()).find(([name, n]) => pattern.test(name) && n >= count)?.[0]
    const put = async (name, spot, against) => {
      for (let tries = 1; free(spot); tries++) {
        check()
        try {
          await putDown(name, spot, bot.blockAt(against), check)
          await sleep(300) // the server may still take it back
        } catch (err) {
          check()
          if (tries > 3) throw err
          await sleep(500)
        }
      }
    }

    const added = []
    const left = []
    const part = async (label, work) => {
      try {
        added.push(await work())
      } catch (err) {
        check()
        left.push(`${label} (${err.message})`)
      }
    }
    await part('windows', async () => {
      const spots = windows.map(c => new Vec3(...c)).filter(free)
      const glass = having(/glass(_pane)?$/, spots.length)
      const name = glass ?? wooden('fence')
      if (spots.length) await get(name, spots.length)
      for (const spot of spots) await put(name, spot, spot.offset(0, -1, 0))
      return `${windows.length} windows${glass || !spots.length ? '' : ' with wooden bars, as I carry no glass'}`
    })
    await part('torches', async () => {
      const spots = torches.map(t => ({ spot: new Vec3(...t.spot), wall: new Vec3(...t.wall) })).filter(t => free(t.spot))
      if ((inventory().torch ?? 0) < spots.length && !having(/^(char)?coal$/, 1)) {
        if (!having(/_pickaxe$/, 1)) await get('wooden_pickaxe', 1)
        const { mined, reason } = await gather(['coal_ore', 'deepslate_coal_ore'], 1, check)
        if (!mined) throw new Error(`no coal: ${reason}`)
      }
      if (spots.length) await get('torch', spots.length)
      for (const { spot, wall } of spots) await put('torch', spot, wall)
      return `${torches.length} torches`
    })
    await part('door', async () => {
      const spot = new Vec3(door.x, y, door.z)
      if (!free(spot)) return 'a door'
      const name = having(/(?<!iron)_door$/, 1) ?? wooden('door')
      await get(name, 1)
      await goOutside() // a door faces the way the one placing it looks
      await bot.lookAt(spot.offset(0.5, 0, 0.5), true)
      await bot.waitForTicks(5)
      await put(name, spot, spot.offset(0, -1, 0))
      return 'a door'
    })
    return `${added.length ? `. It has ${added.join(', ')}` : ''}${left.length ? `. Left out: ${left.join('; ')}` : ''}`
  }

  async function pickUpDrops (check) {
    await sleep(400)
    const drops = Object.values(bot.entities).filter(e => e.name === 'item' && distance(e) < 7)
    for (const drop of drops) {
      check()
      if (!drop.isValid) continue
      const { x, y, z } = drop.position
      await bot.pathfinder.goto(new goals.GoalNear(x, y, z, 0.5)).catch(() => {})
    }
  }

  function inventory () {
    const held = {}
    for (const item of bot.inventory.items()) held[item.name] = (held[item.name] ?? 0) + item.count
    return held
  }

  function findThreat () {
    const guarded = [bot.entity, ownerEntity()].filter(Boolean)
    return Object.values(bot.entities).find(e => isHostile(e) && !unreachable.has(e.id) &&
      !NEVER_PICK_A_FIGHT.has(e.name) && guarded.some(g => g.position.distanceTo(e.position) < 7))
  }

  async function fightOff (threat, check) {
    if (!await fight(threat, check, 10000)) unreachable.add(threat.id)
  }

  // Reflexes run in plain code because a model reply is too slow for a fight.
  async function reflexes () {
    if (reflexBusy || job || !bot.entity) return
    reflexBusy = true
    try {
      if (bot.food < 15) {
        const food = bot.inventory.items().find(i => bot.registry.foodsByName[i.name] && !BAD_FOOD.has(i.name))
        if (food) {
          await bot.equip(food, 'hand')
          await bot.consume()
        }
      }
      const threat = findThreat()
      if (threat) {
        await fightOff(threat, () => { if (job) throw new Error('interrupted') })
        if (!job) resumeFollowing()
      } else if (following && !bot.pathfinder.goal) {
        resumeFollowing() // the player came back into view or respawned
      }
    } catch (err) {
      if (err.message !== 'interrupted') console.error('reflex:', err.message)
    } finally {
      reflexBusy = false
    }
  }
  const timer = setInterval(reflexes, 500)
  const doorTimer = setInterval(() => openedDoor && closeDoor().catch(() => {}), 100)
  bot.once('end', () => { clearInterval(timer); clearInterval(doorTimer) })

  const tools = {
    async look_around () {
      const found = {}
      const ids = bot.registry.blocksArray.filter(b => LANDMARKS.test(b.name)).map(b => b.id)
      for (const pos of bot.findBlocks({ matching: ids, maxDistance: 32, count: 400 })) {
        const { name } = bot.blockAt(pos)
        const d = Math.round(bot.entity.position.distanceTo(pos))
        found[name] ??= { count: 0, nearest: d, at: `${pos.x} ${pos.y} ${pos.z}` }
        found[name].count++
        if (d < found[name].nearest) Object.assign(found[name], { nearest: d, at: `${pos.x} ${pos.y} ${pos.z}` })
      }
      return JSON.stringify(found)
    },

    async follow_player () {
      requireOwner()
      stop()
      following = true
      resumeFollowing()
      return `Following ${owner} and fighting off mobs that come close.`
    },

    async stop () {
      stop()
      return 'Stopped. Standing still.'
    },

    go_to: ({ x, y, z }) => run('go_to', async () => {
      if (![x, y, z].every(Number.isFinite)) throw new Error('coordinates must be numbers')
      await bot.pathfinder.goto(new goals.GoalNear(x, y, z, 1))
      return 'arrived'
    }),

    collect_blocks: ({ blocks, count }) => run('collect_blocks', async check => {
      const wanted = clamp(count, 1, 64)
      const { mined, reason } = await gather([].concat(blocks), wanted, check)
      return mined < wanted ? `mined ${mined} of ${wanted}: ${reason}` : `mined ${mined}`
    }),

    craft_item: ({ item, count }) => run('craft_item', async check => {
      const type = bot.registry.itemsByName[item]
      if (!type) throw new Error(`no such item in this version: ${item}`)
      const before = bot.inventory.count(type.id, null)
      const problem = await make(item, clamp(count, 1, 64), check)
      const made = bot.inventory.count(type.id, null) - before
      if (made <= 0) throw new Error(problem ?? 'the server did not accept the craft')
      return `crafted ${made} ${item}${problem ? `, then ran into a problem: ${problem}` : ''}`
    }),

    place_block: ({ item, where }) => run('place_block', async check => {
      if (!bot.registry.itemsByName[item] || !bot.registry.blocksByName[item]) throw new Error(`${item} is not a block that can be placed`)
      if (!carried(item)) throw new Error(`no ${item} in the inventory`)
      const { spot, against } = findSpot(where)
      const at = `${spot.x} ${spot.y} ${spot.z}`
      if (!free(spot)) throw new Error(`${bot.blockAt(spot).name} is already at ${at}`)
      await putDown(item, spot, against, check)
      return `placed ${item} at ${at}`
    }),

    build_wall: ({ block, length, height, where }) =>
      build('wall', block, 1, clamp(length, 2, 20), clamp(height, 1, 5), where),

    build_house: ({ block, width, length, height, where }) =>
      build('house', block, clamp(width, 4, 9), clamp(length, 4, 9), clamp(height, 3, 4), where),

    build_bridge: ({ block, over }) => build('bridge', block, 0, 0, 0, over),

    attack_mob: ({ mob }) => run('attack_mob', async check => {
      const target = bot.nearestEntity(e => e.type !== 'player' && e.name === mob && distance(e) < 32)
      if (!target) throw new Error(`no ${mob} within 32 blocks`)
      const won = await fight(target, check, 45000)
      if (won) await pickUpDrops(check)
      return won ? `the ${mob} is gone` : `could not reach or beat the ${mob}`
    }),

    give_item: ({ item, count }) => run('give_item', async check => {
      const type = bot.registry.itemsByName[item]
      const have = type ? bot.inventory.count(type.id, null) : 0
      if (!have) throw new Error(`no ${item} in the inventory`)
      await bot.pathfinder.goto(new goals.GoalFollow(requireOwner(), 2))
      check()
      bot.pathfinder.setGoal(null) // it would keep turning the head
      await bot.lookAt(requireOwner().position.offset(0, 1, 0), true)
      await bot.waitForTicks(5) // the server throws in the direction it last heard about
      const amount = Math.min(have, clamp(count, 1, 2304))
      let taken = false
      const onCollect = (collector, drop) => { if (collector === ownerEntity() && drop.getDroppedItem?.()?.type === type.id) taken = true }
      bot.on('playerCollect', onCollect)
      try {
        await bot.toss(type.id, null, amount)
        for (let i = 0; i < 30 && !taken; i++) await sleep(100)
      } finally {
        bot.off('playerCollect', onCollect)
      }
      return taken ? `gave ${amount} ${item}` : `dropped ${amount} ${item} next to ${owner}, not picked up yet`
    })
  }

  /** Short snapshot sent to Claude with every message. */
  function describe () {
    const nearby = {}
    for (const e of Object.values(bot.entities)) {
      if (e === bot.entity || e.name === 'item' || distance(e) > 24) continue
      const name = e.username ?? e.name ?? 'unknown'
      nearby[name] = Math.min(nearby[name] ?? Infinity, Math.round(distance(e)))
    }
    const pos = p => p && `${Math.floor(p.x)} ${Math.floor(p.y)} ${Math.floor(p.z)}`
    return JSON.stringify({
      health: `${Math.round(bot.health)}/20`,
      food: `${bot.food}/20`,
      position: pos(bot.entity.position),
      player_position: pos(ownerEntity()?.position) ?? 'out of sight',
      time: bot.time.isDay ? 'day' : 'night',
      doing: job?.name ?? (following ? 'following the player' : 'standing still'),
      inventory: inventory(),
      nearby_with_distance: nearby
    })
  }

  return { tools, stop, describe }
}
