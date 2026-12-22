import pytest
from pydantic import ValidationError

from app.agent.messages import ChatMessage, ChatRequest, check_history


def user(text: str = "Mis on eraldis?") -> ChatMessage:
    return ChatMessage(role="user", content=text)


def assistant(text: str = "Eraldis on ...") -> ChatMessage:
    return ChatMessage(role="assistant", content=text)


def test_valid_multi_turn_history() -> None:
    check_history([user(), assistant(), user("Aga kvartal?")])


def test_long_assistant_answer_is_allowed() -> None:
    check_history([user(), assistant("x" * 20_000), user()])


@pytest.mark.parametrize(
    "messages",
    [
        [],
        [assistant()],
        [user(), assistant()],
        [user(), user()],
        [user("x" * 4001)],
        [user(), assistant()] * 20 + [user()],
    ],
    ids=[
        "empty",
        "starts-with-assistant",
        "ends-with-assistant",
        "not-alternating",
        "too-long",
        "too-many",
    ],
)
def test_invalid_history_is_rejected(messages: list[ChatMessage]) -> None:
    with pytest.raises(ValueError):
        check_history(messages)


def test_chat_request() -> None:
    request = ChatRequest.model_validate({"conversation_id": None, "message": "Tere"})
    assert (request.conversation_id, request.message) == (None, "Tere")


@pytest.mark.parametrize(
    "body",
    [
        {"messages": [{"role": "user", "content": "Tere"}]},  # the old anonymous shape
        {"conversation_id": None, "message": "Tere", "messages": []},
        {"message": "Tere"},
        {"conversation_id": None},
        {"conversation_id": None, "message": " "},
        {"conversation_id": None, "message": "x" * 4001},
    ],
)
def test_invalid_chat_request_is_rejected(body: dict) -> None:
    with pytest.raises(ValidationError):
        ChatRequest.model_validate(body)
