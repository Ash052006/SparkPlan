"""Tests for parametric enclosure styles and auto-inference (Phase 12)."""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from sparkplan.geometry.generate import generate_enclosure
from sparkplan.geometry.layout import pack_enclosure
from sparkplan.models.buildspec import EnclosureStyle, parse_build_spec
from sparkplan.models.catalog import Catalog, get_catalog

FIXTURES = Path(__file__).resolve().parents[2] / "fixtures"


def _spec(name: str, style: EnclosureStyle | None = None):
    data = json.loads((FIXTURES / name).read_text())
    if style is not None:
        data["enclosure_style"] = style
    return parse_build_spec(data)


@pytest.fixture(scope="module")
def catalog() -> Catalog:
    return get_catalog()


@pytest.mark.parametrize(
    "style",
    ["standard_box", "desk_console", "wall_mount", "vented_chassis", "compact_pod"],
)
def test_all_styles_build_watertight_positive_meshes(
    catalog: Catalog, style: EnclosureStyle
) -> None:
    spec = _spec("phase3/supported/soil_monitor.json", style=style)
    result = generate_enclosure(spec, catalog)
    assert result.ok, [i.message for i in result.issues]
    assert result.layout is not None
    assert result.layout.enclosure_style == style
    assert set(result.meshes) == {"base", "lid", "assembled"}
    for name, mesh in result.meshes.items():
        tm = mesh.to_trimesh()
        assert tm.is_watertight, f"{style}:{name} is not watertight"
        assert tm.volume > 0.0, f"{style}:{name} has non-positive volume"


def test_styles_produce_distinct_geometry_dimensions_and_volumes(catalog: Catalog) -> None:
    results = {
        style: generate_enclosure(_spec("phase3/supported/soil_monitor.json", style=style), catalog)
        for style in ("standard_box", "desk_console", "wall_mount", "vented_chassis", "compact_pod")
    }

    std_base = results["standard_box"].meshes["base"].to_trimesh()
    std_lid = results["standard_box"].meshes["lid"].to_trimesh()

    # desk_console has a wider plinth and taller sloped wedge lid
    desk_base = results["desk_console"].meshes["base"].to_trimesh()
    desk_lid = results["desk_console"].meshes["lid"].to_trimesh()
    assert desk_lid.bounds[1][2] > std_lid.bounds[1][2] + 3.0
    assert desk_base.volume > std_base.volume

    # wall_mount adds protruding mounting ears along Y
    wall_base = results["wall_mount"].meshes["base"].to_trimesh()
    assert (wall_base.bounds[1][1] - wall_base.bounds[0][1]) > (
        std_base.bounds[1][1] - std_base.bounds[0][1]
    ) + 10.0

    # vented_chassis adds skirt collar, corner ribs and chamfered lid
    vented_base = results["vented_chassis"].meshes["base"].to_trimesh()
    assert abs(vented_base.volume - std_base.volume) > 100.0

    # compact_pod uses larger corner radius -> smaller footprint area / volume
    pod_base = results["compact_pod"].meshes["base"].to_trimesh()
    assert pod_base.volume < std_base.volume


def test_auto_style_infers_purpose_built_enclosure(catalog: Catalog) -> None:
    soil_layout, _ = pack_enclosure(_spec("phase3/supported/soil_monitor.json"), catalog)
    assert soil_layout is not None
    assert soil_layout.enclosure_style == "desk_console"

    alarm_layout, _ = pack_enclosure(_spec("phase4/ultrasonic_alarm.json"), catalog)
    assert alarm_layout is not None
    assert alarm_layout.enclosure_style == "wall_mount"
