# Minecraft companion

**A teammate for Minecraft Java Edition that you talk to, and that runs entirely on your own PC.** Say "build a bridge over
the river" and it finds the river, chops the wood, lays the deck and tells you when it's done. The language model, speech
recognition and voice all run locally, on a laptop with 4 GB of video memory. No account or API key is needed.

![The bot laying a bridge across a river, block by block](docs/bridge.gif)

- [What you can ask it](#what-you-can-ask-it)
- [How it works](#how-it-works): [a small model](#making-a-small-model-reliable), [building](#building), [god mode](#god-mode), [learning](#learning), [voice](#voice)
- [Run it](#run-it)
- [Tests](#tests)
- [What it doesn't do yet](#what-it-doesnt-do-yet)
- [Where things are](#where-things-are)

## What you can ask it

| Say | What happens |
| --- | --- |
| "Get me some wood", "Make a stone pickaxe" | It finds, mines and crafts, including the planks and sticks in between |
| "Follow me", "Come here", "Stop" | It walks with you, opens and closes doors, and stops at once |
| "Build a house here", "Put up a wall over there" | It levels the spot and builds. Houses get a door, windows and torches |
| "Build a bridge over the river" | It crosses the nearest water or gap, 2 to 40 blocks wide |
| "Kill that zombie", "Give me the iron sword" | It hunts one mob, or walks over and hands you the item |
| "From now on build my houses out of cobblestone" | It remembers, also after a restart |
| "Make it daytime", "Turn on keep inventory" | It changes the world, after you [unlock](#god-mode) it with a passcode |

It also defends both of you and eats when it's hungry, without being asked.

![A house the bot built beside a lake](docs/house.jpg)

## How it works

```mermaid
flowchart LR
  V["Your voice<br/>hold V"] --> W["Whisper"] --> H
  C["Game chat"] --> H["index.js<br/>stop, unlock, queue"]
  H --> M["Qwen 3.5 4B<br/>picks one of 16 tools"]
  M --> A["actions.js<br/>walk, mine, craft, build, fight"]
  A <--> S[("Minecraft server")]
  A -- "how the job ended" --> H
  N[("notes.txt<br/>what it learned")] --> H
  M -- "short reply" --> T["Pocket TTS<br/>and game chat"]
```

The bot joins the server as a normal player through [Mineflayer](https://github.com/PrismarineJS/mineflayer). The model reads
a short snapshot of the world and your message, then picks a tool. Everything after that is ordinary code.

### Making a small model reliable

A 4-billion-parameter model understands "put up a low wall over there", but it miscounts planks, repeats itself and says it is
finished when it isn't. So it only decides **what** you want, and code decides **how**:

- **No arithmetic in the model.** It asks for a pickaxe. `craft_item` works out the logs, planks and sticks.
- **Few, simple tools.** Every argument is required, and numbers sent as text are repaired before use.
- **The turn ends in code.** Once a job has started, the reply is "On it." and nothing more can be called.
- **Failures come back in words** the model can act on, such as "this needs 68 oak_planks and 68 are still missing".
- **Reflexes skip the model.** Fighting, eating and "stop" run in plain code, because a reply takes seconds.

### Building

- **Houses and walls** go on the flattest open spot near you. The bot lays them lowest layer first, and only against a block that
  already holds. If you say "stop", asking again finishes the same building.
- **Bridges** search all four directions, preferring the way you look, for the nearest gap with ground on both sides. "River" means
  water, so a closer dry ditch is skipped. While building, the bot avoids drops and water, and clears overhanging earth from the deck.
- **Doors** needed a fix of their own: the path finder aims at the top edge of a wooden door, so the bot corrects the path point,
  opens the door, and closes it once it is through.

### God mode

The bot can run server commands, but only after you type `unlock` and your passcode in its window.

- The passcode is checked in code. It is never logged and never shown to the model.
- Five wrong tries block it for five minutes. It locks again on `lock`, after a restart and when you leave the game.
- Only 22 world commands are allowed, such as time, weather, give and teleport. Stopping the server, banning and making operators are not.
- Commands that are hard to undo, such as `kill` or `fill`, wait for you to say "yes".
- Chat replies can't turn into commands, because leading slashes are removed from everything the model writes.

### Learning

Lasting wishes, corrections, names and places are saved as one sentence per line in `notes.txt`, which you can read and edit. A new
wish replaces the one it corrects. Small models like to save everything, so code refuses plain questions and one-time requests.

### Voice

Hold **V** in the game to talk. [faster-whisper](https://github.com/SYSTRAN/faster-whisper) turns it into text and
[Pocket TTS](https://github.com/kyutai-labs/pocket-tts) speaks the answer. The key only works while Minecraft is the front window,
and pressing it interrupts the bot. Without voice, everything works through chat.

## Run it

You need Windows, [Node.js](https://nodejs.org) 22.9 or newer, [Java 21](https://adoptium.net), [Ollama](https://ollama.com) and
your own copy of Minecraft: Java Edition. For voice you also need Python 3.12.

**1. The bot**

```powershell
git clone https://github.com/tejeshwarv16/minecraft-companion.git
cd minecraft-companion
npm ci
copy .env.example .env
ollama pull qwen3.5:4b
```

**2. A server**, in a folder called `minecraft-server` next to `minecraft-companion`

1. Download the 1.21.11 `server.jar` from [minecraft.net](https://www.minecraft.net/en-us/download/server) into it.
2. Add a `start.cmd` with these lines:

   ```bat
   cd /d "%~dp0"
   java -Xmx2G -jar server.jar nogui
   ```

3. Run it once, then read the EULA and accept it in `eula.txt`.
4. Set these in `server.properties`. The bot has no Minecraft account, so the server has to be in offline mode. The second line
   keeps it reachable from this PC only. **Change both together**, because in offline mode anyone who can connect can use any name.

   ```properties
   online-mode=false
   server-ip=127.0.0.1
   op-permission-level=2
   ```

**3. Voice, if you want it.** The last line downloads the models once, about 360 MB. Otherwise set `VOICE=off` in `.env`.

```powershell
py -3.12 -m venv .venv
.venv\Scripts\pip install -r requirements.txt
.venv\Scripts\python -c "from faster_whisper import WhisperModel; from pocket_tts import TTSModel; WhisperModel('base.en'); TTSModel.load_model().get_state_for_audio_prompt('michael')"
```

**4. Play.** Double-click `play.cmd`. It starts Ollama, the server and the bot, and brings the bot back if the connection drops. In
Minecraft 1.21.11, choose Multiplayer → Direct Connection → `localhost`. The first player who joins becomes the bot's player.

**God mode, if you want it.** Set `GOD_PASSCODE` in `.env`, and type `op Claude` in the server window (or your `BOT_NAME`).

All settings are explained in [`.env.example`](.env.example). `MODEL=claude-opus-5-6` with an API key runs the conversation on
Claude over the internet instead of the local model.

## Tests

```powershell
npm test
```

This checks the logic that needs no server: crafting plans, building sites and river crossings, which commands are allowed, what is worth
remembering, and that a chat message can never become a command.

The behaviour was also checked on real 1.21.11 servers: mining, crafting, fighting, doors, houses on uneven ground, stopping halfway,
bridges over five natural rivers and ponds, god mode, and coming back after the server went down.

## What it doesn't do yet

- **It has one player.** Others can't give it commands, and it doesn't learn from them.
- **It builds simple things.** Box houses without a floor, straight walls, and flat bridges without railings. No towers or castles.
- **It can misread a request.** One wish per sentence works best.
- **Voice is only tested with generated speech** so far, not with a real microphone in the middle of a game. It is Windows only.
- **Memory is tight.** The game, the server, the model and voice share one PC.
- **It can die** and lose what it carries.

## Where things are

| File | What it does |
| --- | --- |
| `index.js` | Joins the server, takes your messages, runs the conversation |
| `local.js`, `claude.js` | The model: Qwen through Ollama, or Claude |
| `actions.js` | Everything it does in the world |
| `build.js` | Finds building sites and crossings, plans walls, houses and bridges |
| `god.js` | The passcode and the allowed commands |
| `notes.js` | What it learned |
| `voice.py` | Listening and speaking |
| `play.cmd` | Starts everything |

---

Not an official Minecraft product. Not approved by or associated with Mojang or Microsoft. The pictures show the bot in a browser
viewer, [prismarine-viewer](https://github.com/PrismarineJS/prismarine-viewer), not in the game itself.
