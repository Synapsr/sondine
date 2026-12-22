"""The int8 weights `sondine-readable` reads (ADR 067), from 1-800-BAD-CODE's ONNX files (Apache-2.0).

    quantize-readable.py large|small FOLDER

FOLDER holds the model as its repository gives it, at the revision below, downloaded by hand:
the script opens no connection. It writes FOLDER/q8.onnx and checks both files' sha256.
Needs onnx 1.24.0 and onnxruntime 1.32.0 (another version may write other bytes).
"""

import hashlib
import sys
from pathlib import Path

from onnxruntime.quantization import QuantType, quantize_dynamic

MODELS = {
    "large": {
        "repository": "1-800-BAD-CODE/xlm-roberta_punctuation_fullstop_truecase@d1769a597ce8dfaa070d436bc67d4ee761f58884",
        "source": ("model.onnx", "c43ca686dabc237c3b06be834b9423c07580fef7e2b1a6c09976f7d60caa5d89"),
        "vocabulary": ("sp.model", "7f944d0be93b275f62e1913fd409f378ddbba108e57fe4a9cb47e8c047f6bef1"),
        "int8": "fe1f2776f183f0cc28374642e116d986590f95fa8883679a2f2b3542f02a086c",
    },
    "small": {
        "repository": "1-800-BAD-CODE/punct_cap_seg_47_language@1b9d51fc7989ebc61e844d407d9dadd08ff4ba28",
        "source": ("punct_cap_seg_47lang.onnx", "640d91c06b7cc5b3e065c12a7097188378aad3bc11568ff1d72c4c0a2acb0df4"),
        "vocabulary": (
            "spe_unigram_64k_lowercase_47lang.model",
            "1bc15b6e5fd80dfac9999582ce3efcad2ac1f7cf4e0e9769b329f5de9ca5af47",
        ),
        "int8": "d141c73209df6f2c54ffe2ee0feda1c1c5c43f9cddc54d2292571b87d047ae19",
    },
}


def check(path, expected):
    digest = hashlib.sha256()
    with open(path, "rb") as file:
        while block := file.read(1 << 22):
            digest.update(block)
    if digest.hexdigest() != expected:
        sys.exit(f"{path}: sha256 {digest.hexdigest()}, {expected} expected")


if __name__ == "__main__":
    if len(sys.argv) != 3 or sys.argv[1] not in MODELS:
        sys.exit(__doc__)
    model, folder = MODELS[sys.argv[1]], Path(sys.argv[2])
    for name, sha256 in (model["source"], model["vocabulary"]):
        check(folder / name, sha256)
    quantize_dynamic(
        folder / model["source"][0],
        folder / "q8.onnx",
        weight_type=QuantType.QUInt8,
        op_types_to_quantize=["MatMul", "Gather"],
    )
    check(folder / "q8.onnx", model["int8"])
    print(f"{folder / 'q8.onnx'}: {(folder / 'q8.onnx').stat().st_size} bytes")
