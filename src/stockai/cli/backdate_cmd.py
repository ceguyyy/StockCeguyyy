"""CLI: `stockai backdate`, `stockai backdate-history`, `stockai prices ...`."""

from __future__ import annotations

import json
from datetime import date, datetime
from typing import Optional

import typer
from rich.console import Console
from rich.markdown import Markdown
from rich.panel import Panel
from rich.table import Table

console = Console()
prices_app = typer.Typer(help="Data harga saham yang tersimpan lokal")

SIGNAL_STYLE = {
    "STRONG_BUY": "bold green", "BUY": "green", "HOLD": "yellow",
    "SELL": "red", "STRONG_SELL": "bold red",
}


def _parse_date(value: str) -> date:
    try:
        return datetime.strptime(value, "%Y-%m-%d").date()
    except ValueError:
        raise typer.BadParameter("Format tanggal: YYYY-MM-DD, mis. 2025-06-30")


def _fmt(value: float | None, suffix: str = "", digits: int = 2) -> str:
    return "-" if value is None else f"{value:,.{digits}f}{suffix}"


def _pct_style(value: float | None) -> str:
    if value is None:
        return "-"
    color = "green" if value > 0 else "red" if value < 0 else "white"
    return f"[{color}]{value:+.2f}%[/{color}]"


def render_result(result: dict, ai_summary: str | None, ai_model: str | None) -> None:
    snap, scores = result["snapshot"], result["scores"]
    style = SIGNAL_STYLE.get(result["signal"], "white")
    console.print(Panel(
        f"[bold cyan]{result['symbol']}[/bold cyan] per penutupan [bold]{result['trading_date']}[/bold]"
        f"   harga [bold]{_fmt(snap['close'], digits=0)}[/bold] ({_pct_style(snap['change_1d_pct'])})\n\n"
        f"Sinyal: [{style}]{result['signal']}[/{style}]  (keyakinan {result['signal_confidence']:.0f}%)\n"
        f"Skor gabungan {scores['composite']:.0f}/100"
        + (f"  (sebulan sebelumnya {scores['composite_month_before']:.0f})" if scores["composite_month_before"] is not None else "")
        + f"\n  momentum {scores['momentum']:.0f} · tren {scores['trend']:.0f} · volatilitas rendah {scores['volatility']:.0f}"
        + (f"\nStop loss {_fmt(result['stop_loss'], digits=0)} · target {_fmt(result['target'], digits=0)}" if result["stop_loss"] else ""),
        title="📅 Backdate analysis", border_style="blue",
    ))

    ind = Table(title="Indikator per tanggal itu", show_header=False)
    ind.add_column("Indikator", style="cyan")
    ind.add_column("Nilai", justify="right")
    ind.add_column("Indikator", style="cyan")
    ind.add_column("Nilai", justify="right")
    r = snap["returns_pct"]
    rows = [
        ("RSI 14", _fmt(snap["rsi_14"], digits=1), "Return 1 bulan", _pct_style(r["1m"])),
        ("MACD hist", _fmt(snap["macd_hist"]), "Return 3 bulan", _pct_style(r["3m"])),
        ("SMA 20 / 50", f"{_fmt(snap['sma_20'], digits=0)} / {_fmt(snap['sma_50'], digits=0)}", "Return 6 bulan", _pct_style(r["6m"])),
        ("SMA 200", _fmt(snap["sma_200"], digits=0), "Return 1 tahun", _pct_style(r["1y"])),
        ("Bollinger %B", _fmt(snap["bb_percent_b"]), "Volatilitas 3 bln", _fmt(snap["volatility_3m_pct"], "%", 1)),
        ("52w high / low", f"{_fmt(snap['high_52w'], digits=0)} / {_fmt(snap['low_52w'], digits=0)}", "Dari 52w high", _pct_style(snap["from_52w_high_pct"])),
        ("Volume vs rata2 20h", _fmt(snap["volume_vs_20d"], "x"), "Max drawdown 6 bln", _fmt(snap["max_drawdown_6m_pct"], "%", 1)),
    ]
    for row in rows:
        ind.add_row(*row)
    console.print(ind)

    out = Table(title="Apa yang terjadi sesudahnya", show_header=True)
    out.add_column("Setelah")
    out.add_column("Tanggal")
    out.add_column("Harga", justify="right")
    out.add_column("Return", justify="right")
    out.add_column("Sinyal benar?", justify="center")
    for o in result["outcomes"]:
        verdict = {True: "[green]✓[/green]", False: "[red]✗[/red]", None: "-"}[o["signal_correct"]]
        out.add_row(o["horizon"], o["date"] or "belum lewat", _fmt(o["close"], digits=0), _pct_style(o["return_pct"]), verdict)
    out.add_row(
        "[bold]Sampai terakhir[/bold]", result["latest_date"], _fmt(result["latest_close"], digits=0),
        _pct_style(result["return_to_latest_pct"]), "",
    )
    console.print(out)
    if result["max_gain_1m_pct"] is not None:
        console.print(
            f"Dalam 1 bulan sesudahnya: naik maks {_pct_style(result['max_gain_1m_pct'])}, "
            f"turun maks {_pct_style(result['max_drawdown_1m_pct'])}"
        )

    if ai_summary:
        console.print(Panel(Markdown(ai_summary), title=f"🤖 Ringkasan AI ({ai_model})", border_style="magenta"))
    for note in result["notes"]:
        console.print(f"[dim]• {note}[/dim]")


def backdate(
    symbol: str = typer.Argument(..., help="Kode saham, mis. BBCA"),
    as_of: str = typer.Option(..., "--date", "-d", help="Tanggal analisa YYYY-MM-DD"),
    until: Optional[str] = typer.Option(None, "--until", "-u", help="Hitung hasil sampai tanggal ini YYYY-MM-DD"),
    no_ai: bool = typer.Option(False, "--no-ai", help="Tanpa ringkasan AI"),
    as_json: bool = typer.Option(False, "--json", help="Keluarkan hasil sebagai JSON"),
) -> None:
    """Analisa saham seolah-olah di tanggal tertentu, lalu lihat apa yang terjadi sesudahnya.

    Harga yang diambil disimpan lokal, dan hasilnya masuk riwayat (backdate-history).

    Contoh:
        stockai backdate BBCA --date 2025-06-30
        stockai backdate TLKM -d 2024-12-31 --no-ai
        stockai backdate ASII -d 2025-01-02 --until 2025-03-31
    """
    from stockai.core.backdate import BackdateError, analyze_and_save

    day = _parse_date(as_of)
    end = _parse_date(until) if until else None
    try:
        with console.status(f"Menganalisa {symbol.upper()} per {day}..."):
            saved, ai_error = analyze_and_save(symbol, day, with_ai=not no_ai, until=end)
    except BackdateError as e:
        console.print(f"[red]Error:[/red] {e}")
        raise typer.Exit(1)

    if as_json:
        print(json.dumps({**saved.to_dict(), "ai_error": ai_error}, ensure_ascii=False, indent=2))
        return
    render_result(saved.result, saved.ai_summary, saved.ai_model)
    if ai_error:
        console.print(f"[yellow]Ringkasan AI dilewati:[/yellow] {ai_error}")
    console.print(f"[dim]Tersimpan sebagai analisa #{saved.id}[/dim]")


def backdate_history(
    symbol: Optional[str] = typer.Option(None, "--symbol", "-s", help="Filter kode saham"),
    limit: int = typer.Option(20, "--limit", "-n", help="Jumlah baris"),
    show: Optional[int] = typer.Option(None, "--show", help="Tampilkan detail analisa #ID"),
) -> None:
    """Riwayat analisa backdate yang tersimpan."""
    from stockai.core.backdate import get_analysis, list_analyses

    if show is not None:
        saved = get_analysis(show)
        if saved is None:
            console.print(f"[red]Analisa #{show} tidak ada.[/red]")
            raise typer.Exit(1)
        render_result(saved.result, saved.ai_summary, saved.ai_model)
        return

    items = list_analyses(symbol, limit)
    if not items:
        console.print("[yellow]Belum ada analisa. Coba: stockai backdate BBCA --date 2025-06-30[/yellow]")
        return
    table = Table(title="Riwayat backdate analysis")
    for col in ("#", "Saham", "Tanggal", "Harga", "Sinyal", "Return s/d terakhir", "AI", "Dibuat"):
        table.add_column(col)
    for a in items:
        style = SIGNAL_STYLE.get(a.signal, "white")
        table.add_row(
            str(a.id), a.symbol, a.trading_date, _fmt(a.close, digits=0),
            f"[{style}]{a.signal}[/{style}]", _pct_style(a.result.get("return_to_latest_pct")),
            "✓" if a.ai_summary else "-", datetime.fromisoformat(a.created_at).astimezone().strftime("%Y-%m-%d %H:%M"),
        )
    console.print(table)
    console.print("[dim]Detail: stockai backdate-history --show <#>[/dim]")


@prices_app.command("list")
def prices_list() -> None:
    """Saham yang harganya sudah tersimpan lokal."""
    from stockai.config import get_settings
    from stockai.data.price_store import get_price_store

    stored = get_price_store().list_symbols()
    if not stored:
        console.print("[yellow]Belum ada harga tersimpan.[/yellow]")
        return
    table = Table(title=f"Harga tersimpan lokal ({get_settings().db_full_path})")
    for col in ("Saham", "Dari", "Sampai", "Hari bursa", "Diperbarui"):
        table.add_column(col)
    for s in stored:
        updated = s.updated_at.strftime("%Y-%m-%d %H:%M") if s.updated_at else "-"
        table.add_row(s.symbol, str(s.start_date), str(s.end_date), f"{s.rows:,}", updated)
    console.print(table)


@prices_app.command("clear")
def prices_clear(
    symbol: Optional[str] = typer.Argument(None, help="Kode saham; kosong = semua"),
    yes: bool = typer.Option(False, "--yes", "-y", help="Tanpa konfirmasi"),
) -> None:
    """Hapus harga tersimpan (mis. setelah stock split) supaya diambil ulang dari Yahoo."""
    from stockai.data.price_store import get_price_store

    target = symbol.upper() if symbol else "SEMUA saham"
    if not yes and not typer.confirm(f"Hapus harga tersimpan untuk {target}?"):
        raise typer.Exit(0)
    deleted = get_price_store().clear(symbol)
    console.print(f"[green]✓[/green] {deleted:,} baris harga dihapus untuk {target}.")
