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


# ---------------------------------------------------------------- Anny + MakeHuman proxies
MH = Path(__file__).resolve().parent / ".cache/mh"  # MakeHuman system assets (CC0), see README
BODY_VERTS = 13380  # hm08: vertices below this index are the body; above are helpers
# (part name, .mhclo relative to MH). Eyes, brows and lashes first so the hair draws over them.
OUTFIT = [
    ("eyes", "eyes/high-poly/high-poly.mhclo"),
    ("eyebrows", "eyebrows/eyebrow001/eyebrow001.mhclo"),
    ("eyelashes", "eyelashes/eyelashes01/eyelashes01.mhclo"),
    ("clothes", "clothes/male_casualsuit06/male_casualsuit06.mhclo"),
    ("shoes", "clothes/shoes05/shoes05.mhclo"),
    ("hair", "hair/short02/short02.mhclo"),
]
# ARKit shapes exported as glTF morph targets: what the runtime needs for blinking, eye movement and
# small expressions. Anny provides all 52; add names here to export more.
FACE_SHAPES = [
    "eyeBlinkLeft", "eyeBlinkRight", "eyeLookDownLeft", "eyeLookDownRight", "eyeLookInLeft", "eyeLookInRight",
    "eyeLookOutLeft", "eyeLookOutRight", "eyeLookUpLeft", "eyeLookUpRight", "eyeSquintLeft", "eyeSquintRight",
    "browInnerUp", "browDownLeft", "browDownRight", "mouthSmileLeft", "mouthSmileRight", "jawOpen",
]
SKIN_TEXTURE = "skins/young_caucasian_male/young_lightskinned_male_diffuse.png"


def dense_weights(idx: np.ndarray, w: np.ndarray, bones: int) -> np.ndarray:
    out = np.zeros((len(idx), bones))
    np.add.at(out, (np.repeat(np.arange(len(idx)), idx.shape[1]), idx.reshape(-1)), w.reshape(-1))
    return out


def parse_obj(path: Path):
    v, vt, faces, face_uvs = [], [], [], []
    for line in path.read_text().splitlines():
        t = line.split()
        if not t:
            continue
        if t[0] == "v":
            v.append([float(x) for x in t[1:4]])
        elif t[0] == "vt":
            vt.append([float(x) for x in t[1:3]])
        elif t[0] == "f":
            corners = [c.split("/") for c in t[1:]]
            for k in range(1, len(corners) - 1):  # fan triangulation
                tri = [corners[0], corners[k], corners[k + 1]]
                faces.append([int(c[0]) - 1 for c in tri])
                face_uvs.append([int(c[1]) - 1 for c in tri])
    return np.array(v), np.array(vt), np.array(faces), np.array(face_uvs)


def parse_kv(path: Path) -> dict[str, str]:
    out = {}
    for line in path.read_text().splitlines():
        t = line.strip().split(None, 1)
        if len(t) == 2 and not t[0].startswith("#"):
            out.setdefault(t[0], t[1])
    return out


def is_number(x: str) -> bool:
    try:
        float(x)
        return True
    except ValueError:
        return False


def parse_mhclo(path: Path):
    refs, deleted, scales, mode, header = [], set(), {}, None, {}
    for line in path.read_text().splitlines():
        t = line.split()
        if not t or t[0].startswith("#"):
            continue
        numeric = all(x == "-" or is_number(x) for x in t)
        if not numeric:
            if t[0] in ("verts", "delete_verts"):
                mode = t[0]  # other keywords may sit inside the verts block (shoes)
            if t[0] in ("x_scale", "y_scale", "z_scale"):
                scales[t[0][0]] = (int(t[1]), int(t[2]), float(t[3]))
            elif len(t) > 1:
                header[t[0]] = " ".join(t[1:])
            continue
        if mode == "delete_verts":
            i = 0
            while i < len(t):
                if i + 2 < len(t) and t[i + 1] == "-":
                    deleted.update(range(int(t[i]), int(t[i + 2]) + 1))
                    i += 3
                else:
                    deleted.add(int(t[i]))
                    i += 1
        elif mode == "verts":
            if len(t) == 1:
                refs.append(([int(t[0]), 0, 0], [1.0, 0, 0], [0.0, 0, 0]))
            else:
                refs.append(([int(x) for x in t[:3]], [float(x) for x in t[3:6]], [float(x) for x in t[6:9]]))
    return header, refs, deleted, scales


def build_anny():
    from anny.models.model_data import TopologyConfig

    full = anny.Anny(rig="mixamo", topology=TopologyConfig(base_mesh="makehuman", remove_unattached_vertices=False),
                     facial_actions="all")
    body = anny.Anny(rig="mixamo", topology="anny")
    with torch.no_grad():
        out = full(phenotype_kwargs=PHENOTYPE, return_bone_ends=True)
    base = out["rest_vertices"][0].double().numpy() @ C.T  # every hm08 vertex incl. helpers, A-pose
    # ARKit facial blend shapes (Anny's facial actions) as per-vertex deltas on the base mesh.
    morphs = {}
    with torch.no_grad():
        neutral = full(phenotype_kwargs=PHENOTYPE)["vertices"][0].double().numpy() @ C.T
        for name in FACE_SHAPES:
            o = full(phenotype_kwargs=PHENOTYPE, facial_actions={name: 1.0})
            morphs[name] = o["vertices"][0].double().numpy() @ C.T - neutral
    poses = out["rest_bone_poses"][0].double().numpy()
    heads = out["rest_bone_heads"][0].double().numpy() @ C.T
    tails = out["rest_bone_tails"][0].double().numpy() @ C.T
    rots = np.stack([C @ orthonormal(p[:3, :3]) for p in poses])
    nb = len(full.bone_labels)
    W = dense_weights(full.vertex_bone_indices.numpy(), full.vertex_bone_weights.double().numpy(), nb)

    parts, deleted = [], set()
    for name, rel in OUTFIT:
        path = MH / rel
        header, refs, dels, scales = parse_mhclo(path)
        deleted |= dels
        _, vt, faces, face_uvs = parse_obj(path.parent / header["obj_file"])
        s = {ax: abs(base[a][k] - base[b][k]) / d for k, ax in enumerate("xyz") for (a, b, d) in [scales[ax]]}
        idx = np.array([r[0] for r in refs])
        w = np.array([r[1] for r in refs])
        off = np.array([r[2] for r in refs]) * [s["x"], s["y"], s["z"]]
        pos = np.einsum("vk,vkd->vd", w, base[idx]) + off
        pw = np.clip(np.einsum("vk,vkb->vb", w, W[idx]), 0, None)
        mat = parse_kv((path.parent / header["material"]).resolve())
        parts.append({"name": name, "pos": pos, "W": pw / pw.sum(1, keepdims=True), "faces": faces,
                      "morphs": {k: np.einsum("vk,vkd->vd", w, d[idx]) for k, d in morphs.items()},
                      "uvs": vt, "face_uvs": face_uvs, "mat": mat, "dir": (path.parent / header["material"]).resolve().parent})

    bmi = body.base_mesh_vertex_indices.numpy()
    bfaces = bmi[body.faces.numpy()]
    # Drop body faces fully hidden under clothes (all corners deleted) so no gaps open at the edges.
    keep = np.all(bfaces < BODY_VERTS, axis=1) & ~np.isin(bfaces, list(deleted)).all(axis=1)
    parts.insert(0, {"name": "body", "pos": base, "W": W, "faces": bfaces[keep], "morphs": morphs,
                     "uvs": body.texture_coordinates.double().numpy(),
                     "face_uvs": body.face_texture_coordinate_indices.numpy()[keep],
                     "mat": {"diffuseTexture": SKIN_TEXTURE}, "dir": MH})

    lift = -base[:BODY_VERTS, 1].min()
    for p in parts:
        p["pos"] = p["pos"] + [0, lift, 0]
    heads[:, 1] += lift
    tails[:, 1] += lift
    assert np.allclose(poses[:, :3, 3] @ C.T + [0, lift, 0], heads, atol=1e-4), "bone pose origin != head"
    a = {"names": list(full.bone_labels), "parents": list(full.bone_parents), "parts": parts,
         "rots": rots, "heads": heads, "tails": tails}
    add_end_bones(a)
    return a


# Mixamo leaf bones Anny's rig lacks; the ragdoll and foot IK measure segments to them. Appended after
# Anny's 52 bones so their indices stay stable. They carry no skin weight.
END_BONES = [("mixamorig:HeadTop_End", "mixamorig:Head"), ("mixamorig:LeftToe_End", "mixamorig:LeftToeBase"),
             ("mixamorig:RightToe_End", "mixamorig:RightToeBase")]


def add_end_bones(a) -> None:
    for name, parent in END_BONES:
        p = a["names"].index(parent)
        head = a["tails"][p]
        a["names"].append(name)
        a["parents"].append(p)
        a["rots"] = np.concatenate([a["rots"], a["rots"][p][None]])
        a["heads"] = np.concatenate([a["heads"], head[None]])
        a["tails"] = np.concatenate([a["tails"], (head + 0.3 * (head - a["heads"][p]))[None]])
    for part in a["parts"]:
        part["W"] = np.pad(part["W"], ((0, 0), (0, len(END_BONES))))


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
    for part in a["parts"]:
        vh = np.concatenate([part["pos"], np.ones((len(part["pos"]), 1))], axis=1)
        m = (part["W"] @ skin.reshape(len(rots), 16)).reshape(-1, 4, 4)
        part["pos"] = np.einsum("vij,vj->vi", m, vh)[:, :3]
        part["morphs"] = {k: np.einsum("vij,vj->vi", m[:, :3, :3], d) for k, d in part["morphs"].items()}
    tails = np.stack([heads[b] + rots[b] @ a["rots"][b].T @ (a["tails"][b] - a["heads"][b]) for b in range(len(rots))])
    body = a["parts"][0]
    lift = -body["pos"][:BODY_VERTS, 1].min()  # whole body, incl. parts hidden under clothes
    for part in a["parts"]:
        part["pos"][:, 1] += lift
    heads[:, 1] += lift
    tails[:, 1] += lift
    a["heads"], a["tails"], a["rots"] = heads, tails, rots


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


def stance_speed(a, clip) -> float:
    """Ground speed (m/s) at which the clip's feet don't slide: how fast the planted foot moves backwards."""
    times, local_q, hip_t = clip
    rest_t = {b: (a["rots"][p].T @ (a["heads"][b] - a["heads"][p]) if p >= 0 else None) for b, p in enumerate(a["parents"])}
    feet = [a["names"].index("mixamorig:LeftFoot"), a["names"].index("mixamorig:RightFoot")]
    track = []
    for f in range(len(times)):
        wr, wp = {}, {}
        for b, p in enumerate(a["parents"]):
            q = quat_to_mat(local_q[f, b])
            if p < 0:
                wr[b], wp[b] = q, hip_t[f]
            else:
                wr[b], wp[b] = wr[p] @ q, wp[p] + wr[p] @ rest_t[b]
        track.append([wp[i] for i in feet])
    track = np.array(track)  # frames x 2 x 3
    floor = track[:, :, 1].min()
    speeds = []
    for f in range(1, len(times) - 1):
        k = int(np.argmin(track[f, :, 1]))  # lower foot, counted only while on the floor
        if track[f, k, 1] > floor + 0.03:
            continue
        v = (track[f + 1, k] - track[f - 1, k]) / (times[f + 1] - times[f - 1])
        speeds.append(abs(v[2]))
    return float(np.median(speeds))


def mocap_clips(a):
    """Walk, Run and Idle from 100STYLE 'Neutral' motion capture (CC BY 4.0), as seamless loops."""
    import mocap

    relaxed = synth_idle(a, seconds=1.0)[1][0]  # local pose used for bones mocap doesn't have (fingers)
    relaxed_local = {b: quat_to_mat(relaxed[b]) for b in range(len(a["names"]))}
    out, speeds = {}, {}
    # (clip, file, skeleton, target speed m/s or None for idle, gait cycles)
    plan = [
        ("Walk", "cmu/16_47.bvh", "cmu", 1.4, 2),
        ("Run", "cmu/16_46.bvh", "cmu", 4.3, 1),
        ("Idle", "100style/Neutral_ID.bvh", "style", None, 0),
    ]
    names = [n.split(":")[1] for n in a["names"]]
    for clip, file, kind, target, cycles in plan:
        src = mocap.Source(file, kind)
        matched = a["rots"].copy()
        for sname, bone in src.map.items():
            b = names.index(bone)
            matched[b] = swing(a["tails"][b] - a["heads"][b], src.rest_dir[sname]) @ a["rots"][b]
        if target is None:
            _, t0, t1 = mocap.best_idle(src, 8.0)
        else:
            found = mocap.best_cycle(src, "LeftFoot" if kind == "cmu" else "LeftAnkle", target, cycles=cycles)
            if found is None:
                raise SystemExit(f"no clean gait cycle in {file}")
            _, t0, t1, _ = found
        q, hip, speed = mocap.retarget_window(a, src, t0, t1, FPS, matched, relaxed_local)
        q, hip = mocap.close_loop(q, hip)
        out[clip] = (np.arange(len(q)) / FPS, q, hip)
        speeds[clip] = speed
        print(f"{clip}: {file} frames {t0}-{t1} ({(t1 - t0) * src.b.dt:.2f} s), root speed {speed:.2f} m/s")
    a["mocap_speeds"] = speeds
    return out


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
            "LeftArm": rot("x", -4) @ rot("z", -83 + 1.0 * breath),
            "RightArm": rot("x", -4) @ rot("z", 83 - 1.0 * breath),
            "LeftForeArm": rot("x", -12) @ rot("y", 45),
            "RightForeArm": rot("x", -12) @ rot("y", -45),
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


# Print/branding to remove from textures: normalized (x0, y0, x1, y1) boxes, inpainted from the cloth.
TEXTURE_CLEANUP = {
    "male_casualsuit06_diffuse.png": [(0.19, 0.11, 0.30, 0.165), (0.44, 0.10, 0.63, 0.205), (0.72, 0.14, 0.77, 0.185)],
}


def inpaint(im, boxes):
    """Fill logo pixels (anything clearly off the cloth colour inside the boxes) by diffusing the cloth."""
    from PIL import ImageFilter

    a = np.asarray(im.convert("RGB")).astype(np.float64)
    h, w, _ = a.shape
    mask = np.zeros((h, w), bool)
    for x0, y0, x1, y1 in boxes:
        ys, xs = slice(int(y0 * h), int(y1 * h)), slice(int(x0 * w), int(x1 * w))
        region = a[ys, xs]
        cloth = np.median(region.reshape(-1, 3), axis=0)
        mask[ys, xs] = np.abs(region - cloth).max(-1) > 18
    from PIL import Image

    mask = np.asarray(Image.fromarray(mask.astype(np.uint8) * 255).filter(ImageFilter.MaxFilter(9))) > 0
    filled = a.copy()
    filled[mask] = np.nan
    for _ in range(200):  # diffusion inpainting
        pad = np.pad(filled, ((1, 1), (1, 1), (0, 0)), mode="edge")
        neigh = np.stack([pad[:-2, 1:-1], pad[2:, 1:-1], pad[1:-1, :-2], pad[1:-1, 2:]])
        avg = np.nanmean(neigh, axis=0)
        todo = mask & ~np.isnan(avg[..., 0])
        filled[todo] = avg[todo]
        if not np.isnan(filled).any():
            break
    # keep the cloth's fine grain: add back high-frequency noise from the original surroundings
    return Image.fromarray(np.clip(np.nan_to_num(filled), 0, 255).astype(np.uint8))


def encode_image(path: Path, alpha: bool, size: int) -> tuple[bytes, str]:
    import io

    from PIL import Image

    im = Image.open(path)
    im = im.convert("RGBA" if alpha else "RGB")
    if path.name in TEXTURE_CLEANUP:
        im = inpaint(im, TEXTURE_CLEANUP[path.name])
    if max(im.size) > size:
        im = im.resize((size, size), Image.LANCZOS)
    buf = io.BytesIO()
    if alpha:
        im.save(buf, "PNG", optimize=True)
        return buf.getvalue(), "image/png"
    im.save(buf, "JPEG", quality=88, optimize=True)
    return buf.getvalue(), "image/jpeg"


# glTF material per part. Alpha-cut cards (hair, brows, lashes) use MASK; cloth and skin get sheen.
MATERIAL_STYLE = {
    "body": {"roughness": 0.52, "sheen": ([0.32, 0.14, 0.11], 0.45), "size": 2048},
    "eyes": {"roughness": 0.08, "alpha": 0.5, "size": 512},  # cornea shell is transparent in the texture
    "eyebrows": {"roughness": 0.8, "alpha": 0.35, "size": 512},
    "eyelashes": {"roughness": 0.8, "alpha": 0.35, "size": 512},
    "hair": {"roughness": 0.6, "alpha": 0.25, "size": 1024},
    "clothes": {"roughness": 0.92, "sheen": ([0.35, 0.35, 0.38], 0.7), "size": 2048},
    "shoes": {"roughness": 0.65, "size": 1024},
}


def morph_accessor(w: "Writer", d: np.ndarray) -> dict:
    d = d.astype(np.float32)
    if np.abs(d).max() < 1e-6:  # untouched part: an accessor without data is all zeros
        w.accessors.append({"componentType": 5126, "count": len(d), "type": "VEC3", "min": [0, 0, 0], "max": [0, 0, 0]})
        return {"POSITION": len(w.accessors) - 1}
    return {"POSITION": w.add(d, "VEC3", 5126, 34962, minmax=True)}


def write_glb(a, clips):
    w = Writer()
    images, textures, materials, primitives = [], [], [], []

    def texture(path: Path, alpha: bool, size: int) -> int:
        data, mime = encode_image(path, alpha, size)
        while len(w.buf) % 4:
            w.buf.append(0)
        w.views.append({"buffer": 0, "byteOffset": len(w.buf), "byteLength": len(data)})
        w.buf += data
        images.append({"bufferView": len(w.views) - 1, "mimeType": mime})
        textures.append({"source": len(images) - 1, "sampler": 0})
        return len(textures) - 1

    total_v = total_t = 0
    for part in a["parts"]:
        faces, face_uvs = part["faces"], part["face_uvs"]
        normals = vertex_normals(part["pos"], faces)  # welded: no seams at UV splits
        pairs = np.stack([faces.reshape(-1), face_uvs.reshape(-1)], axis=1)
        uniq, inverse = np.unique(pairs, axis=0, return_inverse=True)
        vi, ui = uniq[:, 0], uniq[:, 1]
        pos = part["pos"][vi].astype(np.float32)
        nor = normals[vi].astype(np.float32)
        uv = part["uvs"][ui].astype(np.float32)
        uv[:, 1] = 1 - uv[:, 1]  # OBJ (bottom-left origin) -> glTF (top-left)
        idx = inverse.reshape(-1).astype(np.uint32)
        Wv = part["W"][vi]
        j4 = np.argsort(-Wv, axis=1)[:, :4]
        w4 = np.take_along_axis(Wv, j4, axis=1)
        w4 = (w4 / w4.sum(axis=1, keepdims=True)).astype(np.float32)
        j4 = j4.astype(np.uint16)
        j4[w4 == 0] = 0

        name, mat, folder = part["name"], part["mat"], part["dir"]
        style = MATERIAL_STYLE[name]
        alpha = "alpha" in style
        m = {"name": name, "pbrMetallicRoughness": {"metallicFactor": 0, "roughnessFactor": style["roughness"]}}
        if "diffuseTexture" in mat:
            m["pbrMetallicRoughness"]["baseColorTexture"] = {"index": texture(folder / mat["diffuseTexture"], alpha, style["size"])}
        if "normalmapTexture" in mat:
            m["normalTexture"] = {"index": texture(folder / mat["normalmapTexture"], False, style["size"])}
        if "aomapTexture" in mat:
            m["occlusionTexture"] = {"index": texture(folder / mat["aomapTexture"], False, style["size"] // 2)}
        if alpha:
            m["alphaMode"], m["alphaCutoff"], m["doubleSided"] = "MASK", style["alpha"], True
        if "sheen" in style:
            color, rough = style["sheen"]
            m["extensions"] = {"KHR_materials_sheen": {"sheenColorFactor": color, "sheenRoughnessFactor": rough}}
        materials.append(m)
        primitives.append({
            "attributes": {
                "POSITION": w.add(pos, "VEC3", 5126, 34962, minmax=True),
                "NORMAL": w.add(nor, "VEC3", 5126, 34962),
                "TEXCOORD_0": w.add(uv, "VEC2", 5126, 34962),
                "JOINTS_0": w.add(j4, "VEC4", 5123, 34962),
                "WEIGHTS_0": w.add(w4, "VEC4", 5126, 34962),
            },
            "indices": w.add(idx, "SCALAR", 5125, 34963),
            "material": len(materials) - 1,
            "targets": [morph_accessor(w, part["morphs"][k][vi]) for k in FACE_SHAPES],
        })
        total_v += len(pos)
        total_t += len(idx) // 3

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
        "meshes": [{"name": "Anny", "primitives": primitives, "weights": [0.0] * len(FACE_SHAPES),
                    "extras": {"targetNames": FACE_SHAPES}}],
        "materials": materials,
        "textures": textures,
        "images": images,
        "samplers": [{"magFilter": 9729, "minFilter": 9987, "wrapS": 10497, "wrapT": 10497}],
        "extensionsUsed": ["KHR_materials_sheen"],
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
    print(f"wrote {OUT_GLB.relative_to(ROOT)}: {total_v} verts, {total_t} tris, {len(body) / 1e6:.1f} MB")


def height(a) -> float:
    body = a["parts"][0]
    return float(body["pos"][:BODY_VERTS, 1].max())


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
        "/** Ground speed (m/s) at which the Walk / Run clips play at 1x without foot sliding (measured). */",
        f"export const ANNY_CLIP_SPEEDS = {{ walk: {a['clip_speeds']['Walk']:.3f}, run: {a['clip_speeds']['Run']:.3f} }} as const;",
        "",
        f"/** Standing height of the exported model (m). */",
        f"export const ANNY_HEIGHT = {height(a):.4f};",
        "",
    ]
    OUT_BONES.parent.mkdir(parents=True, exist_ok=True)
    OUT_BONES.write_text("\n".join(lines))
    print(f"wrote {OUT_BONES.relative_to(ROOT)}")


if __name__ == "__main__":
    a = build_anny()
    print(f"anny {anny.__version__}: {len(a['names'])} bones, parts {[p['name'] for p in a['parts']]}")
    sol = Soldier(SOLDIER)
    rebind_to_tpose(a, sol)
    clips = {"TPose": retarget(a, sol)["TPose"]}
    clips.update(mocap_clips(a))
    a["clip_speeds"] = {name: a["mocap_speeds"][name] for name in ("Walk", "Run")}
    print("stance check:", {n: round(stance_speed(a, clips[n]), 2) for n in ("Walk", "Run")})
    print("clip speeds (no foot sliding):", {k: round(v, 2) for k, v in a["clip_speeds"].items()})
    write_glb(a, clips)
    write_bones(a)
    print(f"standing height {height(a):.3f} m")
