"""Conversation history as received from the client."""

from typing import Literal

from pydantic import BaseModel, Field, model_validator

from app.config import get_settings


class ChatMessage(BaseModel):
    role: Literal["user", "assistant"]
    content: str = Field(min_length=1)


class ChatRequest(BaseModel):
    messages: list[ChatMessage] = Field(min_length=1)

    @model_validator(mode="after")
    def check_history(self) -> ChatRequest:
        settings = get_settings()
        if len(self.messages) > settings.chat_max_messages:
            raise ValueError(f"at most {settings.chat_max_messages} messages allowed")
        for i, message in enumerate(self.messages):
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
        if self.messages[-1].role != "user":
            raise ValueError("the last message must have role 'user'")
        return self
