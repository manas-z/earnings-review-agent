import json
import operator
import sqlite3
from contextlib import closing
from threading import Lock
from typing import Annotated, TypedDict

from langgraph.checkpoint.sqlite import SqliteSaver
from langgraph.graph import END, START, StateGraph
from langgraph.types import Command, interrupt

from .facts import as_claim, facts_from, ollama_draft, verify


class State(TypedDict,total=False):
    source: dict
    mode: str
    facts: list
    draft: list
    verification: dict
    events: Annotated[list[str],operator.add]
    decision: str
    final: list | None
    modelError: str


class Workflow:
    def __init__(self, path=":memory:", draft_with_model=ollama_draft):
        self.connection = sqlite3.connect(path,check_same_thread=False)
        self.lock = Lock()
        self.draft_with_model = draft_with_model
        graph = StateGraph(State)
        graph.add_node("extract", lambda state: {"facts":facts_from(state["source"]),
                                                 "events":["Read quarterly statement and release highlights"]})
        graph.add_node("draft_brief",self.draft)
        graph.add_node("verify",lambda s: {"verification":verify(s["draft"],s["facts"]),
                                          "events":["Checked values, units and exact evidence against source"]})
        graph.add_node("review",self.review)
        graph.add_node("finalize",self.finalize)
        graph.add_conditional_edges(START,lambda state: END if state.get("decision") else
                                    "review" if state.get("verification") else "extract")
        graph.add_edge("extract","draft_brief")
        graph.add_edge("draft_brief","verify")
        graph.add_edge("verify","review")
        graph.add_edge("review","finalize")
        graph.add_edge("finalize",END)
        self.graph = graph.compile(checkpointer=SqliteSaver(self.connection))

    def draft(self,state):
        source,facts,mode = state["source"],state["facts"],state["mode"]
        claims = [as_claim(fact) for fact in facts if fact["value"] is not None]
        if mode == "example":
            cc = next((fact for fact in facts if fact["id"]=="revenue-cc"),None)
            if cc:
                next(claim for claim in claims if claim["id"]=="revenue-yoy")["value"] = cc["value"]
            return {"draft":claims,"events":["Loaded a deliberately incorrect example draft"]}
        if mode == "reference":
            return {"draft":claims,"events":["Drafted from statement rows"]}
        try:
            return {"draft":self.draft_with_model(source,facts),"events":["Received local model draft"]}
        except Exception as error:
            return {"draft":[],"modelError":str(error),"events":["Local model unavailable. Draft requires source-backed corrections."]}

    @staticmethod
    def review(state):
        decision = interrupt({"needsCorrection":state["verification"]["needsCorrection"]})
        return {"decision":decision,"events":[f"Reviewer action: {decision}"]}

    @staticmethod
    def finalize(state):
        allowed = state["decision"] == "correct" or (state["decision"] == "approve" and not state["verification"]["needsCorrection"])
        return {"final":[fact for fact in state["facts"] if fact["value"] is not None] if allowed else None,
                "events":["Approved brief ready for export" if allowed else "Brief closed without approval"]}

    @staticmethod
    def config(id_):
        return {"configurable":{"thread_id":id_}}

    def read(self,id_):
        snapshot = self.graph.get_state(self.config(id_))
        if snapshot.values.get("source"):
            return {**snapshot.values,"waiting":"review" in snapshot.next}

    def start(self,id_,source,mode):
        self.graph.invoke({"source":source,"mode":mode},self.config(id_))
        return self.read(id_)

    def decide(self,id_,decision):
        if decision not in ("correct","approve","reject"):
            raise ValueError("Unknown reviewer action.")
        with self.lock:
            state = self.read(id_)
            if not state or not state["waiting"] or (decision == "approve" and state["verification"]["needsCorrection"]):
                raise ValueError("This review cannot accept that action.")
            self.graph.invoke(Command(resume=decision),self.config(id_))
            return self.read(id_)

    def import_legacy(self,path):
        if not path.exists():
            return 0
        count = 0
        with closing(sqlite3.connect(path.as_uri()+"?mode=ro",uri=True)) as legacy:
            rows = legacy.execute("""SELECT thread_id, checkpoint FROM checkpoints c WHERE checkpoint_ns=''
                AND checkpoint_id=(SELECT max(checkpoint_id) FROM checkpoints
                WHERE thread_id=c.thread_id AND checkpoint_ns='')""")
            for id_,payload in rows:
                if self.read(id_):
                    continue
                values = json.loads(payload)["channel_values"]
                if "verification" not in values or "source" not in values:
                    continue
                restored = {key:value for key,value in values.items() if key in State.__annotations__}
                self.graph.invoke(restored,self.config(id_))
                count += 1
        return count
