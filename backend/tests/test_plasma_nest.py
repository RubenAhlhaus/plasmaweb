"""Nesting: the [NESTING] prefs, layout files and sending a nested program."""

from __future__ import annotations

import pytest

from backend.application.context import AppContext
from backend.handlers.plasma import (
    handle_plasma_nest_list_layouts,
    handle_plasma_nest_read_layout,
    handle_plasma_nest_save_layout,
    handle_plasma_nest_send,
    handle_plasma_save_nesting_settings,
)
from backend.plasma import nest_files
from backend.plasma.parameters import read_nesting, write_nesting
from backend.tests.test_plasma_handlers import (
    FakeGateway,
    build_config_ctx,
    command,
    run,
)

DEFAULTS = {
    "sheetWidth": 1200.0,
    "sheetHeight": 1200.0,
    "gridSpacing": 100.0,
    "originCorner": "bottom-left",
    "partGap": 5.0,
    "leadIn": 4.0,
    "timeLimitS": 60.0,
    "partInPart": True,
}


class NestGateway(FakeGateway):
    def __init__(self, interp_state=None, **kwargs) -> None:
        super().__init__(None, **kwargs)
        self.interp_state = interp_state

    def get_status_snapshot(self):
        if self.interp_state is None:
            return {}
        return {"program": {"interp_state": self.interp_state}}


def nest_ctx(tmp_path, interp_state=1):
    programs = tmp_path / "nc_files"
    programs.mkdir()
    ctx, _runtime, _bridge = build_config_ctx(tmp_path)
    ctx = AppContext(
        manager=ctx.manager,
        gateway=NestGateway(interp_state=interp_state, prefixes=(str(programs),)),
        plasma=ctx.plasma,
        plasma_config=ctx.plasma_config,
    )
    return ctx, programs


def test_read_nesting_defaults(tmp_path) -> None:
    assert read_nesting(str(tmp_path / "machine.prefs")) == DEFAULTS


def test_nesting_round_trips_and_falls_back_on_garbage(tmp_path) -> None:
    prefs = tmp_path / "machine.prefs"
    saved = write_nesting(str(prefs), {"sheetWidth": 1500.1234, "partInPart": False})
    assert saved["sheetWidth"] == 1500.123
    assert saved["partInPart"] is False
    assert "Sheet width = 1500.123" in prefs.read_text()
    assert "Parts in holes = False" in prefs.read_text()
    prefs.write_text("[NESTING]\nSheet width = wide\nOrigin corner = middle\n")
    assert read_nesting(str(prefs)) == DEFAULTS


@pytest.mark.parametrize(
    "values",
    [
        {"sheetWidth": 49},
        {"sheetHeight": 5001},
        {"gridSpacing": 9},
        {"partGap": 0.4},
        {"leadIn": 26},
        {"timeLimitS": 4},
        {"timeLimitS": 601},
        {"originCorner": "centre"},
        {"partInPart": "yes"},
        {"sheetWidth": True},
        {"nope": 1},
    ],
)
def test_write_nesting_rejects_out_of_range(tmp_path, values) -> None:
    prefs = tmp_path / "machine.prefs"
    with pytest.raises(ValueError):
        write_nesting(str(prefs), values)
    assert not prefs.exists()


def test_save_layout_needs_overwrite(tmp_path) -> None:
    (tmp_path / "progs").mkdir()
    prefixes = [str(tmp_path / "progs")]
    path = nest_files.save_layout(prefixes, "plate 1", "{}", False)
    assert path == str(tmp_path / "progs" / "nest" / "plate 1.nest.json")
    with pytest.raises(nest_files.NestFileError) as excinfo:
        nest_files.save_layout(prefixes, "plate 1", "{1}", False)
    assert excinfo.value.code == "file_exists"
    nest_files.save_layout(prefixes, "plate 1", "{1}", True)
    assert nest_files.read_layout(prefixes, "plate 1") == "{1}"
    assert [item["name"] for item in nest_files.list_layouts(prefixes)] == ["plate 1"]


@pytest.mark.parametrize("name", ["", "../x", "a/b", ".hidden", "x" * 65, "aé", " a"])
def test_layout_name_sanitised(tmp_path, name) -> None:
    (tmp_path / "progs").mkdir()
    with pytest.raises(nest_files.NestFileError) as excinfo:
        nest_files.save_layout([str(tmp_path / "progs")], name, "{}", True)
    assert excinfo.value.code == "invalid_name"
    assert not (tmp_path / "progs" / "nest").exists()


def test_layout_handlers_round_trip(tmp_path) -> None:
    ctx, _programs = nest_ctx(tmp_path)
    saved = run(
        handle_plasma_nest_save_layout,
        command("nest_save_layout", {"name": "a", "content": "{}", "overwrite": False}),
        ctx,
    )
    assert saved.ack.ok is True
    listed = run(handle_plasma_nest_list_layouts, command("nest_list_layouts", {}), ctx)
    assert listed.ack.result["layouts"][0]["name"] == "a"
    read = run(handle_plasma_nest_read_layout, command("nest_read_layout", {"name": "a"}), ctx)
    assert read.ack.result == {"name": "a", "content": "{}"}
    missing = run(handle_plasma_nest_read_layout, command("nest_read_layout", {"name": "b"}), ctx)
    assert missing.ack.error.code == "not_found"


def test_save_nesting_settings_handler(tmp_path) -> None:
    ctx, _programs = nest_ctx(tmp_path)
    ok = run(
        handle_plasma_save_nesting_settings,
        command("save_nesting_settings", {"values": {"partGap": 7}}),
        ctx,
    )
    assert ok.ack.ok is True
    assert ok.ack.result["nesting"]["partGap"] == 7.0
    assert ctx.plasma_config.parameters_payload()["nesting"]["partGap"] == 7.0
    bad = run(
        handle_plasma_save_nesting_settings,
        command("save_nesting_settings", {"values": {"partGap": 0}}),
        ctx,
    )
    assert bad.ack.error.code == "invalid_params"


def send(ctx, **params):
    body = {"name": "job", "gcode": "G21\nM2\n", "overwrite": False}
    body.update(params)
    return run(handle_plasma_nest_send, command("nest_send", body), ctx)


@pytest.mark.parametrize("state", [2, 3, 4])
def test_nest_send_refuses_while_running(tmp_path, state) -> None:
    ctx, programs = nest_ctx(tmp_path, interp_state=state)
    result = send(ctx, overwrite=True)
    assert result.ack.error.code == "program_running"
    assert not (programs / "job.ngc").exists()
    assert ctx.gateway.opened == []


def test_nest_send_needs_overwrite(tmp_path) -> None:
    ctx, programs = nest_ctx(tmp_path)
    (programs / "job.ngc").write_text("old")
    result = send(ctx)
    assert result.ack.error.code == "file_exists"
    assert (programs / "job.ngc").read_text() == "old"
    assert ctx.gateway.opened == []
    assert send(ctx, overwrite=True).ack.ok is True
    assert (programs / "job.ngc").read_text() == "G21\nM2\n"


def test_nest_send_writes_and_opens(tmp_path) -> None:
    ctx, programs = nest_ctx(tmp_path)
    result = send(ctx)
    assert result.ack.ok is True
    assert result.ack.result == {"path": str(programs / "job.ngc"), "loaded": True}
    assert (programs / "job.ngc").read_text() == "G21\nM2\n"
    assert ctx.gateway.opened == [str(programs / "job.ngc")]
    assert [p.name for p in programs.iterdir()] == ["job.ngc"]


def test_nest_send_refuses_bad_name_and_oversize(tmp_path, monkeypatch) -> None:
    ctx, programs = nest_ctx(tmp_path)
    assert send(ctx, name="../evil").ack.error.code == "invalid_name"
    monkeypatch.setattr("backend.handlers.plasma.PROGRAM_FILE_WRITE_MAX_BYTES", 4)
    assert send(ctx).ack.error.code == "payload_too_large"
    assert list(programs.iterdir()) == []
