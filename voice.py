"""Push-to-talk ears and a voice for the bot. Started by index.js.

Hold the talk key while Minecraft is the front window. What you said goes to stdout as one JSON
line; every JSON line on stdin is spoken. Whisper listens and Pocket TTS speaks, both on this PC.
"""
import ctypes
import json
import os
import queue
import sys
import threading
import time

os.environ["HF_HUB_OFFLINE"] = "1"  # use the downloaded models only, never the network

import numpy as np
import sounddevice as sd
from faster_whisper import WhisperModel
from pocket_tts import TTSModel

RATE = 16000
VOICE = os.environ.get("VOICE_NAME", "michael")
KEY = os.environ.get("TALK_KEY", "V").upper()
WORDS = "Minecraft: oak log, cobblestone, crafting table, pickaxe, creeper, zombie, diamond, iron ore, furnace, follow me, stop."

user32 = ctypes.windll.user32
user32.GetForegroundWindow.restype = ctypes.c_void_p
user32.GetWindowTextW.argtypes = user32.GetClassNameW.argtypes = [ctypes.c_void_p, ctypes.c_wchar_p, ctypes.c_int]


def log(*args):
    print(*args, file=sys.stderr, flush=True)


def in_game():
    # The title alone would also match a browser tab about Minecraft. GLFW30 is the window class
    # Java Edition uses, and browsers and other apps don't.
    window = user32.GetForegroundWindow()
    title, kind = ctypes.create_unicode_buffer(256), ctypes.create_unicode_buffer(256)
    user32.GetWindowTextW(window, title, 256)
    user32.GetClassNameW(window, kind, 256)
    return kind.value == "GLFW30" and title.value.startswith("Minecraft")


def talking():
    return bool(user32.GetAsyncKeyState(ord(KEY)) & 0x8000) and in_game()


def record():
    chunks = []
    with sd.InputStream(samplerate=RATE, channels=1, dtype="float32", callback=lambda data, *_: chunks.append(data.copy())):
        started = time.monotonic()
        while talking() and time.monotonic() - started < 30:
            time.sleep(0.02)
        time.sleep(0.15)  # keep the end of the last word
    return np.concatenate(chunks)[:, 0] if chunks else np.zeros(0, "float32")


def transcribe(model, audio):
    # A tap of the key, or silence, would make Whisper invent words.
    if len(audio) < RATE * 0.4 or np.abs(audio).max() < 0.01:
        return ""
    segments, _ = model.transcribe(audio, language="en", beam_size=1, vad_filter=True, initial_prompt=WORDS)
    return " ".join(s.text.strip() for s in segments).strip()


def speaker(lines, tts, voice):
    while True:
        text = lines.get()
        stop = threading.Event()
        try:
            with sd.OutputStream(samplerate=tts.sample_rate, channels=1, dtype="float32") as out:
                for chunk in tts.generate_audio_stream(voice, text, stop=stop):
                    if talking():  # let the player interrupt
                        stop.set()
                        out.abort()
                        break
                    out.write(chunk.numpy().astype("float32").reshape(-1, 1))
        except Exception as err:
            log(f"Could not speak ({type(err).__name__}: {err}). The reply is still in the game chat.")


def read_stdin(lines):
    for line in sys.stdin:
        lines.put(json.loads(line))
    os._exit(0)  # the bot has gone


def main():
    if len(KEY) != 1 or not KEY.isalnum():
        sys.exit("TALK_KEY must be one letter or digit")
    sys.stdin.reconfigure(encoding="utf-8")
    lines = queue.Queue()
    threading.Thread(target=read_stdin, args=(lines,), daemon=True).start()
    model = WhisperModel("base.en", device="cpu", compute_type="int8", cpu_threads=4)
    tts = TTSModel.load_model()
    voice = tts.get_state_for_audio_prompt(VOICE)
    threading.Thread(target=speaker, args=(lines, tts, voice), daemon=True).start()
    log(f"Voice ready. Hold {KEY} in Minecraft to talk.")
    while True:
        if talking():
            try:
                text = transcribe(model, record())
            except sd.PortAudioError as err:
                log(f"Microphone problem: {err}")
                time.sleep(2)
                continue
            if text:
                print(json.dumps({"heard": text}), flush=True)
        time.sleep(0.02)


if __name__ == "__main__":
    main()
