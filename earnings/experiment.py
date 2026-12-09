import argparse
import json
from pathlib import Path
from time import perf_counter

from .app import ARCHIVED,CATALOG,ROOT
from .facts import facts_from,ollama_draft,verify
from .sources import fetch_release
from .workflow import Workflow

IDS = ["revenue-usd","revenue-yoy","operating-income-usd","operating-income-yoy","net-income-usd","net-income-yoy","revenue-cc","operating-income-cc"]


def evaluate(use_model,output):
    labels = json.loads((ROOT/"data/expected.json").read_text(encoding="utf-8"))
    workflow = Workflow()
    cases = []
    for release in ARCHIVED:
        id_ = release["period"]["id"]
        expected = {key:value for key,value in zip(IDS,labels[id_]) if value is not None}
        waiting = workflow.start(id_,release,"reference")
        result = workflow.decide(id_,"approve")
        reference = sum(fact["value"]==expected.get(fact["id"]) for fact in result["final"])
        if reference != len(expected) or len(result["final"])!=reference:
            raise ValueError("Unexpected reference values for "+id_)
        row = {"period":id_,"fields":len(expected),"referenceCorrect":reference,
               "referenceVerified":sum(fact["status"]=="verified" for fact in waiting["verification"]["checks"])}
        if use_model:
            started = perf_counter()
            facts = facts_from(release)
            try:
                claims = ollama_draft(release,facts)
                check = verify(claims,facts)
                row.update(modelValueCorrect=sum(
                    sum(isinstance(c,dict) and c.get("id")==f["id"] for c in claims)==1 and any(
                    isinstance(c,dict) and c.get("id")==f["id"] and c.get("value")==expected.get(f["id"])
                    and c.get("unit")==f["unit"] for c in claims) for f in facts if f["id"] in expected),
                    modelCitationCorrect=sum(item["status"]=="verified" and expected.get(item["id"])==item["value"] for item in check["checks"]),
                    modelNeedsReview=check["needsCorrection"],modelUnexpected=len(check["unexpected"]))
            except Exception as error:
                row.update(modelError=str(error),modelNeedsReview=True,modelValueCorrect=0,modelCitationCorrect=0)
            row["modelSeconds"] = round(perf_counter()-started,2)
        cases.append(row)
        print(json.dumps(row))
    report = {"releases":len(cases),**{key:sum(row.get(key,0) for row in cases) for key in ("fields","referenceCorrect")}}
    if use_model:
        import os
        report.update(model=os.getenv("OLLAMA_MODEL","qwen3.5:4b"),
                      modelValueCorrect=sum(row["modelValueCorrect"] for row in cases),
                      modelCitationCorrect=sum(row["modelCitationCorrect"] for row in cases),
                      modelReviewCases=sum(row["modelNeedsReview"] for row in cases),
                      modelErrors=sum("modelError" in row for row in cases))
        output.write_text(json.dumps({**report,"cases":cases},indent=2)+"\n",encoding="utf-8")
        if report["modelErrors"]:
            raise SystemExit(1)
    print(json.dumps(report))


if __name__=="__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("command",choices=("eval","snapshot"))
    parser.add_argument("--ollama",action="store_true")
    parser.add_argument("--output",type=Path)
    args=parser.parse_args()
    if args.command=="eval":
        evaluate(args.ollama,args.output or ROOT/"data/evaluation.json")
    else:
        jobs = [fetch_release(period) for period in CATALOG]
        (args.output or ROOT/"data/releases.json").write_text(json.dumps(jobs,indent=2,ensure_ascii=False)+"\n",encoding="utf-8")
