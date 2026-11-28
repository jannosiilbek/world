"""Minimal BVH reader: hierarchy, rest offsets and per-frame local rotations (Y-up)."""

from __future__ import annotations

from pathlib import Path

import numpy as np


def _axis_rot(axis: str, deg: np.ndarray) -> np.ndarray:
    """Batch rotation matrices (N,3,3) about a principal axis."""
    r = np.radians(deg)
    c, s = np.cos(r), np.sin(r)
    m = np.zeros((len(r), 3, 3))
    i = "XYZ".index(axis)
    j, k = [(1, 2), (2, 0), (0, 1)][i]
    m[:, i, i] = 1
    m[:, j, j] = c
    m[:, k, k] = c
    m[:, j, k] = -s
    m[:, k, j] = s
    return m


class Bvh:
    def __init__(self, path: Path):
        lines = path.read_text().split("\n")
        self.names: list[str] = []
        self.parents: list[int] = []
        self.offsets: list[np.ndarray] = []
        self.channels: list[list[str]] = []
        self.end_offsets: dict[int, np.ndarray] = {}
        stack: list[int] = []
        i = 0
        pending_end = False
        while not lines[i].strip().startswith("MOTION"):
            t = lines[i].split()
            if not t:
                i += 1
                continue
            if t[0] in ("ROOT", "JOINT"):
                self.names.append(t[1])
                self.parents.append(stack[-1] if stack else -1)
                self.channels.append([])
                self.offsets.append(np.zeros(3))
            elif t[0] == "End":
                pending_end = True
            elif t[0] == "{":
                stack.append(-2 if pending_end else len(self.names) - 1)
            elif t[0] == "}":
                if stack.pop() == -2:
                    pending_end = False
            elif t[0] == "OFFSET":
                off = np.array([float(x) for x in t[1:4]])
                if pending_end:
                    self.end_offsets[stack[-2]] = off
                else:
                    self.offsets[-1] = off
            elif t[0] == "CHANNELS":
                self.channels[-1] = t[2:]
            i += 1
        self.frames = int(lines[i + 1].split()[1])
        self.dt = float(lines[i + 2].split()[2])
        data = np.array([[float(x) for x in ln.split()] for ln in lines[i + 3 : i + 3 + self.frames] if ln.strip()])
        self.root_pos = np.zeros((len(data), 3))
        self.local = np.zeros((len(data), len(self.names), 3, 3))
        col = 0
        for j, chans in enumerate(self.channels):
            rot = np.tile(np.eye(3), (len(data), 1, 1))
            for c in chans:
                v = data[:, col]
                col += 1
                if c.endswith("position"):
                    self.root_pos[:, "XYZ".index(c[0])] = v
                else:
                    rot = rot @ _axis_rot(c[0], v)
            self.local[:, j] = rot

    def world(self, frames: np.ndarray | slice = slice(None)):
        """World rotations (F,J,3,3) and positions (F,J,3)."""
        loc = self.local[frames]
        rp = self.root_pos[frames]
        n = len(loc)
        rots = np.zeros((n, len(self.names), 3, 3))
        pos = np.zeros((n, len(self.names), 3))
        for j, p in enumerate(self.parents):
            if p < 0:
                rots[:, j] = loc[:, j]
                pos[:, j] = rp + self.offsets[j]
            else:
                rots[:, j] = rots[:, p] @ loc[:, j]
                pos[:, j] = pos[:, p] + np.einsum("fij,j->fi", rots[:, p], self.offsets[j])
        return rots, pos

    def rest(self):
        """Rest pose (all local rotations identity): world positions (J,3)."""
        pos = np.zeros((len(self.names), 3))
        for j, p in enumerate(self.parents):
            pos[j] = self.offsets[j] if p < 0 else pos[p] + self.offsets[j]
        return pos
