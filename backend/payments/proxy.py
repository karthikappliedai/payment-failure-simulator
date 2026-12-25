"""An unreliable network. Sits between the services and loses, repeats and delays real HTTP requests."""

import asyncio
import json
import os
import random

import httpx
from fastapi import FastAPI, Request, Response

LOSE_REQUEST, LOSE_REPLY, REPEAT, LATE = 0.06, 0.06, 0.08, 0.06
GIVE_UP = 0.7  # longer than any caller waits


def create_proxy(targets: dict[str, str], seed: int) -> FastAPI:
    api, rng = FastAPI(), random.Random(seed)
    client = httpx.AsyncClient(timeout=10, limits=httpx.Limits(max_connections=500))
    counts = dict.fromkeys(["requests", "lost requests", "lost replies", "repeats", "late"], 0)
    stormy, late = True, set()

    async def forward(name: str, path: str, body: bytes) -> Response:
        try:
            r = await client.post(f"{targets[name]}/{path}", content=body, headers={"content-type": "application/json"})
            return Response(r.content, r.status_code, media_type="application/json")
        except httpx.HTTPError:
            return Response(status_code=502)

    def in_background(work) -> None:
        task = asyncio.create_task(work)
        late.add(task)
        task.add_done_callback(late.discard)

    async def deliver_late(*args) -> None:
        await asyncio.sleep(rng.uniform(GIVE_UP, 2.0))
        await forward(*args)

    @api.post("/calm")
    async def calm() -> dict:
        """End the storm and let every late message land."""
        nonlocal stormy
        stormy = False
        while late:
            await asyncio.wait(set(late))
        return counts

    @api.post("/{name}/{path:path}")
    async def handle(name: str, path: str, request: Request) -> Response:
        args = (name, path, await request.body())
        counts["requests"] += 1
        dice = rng.random() if stormy else 1.0
        if dice < LOSE_REQUEST:
            counts["lost requests"] += 1
        elif (dice := dice - LOSE_REQUEST) < LOSE_REPLY:
            counts["lost replies"] += 1
            in_background(forward(*args))
        elif (dice := dice - LOSE_REPLY) < LATE:
            counts["late"] += 1
            in_background(deliver_late(*args))
        else:
            if dice - LATE < REPEAT and stormy:
                counts["repeats"] += 1
                in_background(forward(*args))
            return await forward(*args)
        await asyncio.sleep(GIVE_UP)
        return Response(status_code=504)

    return api


def from_env() -> FastAPI:
    return create_proxy(json.loads(os.environ["TARGETS"]), int(os.environ.get("SEED", "1")))
