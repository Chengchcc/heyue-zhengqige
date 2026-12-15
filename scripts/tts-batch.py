#!/usr/bin/env python3
"""
High-concurrency batch edge-tts synthesizer for tts-review.ts.

Reads a JSON array of jobs from stdin:
  [{"key": "...", "voice": "...", "text": "...", "mp3Path": "...", "metaPath": "..."}]
Synthesizes missing turns concurrently in one event loop, computes exact MPEG
frame duration (0ms error vs ffprobe), atomically writes .mp3 + .json metadata,
and emits one NDJSON progress line per finished job to stdout.
"""

import asyncio
import json
import os
import random
import sys
import edge_tts

BITRATES_V1 = (0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0)
BITRATES_V2 = (0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0)
SRATES = {
    3: (44100, 48000, 32000),
    2: (22050, 24000, 16000),
    0: (11025, 12000, 8000),
}


def mp3_duration_ms(data: bytes) -> int:
    i = 0
    n = len(data)
    if n >= 10 and data[:3] == b"ID3":
        sz = (
            ((data[6] & 0x7F) << 21)
            | ((data[7] & 0x7F) << 14)
            | ((data[8] & 0x7F) << 7)
            | (data[9] & 0x7F)
        )
        i = 10 + sz
    total_sec = 0.0
    while i + 4 <= n:
        if data[i] == 0xFF and (data[i + 1] & 0xE0) == 0xE0:
            ver = (data[i + 1] >> 3) & 0x03
            layer = (data[i + 1] >> 1) & 0x03
            br_idx = (data[i + 2] >> 4) & 0x0F
            sr_idx = (data[i + 2] >> 2) & 0x03
            pad = (data[i + 2] >> 1) & 0x01
            if ver in SRATES and layer == 1 and 0 < br_idx < 15 and sr_idx < 3:
                sr = SRATES[ver][sr_idx]
                br = (BITRATES_V1 if ver == 3 else BITRATES_V2)[br_idx] * 1000
                samples = 1152 if ver == 3 else 576
                flen = (samples // 8) * br // sr + pad
                if flen >= 4 and i + flen <= n:
                    total_sec += samples / sr
                    i += flen
                    continue
        i += 1
    return round(total_sec * 1000)


async def synth_one(sem: asyncio.Semaphore, job: dict) -> None:
    key = job["key"]
    voice = job["voice"]
    pitch = job.get("pitch", "+0Hz")
    rate = job.get("rate", "+0%")
    text = job["text"]
    mp3_path = job["mp3Path"]
    meta_path = job["metaPath"]

    async with sem:
        last_err = None
        for attempt in range(1, 4):
            try:
                comm = edge_tts.Communicate(text, voice, rate=rate, pitch=pitch)
                audio = bytearray()
                cues = []
                async for chunk in comm.stream():
                    ctype = chunk["type"]
                    if ctype == "audio":
                        audio.extend(chunk["data"])
                    elif ctype == "SentenceBoundary":
                        start_ms = chunk["offset"] // 10000
                        end_ms = (chunk["offset"] + chunk["duration"]) // 10000
                        cues.append({"startMs": start_ms, "endMs": end_ms, "text": chunk["text"]})

                if not audio:
                    raise RuntimeError("empty audio returned by edge-tts")

                duration_ms = mp3_duration_ms(bytes(audio))
                if not cues:
                    cues = [{"startMs": 0, "endMs": duration_ms, "text": text}]

                suffix = f".{os.getpid()}.{random.randint(1000, 9999)}.tmp"
                tmp_mp3 = mp3_path + suffix
                tmp_meta = meta_path + suffix
                with open(tmp_mp3, "wb") as f:
                    f.write(audio)
                with open(tmp_meta, "w", encoding="utf-8") as f:
                    json.dump({"durationMs": duration_ms, "cues": cues}, f, ensure_ascii=False)
                os.replace(tmp_mp3, mp3_path)
                os.replace(tmp_meta, meta_path)

                print(json.dumps({"key": key, "ok": True, "durationMs": duration_ms}), flush=True)
                return
            except Exception as e:
                last_err = str(e)
                if attempt < 3:
                    await asyncio.sleep(0.8 * attempt + random.random() * 0.4)

        print(json.dumps({"key": key, "ok": False, "error": last_err}), flush=True)


async def main() -> None:
    payload = json.loads(sys.stdin.read())
    concurrency = int(payload.get("concurrency", 8))
    jobs = payload.get("jobs", [])
    sem = asyncio.Semaphore(max(1, concurrency))
    await asyncio.gather(*(synth_one(sem, job) for job in jobs))


if __name__ == "__main__":
    asyncio.run(main())
