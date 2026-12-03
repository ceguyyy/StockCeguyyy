"""IHSG analysis: index wording in the AI prompt, market breadth, and the outlook endpoint."""

from dataclasses import replace
from datetime import date

import pytest

from stockai.core.backdate import analysis as bd
from stockai.core.backdate.ai import SYSTEM_PROMPT, SYSTEM_PROMPT_IHSG, build_prompt, is_index
from tests.unit.test_backdate import make_prices

AS_OF = date(2025, 6, 30)
BREADTH = {
    "tanggal": "2025-06-30",
    "saham_naik": 120,
    "saham_turun": 300,
    "saham_tetap": 100,
    "nilai_transaksi_miliar_rp": 9000.0,
    "sektor_terkuat": [{"sektor": "Energi", "rata2_perubahan_pct": 1.2, "naik": 40, "turun": 20}],
    "sektor_terlemah": [{"sektor": "Keuangan", "rata2_perubahan_pct": -0.9, "naik": 10, "turun": 50}],
}


@pytest.fixture
def ihsg_result():
    prices = make_prices(AS_OF, start_price=7000.0)
    return bd.analyze_prices(bd.IHSG_SYMBOL, AS_OF, prices)


def test_ihsg_prompt_uses_index_points_not_rupiah(ihsg_result):
    prompt = build_prompt(ihsg_result)

    assert is_index(ihsg_result)
    assert '"indeks": "IHSG"' in prompt
    assert "poin indeks" in prompt
    assert "rupiah" not in prompt
    assert "rencana masuk/keluar" not in prompt


def test_ihsg_prompt_example_level_is_near_the_close(ihsg_result):
    level = round(ihsg_result.snapshot.close)
    assert f"target={level};" in build_prompt(ihsg_result)


def test_ihsg_prompt_includes_breadth_only_when_given(ihsg_result):
    without = build_prompt(ihsg_result)
    with_breadth = build_prompt(replace(ihsg_result, market=BREADTH))

    assert "breadth_pasar" not in without and "**Breadth pasar**" not in without
    assert '"saham_turun": 300' in with_breadth
    assert "**Breadth pasar**" in with_breadth


def test_stock_prompt_is_unchanged_by_index_support():
    result = bd.analyze_prices("TEST", AS_OF, make_prices(AS_OF))
    prompt = build_prompt(result)

    assert not is_index(result)
    assert '"saham": "TEST"' in prompt
    assert "angka bulat rupiah" in prompt
    assert "breadth" not in prompt.lower()
    assert SYSTEM_PROMPT != SYSTEM_PROMPT_IHSG


def test_ihsg_outlook_endpoint(monkeypatch):
    from fastapi.testclient import TestClient

    from stockai.core.backdate import ihsg
    from stockai.web.app import create_app

    monkeypatch.setattr(ihsg, "load_ihsg_prices", lambda: make_prices(date.today(), start_price=7000.0))
    response = TestClient(create_app()).get("/api/market/ihsg/outlook?days=5")

    assert response.status_code == 200
    body = response.json()
    assert body["symbol"] == "IHSG"
    assert body["signal"]["signal"]
    assert body["forecast"]["horizon"] == 5
    assert len(body["forecast"]["points"]) == 5


def test_ihsg_outlook_without_history_is_422(monkeypatch):
    import pandas as pd
    from fastapi.testclient import TestClient

    from stockai.core.backdate import ihsg
    from stockai.web.app import create_app

    monkeypatch.setattr(ihsg, "load_ihsg_prices", lambda: pd.DataFrame(columns=["date", "close"]))
    response = TestClient(create_app()).get("/api/market/ihsg/outlook")

    assert response.status_code == 422
