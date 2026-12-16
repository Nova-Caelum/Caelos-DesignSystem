"""One Pydantic AI guide request. The Node controller alone can execute a proposal.

Scripted mode replays a FunctionModel turn. Live mode (--live) asks the pinned
OpenRouter model for gap-repair proposals. It reads OPENROUTER_API_KEY from the
environment only and never falls back to another model.
"""

import json
import os
import sys
from decimal import Decimal
from importlib.metadata import version
from pathlib import Path

for requirement in Path(__file__).with_name("requirements.txt").read_text().splitlines():
    name, expected = requirement.split("==")
    if version(name) != expected:
        raise RuntimeError("guide dependency version mismatch")

from pydantic_ai import Agent, DeferredToolRequests, ToolDefinition, UsageLimits
from pydantic import BaseModel
from pydantic_ai.messages import ModelMessagesTypeAdapter, ModelResponse, TextPart
from pydantic_ai.models.function import FunctionModel
from pydantic_ai.toolsets import ExternalToolset


def turn(request):
    history = ModelMessagesTypeAdapter.validate_json(json.dumps(request["history"]))
    captured = []

    def respond(messages, info):
        captured.append({
            "messages": json.loads(ModelMessagesTypeAdapter.dump_json(messages)),
            "instructions": info.instructions,
            "tools": [
                {"name": tool.name, "description": tool.description, "parameters": tool.parameters_json_schema}
                for tool in info.function_tools
            ],
        })
        encoded = json.dumps(captured[-1], ensure_ascii=False, separators=(",", ":")).encode()
        if "inputLimit" in request and len(encoded) > request["inputLimit"]:
            raise ValueError("native input exceeds reservation")
        if "reply" in request:
            text = request["reply"]
        else:
            if len(captured) != 1:
                raise ValueError("unexpected second request")
            print(encoded.decode(), flush=True)
            text = json.loads(sys.stdin.readline())
        return ModelResponse(parts=[TextPart(text)])

    tools = [
        ToolDefinition(name=name, description=f"Propose {name} to the controller as JSON text.")
        for name in request["tools"]
    ]
    agent = Agent(
        FunctionModel(respond),
        instructions=request["instructions"],
        toolsets=[ExternalToolset(tools)],
        output_type=[str, DeferredToolRequests],
        retries=0,
    )
    result = agent.run_sync(
        request["prompt"],
        message_history=history,
        usage_limits=UsageLimits(request_limit=1, tool_calls_limit=0),
    )
    if len(captured) != 1 or result.usage.requests != 1 or not isinstance(result.output, str):
        raise ValueError("expected one text response")
    return {
        "history": json.loads(result.all_messages_json()),
        "input": captured[0],
        "text": result.output,
        "requests": result.usage.requests,
    }


# Pinned: the guide uses exactly this OpenRouter model, or it reports a failure.
MODEL_ID = "qwen/qwen4-max"
# OpenRouter list price in USD per token (2026-12-15). Used only when a response
# omits its reported cost, so spend is never under-counted.
LIST_PRICE = {"input": Decimal("0.000001425"), "output": Decimal("0.000004275")}


class Binding(BaseModel):
    ingredient: int
    reuse: str | None = None
    role: str | None = None


class Proposal(BaseModel):
    gap: str
    owner: str
    part: str
    bindings: list[Binding]


class Proposals(BaseModel):
    proposals: list[Proposal]


def propose(request):
    key = os.environ.get("OPENROUTER_API_KEY")
    if not key:
        raise RuntimeError("OPENROUTER_API_KEY is not set")
    from pydantic_ai.models.openrouter import OpenRouterModel
    from pydantic_ai.providers.openrouter import OpenRouterProvider

    model = OpenRouterModel(MODEL_ID, provider=OpenRouterProvider(api_key=key))
    del key
    agent = Agent(model, instructions=request["instructions"], output_type=Proposals, retries=1)
    result = agent.run_sync(
        request["prompt"],
        model_settings={"temperature": 0, "openrouter_usage": {"include": True}},
        usage_limits=UsageLimits(request_limit=3),
    )
    responses = [m for m in result.new_messages() if isinstance(m, ModelResponse)]
    names = sorted({m.model_name or "" for m in responses})
    if names != [MODEL_ID]:
        raise RuntimeError("model mismatch: " + ",".join(names))
    reported = [m.usage.cost if m.usage.cost is not None else (m.provider_details or {}).get("cost") for m in responses]
    tokens_in = sum(m.usage.input_tokens for m in responses)
    tokens_out = sum(m.usage.output_tokens for m in responses)
    computed = tokens_in * LIST_PRICE["input"] + tokens_out * LIST_PRICE["output"]
    complete = all(c is not None for c in reported)
    cost = sum(Decimal(str(c)) for c in reported) if complete else computed
    return {
        "proposals": result.output.model_dump()["proposals"],
        "usage": {
            "model": names[0],
            "requests": len(responses),
            "input_tokens": tokens_in,
            "output_tokens": tokens_out,
            "cost_usd": float(max(cost, Decimal(0))),
            "cost_source": "openrouter" if complete else "list-price",
        },
    }


if __name__ == "__main__":
    if sys.argv[1:] == ["--live"]:
        try:
            json.dump(propose(json.loads(sys.stdin.readline())), sys.stdout)
        except Exception as error:  # the class and status only; a provider error's text can carry a response body
            json.dump({"error": {"type": type(error).__name__, "status": getattr(error, "status_code", None),
                                 "detail": str(error) if type(error) is RuntimeError else None}}, sys.stdout)
            sys.exit(2)
    else:
        json.dump(turn(json.loads(sys.stdin.readline())), sys.stdout)
