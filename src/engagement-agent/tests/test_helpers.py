import asyncio

import helpers
import work_context


def test_helpers_receive_only_the_work_iq_reader(monkeypatch):
    created = []
    monkeypatch.setattr(helpers, "_researcher", helpers._researcher)
    monkeypatch.setattr(helpers, "_extractor", helpers._extractor)
    monkeypatch.setattr(helpers, "_summarizer", helpers._summarizer)

    class AgentStub:
        def __init__(self, *, tools=None, **_kwargs):
            self.tools = tools
            created.append(self)

    monkeypatch.setattr(helpers, "Agent", AgentStub)
    helpers.configure(object())

    assert len(created) == 3
    assert all(agent.tools == [work_context.ask_work_iq] for agent in created[:2])
    assert created[2].tools is None


def test_researcher_returns_work_iq_consent_message_unchanged(monkeypatch):
    expected = "Work IQ needs your permission. Open the consent link."

    class Researcher:
        async def run(self, _question):
            return type("Response", (), {"text": expected})()

    monkeypatch.setattr(helpers, "_researcher", Researcher())
    assert asyncio.run(helpers.research_work_context.func("What did Contoso ask for?")) == expected
