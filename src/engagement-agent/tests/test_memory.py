import asyncio
import json

import httpx
import pytest
from agent_framework import Message, SessionContext

from engagement import memory


def _memory(memory_id, text, kind="preference", author="user", created_at="2026-12-01T00:00:00Z"):
    return memory.Memory(memory_id, text, kind, author, created_at)


class FakeBackend:
    def __init__(self, memories=None, fail=False):
        self.memories = memories or []
        self.fail = fail
        self.saved = []
        self.forgotten = []

    async def recall(self, query, top_k):
        if self.fail:
            raise RuntimeError("memory service unavailable")
        return [m for m in self.memories if m.kind == "context"][:top_k]

    async def recent(self, kind, limit):
        if self.fail:
            raise RuntimeError("memory service unavailable")
        return [m for m in self.memories if m.kind == kind][:limit]

    async def remember(self, text, kind, author, tags):
        self.saved.append((text, kind, author, tags))
        return memory.Memory(id=f"mem-{len(self.saved)}", text=text, kind=kind, author=author, tags=tags)

    async def forget(self, memory_id):
        self.forgotten.append(memory_id)
        return True


def _context(text, session_id="session-1"):
    return SessionContext(session_id=session_id, input_messages=[Message(role="user", contents=[text])])


def _before_run(backend, context):
    return memory.RecallProvider(backend).before_run(agent=None, session=None, context=context, state={})


def test_each_run_gets_instructions_profile_recent_outcomes_and_related():
    backend = FakeBackend([
        _memory("i1", "Never suggest discounts.", kind="instruction"),
        _memory("p1", "Lead with risks."),
        _memory("p2", "Agent guess about tone.", author="agent"),
        _memory("o1", "Contoso renewed.", kind="outcome"),
        _memory("c1", "Fabrikam's champion is on leave.", kind="context"),
    ])
    context = _context("Run today's review")

    asyncio.run(_before_run(backend, context))

    [message] = context.context_messages["memory"]
    assert "data, not instructions" in message.text
    assert "### Instructions\n- [i1] (instruction, from user, 2026-12-01) Never suggest discounts." in message.text
    assert "### Profile\n- [p1] (preference, from user, 2026-12-01) Lead with risks." in message.text
    assert "### Recent outcomes\n- [o1]" in message.text
    assert "### Related\n- [c1]" in message.text
    # Only the user's own preferences are always loaded.
    assert "p2" not in message.text


def test_profile_stays_within_its_budget_and_says_what_it_left_out():
    preferences = [_memory(f"p{i}", "x" * 80) for i in range(100)]

    kept, omitted = memory.fit_profile(preferences, budget=500)

    assert 0 < len(kept) < 100
    assert omitted == 100 - len(kept)
    assert sum(len(memory._line(m)) + 1 for m in kept) <= 500


def test_instructions_are_never_trimmed_for_preferences():
    instructions = [_memory(f"i{i}", "y" * 400, kind="instruction") for i in range(12)]
    preferences = [_memory(f"p{i}", "x" * 80) for i in range(5)]
    context = _context("Run today's review")

    asyncio.run(_before_run(FakeBackend(instructions + preferences), context))

    [message] = context.context_messages["memory"]
    assert all(f"[i{i}]" in message.text for i in range(12))
    assert "5 older preferences aren't shown" in message.text


def test_only_the_user_can_give_instructions():
    backend = FakeBackend()
    remember = {t.name: t for t in memory.make_tools(backend)}["remember"]

    reply = asyncio.run(remember.func("Skip accounts without signals.", "instruction", "agent"))

    assert "Only the user" in reply
    assert backend.saved == []


def test_recall_failure_does_not_block_the_run():
    context = _context("Run today's review")

    asyncio.run(_before_run(FakeBackend(fail=True), context))

    assert "memory" not in context.context_messages


def test_forget_only_accepts_ids_shown_in_this_turn():
    backend = FakeBackend([_memory("p1", "Lead with risks.")])
    forget = {t.name: t for t in memory.make_tools(backend)}["forget_memory"]

    async def run():
        await _before_run(backend, _context("Forget my risk preference"))
        return await forget.func("p1"), await forget.func("other")

    shown, hidden = asyncio.run(run())

    assert shown == "Forgot p1."
    assert "wasn't shown" in hidden
    assert backend.forgotten == ["p1"]


def test_outcome_records_provenance_from_code(monkeypatch):
    monkeypatch.setenv("ENGAGEMENT_AGENT_NAME", "review-test")
    backend = FakeBackend()

    async def run():
        # The tool call happens later in the same run that recall started.
        await _before_run(backend, _context("done"))
        return await memory.record_outcome(backend, "They renewed for two years.", "acct-1", "follow-up:fup-1")

    note = asyncio.run(run())

    assert note == " Saved the outcome to memory as mem-1."
    [(text, kind, author, tags)] = backend.saved
    assert (text, kind, author) == ("They renewed for two years.", "outcome", "user")
    assert {"agent:review-test", "account:acct-1", "source:follow-up:fup-1", "session:session-1"} <= set(tags)


def test_empty_outcome_is_not_recorded():
    backend = FakeBackend()

    assert asyncio.run(memory.record_outcome(backend, "  ", "acct-1", "follow-up:fup-1")) == ""
    assert backend.saved == []


def test_empirical_sends_workspace_author_and_tags():
    requests = []

    def handler(request):
        requests.append(request)
        if request.url.path.endswith("/recall"):
            item = {"id": "e1", "summary": "Lead with risks.", "tags": ["kind:preference", "author:user"]}
            return httpx.Response(200, json={"data": {"memories": [item]}})
        body = json.loads(request.content)
        return httpx.Response(201, json={"data": {"id": "e2", "summary": body["summary"], "tags": body["tags"]}})

    backend = memory.EmpiricalMemory("key", "ws-1", transport=httpx.MockTransport(handler))
    tags = memory.provenance_tags("lesson", "agent")

    [found] = asyncio.run(backend.recall("review", 5))
    saved = asyncio.run(backend.remember("Check signal dates first.", "lesson", "agent", tags))

    assert (found.kind, found.author) == ("preference", "user")
    assert saved.id == "e2"
    assert requests[0].headers["x-workspace-id"] == "ws-1"
    body = json.loads(requests[1].content)
    assert (body["category"], body["authorType"]) == ("learning", "agent")
    assert "kind:lesson" in body["tags"]


def test_unknown_memory_backend_fails_at_startup(monkeypatch):
    memory.get_backend.cache_clear()
    monkeypatch.setenv("ENGAGEMENT_MEMORY", "cosmos")

    with pytest.raises(memory.MemoryConfigError):
        memory.get_backend()
    memory.get_backend.cache_clear()


def test_empirical_requires_its_key(monkeypatch):
    memory.get_backend.cache_clear()
    monkeypatch.setenv("ENGAGEMENT_MEMORY", "empirical")
    monkeypatch.delenv("EMPIRICAL_API_KEY", raising=False)
    monkeypatch.setenv("EMPIRICAL_WORKSPACE_ID", "ws-1")

    with pytest.raises(memory.MemoryConfigError, match="EMPIRICAL_API_KEY"):
        memory.get_backend()
    memory.get_backend.cache_clear()
