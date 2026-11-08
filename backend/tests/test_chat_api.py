from app.api.chat import get_anthropic_client
from app.main import app

ONE_MESSAGE = {"messages": [{"role": "user", "content": "Tere"}]}


def test_chat_streams_sse(api) -> None:
    response = api.post("/api/chat", json=ONE_MESSAGE)
    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/event-stream")
    assert response.text == (
        'event: text\ndata: {"delta": "Tere"}\n\n'
        'event: text\ndata: {"delta": ", metsaomanik!"}\n\n'
        "event: done\ndata: {}\n\n"
    )


def test_chat_without_api_key_streams_error(api) -> None:
    app.dependency_overrides[get_anthropic_client] = lambda: None
    response = api.post("/api/chat", json=ONE_MESSAGE)
    assert response.status_code == 200
    assert response.text.startswith('event: error\ndata: {"message": "API võti puudub')
    assert response.text.endswith("event: done\ndata: {}\n\n")


def test_invalid_history_is_422(api) -> None:
    response = api.post("/api/chat", json={"messages": [{"role": "assistant", "content": "x"}]})
    assert response.status_code == 422
