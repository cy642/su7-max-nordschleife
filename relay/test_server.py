"""Run locally from the repository root with python -B relay/test_server.py."""
import asyncio
import unittest
from contextlib import AsyncExitStack
from secrets import token_bytes
from websockets.asyncio.client import connect
from websockets.exceptions import ConnectionClosed
from server import listener, rooms, counts, ORIGINS


class TestGameRelay(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.stack = AsyncExitStack()
        self.server = await self.stack.enter_async_context(listener("127.0.0.1", 0, None))
        port = self.server.sockets[0].getsockname()[1]
        self.address = f"ws://127.0.0.1:{port}/race/v1"

    async def asyncTearDown(self):
        await self.stack.aclose()
        self.assertFalse(rooms)
        self.assertFalse(counts)

    async def join(self, role, room="a", origin=0):
        ws = await self.stack.enter_async_context(
            connect(self.address, origin=ORIGINS[origin], subprotocols=["nordrun.v1"]))
        await ws.send(role + ":v2-" + room*32)
        self.assertEqual(await asyncio.wait_for(ws.recv(), 2), "ready")
        return ws

    async def test_four_way_and_isolation(self):
        host = await self.join("h")
        others = [await self.join("g", origin=i%2) for i in range(3)]
        separate = await self.join("h", room="b")
        msg = token_bytes(232)
        await others[0].send(msg)
        self.assertEqual(await asyncio.wait_for(host.recv(), 1), msg)
        for peer in (others[1], separate):
            with self.assertRaises(asyncio.TimeoutError):
                await asyncio.wait_for(peer.recv(), .05)
        await host.send(msg)
        for peer in others:
            self.assertEqual(await asyncio.wait_for(peer.recv(), 1), msg)

    async def test_no_text_publishing(self):
        ws = await self.join("g")
        await ws.send("plain")
        with self.assertRaises(ConnectionClosed):
            await ws.recv()
        self.assertEqual(ws.close_code, 1008)


if __name__ == "__main__":
    unittest.main()
