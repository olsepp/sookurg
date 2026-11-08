import pytest
from pydantic import ValidationError

from app.agent.messages import ChatRequest


def user(text: str = "Mis on eraldis?") -> dict:
    return {"role": "user", "content": text}


def assistant(text: str = "Eraldis on ...") -> dict:
    return {"role": "assistant", "content": text}


def test_valid_multi_turn_history() -> None:
    request = ChatRequest(messages=[user(), assistant(), user("Aga kvartal?")])
    assert len(request.messages) == 3


def test_long_assistant_answer_is_allowed() -> None:
    ChatRequest(messages=[user(), assistant("x" * 20_000), user()])


@pytest.mark.parametrize(
    "messages",
    [
        [],
        [assistant()],
        [user(), assistant()],
        [user(), user()],
        [user("")],
        [{"role": "system", "content": "x"}],
        [user("x" * 4001)],
        [user(), assistant()] * 20 + [user()],
    ],
    ids=[
        "empty",
        "starts-with-assistant",
        "ends-with-assistant",
        "not-alternating",
        "empty-content",
        "bad-role",
        "too-long",
        "too-many",
    ],
)
def test_invalid_history_is_rejected(messages: list[dict]) -> None:
    with pytest.raises(ValidationError):
        ChatRequest(messages=messages)
