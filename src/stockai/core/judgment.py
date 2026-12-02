"""Judgment profiles: the parameters that turn indicators into a BUY/HOLD/SELL call.

A profile holds the score weights, signal thresholds, adjustment rules, risk
levels and the AI's judging style. Three built-in profiles ship with StockAI
("seimbang" reproduces the original hard-coded rules). Users can add their own
and change a built-in too: the change is stored as an override, and deleting a
built-in resets it to the shipped values.
One profile is active and is used by the outlook, backdate analysis and AI.

Stored as JSON next to the database (data/judgment_profiles.json).
"""

from __future__ import annotations

import json
import logging
import re
import threading
from dataclasses import asdict, dataclass, field, replace
from pathlib import Path
from typing import Any

logger = logging.getLogger(__name__)

DEFAULT_PROFILE_ID = "seimbang"
RISK_APPETITES = ("rendah", "sedang", "tinggi")
HORIZONS = ("harian", "swing", "menengah", "panjang")
MAX_AI_STYLE = 1000
MAX_NAME = 60
MAX_DESCRIPTION = 200
ID_PATTERN = re.compile(r"^[a-z0-9][a-z0-9-]{0,39}$")


class ProfileError(ValueError):
    """A profile is invalid, missing, or cannot be changed."""


@dataclass(frozen=True)
class Weights:
    momentum: float = 40
    trend: float = 35
    volatility: float = 25


@dataclass(frozen=True)
class Thresholds:
    strong_buy: float = 80
    buy: float = 70
    hold: float = 50


@dataclass(frozen=True)
class Rules:
    score_swing: float = 10  # month-over-month score change that pushes HOLD to BUY/SELL
    momentum_strong: float = 70
    momentum_weak: float = 30
    rsi_overbought: float = 70
    rsi_oversold: float = 30


@dataclass(frozen=True)
class Risk:
    stop_loss_pct: float = 8
    target_pct: float = 15


@dataclass(frozen=True)
class AIStyle:
    risk_appetite: str = "sedang"
    horizon: str = "swing"
    instructions: str = ""


@dataclass(frozen=True)
class JudgmentProfile:
    id: str
    name: str
    description: str = ""
    weights: Weights = field(default_factory=Weights)
    thresholds: Thresholds = field(default_factory=Thresholds)
    rules: Rules = field(default_factory=Rules)
    risk: Risk = field(default_factory=Risk)
    ai: AIStyle = field(default_factory=AIStyle)
    builtin: bool = False
    modified: bool = False  # a built-in whose values the user changed

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)

    @property
    def weight_fractions(self) -> dict[str, float]:
        """Weights normalized to sum to 1."""
        total = self.weights.momentum + self.weights.trend + self.weights.volatility
        return {
            "momentum": self.weights.momentum / total,
            "trend": self.weights.trend / total,
            "volatility": self.weights.volatility / total,
        }


BUILTIN_PROFILES: tuple[JudgmentProfile, ...] = (
    JudgmentProfile(
        id="seimbang",
        name="Seimbang",
        description="Aturan bawaan StockAI: bobot momentum terbesar, batas BUY di skor 70.",
        builtin=True,
    ),
    JudgmentProfile(
        id="konservatif",
        name="Konservatif",
        description="Utamakan saham stabil. BUY hanya untuk skor tinggi, stop loss ketat.",
        weights=Weights(momentum=25, trend=35, volatility=40),
        thresholds=Thresholds(strong_buy=85, buy=75, hold=55),
        rules=Rules(score_swing=12, momentum_strong=75, momentum_weak=35, rsi_overbought=65, rsi_oversold=30),
        risk=Risk(stop_loss_pct=5, target_pct=10),
        ai=AIStyle(
            risk_appetite="rendah",
            horizon="menengah",
            instructions="Prioritaskan perlindungan modal. Beri bobot besar pada risiko turun dan volatilitas.",
        ),
        builtin=True,
    ),
    JudgmentProfile(
        id="agresif",
        name="Agresif",
        description="Kejar momentum. BUY lebih mudah, toleransi volatilitas tinggi, target lebar.",
        weights=Weights(momentum=55, trend=35, volatility=10),
        thresholds=Thresholds(strong_buy=75, buy=62, hold=45),
        rules=Rules(score_swing=8, momentum_strong=65, momentum_weak=25, rsi_overbought=80, rsi_oversold=25),
        risk=Risk(stop_loss_pct=10, target_pct=25),
        ai=AIStyle(
            risk_appetite="tinggi",
            horizon="swing",
            instructions="Fokus pada peluang momentum dan breakout jangka pendek; sebutkan level masuk dan keluar.",
        ),
        builtin=True,
    ),
)

BUILTIN_IDS = frozenset(p.id for p in BUILTIN_PROFILES)


# ---------------------------------------------------------------- validation


def _range(name: str, value: float, low: float, high: float) -> None:
    if not low <= value <= high:
        raise ProfileError(f"{name} harus di antara {low:g} dan {high:g} (sekarang {value:g}).")


def validate(profile: JudgmentProfile) -> JudgmentProfile:
    """Raise ProfileError when a value is out of range or the rules contradict each other."""
    if not ID_PATTERN.match(profile.id):
        raise ProfileError("ID profil hanya huruf kecil, angka, dan '-' (maks 40).")
    if not profile.name.strip() or len(profile.name) > MAX_NAME:
        raise ProfileError(f"Nama profil wajib diisi (maks {MAX_NAME} karakter).")
    if len(profile.description) > MAX_DESCRIPTION:
        raise ProfileError(f"Deskripsi maks {MAX_DESCRIPTION} karakter.")

    w = profile.weights
    for name, value in (("Bobot momentum", w.momentum), ("Bobot tren", w.trend), ("Bobot volatilitas", w.volatility)):
        _range(name, value, 0, 100)
    if w.momentum + w.trend + w.volatility <= 0:
        raise ProfileError("Total bobot harus lebih dari 0.")

    t = profile.thresholds
    for name, value in (("Batas STRONG BUY", t.strong_buy), ("Batas BUY", t.buy), ("Batas HOLD", t.hold)):
        _range(name, value, 0, 100)
    if not t.strong_buy > t.buy > t.hold:
        raise ProfileError("Urutan batas harus STRONG BUY > BUY > HOLD.")

    r = profile.rules
    _range("Perubahan skor", r.score_swing, 1, 50)
    _range("Momentum kuat", r.momentum_strong, 0, 100)
    _range("Momentum lemah", r.momentum_weak, 0, 100)
    if r.momentum_weak >= r.momentum_strong:
        raise ProfileError("Momentum lemah harus lebih kecil dari momentum kuat.")
    _range("RSI jenuh beli", r.rsi_overbought, 50, 100)
    _range("RSI jenuh jual", r.rsi_oversold, 0, 50)

    _range("Stop loss %", profile.risk.stop_loss_pct, 0.5, 50)
    _range("Target %", profile.risk.target_pct, 0.5, 200)

    a = profile.ai
    if a.risk_appetite not in RISK_APPETITES:
        raise ProfileError(f"Toleransi risiko: pilih {', '.join(RISK_APPETITES)}.")
    if a.horizon not in HORIZONS:
        raise ProfileError(f"Horizon: pilih {', '.join(HORIZONS)}.")
    if len(a.instructions) > MAX_AI_STYLE:
        raise ProfileError(f"Instruksi AI maks {MAX_AI_STYLE} karakter.")
    return profile


def from_dict(data: dict[str, Any]) -> JudgmentProfile:
    """Build a profile from JSON (unknown keys ignored, missing ones defaulted)."""
    def part(cls, key):
        raw = data.get(key) or {}
        names = cls.__dataclass_fields__.keys()
        return cls(**{k: v for k, v in raw.items() if k in names})

    return JudgmentProfile(
        id=str(data.get("id", "")).strip(),
        name=str(data.get("name", "")).strip(),
        description=str(data.get("description", "") or "").strip(),
        weights=part(Weights, "weights"),
        thresholds=part(Thresholds, "thresholds"),
        rules=part(Rules, "rules"),
        risk=part(Risk, "risk"),
        ai=part(AIStyle, "ai"),
        builtin=False,
    )


# ---------------------------------------------------------------- storage


def _store_path() -> Path:
    from stockai.config import get_settings

    return get_settings().project_root / "data" / "judgment_profiles.json"


class ProfileStore:
    """Custom profiles + the active id, persisted as one JSON file."""

    def __init__(self, path: Path | None = None):
        self._path = path or _store_path()
        self._lock = threading.Lock()

    def _read(self) -> dict[str, Any]:
        if not self._path.exists():
            return {"active_id": DEFAULT_PROFILE_ID, "profiles": []}
        try:
            return json.loads(self._path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError) as e:
            logger.warning("Judgment profiles unreadable (%s); using built-ins only", e)
            return {"active_id": DEFAULT_PROFILE_ID, "profiles": []}

    def _write(self, data: dict[str, Any]) -> None:
        self._path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self._path.with_suffix(".tmp")
        tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
        tmp.replace(self._path)

    def _custom(self, data: dict[str, Any]) -> list[JudgmentProfile]:
        profiles = []
        for raw in data.get("profiles", []):
            try:
                profiles.append(validate(from_dict(raw)))
            except ProfileError as e:
                logger.warning("Skipping invalid judgment profile %r: %s", raw.get("id"), e)
        return profiles

    def list(self) -> tuple[list[JudgmentProfile], str]:
        with self._lock:
            data = self._read()
        stored = {p.id: p for p in self._custom(data)}
        builtins = [
            replace(stored[b.id], builtin=True, modified=True) if b.id in stored else b
            for b in BUILTIN_PROFILES
        ]
        profiles = [*builtins, *(p for p in stored.values() if p.id not in BUILTIN_IDS)]
        active = data.get("active_id", DEFAULT_PROFILE_ID)
        if active not in {p.id for p in profiles}:
            active = DEFAULT_PROFILE_ID
        return profiles, active

    def get(self, profile_id: str) -> JudgmentProfile:
        for p in self.list()[0]:
            if p.id == profile_id:
                return p
        raise ProfileError(f"Profil '{profile_id}' tidak ada.")

    def active(self) -> JudgmentProfile:
        profiles, active_id = self.list()
        return next(p for p in profiles if p.id == active_id)

    def save(self, profile: JudgmentProfile, *, create: bool) -> JudgmentProfile:
        """Create or update a profile. Updating a built-in stores an override."""
        is_builtin = profile.id in BUILTIN_IDS
        profile = validate(replace(profile, builtin=False, modified=False))
        with self._lock:
            data = self._read()
            existing = [p for p in data.get("profiles", []) if p.get("id") != profile.id]
            exists = is_builtin or len(existing) != len(data.get("profiles", []))
            if create and exists:
                raise ProfileError(f"ID '{profile.id}' sudah dipakai.")
            if not create and not exists:
                raise ProfileError(f"Profil '{profile.id}' tidak ada.")
            stored = profile.to_dict()
            stored.pop("builtin", None)
            stored.pop("modified", None)
            data["profiles"] = [*existing, stored]
            self._write(data)
        return replace(profile, builtin=is_builtin, modified=is_builtin)

    def delete(self, profile_id: str) -> None:
        """Delete a custom profile, or reset a built-in to its shipped values."""
        is_builtin = profile_id in BUILTIN_IDS
        with self._lock:
            data = self._read()
            remaining = [p for p in data.get("profiles", []) if p.get("id") != profile_id]
            if len(remaining) == len(data.get("profiles", [])):
                if is_builtin:
                    raise ProfileError("Profil bawaan ini masih asli, jadi tidak perlu di-reset.")
                raise ProfileError(f"Profil '{profile_id}' tidak ada.")
            data["profiles"] = remaining
            if not is_builtin and data.get("active_id") == profile_id:
                data["active_id"] = DEFAULT_PROFILE_ID
            self._write(data)

    def set_active(self, profile_id: str) -> JudgmentProfile:
        profile = self.get(profile_id)
        with self._lock:
            data = self._read()
            data["active_id"] = profile.id
            self._write(data)
        return profile


_store: ProfileStore | None = None


def get_profile_store() -> ProfileStore:
    global _store
    if _store is None:
        _store = ProfileStore()
    return _store


def get_active_profile() -> JudgmentProfile:
    try:
        return get_profile_store().active()
    except Exception as e:  # never let a broken file stop analysis
        logger.warning("Falling back to default judgment profile: %s", e)
        return BUILTIN_PROFILES[0]
