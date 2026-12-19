import os
import sys
from pathlib import Path

# Running `python backend/main.py` puts `backend/` on sys.path, not the repo root — imports like
# `from backend...` then fail. Ensure repo root is importable (same effect as `python -m backend.main`).
_repo_root = Path(__file__).resolve().parent.parent
_root_str = str(_repo_root)
if _root_str not in sys.path:
    sys.path.insert(0, _root_str)

from backend.ws.connection_manager import ConnectionManager
from backend.services.status_publisher import StatusPublisher
from backend.services.mdi_manual_revert import MdiManualRevertPoller
from backend.services.error_channel_publisher import ErrorChannelPublisher
from backend.services.coordinates_change_publisher import CoordinatesChangePublisher
from backend.services.toolchange_hal_publisher import ToolChangeHalPublisher
from backend.services.panel_hal_publisher import PanelHalPublisher
from backend.handlers.motion import (
    handle_motion_home,
    handle_motion_jog,
    handle_motion_jog_stop,
    handle_motion_set_active_coordinate_system,
    handle_motion_set_axis_coordinate,
    handle_motion_set_coordinate_system_offset,
    handle_motion_unhome,
)
from backend.handlers.tool import (
    handle_tool_add_tool_table_row,
    handle_tool_delete_tool_table_row,
    handle_tool_touch_off,
    handle_tool_update_tool_table_row,
)
from backend.handlers.program import (
    handle_program_auto,
    handle_program_list,
    handle_program_load_tool_table,
    handle_program_mdi,
    handle_program_open,
    handle_program_read,
    handle_program_write,
)
from backend.handlers.app import handle_app_exit
from backend.handlers.plasma import (
    handle_plasma_consumable_change,
    handle_plasma_conversational_block,
    handle_plasma_conversational_generate,
    handle_plasma_conversational_line,
    handle_plasma_conversational_shapes,
    handle_plasma_delete_material,
    handle_plasma_cut_recovery,
    handle_plasma_get_conversational_settings,
    handle_plasma_get_materials,
    handle_plasma_get_user_buttons,
    handle_plasma_get_parameters,
    handle_plasma_get_snapshot,
    handle_plasma_height_override,
    handle_plasma_ohmic_test,
    handle_plasma_probe_test,
    handle_plasma_reload_config,
    handle_plasma_run_from_line,
    handle_plasma_save_conversational_settings,
    handle_plasma_save_material,
    handle_plasma_alignment_cancel,
    handle_plasma_alignment_press,
    handle_plasma_get_alignment,
    handle_plasma_get_machine_log,
    handle_plasma_save_offset_probing,
    handle_plasma_powermax_enable,
    handle_plasma_powermax_status,
    handle_plasma_save_colors,
    handle_plasma_save_gui_option,
    handle_plasma_save_torch_pulse_time,
    handle_plasma_save_nesting_settings,
    handle_plasma_nest_save_layout,
    handle_plasma_nest_list_layouts,
    handle_plasma_nest_read_layout,
    handle_plasma_nest_send,
    handle_plasma_save_machine_log,
    handle_plasma_save_peripheral_offset,
    handle_plasma_save_powermax_port,
    handle_plasma_save_parameters,
    handle_plasma_select_material,
    handle_plasma_set_default_material,
    handle_plasma_single_cut,
    handle_plasma_set_enable,
    handle_plasma_set_param,
    handle_plasma_thc_enable,
    handle_plasma_toolpath,
    handle_plasma_torch_enable,
    handle_plasma_torch_pulse,
    handle_plasma_user_button,
)
from backend.handlers.hal import handle_hal_set_jog_wheel_scale, handle_hal_softkey_pulse
from backend.handlers.machine import (
    handle_machine_abort,
    handle_machine_feed_override,
    handle_machine_rapid_override,
    handle_machine_spindle_override,
    handle_machine_flood,
    handle_machine_get_ini_config,
    handle_machine_mist,
    handle_machine_power,
    handle_machine_set_task_state,
    handle_machine_spindle,
    handle_machine_tool_change_abort,
    handle_machine_tool_change_ack,
)
from backend.config import (
    COORDINATES_PUBLISH_INTERVAL_S,
    ERROR_CHANNEL_POLL_INTERVAL_S,
    FRONTEND_DIST_DIR,
    HOST,
    MDI_MANUAL_REVERT_POLL_INTERVAL_S,
    PANEL_HAL_POLL_INTERVAL_S,
    PANEL_HAL_STATUS_SYNC_INTERVAL_S,
    PORT,
    STATUS_POLL_INTERVAL_S,
    TOOLCHANGE_HAL_POLL_INTERVAL_S,
    WEBSOCKET_PATH,
)
from backend.application.context import AppContext
from backend.plasma.alignment import SheetAlignment
from backend.plasma.machine_log import MachineLog
from backend.plasma.machine_files import ini_path as plasma_ini_path
from backend.plasma.startup import create_plasma_stack
from backend.services.plasma_publisher import PlasmaPublisher
from backend.application.command_bus import CommandBus
from backend.api.hal_tools import create_hal_tools_router
from backend.api.network import create_network_router
from backend.api.updates import create_updates_router
from backend.restart import can_restart_linuxcnc, restart_linuxcnc
from backend.api.user_preferences import create_user_preferences_router
from backend.api.ws import create_ws_router
from backend.adapters.linuxcnc_gateway import LinuxCncGateway
from backend.frontend_static import mount_frontend_dist
from fastapi.staticfiles import StaticFiles
from fastapi import FastAPI
from contextlib import asynccontextmanager

# Allow running this file both as:
# - `python -m backend.main` (repo root)
# - `python main.py` (inside `backend/`)
#
# When started from `backend/`, `sys.path[0]` points to `/.../plasmaweb/backend`,
# so `from backend...` would incorrectly look for `/.../plasmaweb/backend/backend/...`.
BACKEND_DIR = Path(__file__).resolve().parent
PROJECT_ROOT = BACKEND_DIR.parent
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))


BACKEND_PUBLIC_DIR = BACKEND_DIR / "public"

manager = ConnectionManager()
gateway = LinuxCncGateway()
command_bus = CommandBus()

# The qtplasmac HAL component must exist before [HAL] POSTGUI_HALFILE runs, and the
# launcher runs those halfiles once HTTP answers — so this happens during import, not in
# the lifespan handler. Both are None off the machine (no hal module).
plasma_bridge, plasma_service, plasma_config = create_plasma_stack()

# Sheet alignment squares the job to the plate; it needs the prefs for the laser offset, the
# machine for MDI, and the INI for the travel limits it checks a mark against.
plasma_alignment = (
    SheetAlignment(gateway=gateway, config=plasma_config, ini_path=plasma_ini_path())
    if plasma_config is not None and plasma_ini_path()
    else None
)

# The machine log outlives any browser session, so it is created unconditionally — even a
# machine with no plasma config still says things worth keeping.
machine_log = MachineLog()

app_context = AppContext(
    manager=manager,
    gateway=gateway,
    plasma=plasma_service,
    plasma_config=plasma_config,
    plasma_alignment=plasma_alignment,
    machine_log=machine_log,
)
plasma_publisher = (
    PlasmaPublisher(
        manager=manager,
        service=plasma_service,
        config=plasma_config,
        gateway=gateway,
    )
    if plasma_service is not None
    else None
)
status_publisher = StatusPublisher(
    manager=manager,
    gateway=gateway,
    poll_interval_s=STATUS_POLL_INTERVAL_S,
)

coordinates_change_publisher = CoordinatesChangePublisher(
    manager=manager,
    gateway=gateway,
    poll_interval_s=COORDINATES_PUBLISH_INTERVAL_S,
)

error_channel_publisher = ErrorChannelPublisher(
    manager=manager,
    gateway=gateway,
    poll_interval_s=ERROR_CHANNEL_POLL_INTERVAL_S,
    machine_log=machine_log,
)

mdi_manual_revert_poller = MdiManualRevertPoller(
    app_context=app_context,
    poll_interval_s=MDI_MANUAL_REVERT_POLL_INTERVAL_S,
)

toolchange_hal_publisher = ToolChangeHalPublisher(
    manager=manager,
    gateway=gateway,
    poll_interval_s=TOOLCHANGE_HAL_POLL_INTERVAL_S,
)

panel_hal_publisher = PanelHalPublisher(
    manager=manager,
    gateway=gateway,
    poll_interval_s=PANEL_HAL_POLL_INTERVAL_S,
    status_sync_interval_s=PANEL_HAL_STATUS_SYNC_INTERVAL_S,
)

command_bus.register("machine", "power", handle_machine_power)
command_bus.register(
    "machine",
    "set_task_state",
    handle_machine_set_task_state,
)
command_bus.register("machine", "flood", handle_machine_flood)
command_bus.register("machine", "mist", handle_machine_mist)
command_bus.register("machine", "spindle", handle_machine_spindle)
command_bus.register("machine", "feed_override", handle_machine_feed_override)
command_bus.register("machine", "rapid_override", handle_machine_rapid_override)
command_bus.register(
    "machine", "spindle_override", handle_machine_spindle_override
)
command_bus.register("machine", "get_ini_config",
                     handle_machine_get_ini_config)
command_bus.register("machine", "abort", handle_machine_abort)
command_bus.register("hal", "softkey_pulse", handle_hal_softkey_pulse)
command_bus.register("hal", "set_jog_wheel_scale", handle_hal_set_jog_wheel_scale)
command_bus.register("machine", "tool_change_ack", handle_machine_tool_change_ack)
command_bus.register(
    "machine", "tool_change_abort", handle_machine_tool_change_abort
)
command_bus.register("program", "mdi", handle_program_mdi)
command_bus.register("program", "auto", handle_program_auto)
command_bus.register("program", "open", handle_program_open)
command_bus.register("program", "list", handle_program_list)
command_bus.register("program", "read", handle_program_read)
command_bus.register("program", "write", handle_program_write)
command_bus.register("program", "load_tool_table",
                     handle_program_load_tool_table)
command_bus.register("tool", "update_tool_table_row",
                     handle_tool_update_tool_table_row)
command_bus.register("tool", "delete_tool_table_row",
                     handle_tool_delete_tool_table_row)
command_bus.register("tool", "add_tool_table_row", handle_tool_add_tool_table_row)
command_bus.register("tool", "touch_off", handle_tool_touch_off)
command_bus.register("motion", "jog", handle_motion_jog)
command_bus.register("motion", "jog_stop", handle_motion_jog_stop)
command_bus.register("motion", "home", handle_motion_home)
command_bus.register("motion", "unhome", handle_motion_unhome)
command_bus.register("motion", "set_axis_coordinate",
                     handle_motion_set_axis_coordinate)
command_bus.register(
    "motion",
    "set_active_coordinate_system",
    handle_motion_set_active_coordinate_system,
)
command_bus.register(
    "motion",
    "set_coordinate_system_offset",
    handle_motion_set_coordinate_system_offset,
)
command_bus.register("app", "exit", handle_app_exit)

command_bus.register("plasma", "get_snapshot", handle_plasma_get_snapshot)
command_bus.register("plasma", "set_param", handle_plasma_set_param)
command_bus.register("plasma", "set_enable", handle_plasma_set_enable)
command_bus.register("plasma", "torch_enable", handle_plasma_torch_enable)
command_bus.register("plasma", "thc_enable", handle_plasma_thc_enable)
command_bus.register("plasma", "height_override", handle_plasma_height_override)
command_bus.register("plasma", "torch_pulse", handle_plasma_torch_pulse)
command_bus.register("plasma", "get_materials", handle_plasma_get_materials)
command_bus.register("plasma", "select_material", handle_plasma_select_material)
command_bus.register("plasma", "save_material", handle_plasma_save_material)
command_bus.register("plasma", "delete_material", handle_plasma_delete_material)
command_bus.register("plasma", "set_default_material", handle_plasma_set_default_material)
command_bus.register("plasma", "get_parameters", handle_plasma_get_parameters)
command_bus.register("plasma", "save_parameters", handle_plasma_save_parameters)
command_bus.register("plasma", "reload_config", handle_plasma_reload_config)
command_bus.register("plasma", "toolpath", handle_plasma_toolpath)
command_bus.register("plasma", "probe_test", handle_plasma_probe_test)
command_bus.register("plasma", "ohmic_test", handle_plasma_ohmic_test)
command_bus.register("plasma", "consumable_change", handle_plasma_consumable_change)
command_bus.register("plasma", "cut_recovery", handle_plasma_cut_recovery)
command_bus.register("plasma", "single_cut", handle_plasma_single_cut)
command_bus.register("plasma", "get_user_buttons", handle_plasma_get_user_buttons)
command_bus.register("plasma", "user_button", handle_plasma_user_button)
command_bus.register("plasma", "save_offset_probing", handle_plasma_save_offset_probing)
command_bus.register("plasma", "save_gui_option", handle_plasma_save_gui_option)
command_bus.register("plasma", "save_torch_pulse_time", handle_plasma_save_torch_pulse_time)
command_bus.register("plasma", "save_nesting_settings", handle_plasma_save_nesting_settings)
command_bus.register("plasma", "nest_save_layout", handle_plasma_nest_save_layout)
command_bus.register("plasma", "nest_list_layouts", handle_plasma_nest_list_layouts)
command_bus.register("plasma", "nest_read_layout", handle_plasma_nest_read_layout)
command_bus.register("plasma", "nest_send", handle_plasma_nest_send)
command_bus.register("plasma", "save_colors", handle_plasma_save_colors)
command_bus.register("plasma", "powermax_status", handle_plasma_powermax_status)
command_bus.register("plasma", "powermax", handle_plasma_powermax_enable)
command_bus.register(
    "plasma", "save_powermax_port", handle_plasma_save_powermax_port
)
command_bus.register("plasma", "get_machine_log", handle_plasma_get_machine_log)
command_bus.register("plasma", "save_machine_log", handle_plasma_save_machine_log)
command_bus.register("plasma", "get_alignment", handle_plasma_get_alignment)
command_bus.register("plasma", "alignment_press", handle_plasma_alignment_press)
command_bus.register("plasma", "alignment_cancel", handle_plasma_alignment_cancel)
command_bus.register(
    "plasma", "save_peripheral_offset", handle_plasma_save_peripheral_offset
)
command_bus.register("plasma", "run_from_line", handle_plasma_run_from_line)
command_bus.register("plasma", "conversational_shapes", handle_plasma_conversational_shapes)
command_bus.register("plasma", "conversational", handle_plasma_conversational_generate)
command_bus.register("plasma", "conversational_line", handle_plasma_conversational_line)
command_bus.register("plasma", "conversational_block", handle_plasma_conversational_block)
command_bus.register(
    "plasma", "get_conversational_settings", handle_plasma_get_conversational_settings
)
command_bus.register(
    "plasma", "save_conversational_settings", handle_plasma_save_conversational_settings
)


@asynccontextmanager
async def lifespan(app: FastAPI):
    status_publisher.start()
    coordinates_change_publisher.start()
    error_channel_publisher.start()
    mdi_manual_revert_poller.start()
    toolchange_hal_publisher.start()
    panel_hal_publisher.start()
    if plasma_publisher is not None and plasma_bridge is not None:
        plasma_publisher.start()
        plasma_bridge.start()
    yield
    await status_publisher.stop()
    await coordinates_change_publisher.stop()
    await error_channel_publisher.stop()
    await mdi_manual_revert_poller.stop()
    await toolchange_hal_publisher.stop()
    await panel_hal_publisher.stop()
    if plasma_bridge is not None:
        plasma_bridge.stop()
    if plasma_publisher is not None:
        await plasma_publisher.stop()
    # QtPlasmaC saves its log on shutdown, and the next shift reads it to find out what the
    # machine did overnight. Same convention, same directory, so there is one history.
    if plasma_config is not None:
        machine_log.save(os.path.dirname(os.path.abspath(plasma_config.prefs_path)))
    gateway.shutdown_blocking_executor()


app = FastAPI(lifespan=lifespan)
app.include_router(create_hal_tools_router(gateway=gateway))
app.include_router(create_network_router(host=HOST, port=PORT))
app.include_router(create_user_preferences_router(gateway=gateway))
# INTERP_IDLE is 1: anything else means a program or MDI line is being executed.
app.include_router(
    create_updates_router(
        machine_busy=lambda: int(gateway.get_machine_task_context().get("interp_state", 1)) != 1,
        can_restart=can_restart_linuxcnc,
        restart=lambda: restart_linuxcnc(gateway),
    )
)
app.include_router(
    create_ws_router(
        websocket_path=WEBSOCKET_PATH,
        manager=manager,
        command_bus=command_bus,
        app_context=app_context,
    )
)


app.mount(
    "/static",
    StaticFiles(directory=str(BACKEND_PUBLIC_DIR)),
    name="static",
)

mount_frontend_dist(app, FRONTEND_DIST_DIR)

if __name__ == "__main__":
    import uvicorn

    from backend.uvicorn_server_ref import set_uvicorn_server

    # Explicit Server so app.exit can set should_exit; with reload=True the worker
    # subprocess may not share this ref — ws shutdown falls back to SIGINT then.
    config = uvicorn.Config("backend.main:app", host=HOST, port=PORT, reload=True)
    server = uvicorn.Server(config)
    set_uvicorn_server(server)
    server.run()
