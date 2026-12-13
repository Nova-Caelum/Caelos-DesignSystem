"""One scripted Pydantic AI request. The Node controller alone can execute a proposal."""

import json
import sys
from importlib.metadata import version
from pathlib import Path

for requirement in Path(__file__).with_name("requirements.txt").read_text().splitlines():
    name, expected = requirement.split("==")
    if version(name) != expected:
        raise RuntimeError("guide dependency version mismatch")

from pydantic_ai import Agent, DeferredToolRequests, ToolDefinition, UsageLimits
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


if __name__ == "__main__":
    json.dump(turn(json.loads(sys.stdin.readline())), sys.stdout)
