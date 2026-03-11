from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import Response
from pydantic import BaseModel
import cadquery as cq
import tempfile, os, traceback

app = FastAPI()
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


class RenderRequest(BaseModel):
    code: str


@app.get("/health")
def health():
    return {"status": "ok"}


@app.post("/render")
def render(req: RenderRequest):
    shown = []

    def show_object(obj, **kwargs):
        shown.append(obj)

    namespace = {"cq": cq, "show_object": show_object}
    try:
        exec(req.code, namespace)  # noqa: S102
    except Exception:
        raise HTTPException(400, detail=traceback.format_exc())

    result = shown[-1] if shown else namespace.get("result")
    if result is None:
        # Fallback: scan namespace for any CadQuery object (handles arbitrary variable names)
        for val in namespace.values():
            if isinstance(val, (cq.Workplane, cq.Shape)):
                result = val
                break
    if result is None:
        raise HTTPException(
            400,
            detail="No result found. Code must call show_object(result) or assign to 'result'.",
        )

    try:
        # Normalize to an exportable Shape/Compound.
        if isinstance(result, cq.Assembly):
            shape_to_export = result.toCompound()
        elif isinstance(result, cq.Workplane):
            vals = result.vals()
            if not vals:
                raise HTTPException(400, detail="Workplane contains no shapes.")
            shape_to_export = vals[0] if len(vals) == 1 else cq.Compound.makeCompound(vals)
        else:
            shape_to_export = result

        with tempfile.NamedTemporaryFile(suffix=".stl", delete=False) as f:
            tmppath = f.name
        try:
            cq.exporters.export(shape_to_export, tmppath, exportType="STL")
            with open(tmppath, "rb") as f:
                data = f.read()
        finally:
            os.unlink(tmppath)

    except HTTPException:
        raise
    except Exception:
        raise HTTPException(500, detail=traceback.format_exc())

    return Response(content=data, media_type="application/octet-stream")
