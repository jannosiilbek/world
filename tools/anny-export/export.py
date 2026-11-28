"""Export a skinned, animated glTF human from naver/anny (Mixamo rig).

Usage (from this folder):  uv run python export.py
Writes:
  apps/world/public/assets/models/anny/anny.glb      mesh + skin + Idle/Walk/Run clips
  libs/entities/src/anny/anny-bones.ts                typed bone names, parents and rest heads

Steps:
  1. Build Anny(rig="mixamo", topology="anny") with a fixed adult phenotype; take its rest mesh
     (A-pose), bone frames and skin weights (top 4 influences, renormalized). Z-up -> Y-up, feet on y=0,
     facing +Z.
  2. Re-bind in a T-pose (arms horizontal, like the Soldier/Mixamo rest) so physics retargeting can
     calibrate against it; a "TPose" clip is included.
  3. Retarget the Mixamo clips of three.js' Soldier.glb by bone name. Soldier rests in a T-pose and
     Anny in an A-pose, so each Anny bone is first swung to point where the Soldier bone points at rest
     ("matched pose"); clip frames are then applied as world-space rotation deltas from the Soldier
     rest. Hip translation is scaled by leg length; horizontal root drift is removed (the game moves
     the body).
"""

from __future__ import annotations

import json
from pathlib import Path

import numpy as np
import torch
from pygltflib import GLTF2

import anny

ROOT = Path(__file__).resolve().parents[2]
SOLDIER = ROOT / "apps/world/public/assets/models/gltf/Soldier.glb"
OUT_GLB = ROOT / "apps/world/public/assets/models/anny/anny.glb"
OUT_BONES = ROOT / "libs/entities/src/anny/anny-bones.ts"

# A young adult man of ordinary build (gender 0 = male in Anny). Phenotype values in [0, 1].
PHENOTYPE = {"gender": 0.0, "age": 0.5, "muscle": 0.55, "weight": 0.5, "height": 0.55, "proportions": 0.5}
CLIPS = ["TPose", "Walk", "Run"]  # retargeted from the Soldier; "Idle" is synthesized (its idle is a rifle stance)
FPS = 30

# Z-up (Anny) -> Y-up glTF, Anny's front (-Y) becomes +Z.
C = np.array([[1, 0, 0], [0, 0, 1], [0, -1, 0]], dtype=np.float64)


# ---------------------------------------------------------------- quaternion / matrix helpers
def mat_to_quat(m: np.ndarray) -> np.ndarray:
    """3x3 rotation -> quaternion (x, y, z, w)."""
    t = np.trace(m)
    if t > 0:
        s = np.sqrt(t + 1.0) * 2
        q = [(m[2, 1] - m[1, 2]) / s, (m[0, 2] - m[2, 0]) / s, (m[1, 0] - m[0, 1]) / s, 0.25 * s]
    elif m[0, 0] > m[1, 1] and m[0, 0] > m[2, 2]:
        s = np.sqrt(1.0 + m[0, 0] - m[1, 1] - m[2, 2]) * 2
        q = [0.25 * s, (m[0, 1] + m[1, 0]) / s, (m[0, 2] + m[2, 0]) / s, (m[2, 1] - m[1, 2]) / s]
    elif m[1, 1] > m[2, 2]:
        s = np.sqrt(1.0 + m[1, 1] - m[0, 0] - m[2, 2]) * 2
        q = [(m[0, 1] + m[1, 0]) / s, 0.25 * s, (m[1, 2] + m[2, 1]) / s, (m[0, 2] - m[2, 0]) / s]
    else:
        s = np.sqrt(1.0 + m[2, 2] - m[0, 0] - m[1, 1]) * 2
        q = [(m[0, 2] + m[2, 0]) / s, (m[1, 2] + m[2, 1]) / s, 0.25 * s, (m[1, 0] - m[0, 1]) / s]
    q = np.array(q)
    return q / np.linalg.norm(q)


def quat_to_mat(q) -> np.ndarray:
    x, y, z, w = q
    return np.array(
        [
            [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
            [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
            [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)],
        ]
    )


def slerp(a: np.ndarray, b: np.ndarray, t: float) -> np.ndarray:
    d = float(np.dot(a, b))
    if d < 0:
        b, d = -b, -d
    if d > 0.9995:
        r = a + t * (b - a)
        return r / np.linalg.norm(r)
    th = np.arccos(d)
    return (np.sin((1 - t) * th) * a + np.sin(t * th) * b) / np.sin(th)


def orthonormal(m: np.ndarray) -> np.ndarray:
    u, _, vt = np.linalg.svd(m)
    r = u @ vt
    if np.linalg.det(r) < 0:
        u[:, -1] *= -1
        r = u @ vt
    return r


def swing(a: np.ndarray, b: np.ndarray) -> np.ndarray:
    """Smallest rotation taking direction a onto direction b."""
    a = a / np.linalg.norm(a)
    b = b / np.linalg.norm(b)
    v = np.cross(a, b)
    c = float(np.dot(a, b))
    if c < -0.999999:  # opposite: rotate 180 around any perpendicular axis
        axis = np.cross(a, [1, 0, 0]) if abs(a[0]) < 0.9 else np.cross(a, [0, 1, 0])
        axis /= np.linalg.norm(axis)
        return 2 * np.outer(axis, axis) - np.eye(3)
    vx = np.array([[0, -v[2], v[1]], [v[2], 0, -v[0]], [-v[1], v[0], 0]])
    return np.eye(3) + vx + vx @ vx / (1 + c)


# ---------------------------------------------------------------- Anny
def build_anny():
    model = anny.Anny(rig="mixamo", topology="anny")
    with torch.no_grad():
        out = model(phenotype_kwargs=PHENOTYPE, return_bone_ends=True)
    verts = out["rest_vertices"][0].double().numpy() @ C.T
    poses = out["rest_bone_poses"][0].double().numpy()
    heads = out["rest_bone_heads"][0].double().numpy() @ C.T
    tails = out["rest_bone_tails"][0].double().numpy() @ C.T
    rots = np.stack([C @ orthonormal(p[:3, :3]) for p in poses])
    lift = -verts[:, 1].min()
    verts[:, 1] += lift
    heads[:, 1] += lift
    tails[:, 1] += lift
    assert np.allclose(poses[:, :3, 3] @ C.T + [0, lift, 0], heads, atol=1e-4), "bone pose origin != head"
    return {
        "names": list(model.bone_labels),
        "parents": list(model.bone_parents),
        "verts": verts,
        "faces": model.faces.numpy(),
        "uvs": model.texture_coordinates.double().numpy(),
        "face_uvs": model.face_texture_coordinate_indices.numpy(),
        "bone_idx": model.vertex_bone_indices.numpy(),
        "bone_w": model.vertex_bone_weights.double().numpy(),
        "rots": rots,
        "heads": heads,
        "tails": tails,
    }


# ---------------------------------------------------------------- Soldier clips
class Soldier:
    def __init__(self, path: Path):
        g = GLTF2().load(str(path))
        self.g = g
        self.blob = g.binary_blob()
        self.parent = {c: i for i, n in enumerate(g.nodes) for c in (n.children or [])}
        self.by_name = {n.name: i for i, n in enumerate(g.nodes)}
        self.children = {i: list(n.children or []) for i, n in enumerate(g.nodes)}

    def accessor(self, idx: int) -> np.ndarray:
        a = self.g.accessors[idx]
        bv = self.g.bufferViews[a.bufferView]
        n = {"SCALAR": 1, "VEC3": 3, "VEC4": 4}[a.type]
        start = (bv.byteOffset or 0) + (a.byteOffset or 0)
        return np.frombuffer(self.blob, dtype=np.float32, count=a.count * n, offset=start).reshape(a.count, n)

    def rest_trs(self):
        trs = {}
        for i, n in enumerate(self.g.nodes):
            trs[i] = (
                np.array(n.translation or [0, 0, 0], float),
                np.array(n.rotation or [0, 0, 0, 1], float),
                np.array(n.scale or [1, 1, 1], float),
            )
        return trs

    def clip(self, name: str):
        anim = next(a for a in self.g.animations if a.name == name)
        tracks = {}
        duration = 0.0
        for ch in anim.channels:
            s = anim.samplers[ch.sampler]
            t = self.accessor(s.input)[:, 0]
            v = self.accessor(s.output)
            tracks[(ch.target.node, ch.target.path)] = (t, v)
            duration = max(duration, float(t[-1]))
        return tracks, duration

    @staticmethod
    def sample(track, time: float, rot: bool):
        t, v = track
        if time <= t[0]:
            return v[0].astype(float)
        if time >= t[-1]:
            return v[-1].astype(float)
        i = int(np.searchsorted(t, time)) - 1
        f = (time - t[i]) / (t[i + 1] - t[i])
        a, b = v[i].astype(float), v[i + 1].astype(float)
        return slerp(a, b, f) if rot else a + (b - a) * f

    def world(self, trs) -> dict[int, np.ndarray]:
        """4x4 world matrices (Y-up, metres, facing +Z) of every node."""
        face = np.diag([-1.0, 1.0, -1.0, 1.0])  # Soldier faces -Z; turn it to +Z like Anny
        out: dict[int, np.ndarray] = {}

        def get(i: int) -> np.ndarray:
            if i in out:
                return out[i]
            t, r, s = trs[i]
            m = np.eye(4)
            m[:3, :3] = quat_to_mat(r) * s
            m[:3, 3] = t
            p = self.parent.get(i)
            out[i] = (get(p) if p is not None else face) @ m
            return out[i]

        for i in trs:
            get(i)
        return out


# ---------------------------------------------------------------- retarget
DIRECTION_CHILD = {"Hips": "Spine", "Spine2": "Neck", "LeftHand": "LeftHandMiddle1", "RightHand": "RightHandMiddle1"}


def soldier_dir(sol: Soldier, world, name: str):
    i = sol.by_name[name]
    short = name.split(":")[1]
    kids = sol.children[i]
    if short in DIRECTION_CHILD:
        kids = [sol.by_name["mixamorig:" + DIRECTION_CHILD[short]]]
    if not kids:
        return None
    d = world[kids[0]][:3, 3] - world[i][:3, 3]
    n = np.linalg.norm(d)
    return d / n if n > 1e-6 else None


def fk_positions(a, world_rots):
    """Joint positions from world rotations, keeping Anny's rest bone offsets."""
    pos = np.zeros_like(a["heads"])
    for b, p in enumerate(a["parents"]):
        if p < 0:
            pos[b] = a["heads"][b]
        else:
            local = a["rots"][p].T @ (a["heads"][b] - a["heads"][p])
            pos[b] = pos[p] + world_rots[p] @ local
    return pos


def matched_pose(a, sol: Soldier) -> np.ndarray:
    """World rotations that point every Anny bone where the Soldier's bone points at rest (T-pose)."""
    srest = sol.world(sol.rest_trs())
    out = []
    for b, n in enumerate(a["names"]):
        d_s = soldier_dir(sol, srest, n)
        d_a = a["tails"][b] - a["heads"][b]
        out.append((swing(d_a, d_s) if d_s is not None else np.eye(3)) @ a["rots"][b])
    return np.stack(out)


def rebind_to_tpose(a, sol: Soldier) -> None:
    """Re-pose Anny's A-pose rest into the Soldier's T-pose (linear blend skinning) and bind there."""
    rots = matched_pose(a, sol)
    heads = fk_positions(a, rots)
    skin = np.zeros((len(rots), 4, 4))
    for b in range(len(rots)):
        rest, posed = np.eye(4), np.eye(4)
        rest[:3, :3], rest[:3, 3] = a["rots"][b], a["heads"][b]
        posed[:3, :3], posed[:3, 3] = rots[b], heads[b]
        skin[b] = posed @ np.linalg.inv(rest)
    vh = np.concatenate([a["verts"], np.ones((len(a["verts"]), 1))], axis=1)
    m = np.einsum("vk,vkij->vij", a["bone_w"], skin[a["bone_idx"]])
    verts = np.einsum("vij,vj->vi", m, vh)[:, :3]
    tails = np.stack([heads[b] + rots[b] @ a["rots"][b].T @ (a["tails"][b] - a["heads"][b]) for b in range(len(rots))])
    lift = -verts[:, 1].min()
    for k, v in (("verts", verts), ("heads", heads), ("tails", tails)):
        v[:, 1] += lift
        a[k] = v
    a["rots"] = rots


def retarget(a, sol: Soldier):
    names = a["names"]
    rest = sol.rest_trs()
    srest = sol.world(rest)
    sidx = [sol.by_name[n] for n in names]
    srest_rot = [orthonormal(srest[i][:3, :3]) for i in sidx]
    matched = matched_pose(a, sol)

    hips = sidx[0]
    ratio = a["heads"][0][1] / srest[hips][1, 3]
    clips = {}
    for clip in CLIPS:
        tracks, duration = sol.clip(clip)
        times = np.arange(0, duration + 1e-6, 1 / FPS)
        local_q = np.zeros((len(times), len(names), 4))
        hip_t = np.zeros((len(times), 3))
        for f, t in enumerate(times):
            trs = dict(rest)
            for (node, path), tr in tracks.items():
                tt, rr, ss = trs[node]
                if path == "translation":
                    tt = sol.sample(tr, t, False)
                elif path == "rotation":
                    rr = sol.sample(tr, t, True)
                trs[node] = (tt, rr, ss)
            w = sol.world(trs)
            world_rots = np.stack(
                [orthonormal(w[i][:3, :3]) @ srest_rot[b].T @ matched[b] for b, i in enumerate(sidx)]
            )
            for b, p in enumerate(a["parents"]):
                local = world_rots[b] if p < 0 else world_rots[p].T @ world_rots[b]
                local_q[f, b] = mat_to_quat(local)
            hip_t[f] = a["heads"][0] + (w[hips][:3, 3] - srest[hips][:3, 3]) * ratio
        # Remove horizontal root motion (linear drift), keep the sway.
        for axis in (0, 2):
            hip_t[:, axis] -= np.linspace(0, hip_t[-1, axis] - hip_t[0, axis], len(times))
            hip_t[:, axis] -= hip_t[:, axis].mean() - a["heads"][0][axis]
        # Keep quaternion sign continuity for clean interpolation.
        for f in range(1, len(times)):
            flip = np.sum(local_q[f] * local_q[f - 1], axis=1) < 0
            local_q[f, flip] *= -1
        clips[clip] = (times, local_q, hip_t)
    return clips


def rot(axis: str, deg: float) -> np.ndarray:
    c, s_ = np.cos(np.radians(deg)), np.sin(np.radians(deg))
    if axis == "x":
        return np.array([[1, 0, 0], [0, c, -s_], [0, s_, c]])
    if axis == "y":
        return np.array([[c, 0, s_], [0, 1, 0], [-s_, 0, c]])
    return np.array([[c, -s_, 0], [s_, c, 0], [0, 0, 1]])


def synth_idle(a, seconds: float = 8.0):
    """Relaxed standing: arms down, soft elbows and fingers, slow breathing and weight sway (loops)."""
    names = [n.split(":")[1] for n in a["names"]]
    parents, rest = a["parents"], a["rots"]
    times = np.arange(0, seconds + 1e-6, 1 / FPS)
    local_q = np.zeros((len(times), len(names), 4))
    hip_t = np.zeros((len(times), 3))
    for f, t in enumerate(times):
        breath = np.sin(2 * np.pi * t / 4.0)  # 4 s breathing cycle
        sway = np.sin(2 * np.pi * t / seconds)  # one weight shift per loop
        tweak = {
            "Hips": rot("z", 1.2 * sway),
            "Spine1": rot("x", -1.0 * breath),
            "Spine2": rot("x", -0.8 * breath) @ rot("z", -1.0 * sway),
            "Neck": rot("x", 4 + 0.5 * breath),
            "LeftShoulder": rot("z", -1.0 * breath),
            "RightShoulder": rot("z", 1.0 * breath),
            "LeftArm": rot("x", -6) @ rot("z", -76 + 1.5 * breath),
            "RightArm": rot("x", -6) @ rot("z", 76 - 1.5 * breath),
            "LeftForeArm": rot("x", -14) @ rot("y", 20),
            "RightForeArm": rot("x", -14) @ rot("y", -20),
            "LeftUpLeg": rot("z", -1.5 + 0.8 * sway),
            "RightUpLeg": rot("z", 1.5 + 0.8 * sway),
            "LeftFoot": rot("z", 1.5 - 0.8 * sway),
            "RightFoot": rot("z", -1.5 - 0.8 * sway),
        }
        world = np.zeros_like(rest)
        for b, p in enumerate(parents):
            base = rest[b] if p < 0 else world[p] @ rest[p].T @ rest[b]
            d = tweak.get(names[b])
            if d is None and ("Hand" in names[b] and names[b][-1] in "123"):
                d = rot("x", -12) if "Thumb" not in names[b] else rot("y", 6)  # relaxed curl
            world[b] = (d @ base) if d is not None else base
        for b, p in enumerate(parents):
            local_q[f, b] = mat_to_quat(world[b] if p < 0 else world[p].T @ world[b])
        hip_t[f] = a["heads"][0] + [0.012 * sway, -0.004 - 0.002 * breath, 0]
    return times, local_q, hip_t


# ---------------------------------------------------------------- glTF writer
class Writer:
    def __init__(self):
        self.buf = bytearray()
        self.views, self.accessors = [], []

    def add(self, arr: np.ndarray, kind: str, comp: int, target=None, minmax=False) -> int:
        while len(self.buf) % 4:
            self.buf.append(0)
        data = arr.tobytes()
        view = {"buffer": 0, "byteOffset": len(self.buf), "byteLength": len(data)}
        if target:
            view["target"] = target
        self.views.append(view)
        self.buf += data
        acc = {"bufferView": len(self.views) - 1, "componentType": comp, "count": int(arr.shape[0]), "type": kind}
        if minmax:
            acc["min"] = arr.min(axis=0).reshape(-1).tolist()
            acc["max"] = arr.max(axis=0).reshape(-1).tolist()
        self.accessors.append(acc)
        return len(self.accessors) - 1


def vertex_normals(verts, faces):
    n = np.zeros_like(verts)
    fn = np.cross(verts[faces[:, 1]] - verts[faces[:, 0]], verts[faces[:, 2]] - verts[faces[:, 0]])
    for k in range(3):
        np.add.at(n, faces[:, k], fn)
    return n / np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-12)


def write_glb(a, clips):
    faces, face_uvs = a["faces"], a["face_uvs"]
    normals = vertex_normals(a["verts"], faces)  # on the welded mesh: no seams at UV splits
    pairs = np.stack([faces.reshape(-1), face_uvs.reshape(-1)], axis=1)
    uniq, inverse = np.unique(pairs, axis=0, return_inverse=True)
    vi, ui = uniq[:, 0], uniq[:, 1]
    pos = a["verts"][vi].astype(np.float32)
    nor = normals[vi].astype(np.float32)
    uv = a["uvs"][ui].astype(np.float32)
    uv[:, 1] = 1 - uv[:, 1]  # OBJ (bottom-left origin) -> glTF (top-left)
    idx = inverse.reshape(-1).astype(np.uint32)

    order = np.argsort(-a["bone_w"], axis=1)[:, :4]
    j4 = np.take_along_axis(a["bone_idx"], order, axis=1)[vi].astype(np.uint16)
    w4 = np.take_along_axis(a["bone_w"], order, axis=1)[vi]
    w4 = (w4 / w4.sum(axis=1, keepdims=True)).astype(np.float32)
    j4[w4 == 0] = 0

    w = Writer()
    prim = {
        "attributes": {
            "POSITION": w.add(pos, "VEC3", 5126, 34962, minmax=True),
            "NORMAL": w.add(nor, "VEC3", 5126, 34962),
            "TEXCOORD_0": w.add(uv, "VEC2", 5126, 34962),
            "JOINTS_0": w.add(j4, "VEC4", 5123, 34962),
            "WEIGHTS_0": w.add(w4, "VEC4", 5126, 34962),
        },
        "indices": w.add(idx, "SCALAR", 5125, 34963),
        "material": 0,
    }

    names, parents, rots, heads = a["names"], a["parents"], a["rots"], a["heads"]
    nodes = []
    for b, n in enumerate(names):
        p = parents[b]
        if p < 0:
            t, r = heads[b], rots[b]
        else:
            t, r = rots[p].T @ (heads[b] - heads[p]), rots[p].T @ rots[b]
        nodes.append({"name": n, "translation": t.tolist(), "rotation": mat_to_quat(r).tolist()})
    for b, p in enumerate(parents):
        if p >= 0:
            nodes[p].setdefault("children", []).append(b)
    ibm = []
    for b in range(len(names)):
        m = np.eye(4)
        m[:3, :3], m[:3, 3] = rots[b], heads[b]
        ibm.append(np.linalg.inv(m).T.reshape(-1))  # column-major
    skin = {"joints": list(range(len(names))), "skeleton": 0, "inverseBindMatrices": w.add(np.array(ibm, np.float32), "MAT4", 5126)}
    mesh_node = len(nodes)
    nodes.append({"name": "Anny", "mesh": 0, "skin": 0})

    animations = []
    for clip, (times, local_q, hip_t) in clips.items():
        tin = w.add(times.astype(np.float32).reshape(-1, 1), "SCALAR", 5126, minmax=True)
        samplers, channels = [], []
        for b in range(len(names)):
            samplers.append({"input": tin, "output": w.add(local_q[:, b].astype(np.float32), "VEC4", 5126)})
            channels.append({"sampler": len(samplers) - 1, "target": {"node": b, "path": "rotation"}})
        samplers.append({"input": tin, "output": w.add(hip_t.astype(np.float32), "VEC3", 5126)})
        channels.append({"sampler": len(samplers) - 1, "target": {"node": 0, "path": "translation"}})
        animations.append({"name": clip, "samplers": samplers, "channels": channels})

    gltf = {
        "asset": {"version": "2.0", "generator": "world/tools/anny-export (naver/anny %s)" % anny.__version__},
        "scene": 0,
        "scenes": [{"nodes": [0, mesh_node]}],
        "nodes": nodes,
        "meshes": [{"name": "Anny", "primitives": [prim]}],
        "materials": [{"name": "Skin", "pbrMetallicRoughness": {"baseColorFactor": [0.8, 0.62, 0.52, 1], "metallicFactor": 0, "roughnessFactor": 0.55}}],
        "skins": [skin],
        "animations": animations,
        "accessors": w.accessors,
        "bufferViews": w.views,
        "buffers": [{"byteLength": len(w.buf)}],
    }
    while len(w.buf) % 4:
        w.buf.append(0)
    js = json.dumps(gltf, separators=(",", ":")).encode()
    js += b" " * ((4 - len(js) % 4) % 4)
    body = bytearray()
    body += np.array([0x46546C67, 2, 12 + 8 + len(js) + 8 + len(w.buf)], np.uint32).tobytes()
    body += np.array([len(js), 0x4E4F534A], np.uint32).tobytes() + js
    body += np.array([len(w.buf), 0x004E4942], np.uint32).tobytes() + w.buf
    OUT_GLB.parent.mkdir(parents=True, exist_ok=True)
    OUT_GLB.write_bytes(bytes(body))
    print(f"wrote {OUT_GLB.relative_to(ROOT)}: {len(pos)} verts, {len(idx) // 3} tris, {len(body) / 1e6:.1f} MB")


def write_bones(a):
    names, parents, heads = a["names"], a["parents"], a["heads"]
    lines = [
        "// Generated by tools/anny-export/export.py. Do not edit by hand.",
        "// Skeleton of the exported Anny human (naver/anny, rig=\"mixamo\"): glTF node names, parent",
        "// indices (-1 = root) and rest-pose joint positions in metres (Y up, feet at y=0, facing +Z).",
        "",
        "export const ANNY_BONES = [",
    ]
    for b, n in enumerate(names):
        h = ", ".join(f"{v:.4f}" for v in heads[b])
        lines.append(f"  {{ name: '{n}', parent: {parents[b]}, rest: [{h}] }},")
    lines += [
        "] as const;",
        "",
        "export type AnnyBoneName = (typeof ANNY_BONES)[number]['name'];",
        "",
        f"/** Standing height of the exported model (m). */",
        f"export const ANNY_HEIGHT = {a['verts'][:, 1].max():.4f};",
        "",
    ]
    OUT_BONES.parent.mkdir(parents=True, exist_ok=True)
    OUT_BONES.write_text("\n".join(lines))
    print(f"wrote {OUT_BONES.relative_to(ROOT)}")


if __name__ == "__main__":
    a = build_anny()
    print(f"anny {anny.__version__}: height {a['verts'][:, 1].max():.3f} m, {len(a['names'])} bones")
    sol = Soldier(SOLDIER)
    rebind_to_tpose(a, sol)
    clips = retarget(a, sol)
    clips["Idle"] = synth_idle(a)
    write_glb(a, clips)
    write_bones(a)
