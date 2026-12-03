"""AI commentary for a backdate analysis.

The model only sees what was knowable at the close of the analysis date: the
snapshot, scores, signal, the H+1..H+N statistical forecast made from prices
up to that date (with its historical accuracy), the stock's track record from
earlier backdate analyses (scored only with prices up to that date) and, for an
analysis of today only, recent news. Outcomes after that date are deliberately
left out so the commentary cannot be written with hindsight.

The reply ends with a verdict line (signal, confidence, direction, horizon, and a
target price with a range for the end of the horizon) that is parsed and saved,
so later analyses can score the AI's own calls, price included.
"""

from __future__ import annotations

import json
import logging
import re
from dataclasses import dataclass
from typing import Any

from stockai.core.backdate.analysis import IHSG_SYMBOL, BackdateResult

logger = logging.getLogger(__name__)

# Room for the commentary and verdict line, plus hidden reasoning tokens that
# reasoning models (e.g. gpt-oss) count against the same limit.
MAX_SUMMARY_TOKENS = 4000
MAX_WORDS = 320
DEFAULT_VERDICT_DAYS = 5  # horizon of the AI's call when there is no forecast
# A target outside this multiple of the as-of close is treated as a typo (e.g. a missing digit).
TARGET_SANE_RATIO = (0.3, 3.0)

SYSTEM_PROMPT = (
    "Kamu analis teknikal saham Indonesia (IDX). Tulis dalam Bahasa Indonesia, ringkas dan jelas. "
    "Kamu sedang menganalisa saham PADA TANGGAL yang diberikan: anggap hari ini adalah tanggal itu. "
    "Jangan menyebut, menebak, atau mengandalkan kejadian apa pun setelah tanggal itu. "
    "Gunakan hanya angka dan berita yang diberikan; jangan mengarang data fundamental atau berita lain. "
    "Rekam jejak berisi hasil analisa-analisa sebelumnya untuk saham ini: pakai untuk menilai sumber mana yang bisa dipercaya. "
    "Ini bukan saran investasi."
)

SYSTEM_PROMPT_IHSG = (
    "Kamu analis pasar saham Indonesia. Kamu menganalisa IHSG (Indeks Harga Saham Gabungan), bukan satu saham. "
    "Tulis dalam Bahasa Indonesia, ringkas dan jelas. Nilai IHSG dalam poin indeks, bukan rupiah. "
    "Anggap hari ini adalah tanggal analisa; jangan mengandalkan kejadian setelah tanggal itu. "
    "Gunakan hanya angka, breadth pasar, dan berita yang diberikan; jangan mengarang data makro, aliran dana asing, atau berita lain. "
    "Rekam jejak berisi hasil analisa IHSG sebelumnya: pakai untuk menilai sumber mana yang bisa dipercaya. "
    "Ini bukan saran investasi."
)


def is_index(result: BackdateResult) -> bool:
    return result.symbol == IHSG_SYMBOL


@dataclass(frozen=True)
class AISummary:
    text: str
    model: str
    verdict: dict[str, Any] | None = None  # parsed closing line: sinyal, keyakinan, arah, jangka, target, low, high


HORIZON_TEXT = {
    "harian": "trading harian (beberapa hari)",
    "swing": "swing trading (1-4 minggu)",
    "menengah": "investasi menengah (1-6 bulan)",
    "panjang": "investasi jangka panjang (lebih dari 6 bulan)",
}


def judging_style(result: BackdateResult) -> str:
    """How the judgment profile wants the AI to judge (empty when no profile was recorded)."""
    profile = result.profile or {}
    ai = profile.get("ai") or {}
    if not ai:
        return ""
    lines = [
        f"Profil penilaian: {profile.get('name', '-')}.",
        f"Nilai dari sudut pandang investor dengan toleransi risiko {ai.get('risk_appetite', 'sedang')} "
        f"dan horizon {HORIZON_TEXT.get(ai.get('horizon', ''), ai.get('horizon', '-'))}.",
    ]
    if ai.get("instructions"):
        lines.append(f"Penekanan dari pengguna: {ai['instructions']}")
    return "\n".join(lines)


def forecast_context(result: BackdateResult) -> dict | None:
    """The as-of forecast in prompt form, with how accurate the method has been."""
    f = result.forecast
    if not f or not f.get("points"):
        return None
    bt = f.get("backtest") or {}
    last = f.get("horizon", len(f["points"]))
    return {
        "metode": "gabungan model statistik harga (bukan berita/fundamental), dibobot dari akurasinya di saham ini",
        "bobot_model_pct": {m["label"]: m["weight_pct"] for m in f.get("models") or []},
        "jangka_hari_bursa": last,
        "sampai_tanggal": f["points"][-1]["date"],
        "titik": [
            {
                "h": p["h"],
                "tanggal": p["date"],
                "harga": p["price"],
                "rentang_80pct": [p["low"], p["high"]],
                "perubahan_pct": p["change_pct"],
            }
            for p in f["points"]
        ],
        "akurasi_uji_historis": {
            "sampel": bt.get("samples"),
            "rata2_meleset_h1_pct": bt.get("mape_h1_pct"),
            f"rata2_meleset_h{last}_pct": bt.get("mape_last_pct"),
            "arah_benar_h1_pct": bt.get("direction_hit_h1_pct"),
            f"arah_benar_h{last}_pct": bt.get("direction_hit_last_pct"),
            "harga_asli_di_dalam_rentang_pct": bt.get("band_coverage_pct"),
        },
    }


def build_prompt(result: BackdateResult) -> str:
    """Prompt with only as-of data (no outcomes)."""
    index = is_index(result)
    known_then = {
        ("indeks" if index else "saham"): result.symbol,
        "tanggal_analisa": result.trading_date,
        "indikator": result.snapshot.to_dict(),
        "skor_0_100": {
            "momentum": result.scores.momentum,
            "tren": result.scores.trend,
            "volatilitas_rendah": result.scores.volatility,
            "gabungan": result.scores.composite,
            "gabungan_sebulan_sebelumnya": result.scores.composite_month_before,
        },
        "sinyal_sistem": {
            "sinyal": result.signal,
            "keyakinan": result.signal_confidence,
            "alasan": result.signal_reasons,
            "stop_loss": result.stop_loss,
            "target": result.target,
        },
    }
    forecast = forecast_context(result)
    if forecast:
        known_then["prediksi_harga"] = forecast
    if result.track_record:
        known_then["rekam_jejak_backdate"] = result.track_record
    if result.news:
        known_then["berita_terbaru"] = result.news
    if result.market:
        known_then["breadth_pasar"] = result.market
    horizon = forecast["jangka_hari_bursa"] if forecast else DEFAULT_VERDICT_DAYS
    end_text = f"penutupan {forecast['sampai_tanggal']} (H+{horizon})" if forecast else f"penutupan H+{horizon} hari bursa"
    sections = [
        "**Kondisi teknikal** (2-3 kalimat: tren, momentum, RSI/MACD, posisi harga vs MA dan 52 minggu)",
        "**Level penting** (support/resistance dari MA, Bollinger, 52w high/low; sebut angkanya)",
    ]
    if forecast:
        sections.append(
            f"**Prediksi sampai {forecast['sampai_tanggal']}** (arah dan rentang H+1 dan H+{horizon}; model mana yang "
            "dominan; seberapa bisa dipercaya menurut akurasi_uji_historis. Perkiraan statistik, bukan kepastian.)"
        )
    if result.track_record:
        sections.append(
            "**Rekam jejak** (dari rekam_jejak_backdate: seberapa sering sinyal sistem, prediksi harga, dan penilaian AI "
            "sebelumnya benar untuk saham ini, dan apakah target harga AI sebelumnya meleset lebih kecil atau lebih besar "
            "dari prediksi statistik. Kalau suatu sumber sering salah, kurangi kepercayaan padanya, dan katakan.)"
        )
    if result.market:
        sections.append(
            "**Breadth pasar** (dari breadth_pasar: rasio saham naik vs turun, sektor terkuat dan terlemah, nilai "
            "transaksi; apakah kenaikan/penurunan IHSG merata atau hanya ditopang sedikit saham/sektor)"
        )
    if result.news:
        sections.append(
            "**Berita** (dari berita_terbaru: sentimen dan 1-2 judul yang paling relevan; apakah mendukung atau "
            "bertentangan dengan teknikal)"
        )
    plan = (
        "apa artinya bagi investor saham secara umum: lebih agresif, selektif, atau defensif"
        if index
        else "rencana masuk/keluar yang masuk akal"
    )
    sections += [
        "**Penilaian AI** (gabungkan teknikal, prediksi, rekam jejak"
        + (", breadth pasar" if result.market else "")
        + (", berita" if result.news else "")
        + f": setuju atau tidak dengan sinyal sistem dan kenapa; {plan})",
        "**Risiko** (1-2 poin)",
    ]
    if index:
        price_word = "level IHSG"
        level = round(result.snapshot.close)
        price_format = (
            "Tulis level sebagai angka bulat poin indeks tanpa titik/koma ribuan, "
            f"mis. target={level}; rentang={round(level * 0.98)}-{round(level * 1.02)} (contoh format saja)."
        )
    else:
        price_word = "harga"
        price_format = (
            "Tulis harga sebagai angka bulat rupiah tanpa titik/koma ribuan, mis. target=4250; rentang=4100-4400."
        )
    numbered = "".join(f"{i}. {s}\n" for i, s in enumerate(sections, start=1))
    return (
        f"Data {result.symbol} per penutupan {result.trading_date} (returns_pct dalam %, "
        "bb_percent_b: 0=band bawah, 1=band atas; volume_vs_20d: 1=rata-rata):\n"
        f"```json\n{json.dumps(known_then, ensure_ascii=False, indent=1)}\n```\n\n"
        + (f"{style}\n\n" if (style := judging_style(result)) else "")
        + "Tulis analisa dengan format:\n"
        + numbered
        + f"Maksimal {MAX_WORDS} kata.\n\n"
        "Lalu tutup dengan SATU baris terakhir persis berformat ini (tanpa teks lain di baris itu):\n"
        f"PENILAIAN: sinyal=<BUY|HOLD|SELL>; keyakinan=<0-100>; arah=<NAIK|TURUN|DATAR>; jangka={horizon}; "
        "target=<harga>; rentang=<bawah>-<atas>\n"
        f"arah = perkiraan kamu untuk {price_word} {horizon} hari bursa ke depan "
        "(DATAR bila perubahannya kira-kira di bawah 0,5%).\n"
        f"target = perkiraan {price_word} {end_text} menurut penilaianmu sendiri (boleh berbeda dari prediksi "
        "statistik, pakai rekam jejak untuk menimbang); rentang = batas bawah dan atas yang menurutmu 80% "
        f"kemungkinan memuat {price_word} itu. {price_format}"
    )


VERDICT_RE = re.compile(
    r"^[\s*`_>-]*PENILAIAN\s*:\s*sinyal\s*=\s*(STRONG[ _]BUY|BUY|HOLD|SELL|STRONG[ _]SELL)\s*;"
    r"\s*keyakinan\s*=\s*(\d{1,3})\s*%?\s*;\s*arah\s*=\s*(NAIK|TURUN|DATAR)\s*;\s*jangka\s*=\s*(\d{1,3})"
    # Target and range are newer: older replies (and a model that skips them) still parse.
    r"(?:\s*;\s*target\s*=\s*(?:Rp\.?\s*)?(\d[\d.,]*))?"
    r"(?:\s*;\s*rentang\s*=\s*(?:Rp\.?\s*)?(\d[\d.,]*)\s*(?:-|–|—|s/?d|sampai)\s*(?:Rp\.?\s*)?(\d[\d.,]*))?"
    r"[\s*`_.;]*$",
    re.IGNORECASE | re.MULTILINE,
)
_GROUPED_THOUSANDS = re.compile(r"^\d{1,3}(?:[.,]\d{3})+$")


def parse_price(raw: str | None) -> float | None:
    """'4250', '4.250', '4,250' and '4250.5' all read as rupiah; anything else is None."""
    if not raw:
        return None
    text = raw.strip().rstrip(".,")
    text = re.sub(r"[.,]", "", text) if _GROUPED_THOUSANDS.match(text) else text.replace(",", ".")
    try:
        value = float(text)
    except ValueError:
        return None
    return value if value > 0 else None


def sane_target(target: float | None, low: float | None, high: float | None, close: float | None) -> dict[str, float]:
    """Keep the target (and its range) only when consistent and near the as-of close."""
    if target is None:
        return {}
    lo_ratio, hi_ratio = TARGET_SANE_RATIO
    if close and not lo_ratio * close <= target <= hi_ratio * close:
        return {}
    out = {"target": round(target, 2)}
    if low is not None and high is not None and low <= target <= high:
        out |= {"low": round(low, 2), "high": round(high, 2)}
    return out


def parse_verdict(text: str, close: float | None = None) -> tuple[str, dict[str, Any] | None]:
    """Split the AI reply into the commentary and its closing verdict line (None if missing or malformed).

    `close` is the as-of close, used to drop a target that is clearly a typo.
    """
    matches = list(VERDICT_RE.finditer(text))
    if not matches:
        return text.strip(), None
    match = matches[-1]
    verdict: dict[str, Any] = {
        "sinyal": match.group(1).upper().replace(" ", "_"),
        "keyakinan": max(0, min(100, int(match.group(2)))),
        "arah": match.group(3).upper(),
        "jangka": int(match.group(4)),
        **sane_target(parse_price(match.group(5)), parse_price(match.group(6)), parse_price(match.group(7)), close),
    }
    commentary = (text[: match.start()] + text[match.end() :]).strip()
    return commentary, verdict


def summarize(result: BackdateResult) -> AISummary:
    """Ask the configured LLM for commentary. Raises if no LLM is configured or the call fails."""
    from langchain_core.messages import HumanMessage, SystemMessage

    from stockai.config import get_settings
    from stockai.llm import LLMNotConfiguredError, create_chat_model

    settings = get_settings()
    if not settings.has_llm:
        raise LLMNotConfiguredError("AI belum di-setup. Jalankan: uv run stockai llm setup")

    llm = create_chat_model(temperature=0.2, max_tokens=MAX_SUMMARY_TOKENS)
    system = SYSTEM_PROMPT_IHSG if is_index(result) else SYSTEM_PROMPT
    reply = llm.invoke([SystemMessage(content=system), HumanMessage(content=build_prompt(result))])
    text = reply.content if isinstance(reply.content, str) else "".join(
        part.get("text", "") if isinstance(part, dict) else str(part) for part in reply.content
    )
    if not text.strip():
        raise RuntimeError("AI mengembalikan jawaban kosong")
    commentary, verdict = parse_verdict(text, close=result.snapshot.close)
    if verdict is None:
        logger.info("AI reply for %s had no verdict line", result.symbol)
    return AISummary(text=commentary, model=settings.model, verdict=verdict)
