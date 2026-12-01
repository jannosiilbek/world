"""Retarget 100STYLE mocap (BVH, CC BY 4.0) onto Anny's Mixamo rig and cut seamless loops."""

from __future__ import annotations

from pathlib import Path

import numpy as np

from bvh import Bvh

CACHE = Path(__file__).resolve().parent / ".cache"

# 100STYLE joint -> Anny bone (Chest3 is skipped: Anny has one spine bone fewer).
STYLE_MAP = {
    "Hips": "Hips", "Chest": "Spine", "Chest2": "Spine1", "Chest4": "Spine2", "Neck": "Neck", "Head": "Head",
    "LeftCollar": "LeftShoulder", "LeftShoulder": "LeftArm", "LeftElbow": "LeftForeArm", "LeftWrist": "LeftHand",
    "RightCollar": "RightShoulder", "RightShoulder": "RightArm", "RightElbow": "RightForeArm", "RightWrist": "RightHand",
    "LeftHip": "LeftUpLeg", "LeftKnee": "LeftLeg", "LeftAnkle": "LeftFoot", "LeftToe": "LeftToeBase",
    "RightHip": "RightUpLeg", "RightKnee": "RightLeg", "RightAnkle": "RightFoot", "RightToe": "RightToeBase",
}
# Where each source joint points at rest (child joint, or None = its End Site).
STYLE_DIR = {"Hips": "Chest", "Chest4": "Neck", "Head": None, "LeftWrist": None, "RightWrist": None,
             "LeftToe": None, "RightToe": None}
STYLE_TOE = "LeftToe"

# CMU (cgspeed BVH) joint -> Anny bone.
CMU_MAP = {
    "Hips": "Hips", "LowerBack": "Spine", "Spine": "Spine1", "Spine1": "Spine2", "Neck": "Neck", "Head": "Head",
    "LeftShoulder": "LeftShoulder", "LeftArm": "LeftArm", "LeftForeArm": "LeftForeArm", "LeftHand": "LeftHand",
    "RightShoulder": "RightShoulder", "RightArm": "RightArm", "RightForeArm": "RightForeArm", "RightHand": "RightHand",
    "LeftUpLeg": "LeftUpLeg", "LeftLeg": "LeftLeg", "LeftFoot": "LeftFoot", "LeftToeBase": "LeftToeBase",
    "RightUpLeg": "RightUpLeg", "RightLeg": "RightLeg", "RightFoot": "RightFoot", "RightToeBase": "RightToeBase",
}
CMU_DIR = {"Hips": "Spine", "Spine1": "Neck1", "Neck": "Head", "Head": None, "LeftHand": "LeftHandIndex1",
           "RightHand": "RightHandIndex1", "LeftToeBase": None, "RightToeBase": None}
CMU_TOE = "LeftToeBase"


def ry(a: np.ndarray) -> np.ndarray:
    c, s = np.cos(a), np.sin(a)
    m = np.zeros((len(a), 3, 3))
    m[:, 0, 0] = c
    m[:, 0, 2] = s
    m[:, 1, 1] = 1
    m[:, 2, 0] = -s
    m[:, 2, 2] = c
    return m


def _rx(t: float) -> np.ndarray:
    c, s_ = np.cos(t), np.sin(t)
    return np.array([[1, 0, 0], [0, c, -s_], [0, s_, c]])


def is_descendant(parents, b: int, ancestor: int) -> bool:
    while b >= 0:
        if b == ancestor:
            return True
        b = parents[b]
    return False


def mat_to_quat_batch(m: np.ndarray) -> np.ndarray:
    from export import mat_to_quat

    return np.array([mat_to_quat(x) for x in m.reshape(-1, 3, 3)]).reshape(*m.shape[:-2], 4)


def quat_to_mat_batch(q: np.ndarray) -> np.ndarray:
    from export import quat_to_mat

    return np.array([quat_to_mat(x) for x in q.reshape(-1, 4)]).reshape(*q.shape[:-1], 3, 3)


class Source:
    def __init__(self, path: str, kind: str = "style"):
        self.map, dir_child, toe = (STYLE_MAP, STYLE_DIR, STYLE_TOE) if kind == "style" else (CMU_MAP, CMU_DIR, CMU_TOE)
        self.b = Bvh(CACHE / path)
        self.rots, self.pos = self.b.world()
        n = self.b.names
        self.idx = {k: n.index(k) for k in n}
        rest = self.b.rest()
        self.rest_dir = {}
        for j, name_ in enumerate(n):
            child = dir_child.get(name_, "missing")
            if child == "missing":
                kids = [k for k, p in enumerate(self.b.parents) if p == j]
                d = rest[kids[0]] - rest[j] if kids else self.b.end_offsets[j]
            elif child is None:
                d = self.b.end_offsets[j]
            else:
                d = rest[n.index(child)] - rest[j]
            self.rest_dir[name_] = d / np.linalg.norm(d)
        ground = (rest[self.idx[toe]] + self.b.end_offsets[self.idx[toe]])[1]
        self.hip_height = rest[0][1] - ground
        # Smoothed heading (1 s window) from the hips' forward axis.
        fwd = self.rots[:, 0] @ np.array([0, 0, 1.0])
        k = int(round(1.0 / self.b.dt))
        kern = np.ones(k) / k
        fx = np.convolve(fwd[:, 0], kern, mode="same")
        fz = np.convolve(fwd[:, 2], kern, mode="same")
        self.heading = np.unwrap(np.arctan2(fx, fz))


def retarget_window(a, src: Source, t0: int, t1: int, fps: int, matched: np.ndarray, relaxed_local: dict):
    """Anny local quaternions + hip translation for source frames [t0, t1), resampled to fps.
    Every frame is turned by its own smoothed heading, so a gently curving capture becomes straight
    and faces +Z; the average root velocity is removed (the game moves the body)."""
    from export import quat_to_mat, slerp

    names = [n.split(":")[1] for n in a["names"]]
    bone_src = [next((s for s, t in src.map.items() if t == n), None) for n in names]
    dt = src.b.dt
    # Root path in the heading frame (integrated so curves straighten out).
    vel = np.diff(src.pos[t0 : t1 + 1, 0], axis=0)
    turns = ry(-src.heading[t0 : t1 + 1])
    local_vel = np.einsum("fij,fj->fi", turns[:-1], vel)
    path = np.concatenate([np.zeros((1, 3)), np.cumsum(local_vel, 0)])
    path[:, 1] = src.pos[t0 : t1 + 1, 0, 1]  # capture floor is y=0
    n_out = int(round((t1 - t0) * dt * fps))
    tsrc = np.arange(n_out) * (1 / fps) / dt
    i0 = np.floor(tsrc).astype(int)
    w = tsrc - i0
    jq = mat_to_quat_batch(np.einsum("fij,fkjl->fkil", turns, src.rots[t0 : t1 + 1]))
    out_q = np.zeros((n_out, len(names), 4))
    hip = np.zeros((n_out, 3))
    worlds = np.zeros((n_out, *a["rots"].shape))
    ratio = a["heads"][0][1] / src.hip_height
    for f in range(n_out):
        k, u = i0[f], w[f]
        k1 = min(k + 1, len(jq) - 1)
        world = np.zeros_like(a["rots"])
        for b, p_ in enumerate(a["parents"]):
            sname = bone_src[b]
            if sname is not None:
                j = src.idx[sname]
                world[b] = quat_to_mat(slerp(jq[k, j], jq[k1, j], u)) @ matched[b]
            else:
                world[b] = world[p_] @ relaxed_local[b]
        worlds[f] = world
        hip[f] = (path[k] * (1 - u) + path[k1] * u) * ratio
    # Level the gaze: mocap actors often look at the floor. Lift neck + head so the average head pitch
    # is a natural few degrees down, keeping all of the clip's own head motion.
    hb, nb = names.index("Head"), names.index("Neck")
    face_fwd = a["rots"][hb].T @ np.array([0, 0, 1.0])
    pitch = np.mean([np.arcsin(np.clip((w_[hb] @ face_fwd)[1], -1, 1)) for w_ in worlds])
    lift = np.clip(-0.06 - pitch, -0.35, 0.35)  # radians; positive = look up
    for w_ in worlds:
        w_[nb] = _rx(-lift * 0.4) @ w_[nb]
        for b in range(len(names)):
            if b != nb and is_descendant(a["parents"], b, nb):
                w_[b] = _rx(-lift * 0.4) @ w_[b]
        w_[hb] = _rx(-lift * 0.6) @ w_[hb]
        for b in range(len(names)):
            if b != hb and is_descendant(a["parents"], b, hb):
                w_[b] = _rx(-lift * 0.6) @ w_[b]
    for f, world in enumerate(worlds):
        for b, p_ in enumerate(a["parents"]):
            out_q[f, b] = mat_to_quat_batch((world[b] if p_ < 0 else world[p_].T @ world[b])[None])[0]
    speed = float(np.linalg.norm(path[-1, [0, 2]] - path[0, [0, 2]]) * ratio / ((t1 - t0) * dt))
    for axis in (0, 2):
        tt = np.arange(n_out) / fps
        drift = np.polyfit(tt, hip[:, axis], 1)
        hip[:, axis] -= np.polyval(drift, tt) - a["heads"][0][axis]
    return out_q, hip, speed


def close_loop(q: np.ndarray, hip: np.ndarray):
    """Spread the end->start mismatch over the clip and append the first frame, so it loops seamlessly."""
    from export import slerp

    n = len(q)
    ident = np.array([0, 0, 0, 1.0])
    end_q = q[-1]
    out = q.copy()
    # Error per bone: delta such that delta * end ~= start (in local space, small).
    from export import mat_to_quat, quat_to_mat

    for b in range(q.shape[1]):
        start_m = quat_to_mat(q[0, b])
        end_m = quat_to_mat(end_q[b])
        # predicted next frame after the end ~ end + (end - prev); aim it at the start
        delta = mat_to_quat(start_m @ end_m.T)
        for f in range(n):
            corr = quat_to_mat(slerp(ident, delta, f / n))
            out[f, b] = mat_to_quat(corr @ quat_to_mat(q[f, b]))
    hip_out = hip.copy()
    hip_out += np.outer(np.arange(n) / n, hip[0] - hip[-1])
    out = np.concatenate([out, out[:1]])
    hip_out = np.concatenate([hip_out, hip_out[:1]])
    for f in range(1, len(out)):
        flip = np.sum(out[f] * out[f - 1], axis=1) < 0
        out[f, flip] *= -1
    return out, hip_out


def pose_distance(src: Source, i: int, j: int) -> float:
    a, b = src.rots[i], src.rots[j]
    # Heading-independent: compare each joint relative to the hips.
    ra = np.einsum("ji,kjl->kil", a[0], a)
    rb = np.einsum("ji,kjl->kil", b[0], b)
    return float(np.sum((ra - rb) ** 2))


def best_cycle(src: Source, foot: str, target_speed: float, cycles: int = 1):
    """A steady gait window of n cycles (successive forward-most positions of one foot), as straight as
    possible, close to the target speed (m/s, source scale) and with matching start/end poses."""
    f = src.idx[foot]
    rel = src.pos[:, f] - src.pos[:, 0]
    fwd = np.stack([np.sin(src.heading), np.zeros_like(src.heading), np.cos(src.heading)], 1)
    z = np.sum(rel * fwd, 1)
    peaks = [i for i in range(1, len(z) - 1) if z[i] >= z[i - 1] and z[i] > z[i + 1] and z[i] > np.percentile(z, 70)]
    dt = src.b.dt
    durs = np.diff(peaks) * dt
    typical = float(np.median(durs))
    best = None
    for k in range(len(peaks) - cycles):
        t0, t1 = peaks[k], peaks[k + cycles]
        dur = (t1 - t0) * dt
        if abs(dur - typical * cycles) > 0.15 * typical * cycles:
            continue
        turn = abs(src.heading[t1] - src.heading[t0])
        path = np.sum(np.linalg.norm(np.diff(src.pos[t0 : t1 + 1, 0, [0, 2]], axis=0), axis=1)) / src.hip_height * 0.98 / dur
        score = pose_distance(src, t0, t1) + 8 * np.degrees(turn) / cycles + 20 * abs(path - target_speed)
        if best is None or score < best[0]:
            best = (score, t0, t1, path)
    return best


def best_idle(src: Source, seconds: float):
    dt = src.b.dt
    n = int(seconds / dt)
    best = None
    for t0 in range(0, len(src.pos) - n, 15):
        t1 = t0 + n
        move = np.ptp(src.pos[t0:t1, 0, [0, 2]], axis=0).max()
        turn = np.ptp(src.heading[t0:t1])
        score = pose_distance(src, t0, t1) + 0.05 * move + 20 * turn
        if best is None or score < best[0]:
            best = (score, t0, t1)
    return best
