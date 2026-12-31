"""Nordrun race relay. Opaque, encrypted messages only, no message history."""
import asyncio
import os
import re
import ssl
import time
from collections import Counter, defaultdict
from http import HTTPStatus
from pathlib import Path

from websockets.asyncio.server import serve
from websockets.exceptions import ConnectionClosed

ORIGINS = ["https://cy642.github.io", "https://appassets.androidplatform.net"]
HELLO = re.compile(r"([hg]):(v2-[a-f0-9]{32})")
rooms = defaultdict(dict)
counts = Counter()


def reject_other_paths(conn, request):
    if request.path != "/race/v1":
        return conn.respond(HTTPStatus.NOT_FOUND, "Not found\n")


async def session(ws):
    addr = ws.remote_address[0]
    if counts[addr] >= 16 or counts.total() >= 240:
        await ws.close(1013, "busy")
        return
    counts[addr] += 1
    room = None
    try:
        hello = await asyncio.wait_for(ws.recv(), 5)
        match = HELLO.fullmatch(hello) if isinstance(hello, str) else None
        if not match or ws.subprotocol != "nordrun.v1":
            await ws.close(1008, "invalid session")
            return
        role, room = match.groups()
        peers = rooms[room]
        # Allow a reconnect to overlap an old socket for a short period.
        if sum(value == role for value in peers.values()) >= (2 if role == "h" else 5):
            await ws.close(1013, "room busy")
            return
        peers[ws] = role
        await ws.send("ready")
        start = time.monotonic()
        packets = volume = 0
        async for data in ws:
            now = time.monotonic()
            if now - start >= 1:
                start, packets, volume = now, 0, 0
            if not isinstance(data, bytes) or len(data) < 28:
                await ws.close(1008, "binary envelopes only")
                return
            packets += 1
            volume += len(data)
            if packets > 96 or volume > 98304:
                await ws.close(1008, "rate limit")
                return
            for peer, other in list(peers.items()):
                if other == role:
                    continue
                # Don't let one stalled mobile client block the whole room.
                if peer.transport.get_write_buffer_size() >= 32768:
                    continue
                try:
                    await peer.send(data)
                except ConnectionClosed:
                    pass
    except (ConnectionClosed, asyncio.TimeoutError):
        pass
    finally:
        counts[addr] -= 1
        if not counts[addr]:
            del counts[addr]
        if room is not None and room in rooms:
            rooms[room].pop(ws, None)
            if not rooms[room]:
                del rooms[room]


def listener(host, port, tls):
    return serve(session, host, port, ssl=tls, origins=ORIGINS, subprotocols=["nordrun.v1"],
                 process_request=reject_other_paths, server_header=None, max_size=32768,
                 compression=None, max_queue=8, ping_interval=18, ping_timeout=14,
                 open_timeout=6, close_timeout=2, write_limit=65536)


async def main():
    keys = Path(os.environ["CREDENTIALS_DIRECTORY"])
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.minimum_version = ssl.TLSVersion.TLSv1_2
    tls.load_cert_chain(keys / "fullchain.pem", keys / "privkey.pem")
    async with listener("0.0.0.0", 443, tls):
        await asyncio.Future()


if __name__ == "__main__":
    asyncio.run(main())
