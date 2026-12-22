"""The chat request body and the rules for the history sent to the model."""

import uuid
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.config import get_settings


class ChatMessage(BaseModel):
    role: Literal["user", "assistant"]
    content: str = Field(min_length=1)


def check_history(messages: list[ChatMessage]) -> None:
    """Raise ``ValueError`` unless the history is one the model accepts: 1 to
    ``CHAT_MAX_MESSAGES`` messages, roles alternating, starting and ending with ``user``, and
    no user message longer than ``CHAT_MAX_MESSAGE_CHARS``."""
    settings = get_settings()
    if not messages:
        raise ValueError("at least one message is required")
    if len(messages) > settings.chat_max_messages:
        raise ValueError(f"at most {settings.chat_max_messages} messages allowed")
    for i, message in enumerate(messages):
        expected = "user" if i % 2 == 0 else "assistant"
        if message.role != expected:
            raise ValueError(
                f"message {i} must have role '{expected}': roles must alternate, "
                "starting and ending with 'user'"
            )
        # Only user input is limited: assistant answers come from the model and can be
        # longer, and rejecting them would break the next turn of the conversation.
        if message.role == "user" and len(message.content) > settings.chat_max_message_chars:
            raise ValueError(
                f"message {i} is longer than {settings.chat_max_message_chars} characters"
            )
    if messages[-1].role != "user":
        raise ValueError("the last message must have role 'user'")


class ChatRequest(BaseModel):
    """``{"conversation_id": "<uuid>" | null, "message": "..."}``: only the new message; the
    server loads the history and stores the turn (``null`` starts a new conversation). Both
    keys are required and nothing else is accepted (else a 422). Needs a session
    (``api/chat.py``).
    """

    model_config = ConfigDict(extra="forbid")

    conversation_id: uuid.UUID | None
    message: str

    @field_validator("message")
    @classmethod
    def check_message(cls, message: str) -> str:
        check_user_message(message)
        return message


def check_user_message(message: str | None) -> None:
    """The same limits as a user message in the history, and not blank."""
    if message is None or not message.strip():
        raise ValueError("message must not be empty")
    limit = get_settings().chat_max_message_chars
    if len(message) > limit:
        raise ValueError(f"message is longer than {limit} characters")
