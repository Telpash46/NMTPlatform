"""Генерує озвучку попередження про порушення (вихід з повноекранного режиму).

Результат:
  public/audio/cheat-warning.mp3        — загальна фраза без номера
  public/audio/cheat-warning/<N>.mp3    — з номером місця («Місце номер N»), N = 1..MAX (типово 100)
Потрібен пакет edge-tts (pip install edge-tts) та інтернет.
Після перегенерації змініть CHEAT_WARNING_AUDIO_VERSION у public/js/test.js (кеш браузера).

Запуск: python scripts/generate_cheat_warning_audio.py [MAX]
"""
import asyncio
import os
import sys

import edge_tts

VOICE = "uk-UA-OstapNeural"
RATE = "+30%"
BASE_TEXT = "Увага! Зафіксовано порушення."
AUDIO_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "public", "audio")
OUT_DIR = os.path.join(AUDIO_DIR, "cheat-warning")


async def make(text, path, sem):
    async with sem:
        for attempt in range(3):
            try:
                await edge_tts.Communicate(text, VOICE, rate=RATE).save(path)
                return
            except Exception:
                if attempt == 2:
                    raise
                await asyncio.sleep(2)


async def main():
    max_n = int(sys.argv[1]) if len(sys.argv) > 1 else 100
    os.makedirs(OUT_DIR, exist_ok=True)
    sem = asyncio.Semaphore(4)
    jobs = [make(BASE_TEXT, os.path.join(AUDIO_DIR, "cheat-warning.mp3"), sem)]
    jobs += [
        make(f"{BASE_TEXT} Місце номер {n}.", os.path.join(OUT_DIR, f"{n}.mp3"), sem)
        for n in range(1, max_n + 1)
    ]
    await asyncio.gather(*jobs)
    print(f"done: {max_n} numbered files + base")


asyncio.run(main())
