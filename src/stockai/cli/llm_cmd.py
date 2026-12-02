"""`stockai llm` — pick the LLM provider and model (9router or Gemini)."""

from __future__ import annotations

from typing import Optional

import httpx
import typer
from rich.console import Console
from rich.prompt import Confirm, Prompt
from rich.table import Table

from stockai.config import PROVIDER_9ROUTER, PROVIDER_GEMINI, get_settings
from stockai.llm import (
    RouterModel,
    check_9router_chat,
    list_9router_models,
    LLMConfigUpdate,
    save_llm_config,
    validate_base_url,
)

llm_app = typer.Typer(help="Atur provider & model AI (9router / Gemini)")
console = Console()


def require_llm(console_: Console) -> None:
    """Exit with a helpful message when no LLM is configured."""
    settings = get_settings()
    if settings.has_llm:
        return
    if settings.uses_9router:
        console_.print(f"[red]Error:[/red] Model 9router belum dipilih (sekarang: '{settings.model or '-'}').")
        console_.print("Jalankan: [bold]uv run stockai llm setup[/bold]")
    else:
        console_.print("[red]Error:[/red] Google API key not configured.")
        console_.print("Set GOOGLE_API_KEY di .env, atau pindah ke 9router: uv run stockai llm setup")
    raise typer.Exit(1)


def _fetch_models_or_exit(base_url: str, api_key: str) -> list[RouterModel]:
    try:
        models = list_9router_models(base_url=base_url, api_key=api_key)
    except httpx.HTTPStatusError as e:
        console.print(f"[red]9router menolak request ({e.response.status_code}).[/red]")
        if e.response.status_code in (401, 403):
            console.print("Cek NINEROUTER_API_KEY di .env (lihat dashboard 9router).")
        raise typer.Exit(1)
    except (httpx.HTTPError, ValueError) as e:
        console.print(f"[red]Tidak bisa menghubungi 9router di {base_url}[/red]: {e}")
        console.print("Pastikan 9router sudah jalan (default http://localhost:20128).")
        raise typer.Exit(1)
    if not models:
        console.print("[yellow]9router tidak punya model aktif. Tambahkan provider di dashboard 9router.[/yellow]")
        raise typer.Exit(1)
    return models


def _models_table(models: list[RouterModel], current: str) -> Table:
    table = Table(title="Model tersedia di 9router", show_header=True)
    table.add_column("#", justify="right", style="dim")
    table.add_column("Model ID", style="cyan")
    table.add_column("Provider", style="magenta")
    table.add_column("Tools", justify="center")
    table.add_column("Context", justify="right")
    for i, m in enumerate(models, 1):
        marker = " [green]● aktif[/green]" if m.id == current else ""
        tools = {True: "✓", False: "✗"}.get(m.supports_tools, "?")
        ctx = f"{m.context_window:,}" if m.context_window else "-"
        table.add_row(str(i), m.id + marker, m.owned_by, tools, ctx)
    return table


def _resolve_choice(choice: str, models: list[RouterModel]) -> str | None:
    choice = choice.strip()
    if choice.isdigit() and 1 <= int(choice) <= len(models):
        return models[int(choice) - 1].id
    ids = {m.id for m in models}
    return choice if choice in ids else None


@llm_app.command("status")
def status() -> None:
    """Tampilkan provider & model AI yang sedang dipakai."""
    s = get_settings()
    table = Table(title="LLM StockAI", show_header=False)
    table.add_column("Key", style="cyan")
    table.add_column("Value", style="green")
    table.add_row("Provider", s.llm_provider)
    table.add_row("Model", s.model or "[red](belum dipilih)[/red]")
    if s.uses_9router:
        table.add_row("9router URL", s.ninerouter_base_url)
        table.add_row("9router API key", "***" + s.ninerouter_api_key[-4:] if s.ninerouter_api_key else "(tidak ada)")
    table.add_row("Siap dipakai", "✓" if s.has_llm else "✗")
    console.print(table)


@llm_app.command("test")
def test() -> None:
    """Kirim request kecil ke model aktif untuk memastikan 9router + API key jalan."""
    s = get_settings()
    if not s.uses_9router:
        console.print("[yellow]Provider bukan 9router; test ini khusus 9router.[/yellow]")
        raise typer.Exit(1)
    require_llm(console)
    with console.status(f"Menghubungi {s.model}..."):
        error = check_9router_chat(s.model, s.ninerouter_base_url, s.ninerouter_api_key)
    if error:
        console.print(f"[red]✗ {error}[/red]")
        raise typer.Exit(1)
    console.print(f"[green]✓ {s.model} via 9router siap dipakai[/green]")


@llm_app.command("models")
def models() -> None:
    """Daftar model yang tersedia di 9router."""
    s = get_settings()
    found = _fetch_models_or_exit(s.ninerouter_base_url, s.ninerouter_api_key)
    console.print(_models_table(found, s.model))
    console.print("[dim]Pilih dengan: uv run stockai llm use <nomor|model-id>[/dim]")


@llm_app.command("use")
def use(
    model: str = typer.Argument(..., help="Nomor atau ID model dari `stockai llm models`"),
    skip_check: bool = typer.Option(False, "--skip-check", help="Jangan cek ke 9router"),
) -> None:
    """Pakai model 9router tertentu (disimpan ke .env)."""
    s = get_settings()
    model_id = model
    if not skip_check:
        found = _fetch_models_or_exit(s.ninerouter_base_url, s.ninerouter_api_key)
        model_id = _resolve_choice(model, found)
        if model_id is None:
            console.print(f"[red]Model '{model}' tidak ada di 9router.[/red] Lihat: uv run stockai llm models")
            raise typer.Exit(1)
    path = save_llm_config(LLMConfigUpdate(provider=PROVIDER_9ROUTER, model=model_id))
    console.print(f"[green]✓[/green] Sekarang pakai [bold]{model_id}[/bold] via 9router ({path.name})")


@llm_app.command("setup")
def setup(
    base_url: Optional[str] = typer.Option(None, "--url", help="Base URL 9router (default dari .env)"),
    provider: Optional[str] = typer.Option(None, "--provider", help="9router atau gemini"),
) -> None:
    """Wizard awal: pilih provider AI dan model yang dipakai StockAI."""
    s = get_settings()
    console.print("\n[bold]=== Setup AI StockAI ===[/bold]")
    console.print(f"Sekarang: provider [cyan]{s.llm_provider}[/cyan], model [cyan]{s.model or '-'}[/cyan]\n")

    chosen_provider = (provider or Prompt.ask(
        "Provider AI", choices=[PROVIDER_9ROUTER, PROVIDER_GEMINI], default=PROVIDER_9ROUTER
    )).lower()

    if chosen_provider == PROVIDER_GEMINI:
        _setup_gemini()
        return
    if chosen_provider != PROVIDER_9ROUTER:
        console.print(f"[red]Provider tidak dikenal: {chosen_provider}[/red]")
        raise typer.Exit(1)

    while True:
        try:
            url = validate_base_url(base_url or Prompt.ask("URL 9router", default=s.ninerouter_base_url))
            break
        except ValueError as e:
            console.print(f"[yellow]{e}[/yellow]")
            base_url = None
    api_key = Prompt.ask(
        "API key 9router (Enter kalau 9router tanpa auth)",
        default=s.ninerouter_api_key, show_default=False, password=True,
    )
    found = _fetch_models_or_exit(url, api_key)
    console.print(_models_table(found, s.model))

    default_choice = s.model if any(m.id == s.model for m in found) else "1"
    while True:
        answer = Prompt.ask("Pilih model (nomor atau ID)", default=default_choice)
        model_id = _resolve_choice(answer, found)
        if not model_id:
            console.print("[yellow]Pilihan tidak valid, coba lagi.[/yellow]")
            continue
        with console.status(f"Tes koneksi ke {model_id}..."):
            error = check_9router_chat(model_id, url, api_key)
        if not error:
            console.print(f"[green]✓ {model_id} merespons[/green]")
            break
        console.print(f"[red]✗ {error}[/red]")
        if "401" in error:
            api_key = Prompt.ask("API key 9router", password=True)
        elif not Confirm.ask("Simpan model ini walau tes gagal?", default=False):
            continue
        else:
            break

    path = save_llm_config(LLMConfigUpdate(
        provider=PROVIDER_9ROUTER, base_url=url, api_key=api_key, model=model_id,
    ))
    console.print(f"\n[green]✓ Tersimpan di {path}[/green]: 9router · [bold]{model_id}[/bold]")
    console.print("[dim]Ganti model kapan saja: uv run stockai llm use <model>[/dim]")


def _setup_gemini() -> None:
    s = get_settings()
    key = Prompt.ask("GOOGLE_API_KEY", default=s.google_api_key, show_default=False, password=True)
    if not key:
        console.print("[red]GOOGLE_API_KEY wajib untuk provider gemini.[/red]")
        raise typer.Exit(1)
    current = s.model if s.model.startswith("gemini") else "gemini-2.5-flash"
    model_id = Prompt.ask("Model Gemini", default=current)
    path = save_llm_config(LLMConfigUpdate(
        provider=PROVIDER_GEMINI, google_api_key=key, model=model_id,
    ))
    console.print(f"\n[green]✓ Tersimpan di {path}[/green]: gemini · [bold]{model_id}[/bold]")
