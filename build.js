// Where to build and which blocks go where. Pure geometry; actions.js does the walking and placing.
export const FREE = 0 // air, grass and the like
export const NATURAL = 1 // ground that may be dug away
export const OTHER = 2 // someone's build, a tree trunk, water, or not loaded

/** Cells of a wall (width or length 1) or of a house with a flat roof and holes for the door and windows, bottom up. */
export function outline (kind, { x, y, z, door }, width, length, height) {
  const cells = []
  const holes = new Set(door ? furniture({ x, y, z, door }, width, length).windows.map(String) : [])
  for (let dy = 0; dy < height + (kind === 'house' ? 1 : 0); dy++) {
    for (let dx = 0; dx < width; dx++) {
      for (let dz = 0; dz < length; dz++) {
        const edge = dx === 0 || dz === 0 || dx === width - 1 || dz === length - 1
        const opening = holes.has(String([x + dx, y + dy, z + dz])) || (door && dy < 2 && x + dx === door.x && z + dz === door.z)
        if ((edge || dy === height) && !opening) cells.push([x + dx, y + dy, z + dz])
      }
    }
  }
  return cells
}

/**
 * The nearest reasonably flat spot around `near`. look(x, y, z) gives FREE, NATURAL or OTHER.
 * Small bumps are dug away and holes one block deep are filled, which counts against a spot.
 */
export function findSite (look, near, kind, width, length, height, people = [], reach = 16) {
  const seen = new Map()
  const at = (x, y, z) => {
    const key = ((x - near.x + 64) * 128 + z - near.z + 64) * 64 + y - near.y + 32
    let what = seen.get(key)
    if (what === undefined) seen.set(key, what = look(x, y, z))
    return what
  }
  const top = height + (kind === 'house' ? 1 : 0)
  let best = null
  for (let ox = -reach; ox <= reach; ox++) {
    for (let oz = -reach; oz <= reach; oz++) {
      for (let oy = -4; oy <= 4; oy++) {
        const away = Math.hypot(ox, oz) + Math.abs(oy)
        if (best && away >= best.score) continue
        const x = near.x + ox - (width >> 1)
        const y = near.y + oy
        const z = near.z + oz - (length >> 1)
        const inside = p => p.x >= x && p.x < x + width && p.z >= z && p.z < z + length
        if (people.some(inside)) continue
        const site = survey(at, x, y, z, width, length, top)
        if (!site) continue
        const score = away + (site.dig.length + site.fill.length) * 0.7
        if (best && score >= best.score) continue
        const door = kind === 'house' ? doorway(at, near, x, y, z, width, length) : null
        if (kind === 'house' && !door) continue
        best = { x, y, z, door, score, ...site }
      }
    }
  }
  return best
}

function survey (at, x, y, z, width, length, top) {
  const dig = []
  const fill = []
  for (let cx = x; cx < x + width; cx++) {
    for (let cz = z; cz < z + length; cz++) {
      const ground = at(cx, y - 1, cz)
      if (ground === OTHER || (ground === FREE && at(cx, y - 2, cz) !== NATURAL)) return null
      if (ground === FREE) fill.push([cx, y - 1, cz])
      for (let cy = y + top - 1; cy >= y; cy--) {
        const what = at(cx, cy, cz)
        if (what === OTHER) return null
        if (what === NATURAL) dig.push([cx, cy, cz])
      }
      if (dig.length + fill.length > width * length) return null
    }
  }
  return { dig, fill }
}

function sides (x, z, width, length) {
  const mx = x + (width >> 1)
  const mz = z + (length >> 1)
  return [
    { x: mx, z, side: 'north', ox: 0, oz: -1 },
    { x: mx, z: z + length - 1, side: 'south', ox: 0, oz: 1 },
    { x, z: mz, side: 'west', ox: -1, oz: 0 },
    { x: x + width - 1, z: mz, side: 'east', ox: 1, oz: 0 }
  ]
}

/** A window in every wall without the door, two torches inside and one outside above the door. */
export function furniture ({ x, y, z, door }, width, length) {
  const walls = sides(x, z, width, length).filter(w => w.side !== door.side)
  return {
    windows: walls.map(w => [w.x, y + 1, w.z]),
    torches: [
      ...walls.filter(w => !w.ox !== !door.ox).map(w => ({ spot: [w.x - w.ox, y + 2, w.z - w.oz], wall: [w.x, y + 2, w.z] })),
      { spot: [door.x + door.ox, y + 2, door.z + door.oz], wall: [door.x, y + 2, door.z] }
    ]
  }
}

/** The middle of the side closest to `near` that can be walked out of. */
function doorway (at, near, x, y, z, width, length) {
  return sides(x, z, width, length)
    .filter(d => at(d.x + d.ox, y, d.z + d.oz) === FREE && at(d.x + d.ox, y + 1, d.z + d.oz) === FREE && at(d.x + d.ox, y - 1, d.z + d.oz) === NATURAL)
    .sort((a, b) => Math.hypot(a.x - near.x, a.z - near.z) - Math.hypot(b.x - near.x, b.z - near.z))[0]
}

export const LIQUID = 3 // water; only bridges care, everything else treats it as OTHER

/**
 * The nearest gap or water with ground on both sides, crossed in a straight line. ahead is the
 * direction the player looks, if there is one; wet skips dry gaps. Returns the deck cells, and what to dig for headroom.
 */
export function findCrossing (look, near, ahead, wet = false, width = 3, reach = 20, longest = 40) {
  const open = (x, y, z) => { const what = look(x, y, z); return what === FREE || what === NATURAL }
  let best = null
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    const turned = ahead && (ahead[0] !== dx || ahead[1] !== dz) ? 12 : 0
    for (let aside = -8; aside <= 8; aside++) {
      for (let y = near.y - 3; y <= near.y + 1; y++) { // the height of the deck, level with the ground here
        // Row i of the crossing, as its cells next to each other.
        const row = i => Array.from({ length: width }, (_, k) => [near.x + dx * i + dz * (aside + k - (width >> 1)), y, near.z + dz * i + dx * (aside + k - (width >> 1))])
        // The middle decides; natural banks are rarely even over the whole width.
        const middle = width >> 1
        const ground = (cells, up = 0) => { const [x, , z] = cells[middle]; return look(x, y + up, z) === NATURAL && look(x, y + up + 1, z) === FREE && look(x, y + up + 2, z) === FREE }
        const isGap = ([x, , z]) => { const what = look(x, y, z); return what === LIQUID || (what === FREE && look(x, y - 1, z) !== NATURAL) }
        for (let i = 0; i <= reach; i++) {
          const away = i + Math.abs(aside) + Math.abs(y - near.y + 1) + turned
          if (best && away >= best.score) break
          if (!ground(row(i)) || !isGap(row(i + 1)[middle])) continue
          const deck = []
          const dig = []
          let water = false
          for (let j = i + 1; j <= i + longest + 1; j++) {
            const cells = row(j)
            // Land on level ground, one step up or one step down.
            if (j > i + 1 && (ground(cells) || ground(cells, 1) || ground(cells, -1))) {
              if (wet && !water) break
              const score = away + (j - i) * 0.5 + dig.length
              if (j - i > 2 && (!best || score < best.score)) best = { score, deck, dig, length: j - i - 1, from: row(i)[middle], to: cells[middle] }
              break
            }
            if (cells.some(([x, , z]) => look(x, y, z) === OTHER || ![1, 2].every(up => open(x, y + up, z)))) break
            for (const [x, , z] of cells) {
              if (look(x, y, z) !== NATURAL) deck.push([x, y, z])
              // A bridge usually passes above the water, so look further down too.
              for (let down = 0; down <= 8 && !water && look(x, y - down, z) !== NATURAL; down++) water = look(x, y - down, z) === LIQUID
              for (const up of [2, 1]) if (look(x, y + up, z) === NATURAL) dig.push([x, y + up, z])
            }
          }
          if (!wet || water) break // only the first gap on each line
        }
      }
    }
  }
  return best
}
