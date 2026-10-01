from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator, Iterator

from tz_ps_http.routes import _iterate_chunks_on_the_loop


async def _stream(chunks: tuple[bytes, ...], pulled: list[bytes]) -> AsyncIterator[bytes]:
    for chunk in chunks:
        pulled.append(chunk)
        yield chunk


def _consume(chunks: Iterator[bytes], pulled: list[bytes]) -> list[tuple[bytes, int]]:
    return [(chunk, len(pulled)) for chunk in chunks]


def _consume_on_a_thread(chunks: tuple[bytes, ...]) -> list[tuple[bytes, int]]:
    async def _run() -> list[tuple[bytes, int]]:
        pulled: list[bytes] = []
        iterated = _iterate_chunks_on_the_loop(_stream(chunks, pulled), asyncio.get_running_loop())
        return await asyncio.to_thread(_consume, iterated, pulled)

    return asyncio.run(_run())


def test_the_chunks_arrive_in_order_without_the_empty_ones() -> None:
    received = _consume_on_a_thread((b"{", b"", b"}"))

    assert [chunk for chunk, _ in received] == [b"{", b"}"]


def test_a_chunk_is_read_only_when_the_writer_asks_for_it() -> None:
    received = _consume_on_a_thread((b"a", b"b", b"c"))

    assert [pulled for _, pulled in received] == [1, 2, 3]
