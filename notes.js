// What the bot has learned about its player: one plain sentence per line in notes.txt, which can
// also be read and edited by hand.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'

const MAX_NOTES = 40 // more would crowd the model's small context

// Wishes, corrections and facts that still matter tomorrow.
const LASTING = /\b(always|never|from now on|next time|every time|prefer|favou?rite|i (?:really )?(?:like|love|hate|dislike|want you to)|i (?:don'?t|do not) (?:like|want)|call me|my (?:name|base|house|home|farm|mine)|remember|instead|i meant|i said|not that|that'?s wrong|you should(?:n'?t| not)?)\b|^\W*no\b/i
export const soundsLasting = message => LASTING.test(message)

/** Small models also like to save plain questions, and one-time requests they have just carried out. */
export const worthSaving = (message, acted) => soundsLasting(message) || !(acted || /\?\W*$/.test(message))

const words = text => new Set(text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [])

/** The saved note that shares most words with the given text, if it is close enough. */
export function closest (text, notes) {
  const wanted = words(text)
  const score = note => { const has = words(note); return [...wanted].filter(w => has.has(w)).length / (Math.min(wanted.size, has.size) || 1) }
  const best = notes.map((note, i) => [score(note), i]).sort((a, b) => b[0] - a[0])[0]
  return best?.[0] >= 0.5 ? best[1] : -1
}

export function createNotes (file) {
  const read = () => existsSync(file) ? readFileSync(file, 'utf8').split(/\r?\n/).map(l => l.trim()).filter(Boolean) : []
  const write = notes => writeFileSync(file, notes.slice(-MAX_NOTES).map(n => n + '\n').join(''))
  const tidy = text => String(text).replace(/\s+/g, ' ').trim().slice(0, 200)

  function add (note) {
    const notes = read()
    if (!notes.includes(tidy(note))) write([...notes, tidy(note)])
  }

  return {
    read,
    add,
    tools: {
      async remember ({ note, replaces }) {
        const notes = read()
        const old = /^\W*(none|no|nothing|0)?\W*$/i.test(replaces) ? -1 : closest(replaces, notes)
        if (old >= 0) write(notes.filter((_, i) => i !== old))
        add(note)
        return `remembered${old >= 0 ? `, instead of "${notes[old]}"` : ''}`
      },
      async forget ({ note }) {
        const notes = read()
        const old = closest(note, notes)
        if (old < 0) throw new Error('there is no such note')
        write(notes.filter((_, i) => i !== old))
        return `forgot "${notes[old]}"`
      }
    }
  }
}
