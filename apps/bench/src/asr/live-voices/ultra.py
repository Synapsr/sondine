"""Parakeet Ultra for speech.cpp, without its converter, which reads only NeMo's pickled file.

usage: python ultra.py parakeet-tdt-0.6B-v3-F16.gguf model.safetensors parakeet-ultra-F16.gguf

Ultra is Parakeet v3 trained further: the same layers, tokenizer and settings. So this takes speech.cpp's
own v3 file, keeps its settings, its tokens and its mel filterbank, and puts Ultra's weights in place of v3's, with
the transformations of speech.cpp 0.9.3's `reference/fastconformer/convert.py` (the GLU convolution split in two, the
batch norm folded into the depthwise convolution, the two biases of each LSTM layer summed). Ultra's extra voice
activity head is left out. It prints how close each weight is to v3's: a wrong one would not correlate.
"""

import sys

import numpy as np
from gguf import GGUFReader, GGUFValueType, GGUFWriter
from safetensors.numpy import load_file

BATCH_NORM_EPS = 1e-5  # torch.nn.BatchNorm1d's default, which NeMo's conformer keeps

source, weights, out = sys.argv[1:]
ultra = {k: v.astype(np.float32) for k, v in load_file(weights).items()}
used = set()


def take(name):
    used.add(name)
    return ultra[name]


def layer_tensor(at, part):
    a = f"encoder.layers.{at}."
    plain = {
        "ff1_norm": "norm_feed_forward1", "ff1_up": "feed_forward1.linear1", "ff1_down": "feed_forward1.linear2",
        "ff2_norm": "norm_feed_forward2", "ff2_up": "feed_forward2.linear1", "ff2_down": "feed_forward2.linear2",
        "attn_norm": "norm_self_att", "attn_q": "self_attn.q_proj", "attn_k": "self_attn.k_proj",
        "attn_v": "self_attn.v_proj", "attn_out": "self_attn.o_proj", "attn_pos": "self_attn.relative_k_proj",
        "conv_norm": "norm_conv", "out_norm": "norm_out",
    }
    if part in ("attn_pos_bias_u", "attn_pos_bias_v"):
        return take(a + "self_attn.bias_" + part[-1])
    name, kind = part.rsplit(".", 1)
    if name in plain:
        return take(f"{a}{plain[name]}.{kind}")
    if name in ("conv_pw1_a", "conv_pw1_gate"):
        both = take(a + "conv.pointwise_conv1.weight")[:, :, 0]
        half = len(both) // 2
        return both[:half] if name == "conv_pw1_a" else both[half:]
    if name == "conv_pw2":
        return take(a + "conv.pointwise_conv2.weight")[:, :, 0]
    assert name == "conv_dw", part
    norm = a + "conv.norm."
    scale = take(norm + "weight") / np.sqrt(take(norm + "running_var") + BATCH_NORM_EPS)
    if kind == "weight":
        return take(a + "conv.depthwise_conv.weight")[:, 0, :] * scale[:, None]
    return take(norm + "bias") - take(norm + "running_mean") * scale


def tensor(name):
    """Ultra's weight for this tensor of v3's file, or None for the frontend, which is not trained."""
    parts = name.split(".")
    if parts[0] == "frontend":
        return None
    if parts[0] == "blk":
        return layer_tensor(int(parts[1]), ".".join(parts[2:]))
    if name.startswith("sub.out."):
        return take("encoder.subsampling.linear." + parts[-1])
    if name.startswith("sub.conv."):
        at = int(parts[2])
        index = 0 if at == 0 else 3 * at - 1 if parts[3] == "dw" else 3 * at
        data = take(f"encoder.subsampling.layers.{index}.{parts[-1]}")
        return data[:, :, 0, 0] if name.endswith("pw.weight") else data
    if name == "pred.embed.weight":
        return take("decoder.embedding.weight")
    if parts[:2] == ["pred", "lstm"]:
        lstm = "decoder.lstm."
        if parts[3] == "bias":
            return take(f"{lstm}bias_ih_l{parts[2]}") + take(f"{lstm}bias_hh_l{parts[2]}")
        return take(f"{lstm}weight_{parts[3]}_l{parts[2]}")
    heads = {"enc": "encoder_projector", "pred": "decoder.decoder_projector", "out": "joint.head"}
    return take(f"{heads[parts[1]]}.{parts[2]}")


class Writer(GGUFWriter):
    """Writes an empty array of a given type, which speech.cpp requires and GGUFWriter refuses."""

    def _pack_val(self, val, vtype, add_vtype, sub_type=None):
        if vtype == GGUFValueType.ARRAY and sub_type is not None and len(val) == 0:
            return (self._pack("I", vtype) if add_vtype else b"") + self._pack("I", sub_type) + self._pack("Q", 0)
        return super()._pack_val(val, vtype, add_vtype, sub_type)


reader = GGUFReader(source)
writer = Writer(out, "fastconformer")
REPOSITORY = "https://huggingface.co/moondream/parakeet-ultra"
REVISION = "73175eb7aeb0d82f1e2a6b53b3aabc10a90bcd0b"  # of model.safetensors, sha256 c9608f36d0ab956c…
renamed = {"general.name": "parakeet-ultra", "general.organization": "moondream", "general.basename": "parakeet-ultra",
           "general.source.url": f"{REPOSITORY}/tree/{REVISION}",
           "general.source.repo_url": REPOSITORY}
for key, field in reader.fields.items():
    if key.startswith("GGUF.") or key in ("general.architecture", "general.version"):
        continue
    value = renamed.get(key, field.contents())
    if field.types[0] == GGUFValueType.ARRAY:
        # The reader drops the type of an empty array: in this file they are the breaks (text) and the byte pieces.
        empty = GGUFValueType.INT32 if key.endswith("byte_pieces") else GGUFValueType.STRING
        element = field.types[1] if len(field.types) > 1 else empty
        writer.add_key_value(key, value, GGUFValueType.ARRAY, sub_type=element)
    else:
        writer.add_key_value(key, value, field.types[0])

closeness = []
for old in reader.tensors:
    data = tensor(old.name)
    if data is None:
        writer.add_tensor(old.name, np.array(old.data))
        continue
    assert data.shape == old.data.shape, (old.name, data.shape, old.data.shape)
    x, y = data.ravel().astype(np.float64), old.data.ravel().astype(np.float64)
    closeness.append((float(x @ y / np.sqrt((x @ x) * (y @ y))), old.name))
    writer.add_tensor(old.name, np.ascontiguousarray(data, dtype=old.data.dtype))

left = sorted(k for k in ultra if k not in used and not k.endswith("num_batches_tracked"))
assert all(k.startswith("vad_head.") for k in left), left
closeness.sort()
print(f"{len(closeness)} weights replaced, {len(left)} left out (the voice activity head)")
print("closest to v3, by cosine: median", round(closeness[len(closeness) // 2][0], 4))
for value, name in closeness[:8]:
    print(f"  {value:.4f} {name}")
writer.write_header_to_file()
writer.write_kv_data_to_file()
writer.write_tensors_to_file()
writer.close()
